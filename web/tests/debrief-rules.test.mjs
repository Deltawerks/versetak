// The debrief in an org's record of an op, against the hub's own rules (hub-rules.mjs): how often each person went down, died and came back
// up and how long they were down, the contracts the squads worked, and the time the record begins. Each refused write differs from one that
// is taken in the one thing its name says, and it is refused at the place that is wrong.
import { test } from "node:test";
import assert from "node:assert/strict";
import { STAMP, afterWrites, mayRead } from "./hub-rules.mjs";

const CODE = "K7QM2XPA9RTD";
const ORG = "aaaaAAAA00001111";
const OTHER = "bbbbBBBB00002222";
const MADE = 1_700_000_000_000;
const PEOPLE = `orgs/${ORG}/people/${CODE}`;
const TASKS = `orgs/${ORG}/tasks/${CODE}`;
const RECORD = `orgs/${ORG}/ops/${CODE}`;

const as = (uid) => ({ uid, signedUp: true });
const me = as("me");
const member = (r, n) => ({ r, n, at: 1, p: "0" });
const profile = (n, tag, by) => ({ n, tag, key: n.toLowerCase().replaceAll(" ", ""), by, at: 1 });

/**
 * A hub with an org of "yak": "me" and "ova" are its officers, "vex" is a member. "me" holds an op that is run for it. `role`: mine in the
 * org, null for none. `by`: who holds the op. `runFor`: the org it is run for, null for none. `leads`: whether I lead another org.
 * `kept`: what the org has already, by branch.
 */
function treeOf({ role = "officer", by = "me", runFor = ORG, leads = false, kept = {} } = {}) {
  return {
    orgs: {
      [ORG]: {
        profile: profile("Night Owls", "NX7", "yak"),
        members: { yak: member("owner", "Yak"), ova: member("officer", "Ova"), vex: member("member", "Vex"), ...(role && { me: member(role, "Nomad") }) },
        ...Object.fromEntries(Object.entries(kept).map(([branch, value]) => [branch, { [CODE]: value }])),
      },
      [OTHER]: { profile: profile("Day Larks", "DL", leads ? "me" : "kes"), members: leads ? { me: member("owner", "Nomad") } : { kes: member("owner", "Kestrel") } },
    },
    ops: { [CODE]: { meta: { shape: "squad", by, created: MADE, name: "NIGHT RAID", ...(runFor && { org: runFor, on: "Night Owls", ot: "NX7" }) }, units: { s1: { kind: "squad", name: "ALPHA", order: 0 } } } },
  };
}

const taken = (writes, name, { person = me, tree = treeOf() } = {}) => {
  const { tree: after, refused } = afterWrites(tree, writes, person);
  assert.equal(refused, undefined, name);
  return after;
};
const refused = (writes, where, name, { person = me, tree = treeOf() } = {}) => assert.equal(afterWrites(tree, writes, person).refused, where, name);

// ---- the contract a player last quit or failed, in their own record ----

test("a player's record may carry the contract they last quit or failed: a title, how and when, and nothing else", () => {
  const at = `ops/${CODE}/roster/me/cq`;
  const sent = (cq) => ({ [`ops/${CODE}/roster/me`]: { handle: "Nomad", lvl: "up", seen: STAMP, ...(cq !== undefined && { cq }) } });
  const cq = { t: "Clear the outpost", h: "q", at: MADE };
  for (const good of [undefined, cq, { ...cq, h: "f" }, { ...cq, t: "T" }, { ...cq, t: "T".repeat(100) }]) taken(sent(good), JSON.stringify(good));
  for (const field of Object.keys(cq)) refused(sent(Object.fromEntries(Object.entries(cq).filter(([key]) => key !== field))), `${at}: validate`, `without ${field}`);
  for (const [field, values] of Object.entries({ t: ["", "T".repeat(101), 5], h: ["", "x", "qf", "Q", true], at: ["1", true], id: ["c1"] })) {
    for (const value of values) refused(sent({ ...cq, [field]: value }), `${at}/${field}: validate`, `${field}: ${JSON.stringify(value)}`);
  }
  refused(sent("Clear the outpost"), `${at}: validate`, "a bare title");
});

// ---- a person's line ----

const LINE = { n: "Vex", t: 90, u: "ALPHA", r: "pilot", l: "squad", a: "vex" };
const COUNTS = { d: 4, k: 2, b: 3, s: 340 };
const MOST = { d: 9999, k: 9999, b: 9999, s: 360_000 };
const people = (counts) => ({ [PEOPLE]: { rvex: { ...LINE, ...counts } } });

test("a person's line may carry times down, deaths, times back up and seconds down, all, any one or none of them", () => {
  for (const [name, counts] of [["all four", COUNTS], ["the most of each", MOST], ["none, as today", {}]]) {
    assert.deepEqual(taken(people(counts), name).orgs[ORG].people[CODE].rvex, { ...LINE, ...counts }, name);
  }
  for (const field of Object.keys(COUNTS)) {
    for (const value of [1, COUNTS[field], MOST[field]]) taken(people({ [field]: value }), `only ${field}, ${value}`);
  }
});

test("a count that is no whole number within its limits is refused, and so is a field nobody knows beside them", () => {
  for (const field of Object.keys(COUNTS)) {
    for (const value of [1.5, -1, MOST[field] + 1, String(COUNTS[field]), true]) {
      refused(people({ ...COUNTS, [field]: value }), `${PEOPLE}/rvex/${field}: validate`, `${field}: ${JSON.stringify(value)}`);
    }
  }
  refused(people({ ...COUNTS, hp: 40 }), `${PEOPLE}/rvex/hp: validate`);
});

test("a line with counts is written by the one who holds the op and leads its org, and by nobody else", () => {
  const no = `${PEOPLE}: write`;
  refused(people(COUNTS), no, "a plain member who holds the op", { tree: treeOf({ role: "member" }) });
  refused(people(COUNTS), no, "an officer who does not hold it", { person: as("ova") });
  refused(people(COUNTS), no, "an op of another org", { tree: treeOf({ runFor: OTHER }) });
  taken(people(COUNTS), "the org's owner, when they hold it", { person: as("yak"), tree: treeOf({ by: "yak" }) });
});

// ---- the contracts ----

const TASK = { u: "ALPHA", t: "Clear the outpost", n: 3, c: true };
const { c: _, ...OPEN } = TASK;
const listOf = (count, task = TASK) => Object.fromEntries(Array.from({ length: count }, (__, i) => [String(i), task]));
const tasks = (list) => ({ [TASKS]: list });
const without = (field) => Object.fromEntries(Object.entries(TASK).filter(([key]) => key !== field));

test("the contracts are a list of one to sixty, each finished or not", () => {
  for (const [name, list] of [
    ["one", listOf(1)], ["one that is not finished", listOf(1, OPEN)], ["sixty", listOf(60)],
    ["one that was quit", listOf(1, { ...OPEN, e: "q" })], ["one that was failed", listOf(1, { ...OPEN, e: "f" })],
    ["the shortest", listOf(1, { u: "A", t: "T", n: 0 })], ["sixty of the longest", listOf(60, { u: "U".repeat(24), t: "T".repeat(80), n: 99, c: true })],
  ]) assert.deepEqual(taken(tasks(list), name).orgs[ORG].tasks[CODE], list, name);
  const fewer = taken(tasks(listOf(2, OPEN)), "written whole again", { tree: treeOf({ kept: { tasks: listOf(5) } }) });
  assert.deepEqual(fewer.orgs[ORG].tasks[CODE], listOf(2, OPEN));
});

test("a contract under any key but 0 to 59 is refused", () => {
  for (const key of ["60", "00", "07", "100", "-1", "1a", "x"]) refused(tasks({ ...listOf(1), [key]: TASK }), `${TASKS}/${key}: validate`, key);
});

test("a contract has a squad, a title and its objectives done, within their limits, and nothing else", () => {
  for (const field of ["u", "t", "n"]) refused(tasks({ 0: without(field) }), `${TASKS}/0: validate`, `without ${field}`);
  for (const [field, values] of Object.entries({ u: ["", "U".repeat(25), 5], t: ["", "T".repeat(81), 5], n: [100, -1, 1.5, "3"], c: [false, "true", 1], e: ["", "x", "qf", "Q", true, 1], m: [5] })) {
    for (const value of values) refused(tasks({ 0: { ...TASK, [field]: value } }), `${TASKS}/0/${field}: validate`, `${field}: ${JSON.stringify(value)}`);
  }
  refused(tasks({ ...listOf(59), 59: { ...TASK, m: 5 } }), `${TASKS}/59/m: validate`, "the last of sixty");
  refused(tasks({ 0: "Clear the outpost" }), `${TASKS}/0: validate`, "a bare title");
  refused(tasks("Clear the outpost"), `${TASKS}: validate`, "a text for the list");
});

test("the contracts are written by the one who holds the op and leads its org, and by nobody else", () => {
  const no = `${TASKS}: write`;
  taken(tasks(listOf(1)), "the org's owner, when they hold it", { person: as("yak"), tree: treeOf({ by: "yak" }) });
  refused(tasks(listOf(1)), no, "a plain member who holds the op", { tree: treeOf({ role: "member" }) });
  refused(tasks(listOf(1)), no, "a plain member who does not", { person: as("vex") });
  refused(tasks(listOf(1)), no, "a holder who leads another org and is not in this one", { tree: treeOf({ role: null, leads: true }) });
  refused(tasks(listOf(1)), no, "a holder who is in no org", { tree: treeOf({ role: null }) });
  refused(tasks(listOf(1)), no, "an op that is run for another org", { tree: treeOf({ runFor: OTHER }) });
  refused(tasks(listOf(1)), no, "an op that is run for none", { tree: treeOf({ runFor: null }) });
  refused({ [`orgs/${OTHER}/tasks/${CODE}`]: listOf(1) }, `orgs/${OTHER}/tasks/${CODE}: write`, "in another org of mine", { tree: treeOf({ leads: true }) });
  refused(tasks(listOf(1)), no, "an officer who does not hold it", { person: as("ova") });
  refused(tasks(listOf(1)), no, "the org's owner, who does not hold it", { person: as("yak") });
  refused(tasks(listOf(1)), no, "an outsider", { person: as("zed") });
  refused(tasks(listOf(1)), no, "nobody", { person: null });
  refused({ [`orgs/${ORG}/tasks`]: { [CODE]: listOf(1) } }, `orgs/${ORG}/tasks: write`, "through the branch");
  const { ops: _ops, ...ended } = treeOf();
  refused(tasks(listOf(1)), no, "after the op has ended", { tree: { ...ended, ended: { [CODE]: true } } });
});

test("the contracts are read by the org's members and by nobody else", () => {
  const tree = treeOf({ kept: { tasks: listOf(3) } });
  for (const uid of ["yak", "ova", "vex"]) assert.equal(mayRead(tree, TASKS, as(uid)), true, uid);
  for (const person of [as("zed"), as("kes"), null]) assert.equal(mayRead(tree, TASKS, person), false, person?.uid ?? "nobody");
});

test("the contracts are removed by the org's owner, and by the one who holds the op while they lead its org", () => {
  const tree = treeOf({ kept: { tasks: listOf(3), people: { rvex: LINE } } });
  assert.equal(taken({ [TASKS]: null }, "the owner", { person: as("yak"), tree }).orgs[ORG].tasks, undefined);
  const { people: left, tasks: listed } = taken({ [PEOPLE]: null, [TASKS]: null }, "the owner, with the people", { person: as("yak"), tree }).orgs[ORG];
  assert.deepEqual([left, listed], [undefined, undefined]);
  assert.equal(taken({ [TASKS]: null }, "the officer who holds the op", { tree }).orgs[ORG].tasks, undefined);
  taken({ [TASKS]: null }, "the officer who holds the op, when there are none");
  const kept = { tasks: listOf(3) };
  const { ops: _ops, ...ended } = tree;
  for (const [name, who] of [
    ["an officer who does not hold the op", { person: as("ova"), tree }], ["a member", { person: as("vex"), tree }], ["an outsider", { person: as("zed"), tree }], ["nobody", { person: null, tree }],
    ["a plain member who holds the op", { tree: treeOf({ role: "member", kept }) }],
    ["a holder who leads another org and is not in this one", { tree: treeOf({ role: null, leads: true, kept }) }],
    ["the holder of an op that is run for another org", { tree: treeOf({ runFor: OTHER, kept }) }],
    ["the holder of an op that is run for none", { tree: treeOf({ runFor: null, kept }) }],
    ["the officer who held it, after the op has ended", { tree: { ...ended, ended: { [CODE]: true } } }],
  ]) refused({ [TASKS]: null }, `${TASKS}: write`, name, who);
});

test("people and contracts are kept only under a code that an op can have", () => {
  const { orgs, ops } = treeOf();
  const under = (code) => ({ tree: { orgs, ops: { [code]: ops[CODE] } } });
  for (const [branch, value] of [["people", { rvex: { ...LINE, ...COUNTS } }], ["tasks", listOf(1)]]) {
    const at = (code) => `orgs/${ORG}/${branch}/${code}`;
    taken({ [at("0123456789AB")]: value }, `${branch}: another code`, under("0123456789AB"));
    for (const code of [CODE.slice(1), `${CODE}A`, CODE.toLowerCase(), `I${CODE.slice(1)}`]) refused({ [at(code)]: value }, `${at(code)}: write`, code, under(code));
  }
});

// ---- when the record begins ----

const SUMMARY = { s: "squad", by: "me", c: 2, n: "NIGHT RAID", t0: STAMP, t1: STAMP };
const summary = (t0) => ({ [RECORD]: { ...SUMMARY, t0 } });

test("a record begins at the hub's time or at the op's own beginning, and at no other", () => {
  const { t0, t1 } = taken(summary(STAMP), "the hub's time").orgs[ORG].ops[CODE];
  assert.equal(t0, t1);
  assert.equal(taken(summary(MADE), "the op's beginning").orgs[ORG].ops[CODE].t0, MADE);
  for (const t0 of [MADE - 1, MADE + 1, 0, String(MADE), Date.now() + 3_600_000]) refused(summary(t0), `${RECORD}/t0: validate`, JSON.stringify(t0));
});

test("the beginning of a record that is there stays as it is", () => {
  const BEGUN = MADE + 60_000;
  const tree = treeOf({ kept: { ops: { ...SUMMARY, t0: BEGUN, t1: BEGUN } } });
  assert.equal(taken(summary(BEGUN), "as it was", { tree }).orgs[ORG].ops[CODE].t0, BEGUN);
  for (const [name, t0] of [["the hub's time", STAMP], ["the op's beginning", MADE], ["another", BEGUN + 1]]) refused(summary(t0), `${RECORD}/t0: validate`, name, { tree });
});

// ---- the write that ends the op ----

/** The paths the site sends when an op for an org ends, and the contracts. */
const ending = (more = {}) => ({
  ...summary(MADE),
  [PEOPLE]: { rme: { n: "Nomad", t: 90, u: "ALPHA", a: "me", ...COUNTS }, rvex: { ...LINE, ...MOST }, rwren: { n: "Wren", t: 0 } },
  [`orgs/${ORG}/turnout/me/${CODE}`]: 90,
  [`orgs/${ORG}/turnout/vex/${CODE}`]: 90,
  [TASKS]: listOf(60),
  [`ops/${CODE}`]: null,
  [`ended/${CODE}`]: true,
  ...more,
});

test("an op for an org ends in one write with everybody's counts and its contracts", () => {
  const begun = treeOf({ kept: { ops: { ...SUMMARY, t0: MADE, t1: MADE + 1 }, people: { rvex: LINE }, tasks: listOf(2, OPEN) } });
  for (const [name, tree] of [["the first of the record", treeOf()], ["after others", begun]]) {
    const after = taken(ending(), name, { tree });
    assert.deepEqual([after.ops, after.ended], [undefined, { [CODE]: true }], name);
    assert.deepEqual([after.orgs[ORG].people[CODE].rvex, after.orgs[ORG].tasks[CODE]], [{ ...LINE, ...MOST }, listOf(60)], name);
  }
});

test("an ending write that clears the contracts is taken, whether there are any or not", () => {
  for (const [name, tree] of [["none there", treeOf()], ["some there", treeOf({ kept: { tasks: listOf(2) } })]]) {
    const after = taken(ending({ [TASKS]: null }), name, { tree });
    assert.deepEqual([after.ops, after.ended, after.orgs[ORG].tasks, after.orgs[ORG].people[CODE].rvex], [undefined, { [CODE]: true }, undefined, { ...LINE, ...MOST }], name);
  }
});

test("one wrong count or contract takes the whole ending write with it", () => {
  refused(ending({ [PEOPLE]: { rvex: { ...LINE, ...MOST, s: MOST.s + 1 } } }), `${PEOPLE}/rvex/s: validate`);
  refused(ending({ [TASKS]: listOf(61) }), `${TASKS}/60: validate`);
  refused(ending({ [TASKS]: null, [PEOPLE]: { rvex: { ...LINE, ...COUNTS, d: MOST.d + 1 } } }), `${PEOPLE}/rvex/d: validate`, "a count out of range beside contracts that are cleared");
});
