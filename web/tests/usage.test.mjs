// The usage log: what a session's record holds and when it is written, and which pages keep none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newOpPlan } from "../op.js";
import { TURN_MS, usageLog } from "../usage.js";
import { settle } from "./board-page.mjs";
import { fakePage, hiddenPage } from "./fake-dom.mjs";
import { fakeHub } from "./fake-hub.mjs";

const CODE = "K7QM2XPA9RTD";
const OTHER = "K7QM2XPA9RTE";
/** The code of the scripted op, see demo-store.js. */
const DEMO_CODE = "DEM0DEM0DEM0";
const TIME = { ".sv": "timestamp" };
const OP = { meta: { shape: "squad" } };
const nobody = () => null;
const refusal = (code) => Object.assign(new Error(code), { code });

/** A usage log on a page and a hub of its own. `hide()` and `leave()`: the page is hidden, or left; `page.answer`: what a write does. */
function logOn(t) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const events = new EventTarget();
  const before = globalThis.addEventListener;
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.addEventListener = events.addEventListener.bind(events);
  t.after(() => { delete globalThis.document; globalThis.addEventListener = before; });
  const page = { bytes: 0, writes: [], answer: async () => {} };
  const write = (path, fields) => {
    page.writes.push([path, fields]);
    return page.answer();
  };
  return Object.assign(page, {
    session: usageLog({ uid: () => "page", stamp: () => TIME, received: () => page.bytes, write }),
    fields: () => page.writes.map(([, fields]) => fields),
    show(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    leave: () => events.dispatchEvent(new Event("pagehide")),
    async turn(ms = TURN_MS) {
      t.mock.timers.tick(ms);
      await settle();
    },
  });
}

test("the first write has every field, with the server's time for both times", async (t) => {
  const page = logOn(t);
  page.bytes = 1234;
  const log = page.session("b", CODE, nobody);
  await settle();
  assert.deepEqual(page.writes, [], "not before the op is there");
  log.heard(OP);
  await settle();
  const [[path, fields]] = page.writes;
  assert.match(path, /^log\/[A-Za-z0-9]{20}$/);
  assert.deepEqual(fields, { u: "page", k: "b", op: CODE, v: "web", t0: TIME, t1: TIME, rx: 1234 });
  log.heard(OP);
  await settle();
  assert.equal(page.writes.length, 1, "one record, however often the op is told");
});

test("the player whom the view shows is in the record, and one that the hub would refuse is left out", async (t) => {
  const page = logOn(t);
  for (const [kind, player] of [["b", "Player1"], ["o", "Player1"], ["b", "with_sign"], ["b", undefined]]) {
    const log = page.session(kind, CODE, () => player);
    log.heard(OP);
    await settle();
    log.stop();
  }
  const made = page.fields().filter(({ t0 }) => t0);
  assert.deepEqual(made.map(({ k, m }) => [k, m]), [["b", "Player1"], ["o", "Player1"], ["b", undefined], ["b", undefined]]);
  assert.deepEqual(made.map((fields) => "m" in fields), [true, true, false, false]);
});

test("a player who is known later is added by the next write, once, and stays whoever comes after", async (t) => {
  const page = logOn(t);
  let player = null;
  const log = page.session("b", CODE, () => player);
  log.heard(OP);
  await settle();
  player = "with_sign";
  await page.turn();
  player = "Player1";
  log.heard(OP);
  player = "Player2"; // before the next write
  page.answer = async () => { throw refusal("UNAVAILABLE"); };
  await page.turn();
  page.answer = async () => {};
  await page.turn();
  await page.turn();
  assert.deepEqual(page.fields().map(({ m }) => m), [undefined, undefined, "Player1", "Player1", undefined]);
  assert.deepEqual(page.fields()[3], { m: "Player1", t1: TIME, rx: 0 });
});

test("every five minutes the time and the bytes, and nothing else, into the same record", async (t) => {
  assert.equal(TURN_MS, 300_000);
  const page = logOn(t);
  page.session("b", CODE, nobody).heard(OP);
  await settle();
  page.bytes = 500;
  await page.turn(TURN_MS - 1);
  assert.equal(page.writes.length, 1);
  await page.turn(1);
  page.bytes = 900;
  await page.turn();
  assert.deepEqual(page.fields().slice(1), [{ t1: TIME, rx: 500 }, { t1: TIME, rx: 900 }]);
  assert.equal(new Set(page.writes.map(([path]) => path)).size, 1);
});

test("once more when the page is hidden, when it is left and when the view closes, and then no more", async (t) => {
  const page = logOn(t);
  const log = page.session("b", CODE, nobody);
  page.show(true);
  await settle();
  assert.equal(page.writes.length, 0, "nothing of a page without an op");
  const cleared = t.mock.method(globalThis, "clearInterval");
  log.heard(OP);
  await settle();
  for (const [bytes, act] of [[1, () => page.show(true)], [2, page.leave], [3, log.stop]]) {
    page.bytes = bytes;
    act();
    await settle();
    assert.deepEqual(page.fields().at(-1), { t1: TIME, rx: bytes });
  }
  assert.equal(page.writes.length, 4);
  assert.equal(cleared.mock.callCount(), 1, "the timer goes too");
  log.stop();
  log.heard(OP);
  page.show(true);
  page.leave();
  await page.turn();
  assert.equal(page.writes.length, 4);
});

test("a page that comes into view again writes nothing for that", async (t) => {
  const page = logOn(t);
  page.session("b", CODE, nobody).heard(OP);
  await settle();
  page.show(false);
  await settle();
  assert.equal(page.writes.length, 1);
});

test("an op that ends ends the session with a last write, and an op that is not there has none", async (t) => {
  const page = logOn(t);
  page.session("b", OTHER, nobody).heard({ ended: false });
  const log = page.session("b", CODE, nobody);
  log.heard(OP);
  await settle();
  page.bytes = 7;
  log.heard({ ended: false }); // the hub could not be asked about it
  log.heard(OP);
  await settle();
  assert.equal(page.writes.length, 1);
  log.heard({ ended: true });
  await page.turn();
  assert.deepEqual(page.fields().map(({ rx }) => rx), [0, 7]);
});

test("after a refusal for a missing permission that session writes no more, and the next one tries again", async (t) => {
  const page = logOn(t);
  const log = page.session("b", CODE, nobody);
  page.answer = async () => { throw refusal("PERMISSION_DENIED"); };
  log.heard(OP);
  await settle();
  page.answer = async () => {};
  page.show(true);
  page.leave();
  await page.turn();
  log.heard(OP);
  log.stop();
  await settle();
  assert.equal(page.writes.length, 1);
  page.session("b", OTHER, nobody).heard(OP);
  await settle();
  assert.equal(page.writes.length, 2);
});

test("another failure is dropped until the next turn, and a record that was never made is made then", async (t) => {
  const page = logOn(t);
  page.answer = async () => { throw refusal("UNAVAILABLE"); };
  page.session("b", CODE, nobody).heard(OP);
  await settle();
  assert.equal(page.writes.length, 1);
  page.answer = () => { throw new Error("not even a promise"); };
  await page.turn();
  page.answer = async () => {};
  await page.turn();
  page.answer = async () => { throw refusal("DISCONNECTED"); };
  await page.turn();
  await page.turn();
  assert.deepEqual(page.fields().map((fields) => "t0" in fields), [true, true, true, false, false]);
});

test("a write that waits for the connection is not followed by another", async (t) => {
  const page = logOn(t);
  let arrive;
  page.answer = () => new Promise((resolve) => { arrive = resolve; });
  page.session("b", CODE, nobody).heard(OP);
  await page.turn();
  await page.turn();
  assert.equal(page.writes.length, 1);
  arrive();
  await settle();
  await page.turn();
  assert.deepEqual(page.fields()[1], { t1: TIME, rx: 0 });
});

test("a second op on the same page has a record of its own, and no byte is in both", async (t) => {
  const page = logOn(t);
  page.bytes = 100;
  const first = page.session("b", CODE, nobody);
  first.heard(OP);
  await settle();
  page.bytes = 250;
  first.stop();
  const second = page.session("b", OTHER, nobody);
  page.bytes = 300;
  second.heard(OP);
  await settle();
  assert.deepEqual(page.fields().map(({ op, rx }) => [op, rx]), [[CODE, 100], [undefined, 250], [OTHER, 50]]);
  assert.equal(new Set(page.writes.map(([path]) => path)).size, 2);
});

// ---- in the online store, on the stand-in for the hub ----

/** Every write into the log. */
const logged = (hub) => hub.writes.filter(([path]) => path.startsWith("log/")).map(([, fields]) => fields);
const opTree = () => ({ ops: { [CODE]: { meta: { shape: "squad", by: "owner", created: 1 }, units: { s1: { kind: "squad", name: "ALPHA", order: 0 } } } } });

class StandInSocket extends EventTarget {
  constructor(url) {
    super();
    this.url = url;
  }
}

test("online, a board and an overlay keep their record, with the bytes of the socket that the library took", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  hiddenPage(t);
  const { WebSocket } = globalThis;
  globalThis.WebSocket = StandInSocket;
  t.after(() => { globalThis.WebSocket = WebSocket; });
  const hub = fakeHub(t, opTree());
  const told = [];
  const board = hub.store.watch(CODE, (raw) => told.push(raw), () => {}, () => (told.length ? "Player1" : null));
  await settle();
  assert.deepEqual(logged(hub), [{ u: "page", k: "b", op: CODE, m: "Player1", v: "web", t0: 0, t1: 0, rx: 0 }]);

  const socket = new globalThis.socketOfLibrary("wss://stand-in-default-rtdb.firebaseio.com/.ws?v=5");
  assert.ok(socket instanceof StandInSocket);
  socket.dispatchEvent(Object.assign(new Event("message"), { data: "x".repeat(42) }));
  t.mock.timers.tick(TURN_MS);
  await settle();
  assert.deepEqual(logged(hub).at(-1), { t1: 0, rx: 42 });
  board.stop();
  await settle();

  const overlay = hub.store.watchSquad(CODE, "Player1", () => {}, () => {});
  await settle();
  assert.deepEqual(logged(hub).at(-1), { u: "page", k: "o", op: CODE, m: "Player1", v: "web", t0: 0, t1: 0, rx: 0 });
  overlay.stop();
  await settle();
  assert.equal(logged(hub).length, 5);
  assert.ok(told.length && told.every((raw) => !("log" in raw)));
});

test("a hub that does not know the log refuses it, and the board goes on as before", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  hiddenPage(t);
  const hub = fakeHub(t, opTree());
  hub.failure = "PERMISSION_DENIED";
  const told = [];
  const statuses = [];
  const board = hub.store.watch(CODE, (raw) => told.push(raw), (status) => statuses.push(status));
  await settle();
  hub.put({ [`ops/${CODE}/meta/name`]: "SECOND" });
  t.mock.timers.tick(TURN_MS);
  await settle();
  assert.equal(told.at(-1).meta.name, "SECOND");
  assert.ok(statuses.every(({ problem }) => problem === null));
  board.stop();
  await settle();
  assert.equal(logged(hub).length, 1);
});

test("the start page asks the hub for ops and makes one, and keeps no record", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  hiddenPage(t);
  const hub = fakeHub(t, opTree());
  assert.equal(await hub.store.exists(CODE), true);
  await hub.store.createOp(newOpPlan("squad"));
  t.mock.timers.tick(TURN_MS);
  await settle();
  assert.equal(hub.writes.length, 1, "the op itself");
  assert.deepEqual(logged(hub), []);
});

/** The site itself at this address, as a page that has just been loaded: its app.js, on the stand-in for the hub. */
async function openSite(t, hash) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  fakePage(t);
  globalThis.location = { hash, href: "https://example.test/" };
  globalThis.history = { replaceState(_state, _title, next) { location.hash = next; } };
  t.after(() => { delete globalThis.location; delete globalThis.history; });
  await import(`../app.js?${encodeURIComponent(hash)}`);
  await settle();
  t.mock.timers.tick(TURN_MS);
  await settle();
}
const withPlayer = () => {
  const tree = opTree();
  tree.ops[CODE].roster = { Player1: { handle: "ONE", lvl: "up", seen: Date.now() } };
  return tree;
};

for (const [name, hash, kind, player] of [
  ["a board", `#r=${CODE}`, "b", undefined], ["a board whose link names its player", `#r=${CODE}&me=Player1`, "b", "Player1"],
  ["an overlay", `#r=${CODE}&me=Player1&v=ov`, "o", "Player1"],
]) {
  test(`the site online: ${name} makes a record`, async (t) => {
    const hub = fakeHub(t, withPlayer());
    await openSite(t, hash);
    const [first] = logged(hub);
    assert.deepEqual([first?.k, first?.m, first?.op], [kind, player, CODE]);
  });
}

// The op of these addresses is on the hub as well, so a demo that kept a log would find one to make a record of.
for (const hash of ["#demo", "#demo&me=Player1", `#demo=squad&r=${CODE}`, "#demo&me=demo-me&v=ov", "#demo=landing"]) {
  test(`the site at ${hash.replace(CODE, "CODE")} writes nothing to the hub and asks it for nothing`, async (t) => {
    const hub = fakeHub(t, { ops: { ...withPlayer().ops, [DEMO_CODE]: withPlayer().ops[CODE] } });
    await openSite(t, hash);
    assert.deepEqual([hub.writes, [...hub.ever]], [[], []]);
  });
}

test("after a reload the board knows its player without the link, and the record has them", async (t) => {
  // An op that no test before has opened: what the site remembers for a visit is shared by all of them.
  const hub = fakeHub(t, { ops: { [OTHER]: withPlayer().ops[CODE] } });
  const kept = new Map([[`vt.me.${OTHER}`, "row:Player1"]]);
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key),
  } });
  t.after(() => { if (before) Object.defineProperty(globalThis, "localStorage", before); else delete globalThis.localStorage; });
  await openSite(t, `#r=${OTHER}&v=s1`);
  assert.equal(logged(hub)[0].m, "Player1");
});
