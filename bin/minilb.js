#!/usr/bin/env node
// minilb — a reverse proxy and load balancer built from scratch.
//
//   minilb --port 8080 --strategy round-robin \
//          http://localhost:3001 http://localhost:3002 http://localhost:3003
//
//   minilb --config pool.json           # { "strategy": "...", "backends": [{ "url", "weight" }] }
//
// Strategies: round-robin (default), weighted, least-conn, random, weighted-random, ip-hash.

import fs from "node:fs";
import { createProxy } from "../lib/proxy.js";
import { Pool } from "../lib/balancer.js";
import { HealthChecker } from "../lib/health.js";

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help") || args.length === 0) {
  console.log(`minilb — a reverse proxy / load balancer built from scratch

  minilb [--port N] [--strategy S] [--health /path] [--interval MS] <backend-url>...
  minilb [--port N] --config pool.json

Strategies: round-robin (default) · weighted · least-conn · random · weighted-random · ip-hash
Config JSON: { "strategy": "weighted", "backends": [ { "url": "http://a", "weight": 3 }, ... ] }`);
  process.exit(args.length === 0 ? 1 : 0);
}

function opt(name, def) { const i = args.indexOf(name); return i !== -1 ? args[i + 1] : def; }
const port = Number(opt("--port", opt("-p", "8080")));
const healthPath = opt("--health", "/health");
const interval = Number(opt("--interval", "5000"));
const configPath = opt("--config", null);

let pool;
if (configPath) {
  const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
  pool = new Pool(cfg.backends || [], { strategy: cfg.strategy || "round-robin" });
} else {
  const strategy = opt("--strategy", opt("-s", "round-robin"));
  const flags = new Set(["--port", "-p", "--strategy", "-s", "--health", "--interval", "--config"]);
  const urls = [];
  for (let i = 0; i < args.length; i++) { if (flags.has(args[i])) { i++; continue; } if (args[i].startsWith("http")) urls.push({ url: args[i] }); }
  if (!urls.length) { console.error("minilb: no backend URLs given"); process.exit(1); }
  pool = new Pool(urls, { strategy });
}

const health = new HealthChecker(pool, { path: healthPath, interval, onChange: (b, up) => console.log(`  ${up ? "UP  " : "DOWN"} ${b.url}`) });
health.start();

const proxy = createProxy({ pool, health });
proxy.listen(port, () => {
  console.log(`minilb listening on http://localhost:${port}  (${pool.strategy})`);
  for (const b of pool.backends) console.log(`  → ${b.url}${b.weight > 1 ? `  (weight ${b.weight})` : ""}`);
  console.log(`  health probe: GET ${healthPath} every ${interval}ms`);
});
