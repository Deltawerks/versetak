// Small timing helpers: joining many calls into few, telling an old answer from a new one, and waking after a reconnect.

/** How long somebody waits for the hub's answer before the page says that it cannot be reached. */
export const ANSWER_LIMIT_MS = 12_000;

/** A function that runs `fn` once after everything that is happening now, however often it is called meanwhile. */
export function soon(fn) {
  let waiting = false;
  return () => {
    if (waiting) return;
    waiting = true;
    queueMicrotask(() => {
      waiting = false;
      fn();
    });
  };
}

/**
 * A function that runs `fn` at most once every `ms`; the last call is never lost. A call runs at once when the last run is
 * long enough ago, and only one inside the interval waits for a timer. Browsers slow the timers of a hidden page to as
 * little as one a minute, so while `hidden()` says so there is no pacing at all.
 * "At once" is after everything that is happening now, so calls made together, or by `fn` itself, are one.
 */
export function paced(fn, ms, { now = () => performance.now(), hidden = () => document.hidden } = {}) {
  let last = -Infinity;
  let timer = null;
  const run = soon(() => {
    clearTimeout(timer);
    timer = null;
    last = now();
    fn();
  });
  return () => {
    const wait = last + ms - now();
    if (wait <= 0 || hidden()) run();
    else timer ??= setTimeout(run, wait);
  };
}

/** The PC's clock and the browser's steady one may drift apart by less than this before it counts as a jump. */
const JUMP_MS = 1000;
/** A jump forwards by more than this may be a device that slept, on one whose steady clock stands still meanwhile. */
const SLEEP_MS = 60_000;

/**
 * The hub's time on a page whose PC may have its clock set while the page is open. `told(offset, isFresh)`: the hub's clock minus this
 * PC's, as the library says; `isFresh`: it was measured just now, also when it is the same as before. `now()`: a jump of the PC's clock
 * against the browser's steady one since then is taken out again. But a long one forwards is taken for time that has passed, as after a
 * sleep, and `isSure()` is false until the hub's clock has been measured anew: the page has to see to that.
 */
export function steadyTime({ wall = () => Date.now(), steady = () => performance.now() } = {}) {
  let offset = 0;
  let shift = 0;
  let isSure = true;
  let gap = wall() - steady();
  return {
    told(next, isFresh = false) {
      if (next === offset && !isFresh) return;
      offset = next;
      shift = 0;
      isSure = true;
      gap = wall() - steady();
    },
    isSure: () => isSure,
    now() {
      const at = wall();
      const jump = at - steady() - gap;
      if (Math.abs(jump) >= JUMP_MS) {
        if (jump > SLEEP_MS) isSure = false;
        else shift -= jump;
        gap += jump;
      }
      return at + offset + shift;
    },
  };
}

/** How long to wait before the next try, after so many that failed: twice as long each time, up to a minute. */
export const retryAfter = (failures, firstMs) => Math.min(60_000, firstMs * 2 ** (failures - 1));

/** Each call takes a turn and returns a check: is this still the latest turn? */
export function turns() {
  let latest = 0;
  return () => {
    const mine = (latest += 1);
    return () => mine === latest;
  };
}

/** After a reconnect: how long to wait from the first data, and when none comes. */
export const WAKE = { settleMs: 500, quietMs: 3000 };

/**
 * When a page that stood still during a dropped connection wakes. The parts of an op arrive one by one, so it waits
 * `settleMs` from the first data, and later data does not prolong that; `quietMs` covers an op where nothing has changed.
 * Call `back` on the reconnect, `data` on every change, `stop` when the connection drops again or the page is left.
 */
export function createWake(wake, { settleMs, quietMs }) {
  let quiet = null;
  let settle = null;
  function stop() {
    clearTimeout(quiet);
    clearTimeout(settle);
    quiet = null;
    settle = null;
  }
  const go = () => {
    stop();
    wake();
  };
  return {
    back() {
      stop();
      quiet = setTimeout(go, quietMs);
    },
    data() {
      if (quiet !== null) settle ??= setTimeout(go, settleMs);
    },
    stop,
  };
}
