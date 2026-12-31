import { test } from "node:test";
import assert from "node:assert/strict";
import { aloneNames, isPlain, likeness, mergeNames, readNames, stepNames } from "../names.js";
import { cleanOp, newOpPlan } from "../op.js";

const NOW = 1_800_000_000_000;
const rosterOf = (names) => cleanOp({ ...newOpPlan("squad"), roster: Object.fromEntries(Object.entries(names).map(([uid, handle]) => [uid, { handle, lvl: "up", seen: NOW }])) }).roster;
const alone = (names, memory = null) => {
  const roster = rosterOf(names);
  const says = aloneNames(roster, memory);
  return Object.keys(roster).filter(says.isAlone);
};

test("plain names", () => {
  for (const name of ["KESTREL", "kestrel_one-2", "K 9", "x"]) assert.equal(isPlain(name), true, name);
  for (const [what, name] of [["Cyrillic", "K\u0415STREL"], ["full width", "\uff2bESTREL"], ["an accent", "KESTR\u00c9L"], ["an accent of its own", "KESTRE\u0301L"], ["a dot", "K.ESTREL"], ["punctuation only", "_- -_"],
    ["nothing", ""], ["a no-break space", "KESTREL\u00a0ONE"], ["a line break", "KESTREL\n"], ["a zero-width space", "KEST\u200bREL"], ["no text", 5], ["none", undefined]]) assert.equal(isPlain(name), false, what);
});

test("a name is judged as it was uploaded, not as it is shown", () => {
  const { a, b } = rosterOf({ a: "KEST\u200bREL", b: "KESTREL TWO" });
  assert.deepEqual([a.handle, a.plain, b.plain], ["KESTREL", false, true]);
});

test("names that are alike, and names that are not", () => {
  for (const [first, ...others] of [["Iris", "lris", "1ris"], ["KESTREL ONE", "kestrel_one", "KESTRELONE", "KESTREL  ONE", "KESTREL\u00a0ONE", "\uff2bESTREL ONE", "KESTR\u00c9L ONE"], ["B0B", "BOB", "8O8"], ["Barn", "Bam"], ["Vvolf", "Wolf"], ["S2", "5Z"]]) {
    for (const other of others) assert.equal(likeness(first), likeness(other), `${first} and ${other}`);
  }
  assert.notEqual(likeness("KESTREL"), likeness("KESTRAL"));
  assert.notEqual(likeness("KESTREL ONE"), likeness("K\u0415STREL ONE"));
});

test("a name that is somebody's alone", () => {
  assert.deepEqual(alone({ a: "KESTREL", b: "MAGPIE" }), ["a", "b"]);
  assert.deepEqual(alone({ a: "Iris", b: "lris", c: "MAGPIE" }), ["c"]);
  assert.deepEqual(alone({ a: "KESTREL ONE", b: "K\u0415STREL ONE" }), ["a"], "the false one neither has it nor takes it away");
  assert.deepEqual(alone({ a: "KESTREL", b: "KESTR\u00c9L" }), [], "not plain, but alike");
  assert.equal(aloneNames(rosterOf({ a: "KESTREL" }), null).isAlone("constructor"), false);
});

test("a name that somebody carried is not free when they have left", () => {
  let memory = stepNames(null, rosterOf({ victim: "KESTREL", other: "MAGPIE" }), NOW);
  memory = stepNames(memory, rosterOf({ other: "MAGPIE" }), NOW + 1);
  assert.deepEqual(alone({ other: "KESTREL" }, memory), []);
  memory = stepNames(memory, rosterOf({ other: "Kestrel" }), NOW + 2);
  assert.deepEqual(aloneNames(rosterOf({ other: "Kestrel" }), memory).shared, ["Kestrel"]);
  assert.deepEqual(alone({ victim: "KESTREL" }, memory), [], "nor is it the victim's alone any more");
  memory = stepNames(memory, rosterOf({ other: "HERON" }), NOW + 3);
  assert.deepEqual(alone({ other: "HERON" }, memory), [], "whoever changed their name has none of their own");
  assert.deepEqual(aloneNames(rosterOf({ other: "HERON" }), memory).shared, []);
  assert.deepEqual(alone({ other: "MAG_PIE" }, stepNames(null, rosterOf({ other: "MAGPIE" }), NOW)), ["other"], "written another way it is the same name");
});

// The program uploads "?" until the game has told it the callsign.
test("\"?\" is no name: a record that shows only that is not remembered, and its time counts from when its name comes", () => {
  const unnamed = stepNames(null, rosterOf({ a: "?" }), NOW, true);
  assert.deepEqual(unnamed, { players: {}, full: false });
  assert.equal(stepNames(unnamed, rosterOf({ a: "?" }), NOW + 1000), unnamed, "nothing new: the same object");
  const named = stepNames(unnamed, rosterOf({ a: "KESTREL ONE" }), NOW + 5000);
  assert.deepEqual(named.players, { a: { at: NOW + 5000, first: false, names: ["kestreione"] } });
  assert.equal(stepNames(named, rosterOf({ a: "?" }), NOW + 9000), named, "nor is it new that the name is unknown again");
  // With spaces around it, as the board shows it and as it came.
  for (const same of [rosterOf({ a: " ? " }), { a: { handle: " ? " } }]) assert.deepEqual(stepNames(null, same, NOW).players, {});
});

test("whoever showed \"?\" at first has carried one name, whoever showed anything else has carried two", () => {
  const mine = (...names) => alone({ a: names.at(-1) }, names.reduce((memory, name, i) => stepNames(memory, rosterOf({ a: name }), NOW + i), null));
  assert.deepEqual(mine("?", "KESTREL ONE"), ["a"]);
  assert.deepEqual(mine("HERON", "KESTREL ONE"), []);
  assert.deepEqual(mine("KESTREL ONE", "?", "KESTREL ONE"), ["a"], "the same name again after \"?\"");
  assert.deepEqual(mine("HERON", "?", "KESTREL ONE"), [], "\"?\" in between does not make the first forgotten");
  for (const [what, other] of [["signs", "---"], ["dots", "..."], ["more than one question mark", "??"], ["a full-width question mark", "\uff1f"], ["another alphabet", "\u041a\u0435\u0441\u0442\u0440\u0435\u043b"]]) {
    assert.deepEqual(mine(other, "KESTREL ONE"), [], `${what} first`);
    assert.deepEqual(mine("KESTREL ONE", other, "KESTREL ONE"), [], `${what} in between`);
  }
});

test("a name of which no likeness is left is remembered as a name, under what no likeness can be", () => {
  const memory = stepNames(null, rosterOf({ a: "---", b: "\u041a\u0435\u0441\u0442\u0440\u0435\u043b", c: "KESTREL" }), NOW, true);
  assert.deepEqual(Object.values(memory.players).map(({ names }) => names.length), [1, 1, 1]);
  const [key] = memory.players.a.names;
  assert.match(key, /[^a-z0-9]/);
  assert.deepEqual(memory.players, { a: { at: NOW, first: true, names: [key] }, b: { at: NOW, first: true, names: [key] }, c: { at: NOW, first: true, names: ["kestrei"] } });
  assert.equal(stepNames(memory, rosterOf({ a: "...", b: "---", c: "KESTREL" }), NOW + 1), memory, "another such name is nothing new");
  assert.deepEqual(readNames(JSON.stringify(memory)), memory);
  // Two who carried such names are not alike, and there is no line about them.
  const roster = rosterOf({ a: "---", b: "---", c: "KESTREL" });
  const says = aloneNames(roster, memory);
  assert.deepEqual([says.shared, Object.keys(roster).filter(says.isAlone)], [[], ["c"]]);
});

test("two records that show \"?\" share no name, and each has the name that comes", () => {
  const unnamed = { a: "?", b: "?" };
  let memory = stepNames(null, rosterOf(unnamed), NOW);
  assert.deepEqual([aloneNames(rosterOf(unnamed), memory).shared, alone(unnamed, memory)], [[], []], "no names alike, and none that is somebody's alone");
  // One of them gets its name before the other.
  memory = stepNames(memory, rosterOf({ a: "KESTREL ONE", b: "?" }), NOW + 1);
  const named = { a: "KESTREL ONE", b: "HERON" };
  memory = stepNames(memory, rosterOf(named), NOW + 2);
  assert.deepEqual([aloneNames(rosterOf(named), memory).shared, alone(named, memory)], [[], ["a", "b"]]);
});

test("a name that is plain as it came, and of which the board shows no letter or digit, is nobody's alone", () => {
  const roster = rosterOf({ a: `${"_".repeat(40)}A`, b: `${"-".repeat(40)}B` });
  assert.deepEqual([roster.a.handle, roster.a.plain], ["_".repeat(40), true]);
  const says = aloneNames(roster, stepNames(null, roster, NOW));
  assert.deepEqual([says.shared, says.isAlone("a"), says.isAlone("b")], [[], false, false]);
});

test("when somebody was first seen", () => {
  const first = stepNames(null, rosterOf({ a: "A" }), NOW, true);
  const second = stepNames(first, rosterOf({ a: "A", b: "B" }), NOW + 5000);
  assert.deepEqual(second.players, { a: { at: NOW, first: true, names: ["a"] }, b: { at: NOW + 5000, first: false, names: ["b"] } });
  assert.equal(stepNames(second, rosterOf({ b: "B" }), NOW + 9000), second, "nothing new: the same object");
  // Opened again: whoever came in between has been here for nobody knows how long.
  const third = stepNames(second, rosterOf({ a: "A", b: "B", c: "C" }), NOW + 9000, true);
  assert.deepEqual([third.players.b, third.players.c.first], [second.players.b, true]);
});

test("the memory survives being stored, and odd things in it do not hurt", () => {
  const memory = stepNames(null, rosterOf({ a: "KESTREL" }), NOW, true);
  assert.deepEqual(readNames(JSON.stringify(memory)), memory);
  for (const odd of [null, "", "x", "null", "[]", "{}", '{"players":5}']) assert.equal(readNames(odd), null, String(odd));
  assert.deepEqual(readNames('{"players":{"a":5,"b":{"at":"x","names":[]},"c":{"at":1800000000000,"names":["k",7]}},"full":1}'), { players: { c: { at: NOW, first: false, names: ["k"] } }, full: false });
  const other = { players: { a: { at: NOW - 5, first: false, names: ["x"] }, b: { at: NOW, first: false, names: ["b"] } }, full: false };
  assert.deepEqual(mergeNames(memory, other).players, { a: { at: NOW - 5, first: true, names: ["kestrei", "x"] }, b: other.players.b });
  assert.deepEqual([mergeNames(memory, null), mergeNames(null, memory)], [memory, memory]);
  assert.equal(mergeNames(memory, { ...other, full: true }).full, true);
});

test("too many to remember: nobody's name is known to be theirs", () => {
  const many = (count) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`u${i}`, { handle: `PILOT ${"x".repeat(i % 7)}${i}`, plain: true }]));
  assert.equal(stepNames(null, many(999), NOW).full, false);
  const memory = stepNames(null, many(1000), NOW);
  assert.equal(memory.full, true);
  const roster = rosterOf({ a: "KESTREL" });
  assert.deepEqual([aloneNames(roster, memory).full, aloneNames(roster, memory).isAlone("a"), stepNames(memory, roster, NOW) === memory], [true, false, true]);
  // One identity that changes its name all the time fills it too, so that it cannot grow for ever.
  let one = null;
  for (let i = 0; i < 4000 && !one?.full; i += 1) one = stepNames(one, { a: { handle: `A${"b".repeat(i % 40)}${i}` } }, NOW);
  assert.equal(one.full, true);
});

test("the limits: whoever shows only \"?\" counts as nothing, and a name without a likeness as a name", () => {
  const unnamed = stepNames(null, Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`u${i}`, { handle: "?" }])), NOW);
  assert.deepEqual([Object.keys(unnamed.players).length, unnamed.full], [0, false]);
  // One record with 2998 names: with the name of another, one short of the limit.
  let memory = null;
  for (let i = 0; i < 2998; i += 1) memory = stepNames(memory, { a: { handle: `A${i}` } }, NOW);
  // The other goes back and forth between "?" and its name.
  for (let i = 0; i < 20; i += 1) memory = stepNames(memory, { b: { handle: i % 2 ? "KESTREL ONE" : "?" } }, NOW);
  assert.deepEqual([memory.players.b.names, memory.full], [["kestreione"], false]);
  assert.equal(stepNames(memory, { c: { handle: "---" } }, NOW).full, true, "the one name more that is too many");
});
