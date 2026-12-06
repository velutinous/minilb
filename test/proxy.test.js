import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { createProxy } from "../lib/proxy.js";
import { Pool } from "../lib/balancer.js";
import { HealthChecker } from "../lib/health.js";

// A tiny backend that reports which instance served the request and echoes
// the X-Forwarded-For it received.
async function backend(id) {
  const srv = http.createServer((req, res) => {
    if (req.url === "/health") { res.writeHead(200); return res.end("ok"); }
    res.writeHead(200, { "content-type": "application/json", "x-served-by": id });
    res.end(JSON.stringify({ id, xff: req.headers["x-forwarded-for"] || null, path: req.url }));
  });
  srv.listen(0);
  await once(srv, "listening");
  return { srv, url: `http://127.0.0.1:${srv.address().port}` };
}

async function startProxy(opts) {
  const proxy = createProxy(opts);
  proxy.listen(0);
  await once(proxy, "listening");
  return { proxy, port: proxy.address().port };
}

function get(port, path = "/") {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path }, (res) => {
      let body = ""; res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on("error", reject);
  });
}

test("round-robin spreads real requests across all backends", async () => {
  const b0 = await backend("b0"), b1 = await backend("b1"), b2 = await backend("b2");
  const { proxy, port } = await startProxy({ backends: [{ url: b0.url }, { url: b1.url }, { url: b2.url }], strategy: "round-robin" });

  const seen = {};
  for (let i = 0; i < 9; i++) { const r = await get(port); const { id } = JSON.parse(r.body); seen[id] = (seen[id] || 0) + 1; }
  assert.deepEqual(seen, { b0: 3, b1: 3, b2: 3 });

  proxy.close(); b0.srv.close(); b1.srv.close(); b2.srv.close();
});

test("the proxy adds X-Forwarded-For before the backend sees the request", async () => {
  const b = await backend("solo");
  const { proxy, port } = await startProxy({ backends: [{ url: b.url }] });
  const r = await get(port, "/page?q=1");
  const json = JSON.parse(r.body);
  assert.ok(json.xff, "X-Forwarded-For should be set");
  assert.equal(json.path, "/page?q=1"); // path + query preserved
  assert.equal(r.headers["x-served-by"], "solo");
  proxy.close(); b.srv.close();
});

test("a dead backend is retried past, so the request still succeeds", async () => {
  const good = await backend("good");
  const deadPort = good.srv.address().port + 1; // nothing listening here
  const pool = new Pool([{ url: `http://127.0.0.1:${deadPort}` }, { url: good.url }], { strategy: "round-robin" });
  const { proxy, port } = await startProxy({ pool, retries: 2 });

  // Several requests; round-robin will hit the dead one first on some, but the
  // retry should fall through to the good backend every time.
  for (let i = 0; i < 4; i++) {
    const r = await get(port);
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).id, "good");
  }
  proxy.close(); good.srv.close();
});

test("health checks eject a stopped backend from rotation", async () => {
  const b0 = await backend("b0"), b1 = await backend("b1");
  const pool = new Pool([{ url: b0.url }, { url: b1.url }], { strategy: "round-robin" });
  const hc = new HealthChecker(pool, { fall: 1, rise: 1 }); // real HTTP probe to /health
  const { proxy, port } = await startProxy({ pool, health: hc });

  await new Promise((r) => b1.srv.close(r)); // b1 goes away
  await hc.checkOnce();                      // probe notices

  for (let i = 0; i < 6; i++) assert.equal(JSON.parse((await get(port)).body).id, "b0");
  proxy.close(); b0.srv.close();
});
