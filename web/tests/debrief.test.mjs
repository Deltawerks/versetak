import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanOp, members, newOpPlan } from "../op.js";
import { clockTime, newDebrief, debriefCounts, debriefStep, debriefSummary, debriefTasks, debriefText, eventText, isRecent, oldCopies, readDebrief, sinceText } from "../debrief.js";
import { mergeTasks } from "../attendance.js";
import { recallInTab, rememberInTab } from "../memory.js";

const T0 = 1_800_000_000_000;

/** The contracts for an org, without what is for the merge alone. */
const tasksOf = (...rest) => debriefTasks(...rest).map(({ live, ...task }) => task);

/** Plays `[second, { uid: [slow, fast] }]` frames. The state goes through JSON each time, as a page that stores it would do. */
function play(frames, state = newDebrief(T0)) {
  for (const [secs, people] of frames) {
    const now = T0 + secs * 1000;
    const pick = (fn) => Object.fromEntries(Object.entries(people).flatMap(([uid, p]) => (fn(uid, p) ? [[uid, fn(uid, p)]] : [])));
    const op = cleanOp({
      ...newOpPlan("platoon"),
      roster: pick((uid, [slow]) => ({ handle: uid.toUpperCase(), lvl: "up", in_game: true, seen: now, place: ["Stanton", "Lorville"], ...slow })),
      assign: pick(() => ({ unit: "s1" })),
      vitals: pick((uid, [, fast]) => fast && { seen: now, ...fast }),
    });
    const before = JSON.stringify(state);
    const next = debriefStep(state, op, now);
    assert.equal(JSON.stringify(state), before, "the given state is not changed");
    state = JSON.parse(JSON.stringify(next));
    assert.deepEqual(state, next, "the state survives JSON");
  }
  return state;
}
const summary = (frames, end = 100) => debriefSummary(play(frames), T0 + end * 1000);
const up = [{}];
const down = [{ lvl: "down" }];
const dead = [{ lvl: "dead" }];
const away = [{ in_game: false }];
const kinds = (result) => result.events.map((event) => event.kind);

test("a down and up cycle", () => {
  const result = summary([[0, { a: up, b: up }], [10, { a: down, b: up }], [40, { a: down, b: up }], [52, { a: up, b: up }]]);
  assert.equal(result.secs, 100);
  assert.deepEqual(result.rows, [{ uid: "a", handle: "A", squad: "ALPHA", downs: 1, downSecs: 42, deaths: 0, lowestHp: null }]);
  assert.deepEqual(result.events, [
    { at: T0 + 10_000, secs: 10, kind: "down", handle: "A", squad: "ALPHA", place: "Lorville" },
    { at: T0 + 52_000, secs: 52, kind: "up", handle: "A", squad: "ALPHA", afterSecs: 42 },
  ]);
});

test("a death, from down or at once; a respawn is silent", () => {
  const result = summary([[0, { a: up, b: up }], [5, { a: down, b: dead }], [15, { a: dead, b: dead }], [30, { a: up, b: up }]]);
  assert.deepEqual(result.rows.map((r) => [r.uid, r.downs, r.downSecs, r.deaths]), [["a", 1, 10, 1], ["b", 0, 0, 1]]);
  assert.deepEqual(kinds(result), ["down", "dead", "dead"]);
});

test("a first sighting is silent, whatever the level", () => {
  const result = summary([[0, { a: down, b: dead }], [10, { a: down, b: dead }]]);
  assert.deepEqual(kinds(result), []);
  assert.deepEqual(result.rows.map((r) => [r.uid, r.downs, r.downSecs]), [["a", 1, 10]], "it counts as one time down, from when it was seen");
  const later = summary([[0, { a: down }], [10, { a: up }]]);
  assert.deepEqual(later.events.map((e) => [e.kind, e.afterSecs]), [["up", null]], "nobody saw it start, so no time is claimed");
});

test("offline while down stops the clock and repeats nothing", () => {
  const frames = [[0, { a: up }], [10, { a: down }], [20, { a: down }], [21, { a: away }], [60, { a: away }], [61, { a: down }], [66, { a: down }]];
  const still = summary(frames);
  assert.deepEqual([kinds(still), still.rows[0].downs, still.rows[0].downSecs], [["down"], 1, 15]);
  const back = summary([...frames, [70, { a: up }]]);
  assert.deepEqual([kinds(back), back.events[1].afterSecs], [["down", "up"], null]);
});

test("gone from the op, or without data, is like offline", () => {
  const gone = summary([[0, { a: up }], [10, { a: down }], [20, {}], [50, { a: down }], [55, { a: down }]]);
  assert.deepEqual([kinds(gone), gone.rows[0].downSecs], [["down"], 5]);
  const blind = summary([[0, { a: up }], [10, { a: down }], [20, { a: [{ lvl: "unknown" }] }], [50, { a: down }]]);
  assert.deepEqual([kinds(blind), blind.rows[0].downSecs], [["down"], 0]);
});

test("going down while offline is told on return", () => {
  assert.deepEqual(kinds(summary([[0, { a: up }], [10, { a: away }], [20, { a: down }]])), ["down"]);
});

test("lowest health only from the fast record; a row needs something to have happened", () => {
  const hp = (value) => [{}, { hp: value }];
  const result = summary([[0, { a: hp(90), b: hp(90), c: up }], [1, { a: hp(12.5), b: hp(80), c: up }], [2, { a: hp(70), b: up, c: up }]]);
  assert.deepEqual(result.rows.map((r) => [r.uid, r.lowestHp]), [["a", 12.5]]);
  const stale = play([[0, { a: hp(90) }], [1, { a: [{ in_game: false }, { hp: 0 }] }]]);
  assert.equal(stale.members.a.lowestHp, 90, "a menu's numbers do not count");
});

const on = (o, n, extra = {}) => [{ ct: { id: "c1", t: "ESCORT", o, n, m: 3, ...extra } }];

test("objective changes and completion, once each", () => {
  const result = summary([
    [0, { a: on("Fly", 0) }], [1, { a: on("Land", 1) }], [2, { a: on("Land", 1) }], [3, { a: away }], [4, { a: on("Land", 1) }],
    [5, { a: on("Load", 2) }], [6, { a: on("Load", 3) }], [7, { a: on("Load", 3) }],
  ]);
  assert.deepEqual(result.events.map(({ kind, squad, title, objective }) => [kind, squad, title, objective]), [
    ["objective", "ALPHA", "ESCORT", "Land"], ["objective", "ALPHA", "ESCORT", "Load"], ["complete", "ALPHA", "ESCORT", undefined],
  ]);
  assert.deepEqual(result.rows, []);
});

test("another contract, one first seen complete, and a member lagging behind are silent", () => {
  assert.deepEqual(kinds(summary([[0, { a: on("Fly", 0) }], [1, { a: on("Dig", 1, { id: "c2", t: "MINE" }) }]])), []);
  assert.deepEqual(kinds(summary([[0, { a: on("Fly", 3) }], [1, { a: on("Fly", 3) }]])), []);
  assert.deepEqual(kinds(summary([[0, { a: on("Fly", 1) }], [1, { a: on("Land", 2) }], [2, { a: on("Fly", 1) }], [3, { a: on("Land", 2) }]])), ["objective"]);
  assert.deepEqual(kinds(summary([[0, { a: on("", 0, { m: 0 }) }], [1, { a: on("", 0, { m: 0 }) }]])), [], "no total, no completion");
});

test("the timeline keeps the newest 200 events, oldest first", () => {
  // Up and down by turns, slowly enough that all of it is told.
  const frames = Array.from({ length: 251 }, (_, i) => [i * 15, { a: i % 2 ? down : up }]);
  const { events, rows } = summary(frames, 251 * 15);
  assert.equal(events.length, 200);
  assert.deepEqual([events[0].secs, events.at(-1).secs], [51 * 15, 250 * 15]);
  assert.equal(rows[0].downs, 125, "the totals still count everything");
});

/** Plays one record that flips four times a second for so many seconds, beside whoever else does something at a second of their own. */
function flood(secs, others = () => ({})) {
  return play(Array.from({ length: secs * 4 }, (_, i) => [i / 4, { eve: i % 2 ? down : up, ...others(i / 4) }]));
}

test("somebody who flips between up and down fills nothing: six of it, then one line, and their own count goes on", () => {
  const state = flood(120, (at) => ({ a: at < 10 ? up : at < 90 ? down : up }));
  const { events, rows, cut } = debriefSummary(state, T0 + 120_000);
  const eve = events.filter(({ handle }) => handle === "EVE");
  assert.deepEqual([eve.length, eve.filter(({ kind }) => kind === "more").length, eve.at(-1).kind], [7, 1, "more"]);
  assert.deepEqual(events.filter(({ handle }) => handle === "A").map(({ kind, secs }) => [kind, secs]), [["down", 10], ["up", 90]]);
  assert.deepEqual([rows.find(({ uid }) => uid === "eve").downs, cut], [240, false]);
  assert.equal(eventText(eve.at(-1)), "EVE went up and down too often: some of it is left out");
  // Quiet for a minute, and then they are told again.
  const calm = play([[200, { eve: up }], [201, { eve: down }]], play([[121, { eve: up }]], state));
  assert.equal(calm.events.at(-1).kind, "down");
});

test("a pace just over the limit is one line too, not one after the other", () => {
  const state = play(Array.from({ length: 200 }, (_, i) => [i * 8.7, { eve: i % 2 ? down : up }]));
  assert.equal(state.events.filter(({ kind }) => kind === "more").length, 1);
});

test("a real firefight is listed in full: eight people go down, get up, go down again and die within a minute", () => {
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const all = (record) => Object.fromEntries(names.map((name) => [name, record]));
  const { events } = summary([[0, all(up)], [5, all(down)], [15, all(up)], [25, all(down)], [35, all(up)], [45, all(down)], [55, all(dead)]], 60);
  assert.deepEqual([events.length, events.filter(({ kind }) => kind === "more").length], [48, 0]);
});

test("somebody alone in a squad whose contract changes all the time is one line as well", () => {
  const state = play(Array.from({ length: 300 }, (_, i) => [i / 4, { eve: on(`Step ${i}`, 0) }]));
  assert.deepEqual([state.events.length, eventText(state.events.at(-1))], [7, "ALPHA changed contracts too often: some of it is left out"]);
});

test("whoever flips every twelve seconds for an hour, alone or three together, does not push out what the others did", () => {
  const mates = { 30: { b: down }, 90: { b: up }, 1800: { a: down }, 1860: { a: up }, 3000: { b: dead } };
  for (const flippers of [["eve"], ["eve", "mal", "zed"]]) {
    let people = { a: up, b: up };
    const { events, cut, rows } = summary(Array.from({ length: 300 }, (_, i) => {
      const at = i * 12;
      for (const [secs, change] of Object.entries(mates)) if (Number(secs) <= at) people = { ...people, ...change };
      return [at, { ...people, ...Object.fromEntries(flippers.map((name) => [name, i % 2 ? down : up])) }];
    }), 3600);
    assert.deepEqual([events.length, cut, rows.find(({ uid }) => uid === "eve").downs], [200, true, 150]);
    const names = flippers.map((name) => name.toUpperCase());
    assert.deepEqual(events.filter(({ handle }) => !names.includes(handle)).map(({ handle, kind }) => `${handle} ${kind}`), ["B down", "B up", "A down", "A up", "B dead"]);
    assert.ok(events.every(({ secs }, i) => !i || secs >= events[i - 1].secs));
    assert.ok(!("by" in events[0]));
  }
});

test("a long op of five players: the list has all of them, from the first minutes to the last, and says that some was left out", () => {
  // How many seconds each stays up and down by turns: some are in every fight, some hardly ever.
  const paces = { a: 40, b: 60, c: 90, d: 300, e: 900 };
  const secs = 2 * 3600;
  const state = play(Array.from({ length: secs / 10 }, (_, i) => [i * 10, Object.fromEntries(Object.entries(paces).map(([name, pace]) => [name, Math.floor((i * 10 + pace - 20) / pace) % 2 ? down : up]))]));
  const result = debriefSummary(state, T0 + secs * 1000);
  const { events } = result;
  assert.equal(events.length, 200);
  assert.deepEqual([...new Set(events.map(({ handle }) => handle))].sort(), ["A", "B", "C", "D", "E"]);
  assert.ok(events[0].secs < 300 && events.at(-1).secs > secs - 60, `${events[0].secs} to ${events.at(-1).secs}`);
  for (const name of ["D", "E"]) assert.equal(events.filter(({ handle }) => handle === name).length, Math.floor((secs - 10 + paces[name.toLowerCase()] - 20) / paces[name.toLowerCase()]), `all of ${name}`);
  assert.ok(result.cut && debriefText(result, "").includes("Earlier events are left out."));
});

test("a debrief kept before events said whose they are is thinned by the name in them", () => {
  const event = (handle, i) => ({ at: T0 + i, kind: "down", handle, squad: "ALPHA", place: "" });
  const state = { ...play([[0, { a: up }]]), events: [event("A", 0), ...Array.from({ length: 199 }, (_, i) => event("EVE", i + 1))] };
  const { events } = play([[10, { a: down }]], state);
  assert.deepEqual([events.length, events[0].handle, events.at(-1).handle], [200, "A", "A"]);
});

test("two languages: the debrief and the org's record have the contract, its count and its end", () => {
  const at = (n) => ({ a: on("Fliege", n, { t: "Eskorte" }), b: on("Fly", n, { t: "Escort" }) });
  const state = play([[0, at(0)], [1, at(1)], [2, at(3)]]);
  assert.deepEqual(state.events.map(eventText), ["ALPHA contract complete: Eskorte"]);
  assert.deepEqual(tasksOf(state, cleanOp(newOpPlan("platoon"))), [{ u: "ALPHA", t: "Eskorte", n: 3, c: true }]);
});

test("a debrief whose pace was damaged in the browser goes on", () => {
  for (const pace of [7, "x", [1], { "member a": 5 }, { "member a": { at: "x" } }, { "member a": { at: [null, "x"], cut: 1 } }]) {
    const state = readDebrief(JSON.stringify({ ...play([[0, { a: up }]]), pace }));
    assert.equal(play([[1, { a: down }]], state).events.length, 1, JSON.stringify(pace));
  }
});

test("a clock set back never takes time away", () => {
  const result = summary([[0, { a: up }], [10, { a: down }], [5, { a: down }], [8, { a: up }]], -4);
  assert.deepEqual([result.secs, result.rows[0].downSecs], [0, 3]);
});

test("the text for the clipboard", () => {
  const result = summary([
    [0, { a: [{}, { hp: 100 }], b: up }], [65, { a: [{ lvl: "down" }, { hp: 0 }], b: up }], [70, { a: up, b: dead }], [71, { b: on("Land", 0) }], [72, { b: on("Go", 1) }],
  ], 754);
  assert.equal(debriefText(result, "NIGHT RUN"), [
    "NIGHT RUN · debrief · 12:34", "",
    "A (ALPHA): down 1x, 0:05 in total · lowest health 0%",
    "B (ALPHA): dead 1x", "",
    "1:05  A down · ALPHA · Lorville",
    "1:10  A up after 0:05",
    "1:10  B dead · ALPHA",
    "1:12  ALPHA objective: Go",
  ].join("\n"));
  assert.equal(debriefText(debriefSummary(newDebrief(T0), T0), ""), "VerseTAK op · debrief · 0:00\n\nNobody went down.");
  assert.equal(eventText({ kind: "up", handle: "A", afterSecs: null }), "A back up");
  assert.equal(eventText({ kind: "complete", squad: "ALPHA", title: "ESCORT" }), "ALPHA contract complete: ESCORT");
});

const noId = (o, n) => on(o, n, { id: "" });

test("a finished contract stays finished when an older record is read", () => {
  const mate = on("Load", 2);
  const table = summary([[0, { a: mate, b: mate }], [1, { a: mate, b: on("Done", 3) }], [2, { a: mate, b: away }], [3, { a: mate, b: on("Done", 3) }]]);
  assert.deepEqual(kinds(table).filter((kind) => kind === "complete"), ["complete"]);
  assert.deepEqual(kinds(table), ["complete"], "two who are divided on the objective have none");
  // Without the other's record nothing is older or newer, so the leader coming back must be silent as well.
  const alone = summary([[0, { a: mate }], [1, { a: on("Load", 3) }], [2, { a: away }], [3, { a: mate }], [4, { a: on("Load", 3) }]]);
  assert.deepEqual(kinds(alone), ["complete"]);
  const between = summary([[0, { a: mate }], [1, { a: on("Load", 3) }], [2, { a: on("Dig", 0, { id: "c2", t: "MINE" }) }], [3, { a: mate }], [4, { a: on("Load", 3) }]]);
  assert.deepEqual(kinds(between), ["complete"], "nor after another contract in between");
});

test("the leader who finished it drops out and returns", () => {
  const lead = (record) => ({ record, assign: { lead: "squad" } });
  let state = newDebrief(T0);
  const steps = [[on("Load", 2), true], [on("Load", 3), true], [on("Load", 3), false], [on("Load", 3), true]];
  steps.forEach(([[slow], there], i) => {
    const now = T0 + i * 1000;
    const { record, assign } = lead({ handle: "A", lvl: "up", in_game: there, seen: now, ...slow });
    const mate = { handle: "B", lvl: "up", in_game: true, seen: now, ...on("Load", 1)[0] };
    state = debriefStep(state, cleanOp({ ...newOpPlan("squad"), roster: { a: record, b: mate }, assign: { a: assign } }), now);
  });
  assert.deepEqual(state.events.map(({ kind }) => kind), ["complete"]);
});

test("without an id, a count that drops is a new run of the contract", () => {
  const again = summary([[0, { a: noId("Load", 2) }], [1, { a: noId("Fly", 0) }], [2, { a: noId("Land", 1) }], [3, { a: noId("Land", 3) }], [4, { a: noId("Land", 3) }]]);
  assert.deepEqual(again.events.map(({ kind, objective }) => [kind, objective]), [["objective", "Fly"], ["objective", "Land"], ["complete", undefined]]);
  const twice = summary([[0, { a: noId("Fly", 0) }], [1, { a: noId("Fly", 3) }], [2, { a: noId("Fly", 0) }], [3, { a: noId("Fly", 3) }]]);
  assert.deepEqual(kinds(twice), ["complete", "objective", "complete"]);
  const mixed = summary([[0, { a: on("Load", 2) }], [1, { a: noId("Fly", 0) }], [2, { a: on("Load", 2) }]]);
  assert.deepEqual(kinds(mixed), [], "an id on one of the two makes it an older record");
});

test("someone first seen already down reads as down once, never as an empty line", () => {
  const text = (frames) => debriefText(summary(frames), "OP").split("\n")[2];
  assert.equal(text([[0, { a: down }], [10, { a: down }]]), "A (ALPHA): down 1x, 0:10 in total");
  assert.equal(text([[0, { a: down }], [0.4, { a: up }]]), "A (ALPHA): down 1x, 0:00 in total");
  assert.equal(text([[0, { a: up }], [1, { a: down }], [1.4, { a: up }]]), "A (ALPHA): down 1x, 0:00 in total");
});

test("a long gap between two steps is not one long spell", () => {
  const slowOnly = summary([[0, { a: up }], [1, { a: down }], [3601, { a: down }], [3605, { a: up }]], 4000);
  assert.deepEqual([slowOnly.rows[0].downSecs, slowOnly.events.at(-1).afterSecs], [154, null], "at most 150 s with the slow record");
  const hurt = [{ lvl: "down" }, { hp: 0 }];
  const withVitals = summary([[0, { a: hurt }], [3600, { a: hurt }]], 4000);
  assert.equal(withVitals.rows[0].downSecs, 25, "and 25 s with the fast one");
});

test("the dialog's line: since when, and for how long", () => {
  const start = new Date(2026, 11, 22, 21, 14, 30).getTime();
  assert.equal(clockTime(new Date(2026, 0, 1, 7, 5).getTime()), "07:05");
  assert.equal(sinceText(start, 5530), "Since 21:14 in this browser · 1:32:10");
  assert.equal(sinceText(start, 59), "Since 21:14 in this browser · 0:59");
});

test("readDebrief: what was kept comes back, anything else is nothing", () => {
  const state = newDebrief(5);
  assert.deepEqual(readDebrief(JSON.stringify(state)), state);
  for (const text of [null, "", "{", "null", "[]", "{}", '{"startedAt":1,"at":2,"members":{},"contracts":{}}']) assert.equal(readDebrief(text), null);
});

test("a timeline that has dropped its beginning says so", () => {
  const full = { ...newDebrief(T0), events: Array.from({ length: 199 }, () => ({ at: T0, kind: "complete", squad: "ALPHA", title: "X" })) };
  const people = (lvl) => ({ a: [{ lvl }] });
  const one = play([[1, people("up")], [2, people("down")]], full);
  assert.equal(debriefSummary(one, T0).cut, false);
  assert.doesNotMatch(debriefText(debriefSummary(one, T0), "OP"), /Earlier/);
  const two = play([[3, people("up")]], one);
  assert.equal(two.events.length, 200);
  const later = play([[4, people("up")]], two);
  assert.match(debriefText(debriefSummary(later, T0), "OP"), /\n\nEarlier events are left out\.\n0:00  ALPHA contract complete: X/);
});

test("without storage the debrief is kept in memory", () => {
  rememberInTab("test.debrief", "kept");
  assert.equal(recallInTab("test.debrief"), "kept");
  assert.equal(recallInTab("test.other"), null);
});

test("the debrief keeps every identity's own record, whatever is shown", () => {
  const named = (extra) => [{ handle: "KESTREL", ...extra }];
  const old = named({ lvl: "down", seen: T0 + 10_000 });
  const frames = [[0, { old: named() }], [10, { old: named({ lvl: "down" }) }]];
  // The program comes back as somebody new; the fast record of the first identity is loaded and dropped with the view.
  for (let secs = 30; secs <= 400; secs += 10) {
    frames.push([secs, { old: secs % 20 ? old : [old[0], { hp: 0, seen: T0 + 10_000 }], now: named({ id: "new" }) }]);
  }
  const rows = summary(frames, 400).rows.map(({ uid, downs }) => [uid, downs]);
  assert.deepEqual(rows, [["old", 1]], "one down, counted once, for the identity it happened to");
});

test("nobody gets another member's record by carrying their callsign", () => {
  const { rows } = summary([
    [0, { a: [{ handle: "KESTREL" }] }], [5, { a: [{ handle: "KESTREL", lvl: "dead" }] }],
    [40, { b: [{ handle: "KESTREL", id: "new" }] }], [50, { b: [{ handle: "KESTREL", id: "new" }] }],
  ]);
  assert.deepEqual(rows.map(({ uid, deaths }) => [uid, deaths]), [["a", 1]]);
});

test("two people who are both here stay two rows, and so do unknown callsigns", () => {
  const both = (handle) => summary([[0, { a: [{ handle }], b: [{ handle }] }], [5, { a: [{ handle, lvl: "dead" }], b: [{ handle, lvl: "dead" }] }]]).rows.length;
  assert.equal(both("KESTREL"), 2);
  assert.equal(summary([[0, { a: [{ handle: "" }] }], [5, { a: [{ handle: "", lvl: "dead" }] }], [9, { b: [{ handle: "" }] }], [12, { b: [{ handle: "", lvl: "dead" }] }]]).rows.length, 2);
});

// ---- what an org keeps of it ----

test("coming back up is counted, also after a time away, and a respawn is none", () => {
  const { members } = play([
    [0, { a: up, b: up, c: down }], [10, { a: down, b: down, c: down }], [20, { a: up, b: dead, c: up }], [30, { a: down, b: up, c: up }], [31, { a: away, b: up, c: up }], [60, { a: up, b: up, c: up }],
  ]);
  assert.deepEqual(Object.entries(members).map(([uid, { ups }]) => [uid, ups]), [["a", 2], ["b", 0], ["c", 1]]);
});

test("the counts for an org: whole seconds, and only what is above none", () => {
  const state = play([[0, { a: up, b: up, c: up }], [10, { a: down, b: dead, c: [{}, { hp: 12 }] }], [15.6, { a: up, b: dead, c: up }]]);
  assert.deepEqual(debriefCounts(state), { a: { d: 1, b: 1, s: 5 }, b: { k: 1 } });
  assert.deepEqual(debriefCounts(newDebrief(T0)), {});
});

test("the contracts for an org: the squads in the board's order, each one's latest first, as the hub takes them", () => {
  const op = cleanOp({ ...newOpPlan("platoon"), roster: {} });
  const title = (t, more = {}) => ({ id: "", title: t, objective: "Go", done: 1, complete: false, ...more });
  const state = { ...newDebrief(T0), contracts: {
    s2: [title("Escort", { done: 3, complete: true })],
    s1: [title("Recover Stolen Cargo [300 REP] [BP]"), title("x".repeat(100)), title("[BP]", { done: 0 })],
    s99: [title("Of no squad")],
  } };
  assert.deepEqual(tasksOf(state, op), [
    { u: "ALPHA", t: "Recover Stolen Cargo", n: 1 }, { u: "ALPHA", t: "x".repeat(80), n: 1 }, { u: "ALPHA", t: "[BP]", n: 0 }, { u: "BRAVO", t: "Escort", n: 3, c: true },
  ]);
  assert.deepEqual(tasksOf(newDebrief(T0), op), []);
});

test("a title is not cut in the middle of a character, nor left with a space at its end", () => {
  const op = cleanOp({ ...newOpPlan("squad"), roster: {} });
  const cut = (title) => tasksOf({ ...newDebrief(T0), contracts: { s1: [{ title, done: 0, complete: false }] } }, op)[0].t;
  assert.deepEqual([cut(`${"x".repeat(79)}\u{1F600}`), cut(`${"x".repeat(78)} \u{1F600}`), cut(`${"x".repeat(79)} y`)], ["x".repeat(79), "x".repeat(78), "x".repeat(79)]);
});

// Of a squad op whose squad has this name now: `[name, contract]` one after the other, each a second later.
const worked = (steps, state = newDebrief(T0)) => steps.reduce((before, [name, record], i) => {
  const now = T0 + i * 1000;
  const op = cleanOp({ ...newOpPlan("squad"), units: { s1: { kind: "squad", name, order: 0 } }, roster: { a: { handle: "A", lvl: "up", in_game: true, seen: now, ...record?.[0] } } });
  return JSON.parse(JSON.stringify(debriefStep(before, op, now)));
}, state);
const nowNamed = (name) => cleanOp({ ...newOpPlan("squad"), units: { s1: { kind: "squad", name, order: 0 } }, roster: {} });
const job = (id, t, n) => on("Go", n, { id, t });

test("a contract keeps the name that its squad had when it was first seen, and one that is first seen after a rename has the new one", () => {
  const state = worked([["ALPHA", job("c1", "Escort", 3)], ["ALPHA", job("c2", "Dig", 1)], ["HAMMER", job("c2", "Dig", 2)], ["ANVIL", job("c2", "Dig", 3)], ["ANVIL", job("c3", "Mine", 0)]]);
  assert.deepEqual(tasksOf(state, nowNamed("ANVIL")), [{ u: "ANVIL", t: "Mine", n: 0 }, { u: "ALPHA", t: "Dig", n: 3, c: true }, { u: "ALPHA", t: "Escort", n: 3, c: true }]);
});

test("a debrief that was kept before contracts had names, and before coming back up was counted, goes on", () => {
  const { ups, ...member } = worked([["ALPHA", down]]).members.a;
  const old = { ...newDebrief(T0), members: { a: member }, contracts: { s1: [{ id: "c1", title: "Escort", objective: "Go", done: 3, complete: true }, { id: "c2", title: "Dig", objective: "Go", done: 1, complete: false }] } };
  // Nobody tracks a contract at the first step, and the squad is renamed after it.
  const state = worked([["HAMMER", down], ["ANVIL", job("c2", "Dig", 2)]], readDebrief(JSON.stringify(old)));
  assert.deepEqual(tasksOf(state, nowNamed("ANVIL")), [{ u: "HAMMER", t: "Dig", n: 2 }, { u: "HAMMER", t: "Escort", n: 3, c: true }]);
  assert.deepEqual([debriefCounts(state).a.d, debriefCounts(state).a.b], [1, 1], "counted from the next reload on");
  const now = T0 + 1000;
  const op = cleanOp({ ...newOpPlan("squad"), roster: { a: { handle: "A", lvl: "up", in_game: true, seen: now } } });
  assert.deepEqual(debriefCounts(debriefStep(readDebrief(JSON.stringify(old)), op, now)).a, { d: 1, s: 1 }, "until then it is left out");
});

test("a contract without an id that is taken again keeps for the org how far it ever got, and the dialog tells it as before", () => {
  const frames = [["ALPHA", noId("Fly", 1)], ["ALPHA", noId("Land", 3)], ["ALPHA", noId("Fly", 0)]];
  const state = worked(frames);
  assert.deepEqual(tasksOf(state, nowNamed("ALPHA")), [{ u: "ALPHA", t: "ESCORT", n: 3, c: true }]);
  assert.deepEqual(tasksOf(worked([...frames, ["ALPHA", noId("Land", 1)]]), nowNamed("ALPHA")), [{ u: "ALPHA", t: "ESCORT", n: 3, c: true }]);
  const again = worked([...frames, ["ALPHA", noId("Land", 3)]]);
  assert.deepEqual(again.events.map(({ kind, objective }) => [kind, objective]), [["objective", "Land"], ["complete", undefined], ["objective", "Fly"], ["objective", "Land"], ["complete", undefined]]);
});

test("what is damaged in a kept debrief is left out, and the rest goes on", () => {
  const whole = worked([["ALPHA", down], ["ALPHA", job("c1", "Escort", 1)]]);
  const damaged = { ...whole, members: { ...whole.members, b: null, c: 7 }, contracts: { s1: [null, { title: 7, done: 1 }, ...whole.contracts.s1], s2: 7 } };
  const read = readDebrief(JSON.stringify(damaged));
  assert.deepEqual([read.members, read.contracts], [whole.members, { s1: whole.contracts.s1, s2: [] }]);
  assert.deepEqual(readDebrief(JSON.stringify({ ...whole, events: [null, 7, ...whole.events] })).events, whole.events);
  for (const state of [damaged, read]) assert.deepEqual([debriefCounts(state), tasksOf(state, nowNamed("ALPHA"))], [debriefCounts(whole), [{ u: "ALPHA", t: "Escort", n: 1 }]]);
  assert.deepEqual(tasksOf(worked([["ALPHA", job("c1", "Escort", 2)]], read), nowNamed("ALPHA")), [{ u: "ALPHA", t: "Escort", n: 2 }]);
});

// ---- contracts that were quit or failed ----

/** Somebody who last quit a contract at this second. `rest`: what else they send, such as the contract they are on. */
const left = (title, at, rest = {}, h = "q") => [{ ...rest, cq: { t: title, h, at: T0 + at * 1000 } }];
const [CARGO] = job("c1", "Cargo Run", 2);
const [MINE] = job("c2", "Mine", 0);
const PLATOON = cleanOp({ ...newOpPlan("platoon"), roster: {} });
/** How each contract stands for the org, and what the debrief told of its end. */
const outcome = (frames, state) => {
  const after = play(frames, state);
  const told = after.events.filter(({ kind }) => kind === "quit" || kind === "failed").map(eventText);
  return [tasksOf(after, PLATOON).map(({ t, n, c, e }) => [t, n, c ? "done" : e ?? ""]), told];
};
const QUIT = [[["Cargo Run", 2, "q"]], ["ALPHA quit contract: Cargo Run"]];
const OPEN = [[["Cargo Run", 2, ""]], []];

test("a contract that the whole squad quits shows as quit, and is told once", () => {
  const both = { a: left("Cargo Run", 10), b: left("Cargo Run", 11) };
  assert.deepEqual(outcome([[0, { a: [CARGO], b: [CARGO] }], [11, both], [12, both], [60, both], [300, both]]), QUIT);
  assert.deepEqual(outcome([[0, { a: [CARGO] }], [9, { a: up }], [20, { a: left("Cargo Run", 9) }]]), QUIT, "the game tells it after the contract is gone");
  assert.deepEqual(outcome([[0, { a: [CARGO] }], [10, { a: left("Cargo Run", 10, CARGO) }], [12, { a: left("Cargo Run", 10, MINE) }]]),
    [[["Mine", 0, ""], ["Cargo Run", 2, "q"]], QUIT[1]], "it tells it before, and another contract follows");
});

test("a member who quits long after the squad did changes nothing", () => {
  const late = { a: left("Cargo Run", 10), b: left("Cargo Run", 90) };
  assert.deepEqual(outcome([[0, { a: [CARGO], b: up }], [11, { a: left("Cargo Run", 10), b: up }], [91, late], [200, late]]), QUIT);
});

test("one member quits, the squad goes on, and later tracks it no more: that is no quit", () => {
  const on = { a: left("Cargo Run", 10), b: [CARGO] };
  const gone = { a: left("Cargo Run", 10), b: up };
  assert.deepEqual(outcome([[0, { a: [CARGO], b: [CARGO] }], [11, on], [30, on], [42, on], [43, gone], [90, gone]]), OPEN);
  assert.deepEqual(outcome([[0, { a: [CARGO], b: [CARGO] }], [11, on], [40, on], [41, gone]]), QUIT, "thirty seconds apart still count");
});

test("a contract that is tracked no more, without anybody quitting it, stays as it is", () => {
  assert.deepEqual(outcome([[0, { a: [CARGO] }], [1, { a: up }], [60, { a: up }]]), OPEN);
  assert.deepEqual(outcome([[0, { a: [CARGO] }], [1, { a: left("Another Job", 1) }]]), OPEN, "they quit another one");
  assert.deepEqual(outcome([[0, { a: [CARGO] }], [1, { a: up }], [40, { a: left("Cargo Run", 40) }]]), OPEN, "quit long after the squad had it");
});

test("a quit from before the contract was first seen never counts", () => {
  assert.deepEqual(outcome([[0, { a: left("Cargo Run", -50, CARGO) }], [1, { a: left("Cargo Run", -50) }], [60, { a: left("Cargo Run", -50) }]]), OPEN);
});

test("taken again after a quit: the mark goes, the old quit does not bring it back, and a new one does", () => {
  const first = [[0, { a: [CARGO] }], [11, { a: left("Cargo Run", 10) }]];
  const again = [...first, [50, { a: left("Cargo Run", 10, CARGO) }]];
  assert.deepEqual(outcome(first), QUIT);
  assert.deepEqual(outcome(again)[0], OPEN[0]);
  assert.deepEqual(outcome([...again, [55, { a: left("Cargo Run", 10) }], [99, { a: left("Cargo Run", 10) }]]), [OPEN[0], QUIT[1]]);
  assert.deepEqual(outcome([...again, [55, { a: left("Cargo Run", 54) }]]), [QUIT[0], [...QUIT[1], ...QUIT[1]]]);
  // Whoever quit it was away when it was taken again.
  const other = [...first, [50, { b: [CARGO] }], [52, { a: left("Cargo Run", 10), b: up }]];
  assert.deepEqual(outcome(other)[0], OPEN[0]);
  // A program that starts anew has no quit to tell until it reads the same log again.
  const anew = [...again, [52, { a: [CARGO] }], [54, { a: up }], [55, { a: left("Cargo Run", 10) }]];
  assert.deepEqual(outcome(anew)[0], OPEN[0]);
});

test("a finished contract never shows as quit", () => {
  const [done] = job("c1", "Cargo Run", 3);
  assert.deepEqual(outcome([[0, { a: [CARGO] }], [5, { a: [done] }], [6, { a: left("Cargo Run", 6) }], [9, { a: left("Cargo Run", 6) }]]), [[["Cargo Run", 3, "done"]], []]);
});

test("a failed contract says so, also in the dialog and its text", () => {
  const frames = [[0, { a: [CARGO] }], [11, { a: left("Cargo Run", 10, {}, "f") }]];
  assert.deepEqual(outcome(frames), [[["Cargo Run", 2, "f"]], ["ALPHA contract failed: Cargo Run"]]);
  assert.match(debriefText(summary(frames), "OP"), /\n0:11 {2}ALPHA contract failed: Cargo Run$/);
});

test("a quit names a contract whatever the tags at its end, the case and the spaces", () => {
  const ends = (tracked, quit) => outcome([[0, { a: job("c1", tracked, 1) }], [2, { a: left(quit, 1) }]])[1].length;
  for (const [tracked, quit] of [
    ["Smugglers [100 Rep]", "Smugglers"], ["Smugglers", "Smugglers [300 Rep] [BP]*"], ["Smugglers [100 Rep]", "Smugglers [300 Rep] [BP]*"],
    ["SMUGGLERS  Den", "smugglers den"], ["[BP]", "[bp]"], ["RSI Month: Rental Offer", "RSI Month: Rental Offer *"],
  ]) assert.equal(ends(tracked, quit), 1, `${tracked} / ${quit}`);
  for (const [tracked, quit] of [["Smugglers", "Smugglers Den"], ["[BP]", "[100 Rep]"], ["[BP] Smugglers", "Smugglers"]]) assert.equal(ends(tracked, quit), 0, `${tracked} / ${quit}`);
});

test("what is odd in a quit is dropped, and a quit is its member's own squad's", () => {
  const quitOf = (cq) => members(cleanOp({ ...newOpPlan("squad"), roster: { a: { handle: "A", lvl: "up", in_game: true, seen: T0, cq } } }), T0)[0].quit;
  assert.deepEqual(quitOf({ t: "Dig", h: "f", at: T0 }), { title: "Dig", how: "f", at: T0 });
  for (const odd of [undefined, null, "Dig", {}, { t: "", h: "q", at: T0 }, { t: 7, h: "q", at: T0 }, { t: "Dig", h: "x", at: T0 }, { t: "Dig", at: T0 }, { t: "Dig", h: "q" }, { t: "Dig", h: "q", at: "1" }]) {
    assert.equal(quitOf(odd), null, JSON.stringify(odd));
  }
  const step = (state, secs, roster) => debriefStep(state, cleanOp({ ...newOpPlan("platoon"), roster, assign: { a: { unit: "s1" }, b: { unit: "s2" } } }), T0 + secs * 1000);
  const who = (secs, more) => ({ handle: "X", lvl: "up", in_game: true, seen: T0 + secs * 1000, ...more });
  const after = step(step(newDebrief(T0), 0, { a: who(0, CARGO), b: who(0) }), 2, { a: who(2), b: who(2, left("Cargo Run", 1)[0]) });
  assert.deepEqual(after.events, []);
});

/**
 * Plays `[second, { uid: person }]` for a platoon op that has everybody's brief record. A person: `brief` when the page has no more than that,
 * `ago` how many seconds old their record is, `unit` their squad, and what else their record says. "a" leads the squad.
 */
function watch(frames, state = newDebrief(T0)) {
  for (const [secs, people] of frames) {
    const [roster, brief, assign] = [{}, {}, {}];
    for (const [uid, { brief: isBrief = false, ago = 0, unit = "s1", ...more }] of Object.entries(people)) {
      brief[uid] = { handle: uid.toUpperCase(), lvl: "up", in_game: true, seen: T0 + (secs - ago) * 1000 };
      if (!isBrief) roster[uid] = { ...brief[uid], ...more };
      assign[uid] = { unit, ...(uid === "a" && { lead: "squad" }) };
    }
    state = JSON.parse(JSON.stringify(debriefStep(state, cleanOp({ ...newOpPlan("platoon"), roster, brief, assign }), T0 + secs * 1000)));
  }
  return state;
}
const endsOf = (state) => [state.events.map(eventText), debriefTasks(state, PLATOON).flatMap(({ t, e }) => (e ? [`${t}: ${e}`] : []))];
const NOTHING = [[], []];
const MARKED = [["ALPHA quit contract: Cargo Run"], ["Cargo Run: q"]];
const BRIEF = { brief: true };
const quit = (at, more = {}) => left("Cargo Run", at, more)[0];

test("a view that loads only the leaders marks nothing when a leader quits alone", () => {
  assert.deepEqual(endsOf(watch([[0, { a: CARGO, b: BRIEF, c: BRIEF }], [11, { a: quit(10), b: BRIEF, c: BRIEF }], [300, { a: quit(10), b: BRIEF, c: BRIEF }]])), NOTHING);
  assert.deepEqual(endsOf(watch([[0, { a: CARGO, b: BRIEF }], [10, { a: quit(10, CARGO), b: BRIEF }], [12, { a: quit(10), b: BRIEF }], [300, { a: quit(10), b: BRIEF }]])), NOTHING);
});

test("a view that goes back to the leaders right after a member quit marks nothing", () => {
  assert.deepEqual(endsOf(watch([[0, { a: CARGO, b: CARGO }], [5, { a: CARGO, b: quit(4) }], [6, { a: BRIEF, b: BRIEF }], [60, { a: BRIEF, b: BRIEF }]])), NOTHING);
});

test("an old quit that comes with a record that loads later marks nothing", () => {
  assert.deepEqual(endsOf(watch([
    [0, { a: CARGO, b: BRIEF }], [1, { a: CARGO, b: quit(-3600, CARGO) }], [2, { a: CARGO, b: quit(-3600, CARGO) }], [10, { a: MINE, b: quit(-3600, MINE) }],
  ])), NOTHING);
});

test("an old quit that moves in with a member marks nothing, also when their record was loaded before", () => {
  assert.deepEqual(endsOf(watch([[0, { a: CARGO }], [1, { a: CARGO, b: quit(-3600) }], [10, { a: MINE, b: quit(-3600) }]])), NOTHING);
  assert.deepEqual(endsOf(watch([[0, { a: CARGO, b: { unit: "s2" } }], [1, { a: CARGO, b: quit(1) }], [2, { a: MINE, b: quit(1) }]])), NOTHING, "quit in the same moment as they moved");
});

test("a member quits and the leader tracks another contract: nothing is marked while a third still has it", () => {
  const frames = [[0, { a: CARGO, b: CARGO, c: CARGO }], [11, { a: CARGO, b: quit(10), c: CARGO }], [20, { a: MINE, b: quit(10), c: CARGO }]];
  assert.deepEqual(endsOf(watch(frames)), NOTHING);
  assert.deepEqual(endsOf(watch([...frames, [40, { a: MINE, b: quit(10), c: CARGO }], [45, { a: MINE, b: quit(10), c: MINE }], [90, { a: MINE, b: quit(10), c: MINE }]])), NOTHING);
});

test("the leader quits and the member who still has the contract drops out of the game: nothing is marked, nor when they are back", () => {
  // Their program tells of no contract then.
  const out = { in_game: false };
  const frames = [[0, { a: CARGO, b: CARGO }], [11, { a: quit(10), b: CARGO }], [20, { a: quit(10), b: out }]];
  assert.deepEqual(endsOf(watch(frames)), NOTHING);
  assert.deepEqual(endsOf(watch([...frames, [60, { a: quit(10), b: CARGO }], [70, { a: quit(10), b: CARGO }]])), NOTHING);
  assert.deepEqual(endsOf(watch([...frames, [140, { a: quit(10), b: { ...CARGO, ago: 125 } }]])), NOTHING, "offline");
});

test("a member is not in the game when the leader quits: nothing is marked, whether the op ends before they are back or not", () => {
  for (const out of [{ in_game: false }, { gs: "load" }, { gs: "menu" }]) {
    const frames = [[0, { a: CARGO, b: CARGO }], [10, { a: CARGO, b: out }], [20, { a: quit(19), b: out }], [45, { a: quit(19), b: out }], [60, { a: quit(19), b: out }]];
    assert.deepEqual(endsOf(watch(frames)), NOTHING, "the op ends");
    assert.deepEqual(endsOf(watch([...frames, [61, { a: quit(19), b: CARGO }], [90, { a: quit(19), b: CARGO }]])), NOTHING, "they are back on it");
    assert.deepEqual(endsOf(watch([...frames, [61, { a: quit(19), b: {} }], [90, { a: quit(19), b: {} }]])), NOTHING, "they are back without it: too late to say");
  }
});

test("a member is on a loading screen for ten seconds and the leader quits in that time: nothing is marked", () => {
  const load = { gs: "load" };
  assert.deepEqual(endsOf(watch([[0, { a: CARGO, b: CARGO }], [10, { a: CARGO, b: load }], [12, { a: quit(11), b: load }], [20, { a: quit(11), b: CARGO }], [90, { a: quit(11), b: CARGO }]])), NOTHING);
});

test("whoever quits as they leave the game has quit, and so has one who dropped the contract before they left", () => {
  assert.deepEqual(endsOf(watch([[0, { a: CARGO }], [10, { a: { ...quit(9), in_game: false } }]])), MARKED);
  assert.deepEqual(endsOf(watch([[0, { a: CARGO }], [10, { a: { in_game: false } }], [12, { a: { ...quit(9), in_game: false } }]])), MARKED);
  assert.deepEqual(endsOf(watch([[0, { a: CARGO, b: CARGO }], [5, { a: CARGO, b: {} }], [8, { a: CARGO, b: { in_game: false } }], [10, { a: quit(9), b: { in_game: false } }]])), MARKED);
});

test("a view of the leaders, and a member who is not live and of whom it has the brief record alone: nothing is marked", () => {
  for (const out of [{ ...BRIEF, in_game: false }, { ...BRIEF, ago: 200 }]) {
    assert.deepEqual(endsOf(watch([[0, { a: CARGO, b: BRIEF }], [10, { a: CARGO, b: out }], [20, { a: quit(19), b: out }], [90, { a: quit(19), b: out }]])), NOTHING);
  }
});

test("marked, and a member takes the contract again five seconds later: the mark goes at once and does not come back", () => {
  const frames = [[0, { a: CARGO, b: CARGO }], [5, { a: CARGO, b: MINE }], [10, { a: quit(9), b: MINE }]];
  const again = [...frames, [15, { a: quit(9), b: CARGO }]];
  assert.deepEqual(endsOf(watch(frames)), MARKED);
  for (const more of [[], [[38, { a: quit(9), b: MINE }]], [[38, { a: quit(9), b: MINE }], [300, { a: quit(9), b: MINE }]]]) assert.deepEqual(endsOf(watch([...again, ...more])), [MARKED[0], []]);
});

test("taken again and dropped between two writes of the org's record: the record loses the mark, and a new quit brings it back", () => {
  const write = (recorded, state, since = 0) => mergeTasks(recorded, debriefTasks(state, PLATOON, T0 + since * 1000)).filter(({ t }) => t === "Cargo Run").map(({ e }) => e ?? "").join();
  const ended = watch([[0, { a: CARGO }], [10, { a: quit(9) }]]);
  const QUITTED = [{ u: "ALPHA", t: "Cargo Run", n: 2, e: "q" }];
  assert.equal(write([], ended), "q");
  const dropped = watch([[310, { a: quit(9, CARGO) }], [330, { a: quit(9, MINE) }], [600, { a: quit(9, MINE) }]], ended);
  assert.equal(write(QUITTED, dropped), "");
  assert.equal(write(QUITTED, dropped, 700), "q", "what was so before this page began to watch says nothing of the record now");
  assert.equal(write([], watch([[610, { a: quit(9, CARGO) }], [620, { a: quit(619) }]], dropped)), "q");
  const [other] = job("c7", "Cargo Run", 2);
  assert.equal(write([], watch([[610, { a: quit(9, other) }], [620, { a: quit(619) }]], dropped)), "q", "also of another one with its title");
});

test("a member quits before 200 seconds without news, and another still has the contract after them: nothing is marked", () => {
  const frames = [[0, { a: CARGO, b: CARGO }], [11, { a: quit(10), b: CARGO }], [215, { a: { ...quit(10), ago: 204 }, b: { ...CARGO, ago: 204 } }], [216, { a: quit(10), b: CARGO }]];
  assert.deepEqual(endsOf(watch(frames)), NOTHING);
  assert.deepEqual(endsOf(watch([[0, { a: CARGO, b: CARGO }], [11, { a: quit(10), b: CARGO }], [215, { a: quit(10), b: {} }]])), NOTHING, "or no longer has it: nobody saw how");
  assert.deepEqual(endsOf(watch([[0, { a: CARGO }], [200, { a: quit(100) }], [210, { a: quit(100) }]])), NOTHING, "or the quit itself came in that time");
});

test("the whole squad quits, and their clocks are minutes apart: it is marked whatever their logs say", () => {
  for (const [first, last] of [[10, -240], [310, 60], [-600, 900]]) {
    assert.deepEqual(endsOf(watch([[0, { a: CARGO, b: CARGO }], [10, { a: quit(first), b: CARGO }], [50, { a: quit(first), b: CARGO }], [60, { a: quit(first), b: quit(last) }], [90, { a: quit(first), b: quit(last) }]])), MARKED, `${first} ${last}`);
  }
  // One whose clock is ahead quit it before the squad took it again.
  assert.deepEqual(endsOf(watch([[0, { a: CARGO, b: CARGO }], [10, { a: quit(310), b: CARGO }], [30, { a: quit(310, CARGO), b: CARGO }], [70, { a: quit(310, CARGO), b: CARGO }], [90, { a: quit(310), b: quit(89) }]])), MARKED);
});

test("the whole squad quits one after the other: it is marked once, when the last of them has", () => {
  const state = watch([[0, { a: CARGO, b: CARGO, c: CARGO }], [10, { a: quit(9), b: CARGO, c: CARGO }], [13, { a: quit(9), b: quit(12), c: CARGO }], [16, { a: quit(9), b: quit(12), c: quit(15) }], [99, { a: quit(9), b: quit(12), c: quit(15) }]]);
  assert.deepEqual([endsOf(state), state.events[0].at], [MARKED, T0 + 16_000]);
});

test("a debrief from a tab closed hours ago: what was quit since, and perhaps taken again, is not marked", () => {
  const kept = readDebrief(JSON.stringify(watch([[0, { a: CARGO }]])));
  assert.deepEqual(endsOf(watch([[72_000, { a: quit(30_000, CARGO) }], [72_010, { a: quit(30_000, MINE) }]], kept)), NOTHING);
  assert.deepEqual(endsOf(watch([[72_000, { a: quit(30_000) }], [72_010, { a: quit(30_000) }]], kept)), NOTHING);
});

test("of two contracts with one title only the one held last is marked", () => {
  const [again] = job("c7", "Cargo Run", 1);
  const state = watch([[0, { a: CARGO }], [5, { a: again }], [15, { a: quit(15) }]]);
  assert.deepEqual([endsOf(state), state.contracts.s1.map(({ id, told }) => [id, Boolean(told)])], [MARKED, [["c7", true], ["c1", false]]]);
  assert.deepEqual(endsOf(watch([[0, { a: CARGO }], [5, { a: again }], [6, { a: quit(6, again) }], [20, { a: quit(6, MINE) }]])), MARKED);
});

test("of two contracts with one title a quit is of the one that its member had, also when it is told after that one is gone", () => {
  const [other] = job("c7", "Cargo Run", 1);
  const ends = (state) => state.contracts.s1.filter(({ told }) => told).map(({ id }) => id);
  const state = watch([[0, { a: other }], [1, { a: CARGO, b: other }], [10, { a: {}, b: other }], [12, { a: quit(9), b: other }]]);
  assert.deepEqual([ends(state), state.events.length], [["c1"], 1]);
  assert.deepEqual(ends(watch([[25, { a: quit(9), b: MINE }], [90, { a: quit(9), b: MINE }]], state)), ["c1"], "the other one was not quit");
  // One that was never the squad's is not taken for the squad's.
  assert.deepEqual(ends(watch([[0, { a: CARGO, b: other }], [10, { a: CARGO, b: quit(9) }], [12, { a: MINE, b: quit(9) }]])), []);
});

test("an org's record gets an end only from a page that saw it, and learns who still has a contract", () => {
  const state = watch([[0, { a: CARGO }], [11, { a: quit(10) }]]);
  const ends = (since) => debriefTasks(state, PLATOON, T0 + since * 1000).map(({ e, live }) => [e, live]);
  assert.deepEqual([ends(0), ends(11), ends(12)], [[["q", undefined]], [["q", undefined]], [[undefined, undefined]]]);
  assert.deepEqual(debriefTasks(watch([[0, { a: CARGO, b: MINE }]]), PLATOON, T0), [{ u: "ALPHA", t: "Cargo Run", n: 2, live: true }]);
  assert.deepEqual(debriefTasks(watch([[0, { a: CARGO }], [1, { a: MINE, b: CARGO }]]), PLATOON, T0).map(({ t, live }) => [t, live]), [["Mine", true], ["Cargo Run", true]]);
});

test("a debrief that was kept before contracts could be quit goes on", () => {
  const kept = { ...newDebrief(T0), contracts: { s1: [
    { id: "c1", title: "Cargo Run", objective: "Go", done: 2, complete: false, squad: "ALPHA", most: 2, ever: false },
    { id: "c9", title: "Dig", objective: "Go", done: 1, complete: false, squad: "ALPHA", most: 1, ever: false },
  ] } };
  const old = readDebrief(JSON.stringify(kept));
  assert.deepEqual(tasksOf(old, PLATOON), [{ u: "ALPHA", t: "Cargo Run", n: 2 }, { u: "ALPHA", t: "Dig", n: 1 }]);
  assert.deepEqual(outcome([[1, { a: left("Cargo Run", -9, CARGO) }], [2, { a: left("Cargo Run", 2) }]], old), [[["Cargo Run", 2, "q"], ["Dig", 1, ""]], QUIT[1]]);
  assert.deepEqual(outcome([[1, { a: left("Dig", 1) }]], old)[1], [], "one that is only remembered from then");
});

// ---- the browser's copies ----

test("a copy is good for a day after its last look, and those of other ops go after that", () => {
  const DAY = 24 * 60 * 60_000;
  const copy = (age) => ({ ...newDebrief(T0), at: T0 - age });
  assert.deepEqual([0, DAY, DAY + 1, -60_000, -DAY - 1].map((age) => isRecent(copy(age), T0)), [true, true, false, true, false]);
  const copies = [["mine", copy(DAY * 3)], ["fresh", copy(DAY)], ["old", copy(DAY + 1)]].map(([key, state]) => [key, JSON.stringify(state)]);
  assert.deepEqual(oldCopies([...copies, ["odd", "{"], ["none", null]], "mine", T0), ["old", "odd", "none"]);
  assert.deepEqual(oldCopies([], "mine", T0), []);
});
