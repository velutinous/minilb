import { test } from "node:test";
import assert from "node:assert/strict";
import { Pool } from "../lib/balancer.js";
import { HealthChecker } from "../lib/health.js";

test("a backend is ejected only after `fall` consecutive probe failures", async () => {
  const pool = new Pool([{ url: "http://a" }], { strategy: "round-robin" });
  let healthy = true;
  const hc = new HealthChecker(pool, { fall: 3, rise: 1, probe: () => Promise.resolve(healthy) });
  const b = pool.backends[0];

  healthy = false;
  await hc.checkOnce(); assert.equal(b.up, true);  // 1 fail
  await hc.checkOnce(); assert.equal(b.up, true);  // 2 fails
  await hc.checkOnce(); assert.equal(b.up, false); // 3 fails → down
});

test("a backend recovers after `rise` consecutive successes", async () => {
  const pool = new Pool([{ url: "http://a" }]);
  let healthy = false;
  const hc = new HealthChecker(pool, { fall: 1, rise: 2, probe: () => Promise.resolve(healthy) });
  const b = pool.backends[0];
  await hc.checkOnce(); assert.equal(b.up, false); // down immediately (fall:1)

  healthy = true;
  await hc.checkOnce(); assert.equal(b.up, false); // 1 success, needs 2
  await hc.checkOnce(); assert.equal(b.up, true);  // 2 successes → up
});

test("one blip doesn't flap a healthy backend (hysteresis)", async () => {
  const pool = new Pool([{ url: "http://a" }]);
  let ok = true;
  const hc = new HealthChecker(pool, { fall: 3, probe: () => Promise.resolve(ok) });
  const b = pool.backends[0];
  ok = false; await hc.checkOnce();          // 1 fail
  ok = true; await hc.checkOnce();            // resets the counter
  ok = false; await hc.checkOnce(); await hc.checkOnce(); // 2 fails
  assert.equal(b.up, true);                   // still up — never hit 3 in a row
});

test("passive failures from live traffic also eject a backend", async () => {
  const pool = new Pool([{ url: "http://a" }, { url: "http://b" }]);
  const hc = new HealthChecker(pool, { fall: 2 });
  const [a] = pool.backends;
  hc.reportFailure(a); assert.equal(a.up, true);
  hc.reportFailure(a); assert.equal(a.up, false); // ejected without any probe
  // The pool now routes only to the survivor.
  for (let i = 0; i < 4; i++) assert.equal(pool.pick().url, "http://b");
});

test("onChange fires on each up/down transition, once", async () => {
  const pool = new Pool([{ url: "http://a" }]);
  const events = [];
  let ok = true;
  const hc = new HealthChecker(pool, { fall: 1, rise: 1, probe: () => Promise.resolve(ok), onChange: (b, up) => events.push(up) });
  ok = false; await hc.checkOnce(); await hc.checkOnce(); // down, then stays down
  ok = true; await hc.checkOnce();                        // up
  assert.deepEqual(events, [false, true]); // no duplicate 'false'
});
