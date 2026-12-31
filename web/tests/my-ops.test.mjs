import { test } from "node:test";
import assert from "node:assert/strict";
import { readDebrief } from "../debrief.js";
import { debriefCopy, dropAllOf, dropDebriefCopies, dropDebriefCopy, dropEveryOp, forgetOp, keepDebriefCopy, keepOp, keptOps, readOps, sweepDebriefCopies, withOp, withoutOp } from "../my-ops.js";
import { agoText } from "../logic.js";
import { keysFrom, keysInTab, onceInTab, recallInTab, rememberInTab } from "../memory.js";
import { demoStore } from "../demo-store.js";
import { openBoard } from "./board-page.mjs";

const NOW = 1_800_000_000_000;
const codeOf = (n) => `K7QM2XPA9RT${n}`;
const op = (n, extra = {}) => ({ code: codeOf(n), name: `OP ${n}`, shape: "platoon", mine: false, at: NOW + n, view: "p1", ...extra });
const codes = (list) => list.map(({ code }) => Number(code.at(-1)));

test("the last five ops, the latest opened first", () => {
  const list = [1, 2, 3, 4, 5, 6].reduce((all, n) => withOp(all, op(n)), []);
  assert.deepEqual(codes(list), [6, 5, 4, 3, 2]);
  assert.deepEqual(codes(withOp(list, op(3, { at: NOW + 9 }))), [3, 6, 5, 4, 2], "opened again: first, and there once");
});

test("an op that this browser holds stays on the list while another can go, and the one just opened stays in any case", () => {
  const add = (list, ...ops) => ops.reduce(withOp, list);
  const held = (n) => op(n, { mine: true });
  assert.deepEqual(codes(add([], held(1), op(2), op(3), op(4), op(5), op(6))), [6, 5, 4, 3, 1]);
  assert.deepEqual(codes(add([], held(1), op(2), held(3), op(4), op(5), op(6), op(7), op(8))), [8, 7, 6, 3, 1]);
  const five = add([], held(1), held(2), held(3), held(4), held(5));
  assert.deepEqual(codes(add(five, op(6))), [6, 5, 4, 3, 2], "all five are held: the oldest");
  assert.deepEqual(codes(add(five, op(6), op(7))), [7, 5, 4, 3, 2]);
});

test("a rename or another view changes the entry, not the order", () => {
  const list = [1, 2].reduce((all, n) => withOp(all, op(n)), []);
  const renamed = withOp(list, op(1, { name: "NIGHT RUN", view: "s2" }));
  assert.deepEqual(codes(renamed), [2, 1]);
  assert.deepEqual([renamed[1].name, renamed[1].view], ["NIGHT RUN", "s2"]);
});

test("forgetting takes one out", () => {
  const list = [1, 2, 3].reduce((all, n) => withOp(all, op(n)), []);
  assert.deepEqual(codes(withoutOp(list, codeOf(2))), [3, 1]);
  assert.deepEqual(codes(withoutOp(list, codeOf(9))), [3, 2, 1]);
});

test("what is stored is read back; anything odd is left out", () => {
  const good = op(1, { mine: true });
  assert.deepEqual(readOps(JSON.stringify([good])), [good]);
  for (const odd of [null, "", "{", "7", "{}", JSON.stringify([null, 7, {}, { ...good, code: "nope" }, { ...good, at: "x" }, { ...good, shape: "fleet" }])]) assert.deepEqual(readOps(odd), [], String(odd));
  const [cleaned] = readOps(JSON.stringify([{ ...good, name: "A\u202E\u0007B", view: "constructor", mine: "yes" }]));
  assert.deepEqual([cleaned.name, cleaned.view, cleaned.mine], ["AB", null, false]);
});

test("nothing that is stored can throw, and what is wrong is gone after one read", (t) => {
  const stored = new Map();
  globalThis.localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
  t.after(() => { delete globalThis.localStorage; });
  const good = op(1);
  const trap = { toString: 1, valueOf: 1 };
  const read = (value) => {
    stored.set("vt.ops", typeof value === "string" ? value : JSON.stringify(value));
    const list = keptOps();
    assert.equal(stored.get("vt.ops"), JSON.stringify(list), "written back");
    return list;
  };
  for (const garbage of ["", "{", "undefined", "7", "null", '"text"', "{}", "[[[["]) assert.deepEqual(read(garbage), [], garbage);
  for (const entry of [null, 7, "text", [], [[]], {}, { code: trap }, { ...good, code: trap }, { ...good, code: [good.code] }, { ...good, code: 123456789012 }, { ...good, code: "nope" },
    { ...good, shape: trap }, { ...good, shape: ["squad"] }, { ...good, at: trap }, { ...good, at: "5" }, { ...good, at: null }, { ...good, at: 1e300 }, { ...good, at: -1 }]) {
    assert.deepEqual(read([entry, good]), [good], JSON.stringify(entry));
  }
  for (const [field, value, clean] of [["name", trap, ""], ["name", 7, ""], ["name", "N".repeat(10_000), "N".repeat(40)], ["mine", trap, false], ["view", trap, null], ["view", ["p1"], null]]) {
    assert.deepEqual(read([{ ...good, [field]: value }]), [{ ...good, [field]: clean }], field);
  }
  for (const demo of [trap, 7, ["platoon"], "nonsense", "platoon&r=X"]) assert.deepEqual(read([{ ...good, demo }]), [good], JSON.stringify(demo));
  const many = Array.from({ length: 500 }, (_, i) => op(1, { code: `K7QM2XPA9${String(i).padStart(3, "0")}`, at: NOW + i }));
  assert.deepEqual(read(many).map(({ at }) => at - NOW), [499, 498, 497, 496, 495]);
  assert.deepEqual(read([op(1, { at: NOW + 5 }), op(1), op(2)]).map(({ code }) => code), [codeOf(1), codeOf(2)], "the same op twice");
  stored.set("vt.ops", JSON.stringify([{ code: trap }]));
  keepOp(op(2));
  forgetOp(codeOf(2));
  assert.equal(stored.get("vt.ops"), "[]");
});

test("the list is kept in the browser, and an op of the demo apart from it", (t) => {
  const stored = new Map();
  const storage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
  globalThis.localStorage = storage;
  t.after(() => { delete globalThis.localStorage; });
  keepOp(op(1));
  // Another tab has added one meanwhile.
  stored.set("vt.ops", JSON.stringify([op(2), op(1)]));
  keepOp(op(3));
  assert.deepEqual(codes(keptOps()), [3, 2, 1]);
  keepOp(op(4, { demo: "platoon" }), true);
  assert.deepEqual([codes(keptOps()), codes(keptOps(true))], [[3, 2, 1], [4]]);
  forgetOp(codeOf(2));
  forgetOp(codeOf(4), true);
  assert.deepEqual([codes(keptOps()), keptOps(true)], [[3, 1], []]);
});

test("how long ago", () => {
  const ago = (secs) => agoText(secs * 1000);
  assert.deepEqual([ago(-5), ago(59), ago(60), ago(3599), ago(3600), ago(86_399), ago(86_400), ago(200_000)],
    ["just now", "just now", "1 min ago", "59 min ago", "1 h ago", "23 h ago", "1 day ago", "2 days ago"]);
});

test("once in a tab, for each op", () => {
  assert.deepEqual([onceInTab("asked.A"), onceInTab("asked.A"), onceInTab("asked.B"), onceInTab("asked.B")], [true, false, true, false]);
});

test("the store says whether an op is still there", async () => {
  const store = demoStore("squad");
  assert.equal(await store.exists(store.code), true);
  assert.equal(await store.exists(codeOf(1)), false);
  await store.endOp(store.code);
  assert.equal(await store.exists(store.code), false);
});

// ---- what goes with an op ----

/** A browser that has everything a board keeps of these ops, and this tab too, beside what is about no op. */
function browserWith(t, numbers) {
  const stored = new Map([["vt.theme", "ice"], ["vt.how", "yes"], ["vt.ops", JSON.stringify(numbers.map((n) => op(n)).reverse())]]);
  for (const n of numbers) for (const what of ["me", "nonce", "names", "fold.s1", "beside.none", "debrief-copy"]) stored.set(`vt.${what}.${codeOf(n)}`, what === "debrief-copy" ? debriefAt(NOW) : "x");
  globalThis.localStorage = {
    get length() { return stored.size; }, key: (i) => [...stored.keys()][i] ?? null,
    getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key),
  };
  for (const n of numbers) for (const what of ["debrief", "attendance", "seats", "asked"]) rememberInTab(`vt.${what}.${codeOf(n)}`, "x");
  t.after(() => {
    delete globalThis.localStorage;
    for (const key of keysInTab("vt.")) if (key.includes("K7QM2XPA9RT")) rememberInTab(key, null);
  });
  const about = (n, keys) => keys.filter((key) => key.includes(codeOf(n))).map((key) => key.split(".").slice(1, -1).join(".")).sort();
  return { stored, kept: (n) => about(n, [...stored.keys()]), inTab: (n) => about(n, keysInTab("vt.")) };
}
const KEPT = ["beside.none", "debrief-copy", "fold.s1", "me", "names", "nonce"];
const IN_TAB = ["asked", "attendance", "debrief", "seats"];

test("the op that a sixth one pushes off the list goes with all that was kept of it, and the others keep theirs", (t) => {
  const { kept, inTab } = browserWith(t, [1, 2, 3, 4, 5]);
  keepOp(op(5, { name: "RENAMED" }));
  assert.deepEqual([kept(1), inTab(1)], [KEPT, IN_TAB], "nothing is pushed off by a rename");
  keepOp(op(6));
  assert.deepEqual([codes(keptOps()), kept(1), inTab(1)], [[6, 5, 4, 3, 2], [], []]);
  for (const n of [2, 5]) assert.deepEqual([kept(n), inTab(n)], [KEPT, IN_TAB]);
});

test("an op that is open in this tab keeps what it has, also when it is too old for the list", (t) => {
  const { kept, inTab } = browserWith(t, [1, 2, 3, 4, 5]);
  keepOp(op(0));
  assert.deepEqual(codes(keptOps()), [5, 4, 3, 2, 1]);
  keepOp(op(6));
  rememberInTab(`vt.debrief.${codeOf(1)}`, "x");
  keepOp(op(1));
  assert.deepEqual([kept(1), inTab(1)], [[], ["debrief"]]);
});

test("an op that has ended leaves the copy of its debrief, and one that is taken off by hand leaves nothing", (t) => {
  const { kept, inTab, stored } = browserWith(t, [1, 2, 3]);
  forgetOp(codeOf(1));
  assert.deepEqual([kept(1), inTab(1)], [["debrief-copy"], IN_TAB]);
  forgetOp(codeOf(2));
  dropAllOf(codeOf(2));
  assert.deepEqual([kept(2), inTab(2), kept(3), inTab(3)], [[], [], KEPT, IN_TAB]);
  assert.deepEqual([stored.get("vt.theme"), stored.get("vt.how")], ["ice", "yes"]);
});

test("everything of every op goes at once, but for the settings and what this tab has of the op that is open in it", (t) => {
  const { stored, inTab } = browserWith(t, [1, 2, 3]);
  stored.set(`vt.names.${codeOf(9)}`, "from an op that left the list long ago");
  dropEveryOp(codeOf(2));
  assert.deepEqual([...stored.keys()], ["vt.theme", "vt.how"]);
  assert.deepEqual([inTab(1), inTab(2), inTab(3)], [[], IN_TAB, []]);
  dropEveryOp();
  assert.deepEqual(inTab(2), []);
});

// ---- the browser's copies of the debriefs ----

const HOUR = 60 * 60_000;
const debriefAt = (at) => JSON.stringify({ startedAt: 1, at, members: {}, contracts: {}, events: [] });
const COPY = "vt.debrief-copy.";

test("keeping a debrief takes out the old ones of other ops, and nothing else that is stored", (t) => {
  const stored = new Map([
    [COPY + codeOf(2), debriefAt(NOW - 25 * HOUR)], [COPY + codeOf(3), debriefAt(NOW - 23 * HOUR)], [COPY + codeOf(4), "{"], ["vt.ops", "[]"], [`vt.me.${codeOf(2)}`, "row:me"],
  ]);
  globalThis.localStorage = {
    get length() { return stored.size; }, key: (i) => [...stored.keys()][i] ?? null,
    getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key),
  };
  t.after(() => { delete globalThis.localStorage; });
  stored.set(COPY + codeOf(7), debriefAt(NOW - 25 * HOUR));
  assert.deepEqual([debriefCopy(codeOf(7), NOW), stored.has(COPY + codeOf(7))], [null, false], "one that is found too old goes");
  assert.deepEqual([debriefCopy(codeOf(3), NOW)?.at, debriefCopy(codeOf(5), NOW)], [NOW - 23 * HOUR, null]);
  keepDebriefCopy(codeOf(1), debriefAt(NOW), NOW);
  assert.deepEqual([...stored.keys()].sort(), [COPY + codeOf(1), COPY + codeOf(3), `vt.me.${codeOf(2)}`, "vt.ops"]);
  assert.equal(debriefCopy(codeOf(1), NOW).at, NOW);
  forgetOp(codeOf(1));
  assert.ok(stored.has(COPY + codeOf(1)), "an op that ends keeps it");
  dropDebriefCopy(codeOf(1));
  assert.deepEqual([...stored.keys()].filter((key) => key.startsWith(COPY)), [COPY + codeOf(3)]);
  sweepDebriefCopies(NOW + HOUR);
  assert.ok(stored.has(COPY + codeOf(3)), "just a day old");
  sweepDebriefCopies(NOW + 2 * HOUR);
  assert.ok(!stored.has(COPY + codeOf(3)));
  for (const n of [1, 2]) keepDebriefCopy(codeOf(n), debriefAt(NOW), NOW);
  dropDebriefCopies();
  assert.deepEqual([...stored.keys()].sort(), [`vt.me.${codeOf(2)}`, "vt.ops"]);
});

test("storage that is blocked or full never stops a board from keeping its debrief", (t) => {
  const no = () => { throw new Error("no"); };
  t.after(() => { delete globalThis.localStorage; });
  globalThis.localStorage = { get length() { return no(); }, key: no, getItem: no, setItem: no, removeItem: no };
  keepDebriefCopy(codeOf(6), debriefAt(NOW), NOW);
  assert.equal(debriefCopy(codeOf(6), NOW).at, NOW, "for this visit");
  globalThis.localStorage = { length: 0, key: () => null, getItem: () => null, setItem: no, removeItem: no };
  keepDebriefCopy(codeOf(6), debriefAt(NOW), NOW);
  assert.equal(debriefCopy(codeOf(6), NOW), null);
});

test("the demo's debrief stays in its tab", async (t) => {
  const copies = keysFrom(COPY);
  const { board } = await openBoard(t, "#demo=squad");
  board.close();
  assert.ok(readDebrief(recallInTab("vt.debrief.squad.DEM0DEM0DEM0")), "it is kept there");
  assert.deepEqual(keysFrom(COPY), copies);
});
