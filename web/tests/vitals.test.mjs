import { test } from "node:test";
import assert from "node:assert/strict";
import { LAYOUTS, cleanLayout, showsHealth } from "../logic.js";
import { recall, remember } from "../memory.js";
import { cleanOp, hazards, members, newOpPlan, rideInterest, squadMembers, vitalsInterest } from "../op.js";
import { VITALS, airCell, ownCells, vitalCells, vitalsSpoken } from "../readout.js";
import { onlyVitals } from "../store-rules.js";
import { DEMO_LOOP_SECS, DEMO_ME, demoOp } from "../demo.js";
import { createOwnPanel, createRow, updateMember } from "../views/member.js";
import { createVitalsRow, updateVitalsRow } from "../views/vitals.js";
import { fakePage } from "./fake-dom.mjs";

const NOW = 1_800_000_000_000;
const FINE = { hp: 100, o2: 98, hr: 72, bt: 37, food: 80, water: 60 };

/** One person's view from their two records. */
function viewOf(vitals, record = {}) {
  const op = cleanOp({
    ...newOpPlan("squad"), roster: { a: { handle: "KESTREL", lvl: "up", in_game: true, seen: NOW, ...record } },
    vitals: vitals ? { a: { seen: NOW, ...vitals } } : {},
  });
  return members(op, NOW)[0];
}
const cellOf = (key, vitals, record) => {
  const { text, tone } = vitalCells(viewOf(vitals, record)).find((cell) => cell.key === key);
  return [text, tone];
};

test("a member's view passes the body's readings on, and has none without a fast record", () => {
  const read = ({ bt, rad, tox, food, water }) => ({ bt, rad, tox, food, water });
  const body = { bt: 36.5, rad: 0.02, tox: 1, food: 85, water: 40 };
  assert.deepEqual(read(viewOf({ ...FINE, ...body })), body);
  assert.deepEqual(read(viewOf(null)), { bt: undefined, rad: undefined, tox: undefined, food: undefined, water: undefined });
});

test("the eight readings, in order", () => {
  assert.deepEqual(VITALS.map(({ key, label }) => [key, label]), [
    ["hp", "HP"], ["o2", "O2"], ["hr", "PULSE"], ["bt", "TEMP"], ["rad", "RAD"], ["tox", "TOX"], ["food", "FOOD"], ["water", "WATER"],
  ]);
  assert.deepEqual(vitalCells(viewOf(FINE)).map(({ text, tone }) => [text, tone]), [
    ["100", ""], ["98", ""], ["72", ""], ["37.0", ""], ["0.00", ""], ["0", ""], ["80", ""], ["60", ""],
  ]);
});

test("a cell's colour: fine, past the first limit, past the second", () => {
  const cases = [
    ["o2", 31, "31", ""], ["o2", 30, "30", "warn"], ["o2", 11, "11", "warn"], ["o2", 10, "10", "bad"],
    ["bt", 35, "35.0", ""], ["bt", 34.5, "34.5", "warn"], ["bt", 39, "39.0", ""], ["bt", 39.5, "39.5", "warn"],
    ["rad", 0.29, "0.29", ""], ["rad", 0.3, "0.30", "warn"], ["rad", 2.4, "2.40", "warn"],
    ["tox", 1, "1", ""], ["tox", 2, "2", "warn"], ["tox", 3, "3", "bad"],
    ["food", 20, "20", ""], ["food", 15, "15", "warn"], ["water", 20, "20", ""], ["water", 15, "15", "warn"],
    ["hr", 0, "0", ""], ["hr", 220, "220", ""],
  ];
  for (const [key, value, text, tone] of cases) assert.deepEqual(cellOf(key, { ...FINE, [key]: value }), [text, tone], `${key} ${value}`);
});

test("health takes the level's colour", () => {
  const read = (lvl, hp) => cellOf("hp", { ...FINE, hp }, { lvl });
  assert.deepEqual([read("up", 41), read("low", 34), read("crit", 12), read("down", 0), read("dead", 0), read("unknown", 50)],
    [["41", ""], ["34", "warn"], ["12", "bad"], ["--", ""], ["--", ""], ["--", ""]]);
});

test("a cell is coloured exactly when the board has the mark, in the mark's tone", () => {
  const places = { O2: "o2", RAD: "rad", COLD: "bt", HOT: "bt", INTOX: "tox", WATER: "water", FOOD: "food" };
  const bodies = [FINE, { ...FINE, o2: 5, rad: 1, bt: 30, tox: 3, water: 5, food: 5 }, { ...FINE, o2: 25, bt: 41, tox: 2 }];
  for (const lvl of ["up", "low", "crit", "down", "dead", "unknown"]) for (const body of bodies) {
    const view = viewOf(body, { lvl });
    const marked = Object.fromEntries(view.hazards.map(({ mark, tone }) => [places[mark], tone]));
    assert.deepEqual(view.hazards, hazards(view, view.level));
    for (const { key, tone } of vitalCells(view)) if (key !== "hp") assert.equal(tone, marked[key] ?? "", `${lvl} ${key}`);
  }
});

test("what is not known is two dashes without a colour", () => {
  const none = VITALS.map(() => ["--", ""]);
  const read = (view) => vitalCells(view).map(({ text, tone }) => [text, tone]);
  assert.deepEqual(read(viewOf(null)), none, "no fast record yet");
  assert.deepEqual(read(viewOf({ ...FINE, o2: 5 }, { in_game: false })), none, "not in game");
  assert.deepEqual(read(viewOf({ ...FINE, seen: NOW - 200_000 }, { seen: NOW - 200_000 })), none, "offline");
  assert.deepEqual(read(viewOf({})), none, "a record that says nothing about the body: no radiation and no intoxication either");
  assert.deepEqual(cellOf("bt", { ...FINE, bt: undefined }), ["--", ""]);
});

test("a number keeps to its column", () => {
  assert.deepEqual([99.994, 100, 2345.6, 12_000, 1_000_000].map((rad) => cellOf("rad", { ...FINE, rad })[0]), ["99.99", "100", "2346", "12k", "1000k"]);
  assert.equal(cellOf("hp", { ...FINE, hp: 0.4 })[0], "1", "a living sliver is not 0");
  assert.equal(cellOf("o2", { ...FINE, o2: 62.9 })[0], "62");
});

test("the spoken label names the readings that are not fine", () => {
  assert.equal(vitalsSpoken(viewOf(FINE)), "KESTREL: up");
  assert.equal(vitalsSpoken(viewOf({ ...FINE, hp: 34, o2: 8 }, { lvl: "low" })), "KESTREL: low, health 34 percent, oxygen 8 percent, bad");
  assert.equal(vitalsSpoken(viewOf({ ...FINE, bt: 33.5, rad: 1.2, tox: 2, food: 5, water: 10 })),
    "KESTREL: up, body temperature 33.5 degrees, radiation 1.20, intoxication 2 of 3, food 5 percent, water 10 percent");
  assert.equal(vitalsSpoken(viewOf(FINE, { in_game: false })), "KESTREL: not in game");
});

test("the layout is remembered, and anything else is the board", () => {
  assert.deepEqual(LAYOUTS, ["board", "vitals"]);
  assert.deepEqual([null, "", "cards", "constructor"].map(cleanLayout), ["board", "board", "board", "board"]);
  remember("vt.layout", "vitals");
  assert.equal(cleanLayout(recall("vt.layout")), "vitals");
  remember("vt.layout", null);
  assert.equal(cleanLayout(recall("vt.layout")), "board");
});

test("the records the board asks for are all that VITALS needs, your own row included", () => {
  for (const [shape, id] of [["squad", "s1"], ["platoon", "s2"], ["company", "s5"]]) {
    const op = cleanOp(demoOp(shape, NOW, NOW));
    const asked = [...new Set([...vitalsInterest(op, { kind: "squad", id }, DEMO_ME), ...rideInterest(op, [id], DEMO_ME, NOW)])];
    const loaded = cleanOp(onlyVitals(demoOp(shape, NOW, NOW), asked));
    for (const view of squadMembers(loaded, id, NOW).filter(({ live }) => live)) {
      assert.ok(view.hp !== undefined && vitalCells(view).every(({ key, text }) => text !== "--" || (key === "hp" && !showsHealth(view))), `${shape} ${view.handle}`);
    }
  }
});

test("the demo squad has someone past each of the two limits of health, oxygen and intoxication", () => {
  const seen = new Set();
  for (let secs = 0; secs < DEMO_LOOP_SECS; secs += 1) {
    const now = NOW + secs * 1000;
    for (const view of members(cleanOp(demoOp("squad", now, NOW)), now)) {
      for (const { key, tone } of vitalCells(view)) if (tone && ["up", "low", "critical"].includes(view.level)) seen.add(`${key} ${tone}`);
    }
  }
  const wanted = ["hp", "o2", "tox"].flatMap((key) => [`${key} warn`, `${key} bad`]);
  assert.deepEqual(wanted.filter((each) => !seen.has(each)), []);
});

test("the oxygen line has the colour of the O2 mark, and a count of ticks", () => {
  const cases = [[100, "100", "", 100], [31, "31", "", 31], [30, "30", "warn", 30], [10, "10", "bad", 10], [0, "0", "bad", 0]];
  for (const [o2, text, tone, value] of cases) {
    const view = viewOf({ ...FINE, o2 });
    assert.deepEqual(airCell(view), { key: "o2", text, tone, value }, String(o2));
    assert.equal(view.hazards.find(({ mark }) => mark === "O2")?.tone ?? "", tone);
  }
  const unknown = { key: "o2", text: "--", tone: "", value: undefined };
  assert.deepEqual(airCell(viewOf(null)), unknown);
  assert.deepEqual(airCell(viewOf(FINE, { in_game: false })), unknown);
  assert.deepEqual(airCell(viewOf({ ...FINE, seen: NOW - 200_000 }, { seen: NOW - 200_000 })), unknown);
});

test("your readout: the body's readings in order, with their units", () => {
  const read = (vitals, record) => ownCells(viewOf(vitals, record)).map(({ label, text, tone }) => [label, text, tone]);
  assert.deepEqual(read({ ...FINE, bt: 34, rad: 0.02, tox: 3 }),
    [["TEMP °C", "34.0", "warn"], ["RAD", "0.02", ""], ["TOX", "3", "bad"], ["FOOD %", "80", ""], ["WATER %", "60", ""]]);
  assert.deepEqual(read({ ...FINE, bt: undefined, water: undefined }).map(([label]) => label), ["RAD", "TOX", "FOOD %"], "only what is known");
  assert.deepEqual(read(null), []);
  assert.deepEqual(read(FINE, { in_game: false }), []);
});

test("your readout and the VITALS layout say the same of the same reading", () => {
  const view = viewOf({ ...FINE, bt: 41, rad: 2.4, tox: 2, food: 5, water: 15 });
  const same = vitalCells(view);
  for (const { key, text, tone } of ownCells(view)) assert.deepEqual({ text, tone }, (({ text: t, tone: c }) => ({ text: t, tone: c }))(same.find((cell) => cell.key === key)), key);
});

test("your panel shows a cell for each reading it has; a row has the oxygen line", (t) => {
  fakePage(t);
  const on = { pickRole() {}, claim() {}, join() {} };
  const [panel, row] = [createOwnPanel("a", on), createRow("a", on)];
  const draw = (view) => { for (const item of [panel, row]) updateMember(item, { view, trace: "" }, true); };
  const cells = () => panel.root.all("readout-cell").map((cell) => [cell.textContent, cell.dataset.tone ?? ""]);
  draw(viewOf({ ...FINE, o2: 20, tox: 3 }));
  assert.deepEqual(cells(), [["TEMP °C 37.0", ""], ["RAD 0.00", ""], ["TOX 3", "bad"], ["FOOD % 80", ""], ["WATER % 60", ""]]);
  const [air] = row.root.all("air");
  assert.deepEqual([air.textContent, air.dataset.tone, air.all("lit").length], ["O2 20%", "warn", 4]);
  draw(viewOf({ ...FINE, bt: undefined }));
  assert.equal(cells().length, 4);
  draw(viewOf(FINE, { in_game: false }));
  assert.deepEqual([cells(), air.textContent, air.all("lit").length, air.classList.contains("none")], [[], "O2 --", 0, true]);
});

test("the same Board health bar switches between HP, elapsed time and casualty labels", (t) => {
  fakePage(t);
  const row = createRow("a", {});
  const [health] = row.root.all("health");
  assert.equal(row.root.children.length, 6);
  assert.ok(health.contains(row.tag) && health.contains(row.clock));
  // A slower report can arrive before the fresh vitals. Keep 100% cached throughout.
  const draw = (lvl, st_at) => {
    updateMember(row, { view: viewOf(FINE, { lvl, st_at }), trace: "" }, false);
    return [row.pct.hidden ? "" : row.pct.textContent, row.pips.hidden,
      row.tag.hidden ? "" : row.tag.textContent, row.clock.hidden ? "" : row.time.textContent];
  };
  const full = ["100%", false, "", ""];
  assert.deepEqual(draw("up"), full);
  assert.deepEqual(draw("down"), ["", true, "Down", ""]);
  assert.deepEqual(draw("down", NOW - 72_000), ["", true, "", "1:12"]);
  assert.deepEqual(draw("dead", NOW - 72_000), ["", true, "Dead", ""]);
  assert.equal(row.air.hidden, true);
  assert.deepEqual(draw("up"), full);
  assert.equal(row.air.hidden, false);
});

test("your panel and the VITALS layout never show an old health number beside down or dead", (t) => {
  fakePage(t);
  const on = { pickRole() {}, claim() {}, join() {}, card() {} };
  const [panel, row] = [createOwnPanel("a", on), createVitalsRow("a", on)];
  const read = (lvl) => {
    const view = viewOf(FINE, { lvl });
    updateMember(panel, { view, trace: "" }, false);
    updateVitalsRow(row, { view, trace: "" }, false);
    return [panel.tag.textContent, panel.pct.textContent, panel.pips.all("lit").length, row.cells[0].value.textContent, row.cells[1].value.textContent];
  };
  assert.deepEqual(read("up"), ["Up", "100%", 20, "100", "98"]);
  assert.deepEqual(read("down"), ["Down", "--", 0, "--", "98"]);
  assert.deepEqual(read("dead"), ["Dead", "--", 0, "--", "98"]);
  assert.deepEqual(read("low"), ["Low", "100%", 20, "100", "98"]);
});

test("your marks that do not fit are counted, with their names, and the most urgent stay", (t) => {
  fakePage(t);
  const panel = createOwnPanel("a", { pickRole() {}, claim() {}, join() {} });
  const all = viewOf({ ...FINE, o2: 5, rad: 1, bt: 30, tox: 2, food: 5, water: 5 });
  const draw = () => updateMember(panel, { view: all, trace: "" }, true);
  const [marks] = panel.root.all("marks");
  const [more] = panel.root.all("marks-more");
  draw();
  assert.deepEqual([marks.children.length, more.textContent], [6, ""], "all of them where there is room");
  // Whoever has no room stands on a second line, which is cut off; the count takes the room of one more.
  Object.assign(marks, { clientHeight: 22, offsetTop: 0 });
  const lines = (fits) => marks.children.forEach((mark, i) => Object.defineProperty(mark, "offsetTop", { configurable: true, get: () => (i < fits - (more.textContent ? 1 : 0) ? 0 : 26) }));
  lines(4);
  draw();
  assert.deepEqual([more.textContent, more.title], ["+3", "Intoxication 2 of 3 · Water 5% · Food 5%"]);
  lines(9);
  draw();
  assert.equal(more.textContent, "", "room again");
});

test("the demo's you has a warn and a bad cell in the readout at one moment", () => {
  const moments = Array.from({ length: DEMO_LOOP_SECS }, (_, secs) => {
    const now = NOW + secs * 1000;
    return ownCells(members(cleanOp(demoOp("squad", now, NOW)), now).find(({ uid }) => uid === DEMO_ME)).map(({ tone }) => tone);
  });
  assert.ok(moments.some((tones) => tones.includes("warn") && tones.includes("bad")));
  assert.ok(moments.filter((tones) => tones.every((tone) => !tone)).length > DEMO_LOOP_SECS / 2, "and most of the time it is calm");
});
