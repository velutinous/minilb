// Health checking for a Pool. Two signals decide whether a backend stays in
// rotation, the way real load balancers do it:
//
//   active  — probe each backend on a timer (an HTTP GET to a health path)
//   passive — when a live request to a backend fails, count that against it
//
// A backend goes DOWN after `fall` consecutive failures and comes back UP after
// `rise` consecutive successes (hysteresis, so one blip doesn't flap the pool).
// The probe, the timer and the clock are all injectable, so tests are instant
// and deterministic.
//
// The default HTTP probe loads `node:http` lazily (only when it actually runs),
// so this module imports cleanly in the browser, where a custom probe is passed.

export class HealthChecker {
  constructor(pool, opts = {}) {
    this.pool = pool;
    this.interval = opts.interval ?? 5000;
    this.timeout = opts.timeout ?? 2000;
    this.path = opts.path ?? "/health";
    this.rise = opts.rise ?? 1;     // successes needed to recover
    this.fall = opts.fall ?? 3;     // failures needed to eject
    this.probe = opts.probe ?? defaultProbe(this.path, this.timeout);
    this._ok = new Map();           // backend -> consecutive successes
    this._bad = new Map();          // backend -> consecutive failures
    this._timer = null;
    this.onChange = opts.onChange ?? (() => {});
  }

  start() { if (!this._timer) { this._timer = setInterval(() => this.checkOnce(), this.interval); this._timer.unref?.(); } return this; }
  stop() { if (this._timer) { clearInterval(this._timer); this._timer = null; } }

  /** Probe every backend once, in parallel, and apply the results. */
  async checkOnce() {
    await Promise.all(this.pool.backends.map(async (b) => {
      let ok = false;
      try { ok = await this.probe(b); } catch { ok = false; }
      ok ? this.reportSuccess(b) : this.reportFailure(b);
    }));
  }

  /** Passive signal: a real request to this backend failed. */
  reportFailure(b) {
    this._ok.set(b, 0);
    const n = (this._bad.get(b) ?? 0) + 1;
    this._bad.set(b, n);
    if (b.up && n >= this.fall) this._set(b, false);
  }

  /** A probe or a request to this backend succeeded. */
  reportSuccess(b) {
    this._bad.set(b, 0);
    const n = (this._ok.get(b) ?? 0) + 1;
    this._ok.set(b, n);
    if (!b.up && n >= this.rise) this._set(b, true);
  }

  _set(b, up) {
    if (b.up === up) return;
    b.up = up;
    if (up) b._current = 0; // reset smooth-weighted state on re-entry
    this.onChange(b, up);
  }
}

function defaultProbe(path, timeout) {
  return async (backend) => {
    const { default: http } = await import("node:http"); // lazy — never loaded in the browser
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      let url;
      try { url = new URL(path, backend.url); } catch { return finish(false); }
      const req = http.get(url, (res) => {
        res.resume(); // drain
        finish(res.statusCode >= 200 && res.statusCode < 400);
      });
      req.setTimeout(timeout, () => { req.destroy(); finish(false); });
      req.on("error", () => finish(false));
    });
  };
}
