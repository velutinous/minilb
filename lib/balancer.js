// Load-balancing strategies over a pool of backends. Pure and dependency-free,
// so the same logic runs in the proxy and in the browser demo.
//
// A backend is { url, weight=1, up=true, active=0 } — `active` is the number of
// in-flight requests (for least-connections), `up` is set by the health checker.

let _id = 0;

export class Backend {
  constructor(url, { weight = 1 } = {}) {
    this.id = ++_id;
    this.url = url;
    this.weight = Math.max(1, weight | 0);
    this.up = true;
    this.active = 0;          // in-flight requests
    this.served = 0;          // total requests sent here (handy for tests/metrics)
    this._current = 0;        // running weight for smooth weighted round-robin
  }
}

const STRATEGIES = new Set(["round-robin", "weighted", "least-conn", "random", "weighted-random", "ip-hash"]);

export class Pool {
  constructor(backends = [], { strategy = "round-robin" } = {}) {
    if (!STRATEGIES.has(strategy)) throw new Error(`unknown strategy '${strategy}'`);
    this.backends = backends.map((b) => (b instanceof Backend ? b : new Backend(b.url, b)));
    this.strategy = strategy;
    this._rr = 0; // round-robin cursor
  }

  add(url, opts) { const b = new Backend(url, opts); this.backends.push(b); return b; }
  healthy() { return this.backends.filter((b) => b.up); }

  /**
   * Pick a backend for one request. `ctx.clientIp` is used by ip-hash.
   * Returns a Backend or null when none are healthy.
   */
  pick(ctx = {}) {
    const up = this.healthy();
    if (up.length === 0) return null;
    if (up.length === 1) return up[0];
    switch (this.strategy) {
      case "round-robin": return this._roundRobin(up);
      case "weighted": return this._smoothWeighted(up);
      case "least-conn": return this._leastConn(up);
      case "random": return up[(Math.random() * up.length) | 0];
      case "weighted-random": return this._weightedRandom(up);
      case "ip-hash": return this._ipHash(up, ctx.clientIp || "");
      default: return up[0];
    }
  }

  _roundRobin(up) {
    const b = up[this._rr % up.length];
    this._rr = (this._rr + 1) % Math.max(1, up.length);
    return b;
  }

  // Nginx-style smooth weighted round-robin: spreads a backend's turns out
  // across the cycle instead of sending `weight` requests back-to-back.
  _smoothWeighted(up) {
    let total = 0, best = null;
    for (const b of up) {
      b._current += b.weight;
      total += b.weight;
      if (best === null || b._current > best._current) best = b;
    }
    best._current -= total;
    return best;
  }

  _leastConn(up) {
    // Fewest active requests, broken by weight (more weight = more capacity).
    let best = null, bestScore = Infinity;
    for (const b of up) {
      const score = b.active / b.weight;
      if (score < bestScore) { bestScore = score; best = b; }
    }
    return best;
  }

  _weightedRandom(up) {
    const total = up.reduce((s, b) => s + b.weight, 0);
    let r = Math.random() * total;
    for (const b of up) { r -= b.weight; if (r < 0) return b; }
    return up[up.length - 1];
  }

  _ipHash(up, ip) {
    // FNV-1a over the client IP → a stable index, so one client keeps one backend.
    let h = 0x811c9dc5;
    for (let i = 0; i < ip.length; i++) { h ^= ip.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return up[(h >>> 0) % up.length];
  }

  // Connection accounting, used by least-conn and for metrics.
  acquire(b) { b.active++; b.served++; return b; }
  release(b) { if (b.active > 0) b.active--; }

  stats() {
    return this.backends.map((b) => ({ url: b.url, up: b.up, weight: b.weight, active: b.active, served: b.served }));
  }
}
