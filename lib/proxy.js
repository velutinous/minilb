// An HTTP reverse proxy and load balancer over raw Node `http`. Zero deps.
//
// For each request it picks a backend from the Pool, streams the request to it
// (adding the X-Forwarded-* headers a backend expects), and streams the response
// back. If a backend can't be reached it reports the failure to the health
// checker and retries the next one, up to `retries` times.

import http from "node:http";
import { Pool } from "./balancer.js";

export function createProxy(opts = {}) {
  const pool = opts.pool || new Pool(opts.backends || [], { strategy: opts.strategy });
  const health = opts.health || null;
  const retries = opts.retries ?? Math.min(2, pool.backends.length - 1);

  const server = http.createServer((req, res) => {
    const clientIp = req.socket.remoteAddress || "";
    forward(req, res, { pool, health, retries, clientIp, tried: new Set() });
  });

  server.on("clientError", (err, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });

  return Object.assign(server, { pool, health });
}

function forward(req, res, ctx) {
  const { pool, health, clientIp, tried } = ctx;

  // Pick a backend we haven't already failed on this request.
  let backend = null;
  for (let i = 0; i < pool.backends.length + 1; i++) {
    const cand = pool.pick({ clientIp });
    if (!cand) break;
    if (!tried.has(cand)) { backend = cand; break; }
    // All healthy ones tried already → give up below.
    if (pool.healthy().every((b) => tried.has(b))) break;
  }
  if (!backend) return fail(res, 502, "no healthy backend");

  tried.add(backend);
  pool.acquire(backend);

  const target = new URL(req.url, backend.url);
  const headers = { ...req.headers, host: target.host };
  appendForwarded(headers, clientIp, req);

  const proxyReq = http.request(
    { hostname: target.hostname, port: target.port || 80, path: target.pathname + target.search, method: req.method, headers },
    (proxyRes) => {
      health?.reportSuccess?.(backend);
      res.writeHead(proxyRes.statusCode, filterHopByHop(proxyRes.headers));
      proxyRes.pipe(res);
      proxyRes.on("end", () => pool.release(backend));
    },
  );

  proxyReq.on("error", () => {
    pool.release(backend);
    health?.reportFailure?.(backend);
    if (res.headersSent) { res.destroy(); return; }
    // Retry the next backend if we have retries and attempts left.
    if (ctx.retries-- > 0 && pool.healthy().some((b) => !tried.has(b))) {
      // Re-run the request against another backend. The body for a retried
      // request must be buffered; for simplicity we only retry idempotent ones.
      if (isIdempotent(req.method)) return forward(req, res, ctx);
    }
    fail(res, 502, "backend unavailable");
  });

  req.pipe(proxyReq);
  req.on("error", () => proxyReq.destroy());
}

function appendForwarded(headers, clientIp, req) {
  const prior = headers["x-forwarded-for"];
  headers["x-forwarded-for"] = prior ? `${prior}, ${clientIp}` : clientIp;
  headers["x-forwarded-proto"] = headers["x-forwarded-proto"] || "http";
  if (!headers["x-forwarded-host"] && req.headers.host) headers["x-forwarded-host"] = req.headers.host;
}

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailers", "transfer-encoding", "upgrade",
]);
function filterHopByHop(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) if (!HOP_BY_HOP.has(k.toLowerCase())) out[k] = v;
  return out;
}

function isIdempotent(method) {
  return ["GET", "HEAD", "PUT", "DELETE", "OPTIONS", "TRACE"].includes((method || "").toUpperCase());
}

function fail(res, code, msg) {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(code, { "content-type": "text/plain" });
  res.end(`${code} ${msg}\n`);
}
