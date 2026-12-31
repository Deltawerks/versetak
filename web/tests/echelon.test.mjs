import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calmLine, cardLayout, cardMission, chipNumber, companyLayout, exceptionLine, healthWords, moreLine, pipFill, pipLayout, rowsShown, pipText, shardsText, shortWhere, stripNumbers, tickerLine, tickerSlots, unitTone,
} from "../echelon.js";
import { demoOp } from "../demo.js";
import { casualties, cleanOp, companySummary, members } from "../op.js";
import { setPeople, makePeople } from "../views/unit-parts.js";
import { fakePage } from "./fake-dom.mjs";

test("pipLayout: one row up to 12, two rows beyond, never fewer than six columns", () => {
  const layout = (count) => Object.values(pipLayout(count));
  assert.deepEqual(layout(0), [1, 6]);
  assert.deepEqual(layout(2), [1, 6]);
  assert.deepEqual(layout(9), [1, 9]);
  assert.deepEqual(layout(12), [1, 12]);
  assert.deepEqual(layout(13), [2, 7]);
  assert.deepEqual(layout(50), [2, 25]);
});

test("cardLayout: four cards in a row, a second row from the fifth on", () => {
  const layout = (squads) => Object.values(cardLayout(squads));
  assert.deepEqual([0, 2, 3, 4, 5, 8].map(layout), [[1, 1], [2, 1], [3, 1], [4, 1], [4, 2], [4, 2]]);
});

test("companyLayout: three panels in a row, a second row from the fourth on, and every tile has a place", () => {
  assert.deepEqual([2, 3, 4, 6].map((platoons) => companyLayout(platoons, 3)).map(({ columns, rows }) => [columns, rows]), [[2, 1], [3, 1], [3, 2], [3, 2]]);
  const tiles = (platoons, squads) => (({ tileColumns, tileRows, tile }) => [tileColumns, tileRows, tile])(companyLayout(platoons, squads));
  assert.deepEqual(tiles(2, 4), [1, 4, "wide"], "as before the larger sizes");
  assert.deepEqual(tiles(3, 5), [2, 3, "narrow"]);
  assert.deepEqual([tiles(4, 2), tiles(4, 3), tiles(4, 4), tiles(6, 8)], [[1, 2, "wide"], [1, 3, "flat"], [2, 2, "narrow"], [2, 4, "flat"]]);
  for (let platoons = 2; platoons <= 6; platoons += 1) {
    for (let squads = 2; squads <= 8; squads += 1) {
      const { columns, rows, tileColumns, tileRows } = companyLayout(platoons, squads);
      assert.ok(columns * rows >= platoons && tileColumns * tileRows >= squads, `${platoons} x ${squads}`);
    }
  }
});

test("pipFill: the health step while someone is up, low or critical; every other state has its own look", () => {
  for (const level of ["up", "low", "critical"]) {
    for (const hb of [0, 1, 2, 3, 4, 5]) assert.equal(pipFill({ level, hb }), hb);
    assert.equal(pipFill({ level, hb: undefined }), null, "a program that does not send it");
  }
  for (const level of ["down", "dead", "unknown", "notingame", "offline"]) assert.equal(pipFill({ level, hb: 3 }), null, level);
});

test("healthWords: the step in words, only when the record carries it", () => {
  assert.equal(healthWords({ level: "up", hb: 3 }), ", health 3 of 5");
  assert.equal(healthWords({ level: "critical", hb: 0 }), ", health 0 of 5");
  assert.equal(healthWords({ level: "up" }), "");
  assert.equal(healthWords({ level: "offline", hb: 3 }), "", "their last health is not their health");
});

test("rowsShown: everyone when they fit, else whole rows with room for the line under them", () => {
  const room = (count, height) => rowsShown(count, { height, row: 34, line: 22 });
  assert.equal(room(9, 306), 9);
  assert.equal(room(9, 305.4), 9, "fractions of a pixel");
  assert.equal(room(10, 306), 8);
  assert.equal(room(12, 306), 8);
  assert.equal(room(5, 30), 1, "never none");
  assert.equal(rowsShown(12, { height: 0, row: 0, line: 22 }), 12, "not drawn yet");
});

test("moreLine: how many are out of sight, and in red with their number when some of them are down", () => {
  const views = ["up", "down", "up", "up", "dead", "down", "critical", "down"].map((level) => ({ level }));
  assert.deepEqual(moreLine(views, 8), { text: "", alarm: false });
  assert.deepEqual(moreLine(views, 5), { text: "+3 more · 2 down", alarm: true });
  assert.deepEqual(moreLine(views, 7), { text: "+1 more · 1 down", alarm: true });
  assert.deepEqual(moreLine(views.slice(0, 5), 2), { text: "+3 more", alarm: false }, "the one who is down is in sight");
  assert.deepEqual(moreLine(views.slice(0, 5), 3, 2), { text: "+2 more · 1 down", alarm: true }, "after scrolling the first ones are out of sight");
});

test("a pip carries its fill, and loses it with the health step", (t) => {
  fakePage(t);
  const people = makePeople(document.createElement("div"), () => {});
  const fills = (...steps) => {
    const roster = Object.fromEntries(steps.map((hb, i) => [`u${i}`, { handle: `U${i}`, lvl: "up", in_game: true, seen: 1_800_000_000_000, hb }]));
    setPeople(people, members(cleanOp({ meta: { shape: "squad" }, roster }), 1_800_000_000_000), null);
    return people.root.all("pip").map(({ dataset }) => dataset.fill);
  };
  assert.deepEqual(fills(0, 1, 2, 3, 4, 5, 6).map(String), ["0", "1", "2", "3", "4", "5", "undefined"]);
  assert.deepEqual(fills(undefined, 4).map(String), ["undefined", "4"]);
  assert.deepEqual(people.root.all("pip").map((pip) => pip.getAttribute("aria-label")), ["U0: Up. Details", "U1: Up, health 4 of 5. Details"]);
});

test("pipText: callsign and state", () => {
  assert.equal(pipText({ handle: "KESTREL", level: "notingame" }), "KESTREL: Not in game");
  assert.equal(pipText({ handle: "KESTREL", level: "notingame", gl: "notel", ch: "PTU" }), "KESTREL: Not in game · Game Telemetry is off in PTU");
});

test("unitTone: the worst level that needs attention; dead and away do not", () => {
  const tone = (...levels) => unitTone(levels.map((level) => ({ level })));
  assert.equal(tone("up", "low", "critical", "down"), "down");
  assert.equal(tone("low", "critical", "dead"), "critical");
  assert.equal(tone("up", "low"), "low");
  assert.equal(tone("up", "dead", "offline", "notingame", "unknown"), "");
  assert.equal(tone(), "");
});

test("exceptionLine: two names at most, then how many more; a clock only for whoever is down", () => {
  const down = (handle, downSecs) => ({ uid: handle.toLowerCase(), handle, level: "down", downSecs });
  const crit = (handle) => ({ uid: handle.toLowerCase(), handle, level: "critical", downSecs: null });
  assert.deepEqual(exceptionLine([]), { parts: [], more: "" });
  assert.deepEqual(exceptionLine([down("KESTREL", 42), crit("MOROZ")]), {
    parts: [{ uid: "kestrel", tag: "Down", handle: "KESTREL", time: "0:42" }, { uid: "moroz", tag: "Crit", handle: "MOROZ", time: "" }], more: "",
  });
  assert.equal(exceptionLine([down("A", 9), down("B", null), crit("C"), crit("D")]).more, "+2");
  const one = exceptionLine([down("A", 9), crit("C")], 1);
  assert.deepEqual([one.parts.map(({ handle }) => handle), one.more], [["A"], "+1"], "a tile with room for one");
  assert.equal(exceptionLine([down("A", null)]).parts[0].time, "", "an unknown start has no clock");
});

test("calmLine and cardMission leave out what is not known", () => {
  assert.equal(calmLine({ place: "Lorville", mission: { objective: "Hold" } }), "Lorville · Hold");
  assert.equal(calmLine({ place: null, mission: { objective: "Hold" } }), "Hold");
  assert.equal(calmLine({ place: "Lorville", mission: null }), "Lorville");
  assert.equal(calmLine({ place: null, mission: null }), "");
  assert.deepEqual(cardMission({ objective: "", title: "Escort", done: 1, total: 4 }), { text: "Escort", count: "1/4" });
  assert.deepEqual(cardMission({ objective: "Go", title: "Escort", done: 0, total: 0 }), { text: "Go", count: "" });
  assert.deepEqual(cardMission(null), { text: "", count: "" });
});

test("tickerSlots: as many as fit, never none", () => {
  assert.equal(tickerSlots(95, 23), 4);
  assert.equal(tickerSlots(46, 23), 2);
  assert.equal(tickerSlots(10, 23), 1);
  assert.equal(tickerSlots(0, 23), 1);
  assert.equal(tickerSlots(0, 0), 1);
});

test("tickerLine: the first ones, how many more, and the dead", () => {
  const down = ["A", "B", "C"].map((handle, i) => ({ uid: handle, handle, squad: i ? "ALPHA" : "", place: "Ruin Station", downSecs: 42 }));
  assert.deepEqual(tickerLine({ down, dead: 2 }, 2), {
    shown: [
      { uid: "A", handle: "A", rest: "Ruin Station", time: "0:42" },
      { uid: "B", handle: "B", rest: "ALPHA · Ruin Station", time: "0:42" },
    ],
    more: "+1", hidden: "C", dead: "Dead 2",
  });
  const all = tickerLine({ down, dead: 0 }, 3);
  assert.deepEqual([all.shown.map(({ handle }) => handle), all.more, all.hidden, all.dead], [["A", "B", "C"], "", "", ""]);
  assert.deepEqual(tickerLine({ down: [], dead: 0 }, 3), { shown: [], more: "", hidden: "", dead: "" });
});

test("strip: the numbers in order, red only for someone down; shards only when split", () => {
  const numbers = stripNumbers({ text: "44/50", down: 2, dead: 1, away: 3 });
  assert.deepEqual(numbers.map(({ label, value, alarm }) => [label, value, alarm]),
    [["Strength", "44/50", false], ["Down", "2", true], ["Dead", "1", false], ["Away", "3", false]]);
  assert.equal(stripNumbers({ text: "1/1", down: 0, dead: 0, away: 0 })[1].alarm, false);
  assert.equal(shardsText({ count: 1 }), "");
  assert.equal(shardsText({ count: 2 }), "2 shards");
});

test("shortWhere: a few words, and the state when that is what matters", () => {
  const view = { level: "up", loco: "on_foot", place: ["Stanton", "microTech", "New Babbage"], ship: "", where: { text: "microTech › New Babbage" }, seenSecs: 200 };
  assert.equal(shortWhere(view), "New Babbage");
  assert.equal(shortWhere({ ...view, place: [] }), "");
  assert.equal(shortWhere({ ...view, ship: "x", where: { text: "AT Carrack" } }), "AT Carrack");
  assert.equal(shortWhere({ ...view, loco: "eva", ship: "x" }), "EVA · New Babbage");
  assert.equal(shortWhere({ ...view, level: "dead", ship: "x" }), "Dead · New Babbage");
  assert.equal(shortWhere({ ...view, level: "offline" }), "Offline · last seen 3:20 ago");
  assert.equal(shortWhere({ ...view, level: "notingame" }), "Not in game");
  assert.equal(shortWhere({ ...view, level: "notingame", gl: "wait", ch: "HOTFIX" }), "Not in game · waiting for the game");
});

test("chipNumber: health, or the clock while down", () => {
  assert.equal(chipNumber({ level: "up", downSecs: null }, "86%"), "86%");
  assert.equal(chipNumber({ level: "down", downSecs: 42 }, "0%"), "0:42");
  assert.equal(chipNumber({ level: "down", downSecs: null }, "0%"), "");
  for (const level of ["low", "critical"]) assert.equal(chipNumber({ level, downSecs: null }, "15%"), "15%");
  for (const level of ["dead", "unknown", "offline", "notingame"]) assert.equal(chipNumber({ level, downSecs: null }, "100%"), "", level);
});

test("the demo company needs no fast record: a tile's words come from the slow ones", () => {
  const raw = demoOp("company", 1_800_000_030_000, 1_800_000_000_000);
  const words = (op) => {
    const { platoons, views } = companySummary(op, 1_800_000_030_000, null);
    return [platoons.flatMap(({ squads }) => squads.map((squad) => [exceptionLine(squad.exceptions), calmLine(squad), unitTone(squad.views)])), casualties(views, op)];
  };
  assert.deepEqual(words(cleanOp({ ...raw, vitals: {} })), words(cleanOp(raw)));
});
