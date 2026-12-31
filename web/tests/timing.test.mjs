import { test } from "node:test";
import assert from "node:assert/strict";
import { createWake, paced, retryAfter, steadyTime, turns } from "../timing.js";

test("a clock that is set on this PC does not move the hub's time, however far and whichever way", () => {
  const pc = { wall: 1_800_000_000_000, steady: 5000 };
  const time = steadyTime({ wall: () => pc.wall, steady: () => pc.steady });
  const pass = (ms, jump = 0) => { pc.wall += ms + jump; pc.steady += ms; };
  time.told(-7000);
  const start = time.now();
  assert.equal(start, 1_799_999_993_000);
  let passed = 0;
  for (const jump of [30_000, -30_000, 59_000, -660_000, -86_400_000, -86_400_000]) {
    pass(1000, jump);
    passed += 1000;
    assert.equal(time.now() - start, passed, String(jump));
    // The library says something else, with the offset from before the jump.
    time.told(-7000);
    assert.equal(time.now() - start, passed, String(jump));
  }
  assert.equal(time.isSure(), true);
  // It has measured it anew: that is right, whatever this page made up for.
  time.told(3000);
  assert.equal(time.now(), pc.wall + 3000);
  pass(0, 50_000);
  time.told(3000, true);
  assert.equal(time.now(), pc.wall + 3000, "also when it is the same number");
});

test("a device that slept is as far behind as it slept, whether its steady clock went on or stood still, and one that was set forwards is right once the hub's clock is measured", () => {
  const pc = { wall: 1_800_000_000_000, steady: 5000 };
  const time = steadyTime({ wall: () => pc.wall, steady: () => pc.steady });
  time.told(-7000, true);
  const start = time.now();
  const MIN = 60_000;
  // The steady clock went on: nothing special.
  pc.wall += 20 * MIN;
  pc.steady += 20 * MIN;
  assert.deepEqual([time.now() - start, time.isSure()], [20 * MIN, true]);
  // It stood still.
  pc.wall += 20 * MIN;
  assert.deepEqual([time.now() - start, time.isSure()], [40 * MIN, false], "time that has passed");
  time.told(-7000);
  assert.equal(time.isSure(), false, "the old number once more is no answer");
  time.told(-7000, true);
  assert.deepEqual([time.now() - start, time.isSure()], [40 * MIN, true]);
  // The clock was set: the library measures another offset.
  pc.wall += 20 * MIN;
  assert.deepEqual([time.now() - start, time.isSure()], [60 * MIN, false]);
  time.told(-7000 - 20 * MIN);
  assert.deepEqual([time.now() - start, time.isSure()], [40 * MIN, true]);
});

test("the wait before the next try doubles up to a minute", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 60].map((failures) => retryAfter(failures, 5000)), [5000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the board wakes half a second after the first data, however much follows", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let clock = 0;
  const woke = [];
  const wake = createWake(() => woke.push(clock), { settleMs: 500, quietMs: 3000 });
  const pass = (ms, everyMs) => {
    for (const until = clock + ms; clock < until;) {
      clock += everyMs;
      t.mock.timers.tick(everyMs);
      wake.data();
    }
  };
  wake.back();
  pass(10_000, 20);
  assert.deepEqual(woke, [520], "once: the first data came at 20 ms");
  wake.back();
  pass(1000, 20);
  assert.equal(woke.length, 2, "and again after the next reconnect");
});

test("without data the board wakes after the quiet time; a new drop calls it off", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let woke = 0;
  const wake = createWake(() => { woke += 1; }, { settleMs: 500, quietMs: 3000 });
  wake.back();
  t.mock.timers.tick(2999);
  assert.equal(woke, 0);
  t.mock.timers.tick(1);
  assert.equal(woke, 1);
  wake.back();
  wake.data();
  wake.stop();
  t.mock.timers.tick(10_000);
  assert.equal(woke, 1);
});

/** A paced function under a clock and a "hidden" flag the test holds. `timers: false`: no timer ever fires. */
function pacing(t, { hidden = false, timers = true } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const state = { clock: 0, hidden, value: 0, seen: [] };
  const call = paced(() => state.seen.push(state.value), 250, { now: () => state.clock, hidden: () => state.hidden });
  return Object.assign(state, {
    async call(value) {
      state.value = value;
      call();
      await settle();
    },
    async pass(ms) {
      state.clock += ms;
      if (timers) t.mock.timers.tick(ms);
      await settle();
    },
  });
}

test("paced: a call long enough after the last run needs no timer", async (t) => {
  const page = pacing(t, { timers: false });
  await page.call(1);
  assert.deepEqual(page.seen, [1], "the first is not held back");
  await page.pass(249);
  await page.call(2);
  assert.deepEqual(page.seen, [1]);
  await page.pass(1);
  await page.call(3);
  assert.deepEqual(page.seen, [1, 3]);
});

test("paced: inside the interval one timer runs the last call, and then it is silent", async (t) => {
  const page = pacing(t);
  for (let ms = 0; ms < 1000; ms += 10) {
    await page.call(ms);
    await page.pass(10);
  }
  await page.pass(250);
  assert.ok(page.seen.length <= 5, `${page.seen.length} calls in 1.25 s`);
  assert.equal(page.seen.at(-1), 990);
  const count = page.seen.length;
  await page.pass(5000);
  assert.equal(page.seen.length, count, "silent when nothing changes");
});

test("paced: a hidden page handles every change at once, also one that was waiting", async (t) => {
  const page = pacing(t, { timers: false });
  await page.call(1);
  await page.pass(10);
  await page.call(2);
  assert.deepEqual(page.seen, [1]);
  page.hidden = true;
  for (const value of [3, 4, 5]) {
    await page.pass(10);
    await page.call(value);
  }
  assert.deepEqual(page.seen, [1, 3, 4, 5]);
});

test("turns: an answer to an earlier question is told apart", () => {
  const take = turns();
  const first = take();
  assert.equal(first(), true);
  const second = take();
  assert.deepEqual([first(), second()], [false, true]);
});
