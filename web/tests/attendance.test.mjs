// Who showed up: how a board counts it, and what goes into a player's own line and into an org's record of the op.
import { test } from "node:test";
import assert from "node:assert/strict";
import { attend, goOnFrom, mergeCounts, mergeTasks, newAttendance, orgRecord, ownLine, readAttendance, tie } from "../attendance.js";
import { ownLineWrites } from "../account.js";
import { cleanOp, newOpPlan } from "../op.js";
import { orgOpWrites } from "../orgs.js";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const CODE = "K7QM2XPA9RTD";
const ORG = "aaaaAAAA00001111";
const person = (handle, more = {}) => ({ handle, lvl: "up", seen: NOW, ...more });
const orgOf = { id: ORG, n: "Night Owls", tag: "NX7" };

/** An op for the org, held by "own". */
function opOf(roster, { assign = {}, shape = "platoon", brief = {}, name = "Night raid", ...rest } = {}) {
  const { meta, units } = newOpPlan(shape, { name });
  return cleanOp({ meta: { ...meta, by: "own", created: NOW, org: ORG, on: "Night Owls", ot: "NX7" }, units, roster, brief, assign, ...rest });
}
/** The state after looking at `[minutes, op]`, one after the other. */
const after = (...looks) => looks.reduce((state, [at, op]) => attend(state, op, NOW + at * MIN), newAttendance(NOW));
const minutes = (state, op = opOf({})) => Object.fromEntries(Object.entries(orgRecord(state, op)?.people ?? {}).map(([rec, { t }]) => [rec, t]));

test("a player who is in the op at two looks a minute apart has one minute", () => {
  const op = opOf({ a: person("Nomad") });
  assert.deepEqual(minutes(after([0, op])), { a: 0 });
  assert.deepEqual(minutes(after([0, op], [1, op])), { a: 1 });
});

test("looks closer together than a minute add up, and what is told is whole minutes", () => {
  const op = opOf({ a: person("Nomad") });
  const looks = Array.from({ length: 91 }, (_, i) => [i / 60, op]);
  assert.deepEqual(minutes(after(...looks)), { a: 1 });
  assert.deepEqual(minutes(after(...looks, ...Array.from({ length: 30 }, (_, i) => [(91 + i) / 60, op]))), { a: 2 });
});

test("a gap of more than two minutes counts as two, and a clock that goes back counts nothing", () => {
  const op = opOf({ a: person("Nomad") });
  assert.deepEqual(minutes(after([0, op], [10, op])), { a: 2 });
  assert.deepEqual(minutes(after([0, op], [2, op])), { a: 2 });
  assert.deepEqual(minutes(after([0, op], [1, op], [-600, op], [-599, op])), { a: 2 });
});

test("whoever leaves stops counting and keeps their minutes, and coming back does not count the time away", () => {
  const both = opOf({ a: person("Nomad"), b: person("Vex") });
  const one = opOf({ a: person("Nomad") });
  assert.deepEqual(minutes(after([0, both], [1, both], [2, one], [3, one])), { a: 3, b: 1 });
  assert.deepEqual(minutes(after([0, both], [1, both], [2, one], [3, both], [4, both])), { a: 4, b: 2 });
});

test("somebody of whom the page has the brief record alone is there as well", () => {
  const op = opOf({}, { brief: { a: person("Nomad") } });
  assert.deepEqual(minutes(after([0, op], [1, op])), { a: 1 });
});

test("the record of an org's op: its summary, a line for everybody ever seen, and turnout for the accounts that are known", () => {
  const first = opOf({ a: person("Nomad"), b: person("Vex"), c: person("Wren") }, { assign: { a: { unit: "s2", role: "medic", lead: "squad" }, b: { unit: "s1", role: "pilot" } } });
  const then = opOf({ a: person("Nomad"), c: person("Wren") }, { assign: { a: { unit: "s2", role: "medic", lead: "squad" } } });
  const state = tie(tie(after([0, first], [1, first], [2, then]), "a", "acct"), "b", "vexacct");
  assert.deepEqual(orgRecord(state, then), {
    summary: { s: "platoon", by: "own", c: 3, n: "NIGHT RAID" },
    people: { a: { n: "Nomad", t: 2, u: "BRAVO", r: "medic", l: "squad", a: "acct" }, b: { n: "Vex", t: 1, u: "ALPHA", r: "pilot", a: "vexacct" }, c: { n: "Wren", t: 2 } },
    turnout: { acct: 2, vexacct: 1 },
  });
});

test("a record with nobody in it is none, and an op without a name has none in its record", () => {
  assert.equal(orgRecord(after([0, opOf({})]), opOf({})), null);
  const op = opOf({ a: person("Nomad") }, { name: "" });
  assert.deepEqual(orgRecord(after([0, op]), op).summary, { s: "platoon", by: "own", c: 1 });
});

test("only accounts that are members now are named, and a record keeps the account it was first tied to", () => {
  const op = opOf({ a: person("Nomad"), b: person("Vex") });
  const state = tie(tie(tie(after([0, op], [1, op]), "a", "first"), "a", "second"), "b", "gone");
  const { people, turnout } = orgRecord(state, op, { first: {}, second: {} });
  assert.deepEqual([people.a.a, "a" in people.b, turnout], ["first", false, { first: 1 }]);
  assert.deepEqual(tie(state, "nobody", "x"), state);
});

test("somebody with two records in one op has the time of both, and never more than the record is long", () => {
  const [x, y, both] = [opOf({ a: person("Nomad") }), opOf({ b: person("Nomad") }), opOf({ a: person("Nomad"), b: person("Nomad") })];
  const tied = (state, span) => orgRecord(tie(tie(state, "a", "me"), "b", "me"), both, null, span).turnout;
  assert.deepEqual(tied(after([0, x], [1, x], [2, y], [3, y]), 3 * MIN), { me: 2 });
  assert.deepEqual(tied(after([0, both], [1, both], [2, both]), 2 * MIN), { me: 2 });
  assert.deepEqual(tied(after([0, both], [1, both], [2, both]), 0), { me: 2 }, "a record that begins now is as long as somebody was there");
});

test("the unit, role and lead are the last ones they had, and in a squad op everybody is in its squad", () => {
  const before = opOf({ a: person("Nomad") }, { assign: { a: { unit: "s1", role: "pilot", lead: "squad" } } });
  const now = opOf({ a: person("Nomad 2") }, { assign: { a: { unit: "s3", role: "medic" } } });
  assert.deepEqual(orgRecord(after([0, before], [1, now]), now).people.a, { n: "Nomad 2", t: 1, u: "CHARLIE", r: "medic" });
  const squad = opOf({ a: person("Nomad") }, { shape: "squad" });
  assert.equal(orgRecord(after([0, squad]), squad).people.a.u, "ALPHA");
});

test("a program that forgets its callsign for a moment does not lose it, and one that never had one is there as ?", () => {
  const named = opOf({ a: person("Nomad"), b: person("?") });
  const unnamed = opOf({ a: person("?"), b: person("?") });
  const { people } = orgRecord(after([0, named], [1, unnamed]), unnamed);
  assert.deepEqual([people.a.n, people.b.n], ["Nomad", "?"]);
});

test("a player's own line is none until the page knows its player, and then says what the board shows of them", () => {
  const op = opOf({ a: person("Nomad") }, { assign: { a: { unit: "s2", role: "medic", lead: "platoon" } } });
  const state = after([0, op]);
  for (const nobody of [null, undefined, "b", "constructor"]) assert.equal(ownLine(state, op, nobody), null, String(nobody));
  assert.deepEqual(ownLine(state, op, "a"), { s: "platoon", n: "NIGHT RAID", o: ORG, ot: "NX7", u: "BRAVO", r: "medic", l: "platoon" });
  const plain = cleanOp({ ...newOpPlan("platoon"), roster: { a: person("Nomad") } });
  assert.deepEqual(ownLine(after([0, plain]), plain, "a"), { s: "platoon" });
});

/** Everything the game says of somebody, in every record an op has of them. */
const GAME = {
  hb: 3, st_at: NOW, loco: "seated", crew: "pilot", place: { 0: "Stanton", 1: "Lorville" }, ship: "Anvil Carrack : PILOT", veh: "spaceship", shard: "shard-1", jn: "c-AZaz09AAAAAAAAAB",
  ct: { t: "ESCORT", id: "1", g: "G", o: "Fly there", n: 1, m: 4 }, qt: { n: "Carrack", state: "traveling", dest: "Hurston" }, op: "flight", seat: "Pilot seat", arm: true,
  in_game: true, gl: "wait", ch: "LIVE", ver: "0.2.8", mm: "scm", inj: { 0: { p: "Head", s: "severe", t: 1, at: NOW } },
};

test("nothing from the game is in any record, whatever the op holds", () => {
  const op = opOf({ a: person("Nomad", { ...GAME, lvl: "down", hp: 12 }), b: person("Vex", GAME) }, {
    brief: { a: person("Nomad", { pl: "Lorville", ship: GAME.ship }), c: person("Wren", { pl: "Lorville", shard: "shard-1" }) },
    vitals: { a: { hp: 12, o2: 40, hr: 120, hull: 77, seen: NOW }, b: { hp: 90, seen: NOW } },
    assign: { a: { unit: "s1", role: "medic", lead: "squad" } },
  });
  const state = JSON.parse(JSON.stringify(tie(after([0, op], [1, op]), "a", "acct")));
  const record = orgRecord(state, op);
  assert.deepEqual(Object.keys(record).sort(), ["people", "summary", "turnout"]);
  assert.deepEqual(orgOpWrites(ORG, CODE, record, "stamp"), {
    [`orgs/${ORG}/ops/${CODE}`]: { s: "platoon", by: "own", c: 3, n: "NIGHT RAID", t0: "stamp", t1: "stamp" },
    [`orgs/${ORG}/people/${CODE}`]: { a: { n: "Nomad", t: 1, u: "ALPHA", r: "medic", l: "squad", a: "acct" }, b: { n: "Vex", t: 1 }, c: { n: "Wren", t: 1 } },
    [`orgs/${ORG}/turnout/acct/${CODE}`]: 1,
  });
  assert.deepEqual(ownLineWrites("me", CODE, ownLine(state, op, "a"), "stamp"), {
    [`accounts/me/ops/${CODE}`]: { s: "platoon", n: "NIGHT RAID", o: ORG, ot: "NX7", u: "ALPHA", r: "medic", l: "squad", t0: "stamp", t1: "stamp" },
  });
  // Nor in what the tab keeps for a reload.
  for (const said of ["Lorville", "Carrack", "shard-1", "ESCORT", "Hurston", "severe", "down", "0.2.8", "LIVE"]) assert.ok(!JSON.stringify(state).includes(said), said);
});

test("the count goes on after a reload", () => {
  const op = opOf({ a: person("Nomad") });
  const state = tie(after([0, op], [1, op]), "a", "acct");
  const again = readAttendance(JSON.stringify(state));
  assert.deepEqual(again, state);
  assert.deepEqual(orgRecord(attend(again, op, NOW + 2 * MIN), op).people, { a: { n: "Nomad", t: 2, a: "acct" } });
});

test("what is kept in the browser may be anything: what is no count is none, and whoever is odd in it is left out", () => {
  for (const text of [null, undefined, "", "{", "null", "7", "[]", "{}", '{"at":"x","people":{}}', '{"at":1,"people":7}']) assert.equal(readAttendance(text), null, String(text));
  const ok = { n: "Nomad", ms: 5, here: true };
  assert.deepEqual(readAttendance(JSON.stringify({ at: 1, people: { a: ok, b: 7, c: { ...ok, n: "" }, d: { ...ok, ms: -4 }, "e/f": ok, g: { ...ok, u: 5, r: "boss", l: "x", a: "no/id", hp: 3 } } })),
    { at: 1, people: { a: ok, g: ok } });
});

test("an id that the hub does not take in a record is left out, or it would refuse all of it", () => {
  const op = opOf({ "a-b": person("Nomad"), c: person("Vex") });
  assert.deepEqual(minutes(after([0, op], [1, op])), { c: 1 });
});

test("a count goes on from what the org's record holds: who left stays as recorded, and the larger number of minutes wins", () => {
  const op = opOf({ a: person("Nomad"), b: person("Vex") }, { assign: { a: { unit: "s2", role: "medic" } } });
  const mine = after([0, op], [2, op], [4, op]);
  const state = goOnFrom(mine, { a: { n: "Nomad", t: 40, u: "ALPHA", r: "pilot", a: "acct" }, b: { n: "Vex", t: 1 }, gone: { n: "Wren", t: 25, u: "ALPHA", r: "pilot", l: "squad", a: "wrenacct" } });
  const { summary, people, turnout } = orgRecord(attend(state, op, NOW + 5 * MIN), op, null, 60 * MIN);
  assert.equal(summary.c, 3);
  assert.deepEqual(people, { a: { n: "Nomad", t: 41, u: "BRAVO", r: "medic", a: "acct" }, b: { n: "Vex", t: 5 }, gone: { n: "Wren", t: 25, u: "ALPHA", r: "pilot", l: "squad", a: "wrenacct" } });
  assert.deepEqual(turnout, { acct: 41, wrenacct: 25 });
  assert.deepEqual(goOnFrom(mine, {}), mine);
});

test("somebody who comes back after the record was taken over goes on from their recorded minutes", () => {
  const [none, back] = [opOf({}), opOf({ gone: person("Wren") })];
  const state = goOnFrom(after([0, none]), { gone: { n: "Wren", t: 25 } });
  const { people } = orgRecord(attend(attend(state, back, NOW + MIN), back, NOW + 2 * MIN), back);
  assert.equal(people.gone.t, 26);
});

test("a record begins with the hub's time for it, else with the op, else now", () => {
  const written = (summary, begin) => orgOpWrites(ORG, CODE, { summary, people: {}, turnout: {}, begin }, "stamp")[`orgs/${ORG}/ops/${CODE}`];
  assert.deepEqual([written({ t0: 5 }, 3), written({}, 3), written({}, undefined)], [{ t0: 5, t1: "stamp" }, { t0: 3, t1: "stamp" }, { t0: "stamp", t1: "stamp" }]);
});

// ---- the debrief in an org's record ----

test("of each count the larger one stays, whoever has it, and nobody is lost", () => {
  const recorded = { a: { n: "Nomad", t: 5, d: 3, k: 1, s: 90 }, gone: { n: "Wren", t: 2, d: 2, b: 2, s: 40 }, calm: { n: "Vex", t: 5 } };
  const mine = { a: { d: 1, k: 2, b: 1, s: 100 }, late: { k: 1 } };
  assert.deepEqual(mergeCounts(recorded, mine), { a: { d: 3, k: 2, b: 1, s: 100 }, gone: { d: 2, b: 2, s: 40 }, late: { k: 1 } });
  assert.deepEqual([mergeCounts({}, mine), mergeCounts(mine, {}), mergeCounts({}, {})], [mine, mine, {}]);
});

test("counts are cut to what the hub takes, and one that is no number is none", () => {
  const { a, b } = mergeCounts({}, { a: { d: 20_000, k: Infinity, b: 1.9, s: 400_000 }, b: { d: NaN, k: "5", b: -1, s: null, d2: 5 } });
  assert.deepEqual([a, b], [{ d: 9999, k: 9999, b: 1, s: 360_000 }, undefined]);
});

test("a contract is the same one by squad and title: more objectives win, finished stays finished, and the record's own are kept", () => {
  const recorded = [{ u: "ALPHA", t: "Escort", n: 3 }, { u: "BRAVO", t: "Escort", n: 1, c: true }, { u: "ALPHA", t: "Dig", n: 2 }];
  const mine = [{ u: "ALPHA", t: "Mine", n: 0 }, { u: "ALPHA", t: "Escort", n: 1, c: true }, { u: "BRAVO", t: "Escort", n: 4 }, { u: "ALPHA", t: "Mine", n: 2 }];
  assert.deepEqual(mergeTasks(recorded, mine), [{ u: "ALPHA", t: "Escort", n: 3, c: true }, { u: "BRAVO", t: "Escort", n: 4, c: true }, { u: "ALPHA", t: "Dig", n: 2 }, { u: "ALPHA", t: "Mine", n: 2 }]);
  assert.deepEqual([mergeTasks(recorded, []), mergeTasks([], [])], [recorded, []]);
});

test("how a contract ended: finished is above all, then that somebody has it, then what the board saw, then what the record says", () => {
  const merged = (recorded, ...mine) => mergeTasks(recorded, mine).map(({ c, e }) => (c ? "done" : "") + (e ?? "")).join();
  const task = (more) => ({ u: "ALPHA", t: "Escort", n: 1, ...more });
  const [open, done, quit, failed, live] = [task(), task({ c: true }), task({ e: "q" }), task({ e: "f" }), task({ live: true })];
  assert.deepEqual([merged([done], quit), merged([quit], done)], ["done", "done"]);
  assert.deepEqual([merged([open], quit), merged([failed], quit), merged([], failed)], ["q", "q", "f"]);
  assert.deepEqual([merged([quit], live), merged([quit], quit, live), merged([done], live)], ["", "", "done"], "taken again");
  assert.deepEqual([merged([quit], open), merged([quit])], ["q", "q"], "a board that did not see it end does not wipe it");
  assert.deepEqual(mergeTasks([], [live]), [open], "what is for the merge alone is not kept");
  assert.deepEqual([merged([], open, quit), merged([], quit, open)], ["", "q"], "of two with one title the latest, which comes first");
  assert.deepEqual(mergeTasks([open], [quit]), [{ u: "ALPHA", t: "Escort", n: 1, e: "q" }]);
});

test("beyond sixty contracts the last ones are dropped, and none that the record holds", () => {
  const tasks = (from, count) => Array.from({ length: count }, (_, i) => ({ u: "ALPHA", t: `Job ${from + i}`, n: 1 }));
  const merged = mergeTasks(tasks(100, 50), [...tasks(0, 20), { u: "ALPHA", t: "Job 149", n: 7 }]);
  assert.deepEqual([merged.length, merged.slice(0, 49), merged[49].n, merged.slice(50)], [60, tasks(100, 49), 7, tasks(0, 10)]);
});

test("the record has the counts on the lines of those it lists, and the count itself takes nothing of them over", () => {
  const op = opOf({ a: person("Nomad"), b: person("Vex") });
  const state = goOnFrom(after([0, op], [1, op]), { a: { n: "Nomad", t: 1, d: 4 }, gone: { n: "Wren", t: 3, d: 2, s: 5 } });
  for (const line of Object.values(state.people)) assert.ok(!("d" in line) && !("s" in line));
  const { people } = orgRecord(state, op, null, Infinity, { a: { d: 4, s: 9 }, gone: { d: 2 }, nobody: { k: 1 } });
  assert.deepEqual(people, { a: { n: "Nomad", t: 1, d: 4, s: 9 }, b: { n: "Vex", t: 1 }, gone: { n: "Wren", t: 3, d: 2 } });
});
