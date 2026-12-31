import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanText, sortSquad, sameArea, manned, withYou, otherShard, whereabouts, parseShip, byHandle, ROLES, ROLE_CELLS, ROLE_LABELS, moveInGrid, rolePatch,
  duration, percentText, alerts, pipCount, pushSample, tracePoints, lowHealthAlert, cleanThreshold, notUp,
} from "../logic.js";
import { PATHS } from "../icons.js";

const NOW = 1_800_000_000_000;

test("cleanText keeps odd data as plain bounded text and drops wrong types", () => {
  assert.equal(cleanText("<b>X</b>\u202E\u0007\n!"), "<b>X</b>!");
  assert.equal(cleanText("  Z".repeat(5000)).length, 120);
  assert.equal(cleanText("ABCDEF", 3), "ABC");
  for (const wrong of [undefined, null, 7, {}, ["A"]]) assert.equal(cleanText(wrong), "");
});

test("sortSquad orders by urgency and is stable", () => {
  const levels = ["offline", "notingame", "dead", "up", "unknown", "low", "critical", "down", "up", "low"];
  const input = levels.map((level, i) => ({ id: i, view: { level } }));
  assert.deepEqual(sortSquad(input).map((r) => r.id), [7, 6, 5, 9, 3, 4, 8, 2, 1, 0]);
  assert.equal(input[0].id, 0, "input is not reordered");
});

test("withYou: the same ship on the same shard, and nothing else", () => {
  const me = { shard: "s1", ship: "Carrack : A", place: ["Stanton", "New Babbage"] };
  const read = (other) => [withYou(me, other), sameArea(me, other)];
  assert.deepEqual(read({ shard: "s1", ship: "Carrack : A", place: ["Stanton", "Lorville"] }), [true, false]);
  assert.deepEqual(read({ shard: "s1", ship: "Carrack : A", place: ["Stanton", "New Babbage"] }), [true, false], "one of the two, never both");
  assert.deepEqual(read({ shard: "s1", place: ["Pyro", "New Babbage"] }), [false, true]);
  assert.deepEqual(read({ shard: "s1", ship: "Sabre : B", place: ["Stanton", "New Babbage"] }), [false, true], "each in their own ship, in their own hangar");
  assert.deepEqual(read({ shard: "s1", ship: "Cutlass : B", place: ["Stanton"] }), [false, false]);
  assert.deepEqual(read({ ...me, shard: "s2" }), [false, false]);
});

test("withYou and sameArea: empty values never match each other", () => {
  const near = (me, other) => withYou(me, other) || sameArea(me, other);
  assert.equal(near({ shard: "s1" }, { shard: "s1" }), false);
  assert.equal(near({ shard: "s1", ship: "", place: [] }, { shard: "s1", ship: "", place: [] }), false);
  assert.equal(near({ shard: "s1", place: [""] }, { shard: "s1", place: [""] }), false);
  assert.equal(near({ ship: "A" }, { ship: "A" }), false);
  assert.equal(near({ shard: "", ship: "A" }, { shard: "", ship: "A" }), false);
  assert.equal(near(undefined, { shard: "s1", ship: "A" }), false);
});

test("manned: someone there is seated as the pilot of that ship, whatever its drive does", () => {
  const pilot = { level: "up", live: true, ship: "Carrack : A", loco: "seated", crew: "pilot" };
  const read = (change = {}, ship = "Carrack : A") => manned(ship, [{ level: "up", live: true, ship, loco: "on_foot" }, { ...pilot, ...change }]);
  assert.equal(read(), true);
  assert.equal(read({ level: "down" }), true);
  for (const state of ["off", "idle", "aligning", "traveling", "cooldown"]) assert.equal(read({ qt: { state } }), true, state);
  for (const change of [{ ship: "Sabre : B" }, { loco: "on_foot" }, { crew: "gunner" }, { crew: undefined },
    { level: "offline", live: false }, { level: "notingame", live: false }, { level: "dead" }]) assert.equal(read(change), false, JSON.stringify(change));
  assert.equal(manned("", [{ ...pilot, ship: "" }]), false);
  assert.equal(manned(undefined, []), false);
});

test("otherShard needs two known, different shards", () => {
  assert.equal(otherShard({ shard: "s1" }, { shard: "s2" }), true);
  assert.equal(otherShard({ shard: "s1" }, { shard: "s1" }), false);
  assert.equal(otherShard({ shard: "s1" }, {}), false);
  assert.equal(otherShard(undefined, { shard: "s2" }), false);
});

test("whereabouts: with a ship aboard, at it or seated; EVA the place, else the place", () => {
  const ship = "Anvil Carrack : SIM VANGUARD";
  const place = ["Stanton", "microTech", "New Babbage"];
  assert.deepEqual(whereabouts({ ship, place, loco: "on_foot" }, true), { text: "ABOARD Anvil Carrack", owner: "SIM VANGUARD" });
  assert.deepEqual(whereabouts({ ship, place, loco: "on_foot" }, false), { text: "AT Anvil Carrack", owner: "SIM VANGUARD" });
  assert.deepEqual(whereabouts({ ship, place, loco: "seated" }, true), { text: "SEATED · Anvil Carrack", owner: "SIM VANGUARD" });
  assert.deepEqual(whereabouts({ ship, place, loco: "eva" }, true), { text: "EVA · microTech › New Babbage", owner: "" });
  assert.deepEqual(whereabouts({ ship, place, loco: "seated" }), { text: "SEATED · Anvil Carrack", owner: "SIM VANGUARD" });
  assert.deepEqual(whereabouts({ ship: "Carrack", loco: "unknown" }), { text: "AT Carrack", owner: "" });
  assert.deepEqual(whereabouts({ ship, place, loco: "eva" }), { text: "EVA · microTech › New Babbage", owner: "" });
  assert.deepEqual(whereabouts({ ship: "", place: [], loco: "eva" }), { text: "EVA", owner: "" });
  assert.deepEqual(whereabouts({ ship: "", place, loco: "seated" }), { text: "microTech › New Babbage", owner: "" });
  assert.deepEqual(whereabouts({ ship: "", place: [], loco: "unknown" }), { text: "unknown", owner: "" });
  assert.deepEqual(whereabouts({ place: ["Stanton"] }), { text: "Stanton", owner: "" });
  assert.deepEqual(whereabouts({}), { text: "unknown", owner: "" });
});

test("parseShip splits model and owner at the last separator", () => {
  assert.deepEqual(parseShip("Anvil Carrack : SIM VANGUARD"), { model: "Anvil Carrack", owner: "SIM VANGUARD" });
  assert.deepEqual(parseShip("Anvil Carrack"), { model: "Anvil Carrack", owner: "" });
  assert.deepEqual(parseShip("A : B : C"), { model: "A : B", owner: "C" });
  assert.equal(parseShip(""), null);
  assert.equal(parseShip(undefined), null);
});

test("pushSample keeps one sample a second, 60 at most, none older than 60 s", () => {
  const values = (history) => history.map((sample) => sample.value);
  const two = pushSample(pushSample([], 70, NOW), 71, NOW + 400);
  assert.deepEqual(values(two), [71]);
  let full = [];
  for (let i = 0; i < 60; i += 1) full = pushSample(full, 100 + i, NOW + i * 1000);
  assert.equal(full.length, 60);
  const next = pushSample(full, 160, NOW + 60_000);
  assert.equal(next.length, 60);
  assert.deepEqual([next[0].value, next.at(-1).value], [101, 160]);
  assert.equal(full.length, 60, "the given history is not changed");
  assert.deepEqual(values(pushSample(two, 90, NOW + 400 + 61_000)), [90]);
  assert.deepEqual(pushSample(two, undefined, NOW + 1000), two);
  assert.deepEqual(values(pushSample(full, 80, NOW + 10_000)), [...Array(10).keys()].map((i) => 100 + i).concat(80), "a clock set back");
});

test("tracePoints: newest at the right, 40 to 200 from bottom to top, a flat line when there is nothing", () => {
  const at = (secondsAgo, value) => ({ at: NOW - secondsAgo * 1000, value });
  assert.equal(tracePoints([at(59, 40), at(10, 120), at(0, 200)], NOW), "0,160 49,80 59,0");
  assert.equal(tracePoints([at(1, 20), at(0, 250)], NOW), "58,160 59,0");
  assert.equal(tracePoints([at(0, 100)], NOW), "58,100 59,100", "a single sample still shows");
  assert.equal(tracePoints([], NOW), "0,160 59,160");
});

test("lowHealthAlert fires only on the way down past the threshold", () => {
  assert.equal(lowHealthAlert(50, 39, 40), true);
  assert.equal(lowHealthAlert(39, 30, 40), false);
  assert.equal(lowHealthAlert(undefined, 30, 40), false);
  assert.equal(lowHealthAlert(50, undefined, 40), false);
  assert.equal(lowHealthAlert(40, 40, 40), false);
  assert.equal(lowHealthAlert(40, 39.9, 40), true);
});

test("cleanThreshold takes whole numbers from 5 to 95 and falls back on anything else", () => {
  const cases = [["40", 40], ["3", 5], ["100", 95], ["33.6", 34], ["", 50], ["abc", 50], [null, 50]];
  for (const [text, wanted] of cases) assert.equal(cleanThreshold(text, 50), wanted, `cleanThreshold(${text})`);
});

test("notUp counts everyone who is not up, most urgent first", () => {
  const rows = ["up", "offline", "critical", "down", "unknown", "offline"].map((level) => ({ view: { level } }));
  assert.deepEqual(notUp(rows), [["down", 1], ["critical", 1], ["unknown", 1], ["offline", 2]]);
  assert.deepEqual(notUp(rows.slice(0, 1)), []);
});

test("byHandle: fixed order by handle ignoring case, then uid", () => {
  const rows = [["u3", "bravo"], ["u2", "Alpha"], ["u1", "alpha"], ["u0", "Charlie"]].map(([uid, handle]) => ({ uid, member: { handle } }));
  assert.deepEqual(byHandle(rows).map((r) => r.uid), ["u1", "u2", "u3", "u0"]);
  assert.equal(rows[0].uid, "u3", "input is not reordered");
});

test("the eleven roles, in the order of every list, with their labels", () => {
  assert.deepEqual(ROLES.map((role) => [role, ROLE_LABELS[role]]), [
    ["member", "Teammate"], ["medic", "Medic"],
    ["marine", "Marine"], ["heavy", "Heavy"], ["sniper", "Sniper"],
    ["pilot", "Pilot"], ["copilot", "Co-Pilot"], ["gunner", "Gunner"],
    ["engineer", "Engineer"], ["miner", "Miner"], ["salvager", "Salvager"],
  ]);
  assert.equal(Object.keys(ROLE_LABELS).length, ROLES.length);
});

test("every role has an icon of its own", () => {
  for (const role of ROLES) assert.match(PATHS[role] ?? "", /^M[\d .,a-zA-Z-]+$/, role);
  const paths = Object.values(PATHS);
  assert.equal(new Set(paths).size, paths.length);
});

test("rolePatch: what a pick stores, and nothing for the role someone has", () => {
  assert.deepEqual(rolePatch("member", "copilot"), { role: "copilot" });
  assert.deepEqual(rolePatch("pilot", "member"), { role: "member" });
  for (const role of ROLES) assert.equal(rolePatch(role, role), null);
});

/** The roles passed through from `start`, by the arrow keys' first letters. */
function walk(start, keys, columns = 3) {
  const names = { L: "ArrowLeft", R: "ArrowRight", U: "ArrowUp", D: "ArrowDown" };
  let cell = ROLE_CELLS.indexOf(start);
  return [...keys].map((key) => ROLE_CELLS[(cell = moveInGrid(cell, names[key], columns, ROLE_CELLS))]);
}

test("moveInGrid: the arrow keys in the role menu, where Teammate is two columns wide", () => {
  assert.deepEqual(ROLE_CELLS, ["member", ...ROLES]);
  const move = (key) => ROLES.map((role) => walk(role, key)[0]);
  assert.deepEqual(move("R"), ["medic", "medic", "heavy", "sniper", "sniper", "copilot", "gunner", "gunner", "miner", "salvager", "salvager"]);
  assert.deepEqual(move("L"), ["member", "member", "marine", "marine", "heavy", "pilot", "pilot", "copilot", "engineer", "engineer", "miner"]);
  assert.deepEqual(move("D"), ["marine", "sniper", "pilot", "copilot", "gunner", "engineer", "miner", "salvager", "engineer", "miner", "salvager"]);
  assert.deepEqual(move("U"), ["member", "medic", "member", "member", "medic", "marine", "heavy", "sniper", "pilot", "copilot", "gunner"]);
  for (const key of ["Enter", " ", "Tab", "Home", "constructor"]) assert.equal(moveInGrid(4, key, 3, ROLE_CELLS), null, key);
});

test("moveInGrid: down from the wide cell goes back to the column the focus came from", () => {
  assert.deepEqual(walk("heavy", "UD"), ["member", "heavy"]);
  assert.deepEqual(walk("marine", "UD"), ["member", "marine"]);
  assert.deepEqual(walk("medic", "LD"), ["member", "marine"], "from the side: the first");
  assert.deepEqual(walk("heavy", "UURD"), ["member", "member", "medic", "sniper"]);
  assert.deepEqual(walk("heavy", "ULD"), ["member", "member", "heavy"], "an edge changes nothing");
});

test("moveInGrid: in two columns Teammate fills the first row", () => {
  assert.deepEqual(walk("member", "RD", 2), ["member", "medic"]);
  assert.deepEqual(walk("marine", "UDDR", 2), ["member", "marine", "sniper", "sniper"]);
  assert.deepEqual([walk("salvager", "RD", 2), walk("engineer", "D", 2)], [["salvager", "salvager"], ["salvager"]]);
});

test("duration and percentText", () => {
  assert.equal(duration(0), "0:00");
  assert.equal(duration(95), "1:35");
  assert.equal(duration(3725), "62:05");
  assert.equal(percentText(19.9), "19%");
  assert.equal(percentText(0.3), "1%");
  assert.equal(percentText(0), "0%");
  assert.equal(percentText(undefined), "--");
});

test("alerts: entering low, going down, nothing on first sight or while offline", () => {
  const step = (prev, levels) => alerts(prev, Object.entries(levels).map(([uid, level]) => ({ uid, view: { level } })));
  let r = step({}, { a: "up", b: "down" });
  assert.deepEqual([r.low, r.down], [[], []]);
  r = step(r.levels, { a: "low", b: "down" });
  assert.deepEqual([r.low, r.down], [["a"], []]);
  r = step(r.levels, { a: "critical", b: "down" });
  assert.deepEqual([r.low, r.down], [[], []]);
  r = step(r.levels, { a: "down", b: "offline" });
  assert.deepEqual([r.low, r.down], [[], ["a"]]);
  r = step(r.levels, { a: "down", b: "down" });
  assert.deepEqual([r.low, r.down], [[], []], "back from offline, still down");
  r = step(step(r.levels, { a: "up" }).levels, { a: "critical" });
  assert.deepEqual(r.low, ["a"], "straight past low to critical");
});

test("pipCount rounds down, but a living sliver keeps one cell lit", () => {
  const cases = [[0, 20, 0], [undefined, 20, 0], [3, 20, 1], [5, 20, 1], [12, 20, 2], [34, 20, 6], [86, 20, 17], [99.9, 20, 19], [100, 20, 20], [86, 10, 8]];
  for (const [value, cells, lit] of cases) assert.equal(pipCount(value, cells), lit, `pipCount(${value}, ${cells})`);
});
