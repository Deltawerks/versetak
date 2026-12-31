import { test } from "node:test";
import assert from "node:assert/strict";
import { failure, makeOp, notReady, typedSquads } from "../new-op.js";
import { newOpPlan } from "../op.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((...both) => { [resolve, reject] = both; });
  return { promise, resolve, reject };
};

/** A creation whose steps the test finishes by hand; `log` says which were taken. */
function creation(t, signal) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ready = deferred();
  const written = deferred();
  const log = [];
  const step = (name, promise) => () => { log.push(name); return promise; };
  const result = makeOp({
    ready: step("ready", ready.promise), write: step("write", written.promise), end: step("end", Promise.resolve()), limitMs: 1000, signal,
  }).then(() => "made", (error) => error.reason);
  return { ready, written, log, result };
}

test("makeOp: made, and nothing ended", async (t) => {
  const { ready, written, log, result } = creation(t);
  ready.resolve();
  written.resolve();
  assert.equal(await result, "made");
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(log, ["ready", "write"]);
});

test("makeOp: no connection in time is unreachable, and nothing is written later", async (t) => {
  const { ready, log, result } = creation(t);
  t.mock.timers.tick(1000);
  assert.equal(await result, "unreachable");
  ready.resolve();
  await settle();
  assert.deepEqual(log, ["ready"]);
});

test("makeOp: an answer after the page gave up ends the op", async (t) => {
  const { ready, written, log, result } = creation(t);
  ready.resolve();
  await settle();
  t.mock.timers.tick(1000);
  assert.equal(await result, "unreachable");
  written.resolve();
  await settle();
  assert.deepEqual(log, ["ready", "write", "end"]);
});

test("makeOp: leaving the page while creating ends the op", async (t) => {
  const leaving = new AbortController();
  const { ready, written, log, result } = creation(t, leaving.signal);
  ready.resolve();
  await settle();
  leaving.abort();
  assert.equal(await result, "abandoned");
  written.resolve();
  await settle();
  assert.deepEqual(log, ["ready", "write", "end"]);
});

test("makeOp: failures have a reason", async (t) => {
  const offline = creation(t);
  offline.ready.reject(new Error("no network"));
  assert.equal(await offline.result, "unreachable");
  t.mock.timers.reset();
  const refused = creation(t);
  refused.ready.resolve();
  refused.written.reject(new Error("PERMISSION_DENIED"));
  assert.equal(await refused.result, "refused");
  assert.deepEqual(refused.log, ["ready", "write"]);
});

test("a site without a configuration is told apart from a hub that cannot be reached", async (t) => {
  const { ready, log, result } = creation(t);
  ready.reject(failure("unconfigured"));
  assert.equal(await result, "unconfigured");
  assert.deepEqual(log, ["ready"]);
  assert.equal(notReady(failure("unconfigured")), "unconfigured");
  assert.equal(notReady(new Error("no network")), "unreachable");
  assert.equal(notReady(undefined), "unreachable");
});

test("typed names stay with their platoon and position when the counts change", () => {
  const typed = [];
  typed[1] = [{ name: "reapers" }];
  const names = (platoons, squadsPerPlatoon) => {
    const { units } = newOpPlan("company", { platoons, squadsPerPlatoon, squads: typedSquads(typed, platoons, squadsPerPlatoon) });
    return Object.values(units).filter(({ parent }) => parent === "p2").map(({ name }) => name);
  };
  assert.deepEqual(names(2, 3), ["REAPERS", "ECHO", "FOXTROT"]);
  assert.deepEqual(names(2, 2), ["REAPERS", "DELTA"]);
  assert.deepEqual(names(4, 4), ["REAPERS", "FOXTROT", "GOLF", "HOTEL"]);
});
