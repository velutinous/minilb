import { test } from "node:test";
import assert from "node:assert/strict";
import { Pool, Backend } from "../lib/balancer.js";

const urls = (n) => Array.from({ length: n }, (_, i) => ({ url: `http://b${i}` }));

test("round-robin cycles through every backend evenly", () => {
  const pool = new Pool(urls(3), { strategy: "round-robin" });
  const counts = {};
  for (let i = 0; i < 300; i++) { const b = pool.pick(); counts[b.url] = (counts[b.url] || 0) + 1; }
  assert.deepEqual(counts, { "http://b0": 100, "http://b1": 100, "http://b2": 100 });
});

test("weighted round-robin is proportional and interleaved, not bursty", () => {
  const pool = new Pool([{ url: "a", weight: 3 }, { url: "b", weight: 1 }], { strategy: "weighted" });
  const seq = Array.from({ length: 8 }, () => pool.pick().url).join("");
  // Smooth weighted RR for 3:1 yields a..a..a with b spread in, e.g. "aabaaaba".
  assert.equal(seq.split("a").length - 1, 6); // 6 of 8 go to the weight-3 backend
  assert.equal(seq.split("b").length - 1, 2);
  assert.notEqual(seq, "aaaaaabb"); // interleaved, not all a's then all b's
});

test("least-conn prefers the backend with the fewest in-flight requests", () => {
  const pool = new Pool(urls(3), { strategy: "least-conn" });
  const [a, b, c] = pool.backends;
  a.active = 5; b.active = 2; c.active = 9;
  assert.equal(pool.pick().url, "http://b1"); // b has fewest
  b.active = 20;
  assert.equal(pool.pick().url, "http://b0"); // now a
});

test("least-conn weights capacity: a heavier backend takes more load", () => {
  const pool = new Pool([{ url: "big", weight: 4 }, { url: "small", weight: 1 }], { strategy: "least-conn" });
  const big = pool.backends[0];
  big.active = 3; // 3/4 = 0.75 vs small 0/1 = 0 → small picked
  assert.equal(pool.pick().url, "small");
  big.active = 0; pool.backends[1].active = 1; // big 0 vs small 1 → big
  assert.equal(pool.pick().url, "big");
});

test("ip-hash sends one client to a stable backend", () => {
  const pool = new Pool(urls(4), { strategy: "ip-hash" });
  const first = pool.pick({ clientIp: "203.0.113.7" }).url;
  for (let i = 0; i < 20; i++) assert.equal(pool.pick({ clientIp: "203.0.113.7" }).url, first);
  // Different IPs should spread across more than one backend.
  const seen = new Set();
  for (const ip of ["10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4", "10.0.0.5"]) seen.add(pool.pick({ clientIp: ip }).url);
  assert.ok(seen.size > 1);
});

test("down backends are skipped, and pick returns null when all are down", () => {
  const pool = new Pool(urls(3), { strategy: "round-robin" });
  pool.backends[0].up = false; pool.backends[2].up = false;
  for (let i = 0; i < 5; i++) assert.equal(pool.pick().url, "http://b1");
  pool.backends[1].up = false;
  assert.equal(pool.pick(), null);
});

test("acquire/release track active connections and totals", () => {
  const pool = new Pool(urls(1));
  const b = pool.backends[0];
  pool.acquire(b); pool.acquire(b);
  assert.equal(b.active, 2);
  assert.equal(b.served, 2);
  pool.release(b);
  assert.equal(b.active, 1);
  pool.release(b); pool.release(b); // never goes negative
  assert.equal(b.active, 0);
});

test("an unknown strategy is rejected", () => {
  assert.throws(() => new Pool(urls(2), { strategy: "magic" }), /unknown strategy/);
});
