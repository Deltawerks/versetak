// A status that its program never took back, as after a crash: once it is older than a day any board in the op removes it. The board itself
// with the online store, on a hub that goes by its own rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOpHash } from "../op.js";
import { clearStatusWrites, oldStatuses } from "../store-rules.js";
import { demoStore } from "../demo-store.js";
import { fakePage } from "./fake-dom.mjs";
import { fakeHub, fakeSignIn } from "./fake-hub.mjs";
import { STAMP, afterWrites } from "./hub-rules.mjs";

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60_000;
const CODE = "K7QM2XPA9RTD";
const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const slow = (age, more = {}) => ({ handle: "Vex", lvl: "up", seen: NOW - age, ver: "0.2.15", ...more });
const statusOf = (ages) => ({ roster: slow(ages.roster), ...("brief" in ages && { brief: { handle: "Vex", lvl: "up", seen: NOW - ages.brief } }), ...("vitals" in ages && { vitals: { hp: 50, seen: NOW - ages.vitals } }) });

/** An op of somebody else. `people`: by id, how old each of their records is. */
function treeOf(people, shape = "squad") {
  const op = { meta: { shape, by: "yak", created: 1 }, units: { ...(shape !== "squad" && { p1: { kind: "platoon", name: "1ST", order: 0 } }), s1: { kind: "squad", name: "ALPHA", order: 0, ...(shape !== "squad" && { parent: "p1" }) } } };
  for (const [uid, ages] of Object.entries(people)) for (const [part, record] of Object.entries(statusOf(ages))) (op[part] ??= {})[uid] = record;
  return { ops: { [CODE]: op } };
}
const all = (age) => ({ roster: age, brief: age, vitals: age });

// ---- the hub's rules ----

test("the hub lets anybody in the op remove a status older than a day, and a newer one its player only", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const cleared = Object.fromEntries(Object.entries(clearStatusWrites("vex")).map(([path, value]) => [`ops/${CODE}/${path}`, value]));
  const takes = (ages, uid = "me", writes = cleared) => afterWrites(treeOf({ vex: ages }), writes, uid && { uid }).refused === undefined;
  assert.equal(takes(all(25 * HOUR)), true);
  assert.equal(takes({ roster: 25 * HOUR }), true, "a program from before the brief record, with no fast one");
  assert.equal(takes(all(25 * HOUR), null), false, "nobody");
  for (const age of [0, HOUR, 23 * HOUR, 24 * HOUR]) assert.equal(takes(all(age)), false, String(age / HOUR));
  for (const part of ["roster", "brief", "vitals"]) assert.equal(takes({ ...all(25 * HOUR), [part]: 0 }), false, `${part} is new`);
  for (const age of [0, 25 * HOUR]) assert.equal(takes(all(age), "vex"), true, "their own");
  const one = (part, value = null) => ({ [`ops/${CODE}/${part}/vex`]: value });
  // Beside a live status an old part of it stays, too.
  for (const part of ["brief", "vitals"]) assert.equal(takes({ ...all(0), [part]: 25 * HOUR }, "me", one(part)), false, part);
  assert.equal(takes(all(25 * HOUR), "me", one("roster", { handle: "Me", lvl: "up", seen: STAMP })), false, "removed, never written");
  assert.equal(takes(all(25 * HOUR), "me", { [`ops/${CODE}/roster/vex/handle`]: null }), false, "nor in part");
  assert.equal(takes(all(25 * HOUR), "me", { [`ops/${CODE}/roster`]: null }), false, "nor everyone's");
});

test("a player joins, renews, writes anew and leaves as before", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const at = (part, field = "") => `ops/${CODE}/${part}/vex${field}`;
  const [record, brief, fast] = [{ handle: "Vex", lvl: "up", seen: STAMP }, { handle: "Vex", lvl: "up", seen: STAMP }, { hp: 9, seen: STAMP }];
  let tree = treeOf({});
  const steps = {
    joins: { [at("roster")]: record }, "the brief one": { [at("brief")]: brief }, "the fast one": { [at("vitals")]: fast }, renews: { [at("roster", "/seen")]: STAMP },
    "a change": { [at("roster", "/lvl")]: "low", [at("roster", "/seen")]: STAMP }, "whole again": { [at("roster")]: record }, "the fast one whole": { [at("vitals")]: fast }, "the brief one whole": { [at("brief")]: brief },
    leaves: { [at("roster")]: null, [at("vitals")]: null, [at("brief")]: null }, "leaves again": { [at("roster")]: null, [at("vitals")]: null, [at("brief")]: null },
  };
  for (const [name, writes] of Object.entries(steps)) {
    const { tree: after, refused } = afterWrites(tree, writes, { uid: "vex" });
    assert.equal(refused, undefined, name);
    tree = after;
  }
  // Their PC slept for days, and a board has removed them: a renewal alone makes nothing, and the whole record puts them back.
  assert.ok(afterWrites(tree, { [at("roster", "/seen")]: STAMP }, { uid: "vex" }).refused);
  assert.equal(afterWrites(tree, { [at("roster")]: record }, { uid: "vex" }).refused, undefined);
});

// ---- the board ----

let loads = 0;
/** The board of that op, `pcAhead`: how far this PC's clock is ahead of the hub's. */
async function openBoard(t, tree, { pcAhead = 0 } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW + pcAhead });
  let board = null;
  // Before the page goes.
  t.after(async () => { board?.close(); await settle(); t.mock.timers.tick(60_000); });
  const page = fakePage(t);
  document.hidden = true; // nothing waits for the pace
  globalThis.location = { hash: `#r=${CODE}`, reload() {} };
  globalThis.history = { replaceState() {} };
  t.after(() => { delete globalThis.location; delete globalThis.history; });
  fakeSignIn(t, { uid: "me" });
  const hub = fakeHub(t, tree);
  hub.put({ ".info/serverTimeOffset": -pcAhead });
  const { createBoard } = await import("../board.js");
  const { firebaseStore } = await import(`../store.js?page=old-status-${(loads += 1)}`);
  const nothing = () => {};
  board = createBoard({
    settings: { layout: "board", alert: false, tones: false, threshold: 40 }, sound: { playDown: nothing, playLow: nothing, playVoice: nothing },
    openSettings: nothing, site: "https://example.test", leave: nothing, setLayout: nothing, keep: nothing, forget: nothing,
  });
  board.open(firebaseStore(), parseOpHash(location.hash));
  await settle();
  const ago = async (secs) => {
    for (let i = 0; i < secs; i += 1) {
      t.mock.timers.tick(1000);
      board.render();
    }
    await settle();
  };
  /** Whom the board has asked the hub to remove. */
  const swept = () => hub.writes.filter(([, fields]) => Object.values(fields).every((value) => value === null) && Object.keys(fields).some((path) => path.startsWith("roster/")))
    .map(([path, fields]) => [path, fields]);
  return { page, hub, ago, swept };
}
const SWEPT = (uid) => [`ops/${CODE}`, { [`roster/${uid}`]: null, [`brief/${uid}`]: null, [`vitals/${uid}`]: null }];

for (const [name, pcAhead] of [["right", 0], ["three days ahead", 72 * HOUR], ["three days behind", -72 * HOUR]]) {
  test(`with a clock on this PC that is ${name} the board removes what is older than a day, once, and nothing else`, async (t) => {
    const { ago, swept, page } = await openBoard(t, treeOf({ gone: all(25 * HOUR), away: all(23 * HOUR), here: all(0) }), { pcAhead });
    await ago(5);
    assert.deepEqual(swept(), [SWEPT("gone")]);
    assert.equal(page("toast").textContent, "", "and says nothing");
  });
}

test("in a company, where the board has brief records only, the old one goes too", async (t) => {
  const { ago, swept } = await openBoard(t, treeOf({ gone: all(25 * HOUR), away: all(23 * HOUR), here: all(0) }, "company"));
  await ago(5);
  assert.deepEqual(swept(), [SWEPT("gone")]);
});

test("a no of the hub is dropped, and not asked for again", async (t) => {
  const { hub, ago, swept, page } = await openBoard(t, treeOf({ away: all(24 * HOUR - 2000) }));
  assert.deepEqual(swept(), []);
  hub.failure = "PERMISSION_DENIED";
  await ago(10);
  assert.deepEqual([swept(), page("toast").textContent], [[SWEPT("away")], ""]);
});

test("without a connection nothing is removed", async (t) => {
  const { hub, ago, swept } = await openBoard(t, treeOf({ away: all(24 * HOUR - 5000) }));
  hub.put({ ".info/connected": false });
  await ago(20);
  assert.deepEqual(swept(), []);
});

test("whose status is old, and the demo refuses to remove any other", async () => {
  const op = { roster: { a: { seen: NOW - 25 * HOUR }, b: { seen: NOW - 24 * HOUR }, c: { seen: undefined }, d: { seen: NOW + HOUR } } };
  assert.deepEqual(oldStatuses(op, NOW), ["a"]);
  const store = demoStore("squad");
  await assert.rejects(store.clearStatus(store.code, "demo-me"), { reason: "refused" });
});
