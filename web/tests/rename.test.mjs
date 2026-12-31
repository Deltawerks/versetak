// Who may change the names in an op: the hub's rules, the site's own look at them, the demo's store, and what PARTY offers each player.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO_PAGE } from "../demo.js";
import { demoStore } from "../demo-store.js";
import { claimKey, cleanOp, newOpPlan } from "../op.js";
import { createWrites, opNameWrites, unitWrites } from "../store-rules.js";
import { renameAccess } from "../you.js";
import { openBoard, settle } from "./board-page.mjs";
import { STAMP, afterWrites } from "./hub-rules.mjs";

const CODE = "K7QM2XPA9RTD";
const NONCE = "c-1234567890ABCDEF";
const KEY = claimKey(NONCE);

/** An op of "owner". "page" shares in it as "vex", from its own board; "watcher" only has the link; "liar" says that it acts for "vex" too. */
function opOf(more = {}) {
  const { meta, units } = newOpPlan("platoon");
  return {
    meta: { ...meta, name: "NIGHT RAID", by: "owner", created: 1 }, units,
    roster: { vex: { handle: "Vex", lvl: "up", seen: 1, jn: NONCE, jk: KEY } }, claims: { [KEY]: { by: "page", slot: "0" } }, pages: { page: "vex", liar: "vex" }, ...more,
  };
}
const inOp = (writes) => Object.fromEntries(Object.entries(writes).map(([path, value]) => [`ops/${CODE}/${path}`, value]));
const takes = (op, uid, writes) => afterWrites({ ops: { [CODE]: op } }, inOp(writes), uid && { uid }).refused === undefined;

const OP_NAME = [opNameWrites("Day raid"), opNameWrites("")];
const UNIT_NAMES = [unitWrites("s1", { name: "Red" }), unitWrites("p1", { name: "Red" }), unitWrites("s2", { title: "medics" }), unitWrites("s2", { title: "" }), unitWrites("s1", { name: "Red", title: "medics" })];

test("the op's name is its holder's to change, and the squads' names also those of whoever shares from their own board", () => {
  for (const [who, isOp, isUnits] of [["owner", true, true], ["page", false, true], ["watcher", false, false], ["liar", false, false], ["vex", false, false], [null, false, false]]) {
    const op = opOf();
    assert.deepEqual(renameAccess(cleanOp(op), who), { op: isOp, units: isUnits }, `the board of ${who}`);
    for (const writes of OP_NAME) assert.equal(takes(op, who, writes), isOp, `${who}: ${JSON.stringify(writes)}`);
    for (const writes of UNIT_NAMES) assert.equal(takes(op, who, writes), isUnits, `${who}: ${JSON.stringify(writes)}`);
  }
});

test("whoever has left, has not said whom their board acts for, or has a program that does not send its claim changes no name", () => {
  const { jk, ...older } = opOf().roster.vex;
  for (const [name, more] of Object.entries({ left: { roster: {} }, "no page": { pages: {} }, "older program": { roster: { vex: older } }, "somebody else's claim": { claims: { [KEY]: { by: "liar", slot: "0" } } } })) {
    const op = opOf(more);
    assert.equal(renameAccess(cleanOp(op), "page").units, false, name);
    assert.equal(takes(op, "page", UNIT_NAMES[0]), false, name);
  }
});

test("an op that was handed over has its names changed by its new holder and no more by the old one", () => {
  const op = opOf();
  op.meta.by = "watcher";
  assert.deepEqual([takes(op, "watcher", OP_NAME[0]), takes(op, "owner", OP_NAME[0]), takes(op, "owner", UNIT_NAMES[0])], [true, false, false]);
});

test("an op with a name and named squads is made as before, and nothing but names can be written into a unit", () => {
  const plan = newOpPlan("company", { name: "Night raid", squads: [{ name: "Red", title: "medics" }] });
  const writes = inOp(createWrites(plan, { by: "owner", created: STAMP }));
  assert.equal(afterWrites({}, writes, { uid: "owner" }).refused, undefined);
  assert.equal(takes(opOf(), "owner", { "units/s1/order": 5 }), false);
  assert.equal(takes(opOf(), "owner", { "units/s1/name": null }), false);
  assert.equal(takes(opOf(), "owner", { "units/s1/name": "N".repeat(25) }), false);
  assert.equal(takes(opOf(), "owner", { "meta/name": "N".repeat(41) }), false);
});

test("the demo's store refuses what the hub refuses", async () => {
  const mine = demoStore("platoon");
  await mine.setOpName(mine.code, "Day raid");
  await mine.setUnit(mine.code, "s1", { name: "Red" });
  // Somebody else's op, in which the viewer shares.
  const theirs = demoStore("handover");
  await assert.rejects(theirs.setOpName(theirs.code, "Day raid"), { reason: "refused" });
  await theirs.setUnit(theirs.code, "s1", { name: "Red" });
  await theirs.takeOp(theirs.code);
  await theirs.setOpName(theirs.code, "Day raid");
  await assert.rejects(mine.setOpName("K7QM2XPA9RT0", "Day raid"), { reason: "refused" }, "no such op");
});

// ---- PARTY ----

/** PARTY, open. `change(raw)` changes the op as the page is told it. */
async function openParty(t, hash, { change = (raw) => raw, setUnit = null } = {}) {
  let tell = null;
  const saved = [];
  const opened = await openBoard(t, hash, { prepare(store) {
    const { watch, setUnit: set, setOpName } = store;
    store.watch = (code, onChange, ...rest) => watch(code, (tell = (raw) => onChange(change(raw))), ...rest);
    store.setUnit = (...rest) => { saved.push(rest.slice(1)); return (setUnit ?? set)(...rest); };
    store.setOpName = (...rest) => { saved.push(rest.slice(1)); return setOpName(...rest); };
  } });
  opened.page("org-open").click();
  await settle();
  const { page } = opened;
  const unit = (index) => page("org-units").children[index];
  /** What is shown for a name: the field's text in brackets, or the plain text. */
  const shown = (root, name) => {
    const all = root.all(name);
    const [text] = all.filter(({ tag }) => tag === "p");
    const [input] = all.filter(({ tag }) => tag !== "p");
    assert.equal(input.parentElement.hidden, !text.hidden, "one of the two");
    return text.hidden ? `[${input.value}]` : text.textContent;
  };
  const opName = () => {
    const box = page("org-op").parentElement;
    const text = box.nextSibling;
    assert.equal(box.hidden, !text.hidden);
    return text.hidden ? `[${page("org-op").value}]` : text.textContent;
  };
  const type = async (input, value) => {
    input.value = value;
    input.fire("input");
    input.fire("keydown", { key: "Enter" });
    await settle();
  };
  return { ...opened, unit, shown, opName, saved, type, field: (index) => unit(index).all("org-name").find(({ tag }) => tag === "input"), says: () => page("org-note").textContent };
}
const withoutPages = ({ pages, ...raw }) => ({ ...raw, meta: { ...raw.meta, by: "SomebodyElse" } });

test("PARTY has fields for the op's holder", async (t) => {
  const party = await openParty(t, "#demo=platoon");
  assert.match(party.opName(), /^\[.+\]$/);
  assert.match(party.shown(party.unit(0), "org-name"), /^\[.+\]$/);
  await party.type(party.page("org-op"), "Day raid");
  await party.type(party.field(1), "Red");
  assert.deepEqual(party.saved, [["DAY RAID"], ["s1", { name: "RED" }]]);
});

test("PARTY has fields for the squads' names, and the op's as text, for whoever shares from their own board", async (t) => {
  const party = await openParty(t, "#demo=handover");
  assert.doesNotMatch(party.opName(), /^\[|^$/);
  const isField = party.page("org-units").children.map((unit) => party.shown(unit, "org-name").startsWith("["));
  assert.ok(isField.length && isField.every(Boolean));
});

test("PARTY has all names as text for whoever only watches, and nothing of theirs is saved", async (t) => {
  const party = await openParty(t, "#demo=platoon", { change: withoutPages });
  assert.doesNotMatch(party.opName(), /^\[|^$/);
  for (const unit of party.page("org-units").children) assert.doesNotMatch(party.shown(unit, "org-name"), /^\[|^$/);
  const squad = party.unit(1);
  assert.doesNotMatch(party.shown(squad, "org-title"), /^\[/);
  await party.type(party.field(1), "Red");
  await party.type(party.page("org-op"), "Day raid");
  assert.deepEqual([party.saved, party.says()], [[], "That is not yours to change on this board."]);
});

test("an op without a name says so to whoever cannot give it one", async (t) => {
  const party = await openParty(t, "#demo=platoon", { change: (raw) => { const { name, ...meta } = withoutPages(raw).meta; return { ...withoutPages(raw), meta }; } });
  assert.equal(party.opName(), "no name");
});

test("what somebody was typing is gone when the op is handed over under it", async (t) => {
  let isTheirs = true;
  const party = await openParty(t, "#demo=platoon", { change: (raw) => (isTheirs ? raw : withoutPages(raw)) });
  const before = party.page("org-op").value;
  party.page("org-op").value = "DAY RAID";
  party.page("org-op").fire("input");
  isTheirs = false;
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(party.opName(), before);
  isTheirs = true;
  t.mock.timers.tick(1000);
  await settle();
  assert.deepEqual([party.opName(), party.saved], [`[${before}]`, []]);
});

test("a name that the hub refuses goes back to the old one, with a sentence", async (t) => {
  const party = await openParty(t, "#demo=platoon", { setUnit: async () => { throw new Error("PERMISSION_DENIED"); } });
  const before = party.shown(party.unit(1), "org-name");
  await party.type(party.field(1), "Red");
  assert.deepEqual([party.shown(party.unit(1), "org-name"), party.says(), party.saved.length], [before, "The hub did not accept that change.", 1]);
});

test("the viewer of the demo is the page that its rules go by", () => assert.equal(demoStore("squad").uid, DEMO_PAGE));
