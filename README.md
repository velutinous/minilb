# minilb

**A reverse proxy and load balancer, built from scratch.** No nginx, no HAProxy, no
libraries — minilb spreads HTTP traffic across a pool of backends using real balancing
strategies, streams requests and responses through Node's raw `http`, and keeps unhealthy
backends out of rotation with active **and** passive health checks.

🔎 **Live demo — [watch it route traffic, then kill a backend and see it reroute](https://velutinous.github.io/minilb/demo/)**

```bash
$ minilb --port 8080 --strategy least-conn \
    http://localhost:3001 http://localhost:3002 http://localhost:3003
minilb listening on http://localhost:8080  (least-conn)
  → http://localhost:3001
  → http://localhost:3002
  → http://localhost:3003
  health probe: GET /health every 5000ms
```

## Strategies

| Strategy | How it picks a backend |
|---|---|
| `round-robin` | each backend in turn, evenly |
| `weighted` | nginx-style **smooth** weighted round-robin — proportional *and* interleaved, not bursty |
| `least-conn` | fewest in-flight requests, scaled by each backend's weight (capacity) |
| `random` / `weighted-random` | random, optionally biased by weight |
| `ip-hash` | a stable backend per client IP (sticky sessions), via FNV-1a |

## Health checks

A backend leaves the pool after **`fall`** consecutive failures and rejoins after **`rise`**
consecutive successes — hysteresis, so a single blip doesn't flap it. Two signals feed this:

- **Active:** a timer probes each backend (`GET /health` by default) and marks it up or down.
- **Passive:** when a live proxied request to a backend fails, that counts against it too, and
  the proxy retries the next backend for idempotent requests.

## Install

```bash
npm install -g minilb     # the proxy CLI
npm install minilb        # the library
```

Node ≥ 20. Zero dependencies.

## Library

```js
import { createProxy, Pool, HealthChecker } from "minilb";

const pool = new Pool(
  [{ url: "http://a:3000", weight: 3 }, { url: "http://b:3000" }],
  { strategy: "weighted" },
);

const health = new HealthChecker(pool, { path: "/health", interval: 5000, fall: 3, rise: 1 });
health.start();

createProxy({ pool, health }).listen(8080);
```

The `Pool` is usable on its own — `pool.pick({ clientIp })` returns a backend, and
`acquire`/`release` track in-flight connections. That's exactly what the browser demo drives.

The proxy adds `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host`, strips hop-by-hop
headers, and streams bodies both ways (no buffering of large payloads).

## What it is not

Not a production edge proxy: HTTP/1.1 only (no HTTP/2 or WebSocket upgrade proxying), no TLS
termination (put it behind one that does `wss`/`https`, or pair it with a TLS front), no config
hot-reload, no rate limiting or WAF. It is a clear, correct, dependency-free load balancer core —
the strategies and health logic you'd otherwise take on faith — with a CLI and a live visualizer.

## Tests

```bash
npm test     # node --test — 17 tests
```

The suite checks each strategy's distribution (even round-robin, proportional-and-interleaved
weighted, capacity-aware least-conn, sticky ip-hash), the health state machine (fall/rise
hysteresis, passive ejection, single-fire transitions), and stands up **real** backends behind
the proxy over TCP — round-robin spread, `X-Forwarded-For` injection, retry past a dead backend,
and health-check ejection of a stopped one.

## License

MIT © Luca
