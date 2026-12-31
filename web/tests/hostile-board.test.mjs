// The board itself with the online store when something is wrong on purpose or by accident: a clock that is set while it is open, a part that
// the hub refuses, a record that flips, and a crowd in one squad.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newOpPlan, parseOpHash } from "../op.js";
import { fakePage } from "./fake-dom.mjs";
import { fakeHub, fakeSignIn } from "./fake-hub.mjs";

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60_000;
const CODE = "K7QM2XPA9RTD";
const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const record = (handle, more = {}) => ({ handle, lvl: "up", in_game: true, seen: NOW, ver: "0.2.15", ...more });

let loads = 0;
async function openBoard(t, roster, { shape = "squad", address = "" } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  let board = null;
  t.after(async () => { board?.close(); await settle(); t.mock.timers.tick(120_000); });
  const page = fakePage(t);
  // The browser's steady clock goes on by itself while the PC's is set.
  let steady = 1000;
  t.mock.method(performance, "now", () => steady);
  document.hidden = true;
  globalThis.location = { hash: `#r=${CODE}${address}`, reload() {} };
  globalThis.history = { replaceState() {} };
  t.after(() => { delete globalThis.location; delete globalThis.history; });
  fakeSignIn(t, { uid: "me" });
  const { meta, units } = newOpPlan(shape);
  const hub = fakeHub(t, { ops: { [CODE]: { meta: { ...meta, by: "yak", created: 1 }, units, roster } } });
  const { createBoard } = await import("../board.js");
  const { firebaseStore } = await import(`../store.js?page=hostile-board-${(loads += 1)}`);
  const nothing = () => {};
  const tones = { down: 0, low: 0 };
  board = createBoard({
    settings: { layout: "board", alert: false, tones: true, threshold: 40 }, sound: { playDown() { tones.down += 1; }, playLow() { tones.low += 1; }, playVoice: nothing },
    openSettings: nothing, site: "https://example.test", leave: nothing, setLayout: nothing, keep: nothing, forget: nothing,
  });
  board.open(firebaseStore(), parseOpHash(location.hash));
  await settle();
  let at = NOW;
  // The library's word on the hub's clock with each connection.
  hub.measure = () => at - Date.now();
  return {
    page, hub, tones,
    /** The device sleeps for this long, and its steady clock stands still. */
    async sleep(ms) {
      at += ms;
      t.mock.timers.setTime(Date.now() + ms);
      board.render();
      await settle();
    },
    /** The PC's clock is set by this much, and nothing else happens. */
    async set(ms) {
      t.mock.timers.setTime(Date.now() + ms);
      board.render();
      await settle();
    },
    async pass(ms, changes = {}) {
      steady += ms;
      at += ms;
      t.mock.timers.tick(ms);
      hub.put({ ...Object.fromEntries(Object.keys(roster).map((uid) => [`ops/${CODE}/roster/${uid}/seen`, at])), ...changes });
      await settle();
      board.render();
      await settle();
    },
    rows: () => page("squads").all("squad")[0].children.map((row) => row.dataset.level),
  };
}

const LOST = "Reconnecting: this is the last known state";
for (const [name, ms] of [["30 seconds", 30_000], ["11 minutes", 11 * 60_000], ["a day", 24 * HOUR]]) for (const sign of [1, -1]) {
  test(`a PC clock that is set ${name} ${sign > 0 ? "forwards" : "back"} changes nobody on the board`, async (t) => {
    const { set, pass, rows, hub, page } = await openBoard(t, { a: record("KESTREL"), b: record("MOROZ") });
    assert.deepEqual(rows(), ["up", "up"]);
    await set(sign * ms);
    // Forwards by more than a minute it could have been a sleep: the board asks the hub what time it is.
    const asks = sign * ms > 60_000;
    assert.deepEqual([hub.connects, page("stale").textContent], asks ? [1, LOST] : [0, ""]);
    if (!asks) assert.deepEqual(rows(), ["up", "up"]);
    await pass(5000);
    assert.deepEqual([rows(), page("stale").textContent, hub.connects], [["up", "up"], "", asks ? 1 : 0]);
    // Whoever is silent still goes away, and by the real time.
    hub.put({ [`ops/${CODE}/roster/a/seen`]: NOW - 140_000 });
    await settle();
    assert.deepEqual(rows(), ["up", "up"]);
    hub.put({ [`ops/${CODE}/roster/a/seen`]: NOW - 160_000 });
    await settle();
    assert.deepEqual(rows(), ["up", "offline"]);
    assert.deepEqual(hub.writes.filter(([, fields]) => Object.values(fields).every((value) => value === null)), [], "nobody's status is taken for an old one");
  });
}

test("a device that slept for five minutes shows nobody as current until the hub's time is known, and then whoever is heard", async (t) => {
  const { sleep, pass, rows, hub, page } = await openBoard(t, { a: record("KESTREL"), b: record("MOROZ") });
  await sleep(300_000);
  assert.deepEqual([rows(), page("stale").textContent, hub.connects], [["offline", "offline"], LOST, 1]);
  await pass(5000);
  assert.deepEqual([rows(), page("stale").textContent], [["up", "up"], ""]);
});

test("a part that the hub refuses while the board shows: the line says so and stays, and nothing is written any more", async (t) => {
  const { page, hub, pass, rows } = await openBoard(t, { a: record("KESTREL") });
  assert.equal(page("stale").textContent, "");
  hub.refuse(`ops/${CODE}/roster`);
  await settle();
  const LINE = "The hub stopped answering this board: this is the last known state. Reload the page to go on.";
  assert.equal(page("stale").textContent, LINE);
  for (const connected of [false, true]) {
    hub.put({ ".info/connected": connected });
    await pass(10_000);
    assert.equal(page("stale").textContent, LINE);
  }
  await pass(300_000);
  assert.deepEqual(rows(), ["up"], "as it was then");
});

test("a record that flips plays the down tone once in ten seconds, and somebody else's at once", async (t) => {
  const { pass, tones } = await openBoard(t, { eve: record("EVE"), a: record("KESTREL") });
  const flip = (lvl) => ({ [`ops/${CODE}/roster/eve/lvl`]: lvl });
  for (let i = 0; i < 18; i += 1) await pass(500, flip(i % 2 ? "up" : "down"));
  assert.equal(tones.down, 1);
  await pass(100, { [`ops/${CODE}/roster/a/lvl`]: "down" });
  assert.equal(tones.down, 2);
  await pass(1000, flip("up"));
  await pass(500, flip("down"));
  assert.equal(tones.down, 3);
});

test("2,000 people in one squad: 200 rows, whoever is down among them, and a line for the rest", async (t) => {
  const crowd = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`u${i}`, record(`CROWD ${String(i).padStart(4, "0")}`, i === 1999 ? { lvl: "down" } : {})]));
  const { page, rows } = await openBoard(t, crowd);
  const [body] = page("squads").all("squad-body");
  assert.deepEqual([rows().length, rows()[0], body.all("hint").map(({ textContent }) => textContent)], [200, "down", ["", "1800 more are not shown here."]]);
});

test("a squad of 200 has them all and no line", async (t) => {
  const { page, rows } = await openBoard(t, Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`u${i}`, record(`U${i}`)])));
  assert.deepEqual([rows().length, page("squads").all("hint").map(({ textContent }) => textContent)], [200, ["", ""]]);
});

test("the first contact is tried again after 5, 10, 20, 40 and then every 60 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.mock.method(console, "warn", () => {});
  const signIn = fakeSignIn(t);
  signIn.fail.signInAnonymously = new Error("no network");
  fakeHub(t, {});
  const { firebaseStore } = await import(`../store.js?page=hostile-board-${(loads += 1)}`);
  const watching = firebaseStore().watch(CODE, () => {}, () => {});
  await settle();
  const tries = () => signIn.calls.filter(([name]) => name === "signInAnonymously").length;
  const seen = [tries()];
  for (const secs of [4, 1, 9, 1, 19, 1, 39, 1, 59, 1, 59, 1]) {
    t.mock.timers.tick(secs * 1000);
    await settle();
    seen.push(tries());
  }
  assert.deepEqual(seen, [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7]);
  watching.stop();
});

test("the store tells the hub's time once, as soon as there is contact", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW + 24 * HOUR });
  fakeSignIn(t, { uid: "me" });
  const hub = fakeHub(t, { ".info": { connected: false, serverTimeOffset: 0 } });
  const { firebaseStore } = await import(`../store.js?page=hostile-board-${(loads += 1)}`);
  const told = [];
  const store = firebaseStore({ onTime: (now) => told.push(now) });
  await settle();
  assert.deepEqual([told, hub.ever.size], [[], 0], "it makes no contact for that");
  store.ready();
  await settle();
  assert.deepEqual(told, []);
  hub.put({ ".info/serverTimeOffset": -24 * HOUR, ".info/connected": true });
  await settle();
  hub.put({ ".info/serverTimeOffset": 5 });
  await settle();
  assert.deepEqual(told, [NOW]);
});
