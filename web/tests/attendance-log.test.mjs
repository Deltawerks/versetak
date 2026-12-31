// When a board writes down who showed up, and when it does not: the online store on a hub that goes by its own rules (hub-rules.mjs), so a
// write that they do not have fails the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { attendanceLog } from "../attendance-log.js";
import { attend, newAttendance, orgRecord } from "../attendance.js";
import { debriefStep, newDebrief } from "../debrief.js";
import { claimKey, cleanOp } from "../op.js";
import { TURN_MS } from "../usage.js";
import { hiddenPage } from "./fake-dom.mjs";
import { fakeHub, fakeSignIn } from "./fake-hub.mjs";
import { STAMP, afterWrites } from "./hub-rules.mjs";

const NOW = 1_800_000_000_000;
const SEC = 1000;
const CODE = "K7QM2XPA9RTD";
const ORG = "aaaaAAAA00001111";
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

const nonceOf = (page) => `c-${page.padEnd(16, "0")}`;
const person = (handle, page = null, more = {}) => ({ handle, lvl: "up", seen: NOW, ver: "0.2.8", place: { 0: "Lorville" }, ship: "Anvil Carrack : PILOT", ...(page && { jn: nonceOf(page) }), ...more });
const member = (r, n, p = "0") => ({ r, n, at: 1, p });

/**
 * A hub with an org of "yak", with "me" as an officer and "vex" and "kes" in it, and an op that "me" holds for that org. `players`: by
 * record, the callsign and the page that acts for them. `role`: mine in the org, null for none. `meta`: more of the op's.
 */
function treeOf({ players = { rme: ["Nomad", "me"] }, by = "me", role = "officer", meta = {}, shape = "squad", brief = false, forOrg = true } = {}) {
  const pages = Object.fromEntries(Object.entries(players).filter(([, [, page]]) => page).map(([rec, [, page]]) => [page, rec]));
  const tied = Object.keys(pages);
  const roster = Object.fromEntries(Object.entries(players).map(([rec, [handle, page]]) => [rec, person(handle, page)]));
  const units = shape === "squad" ? { s1: { kind: "squad", name: "ALPHA", order: 0 } }
    : { p1: { kind: "platoon", name: "1ST PLATOON", order: 0 }, s1: { kind: "squad", name: "ALPHA", parent: "p1", order: 0 }, s2: { kind: "squad", name: "BRAVO", parent: "p1", order: 1 } };
  return {
    accounts: { me: { n: "Nomad", at: 1, in: { 0: ORG } } },
    orgs: { [ORG]: {
      profile: { n: "Night Owls", tag: "NX7", key: "nightowls", by: "yak", at: 1 },
      members: { yak: member("owner", "Yak"), ...(role && { me: member(role, "Nomad") }), vex: member("member", "Vex"), kes: member("member", "Kestrel") },
    } },
    ops: { [CODE]: {
      meta: { shape, by, created: 1, name: "NIGHT RAID", ...(forOrg && { org: ORG, on: "Night Owls", ot: "NX7" }), ...meta }, units, roster, pages,
      ...(brief && { brief: Object.fromEntries(Object.entries(roster).map(([rec, { place, ver, ...rest }]) => [rec, rest])) }),
      claims: Object.fromEntries(tied.map((page) => [claimKey(nonceOf(page)), { by: page, slot: "0" }])), slots: Object.fromEntries(tied.map((page) => [page, { 0: claimKey(nonceOf(page)) }])),
    } },
  };
}

let loads = 0;
/**
 * A board's log on that hub. `shown`: the record it shows as you. `board.ago(secs)`: time goes on, with a look each second, as on the board;
 * `board.sleep(ms)`: the same without a look. `board.debrief`: gives the debrief it keeps. `own()` and `org()`: what was written of either kind, as the hub was asked.
 */
async function openLog(t, tree = treeOf(), { uid = "me", signedUp = true, shown = "rme", kept = null } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  const board = { live: true, confirms: 0, answer: null, op: null, log: null, debrief: () => null };
  // Before the page goes: what is set up last is not taken down first.
  t.after(async () => {
    board.log?.stop();
    board.watching?.stop();
    await settle();
  });
  hiddenPage(t);
  fakeSignIn(t, { uid, how: signedUp ? "google.com" : "anonymous", email: signedUp ? "pat@example.test" : null });
  const hub = fakeHub(t, tree, { as: { uid, signedUp } });
  const { firebaseStore } = await import(`../store.js?page=attendance-${(loads += 1)}`);
  const store = firebaseStore();
  Object.assign(board, { hub, store, shown });
  const watch = board.watching = store.watch(CODE, (raw) => {
    if (!cleanOp(raw).exists) {
      board.log.stop(Boolean(raw.ended));
      board.op = null;
      return;
    }
    board.op = cleanOp(raw);
    board.log.look(board.op);
  }, () => {});
  board.log = attendanceLog({
    store, code: CODE, kept, player: () => board.shown, isLive: () => board.live, now: () => Date.now(), debrief: () => board.debrief(),
    confirm() {
      board.confirms += 1;
      return board.answer ? board.answer() : watch.confirm();
    },
  });
  await settle();
  const writes = (part) => hub.writes.map(([, fields]) => fields).filter((fields) => Object.keys(fields).some((path) => path.startsWith(part)));
  return Object.assign(board, {
    own: () => writes("accounts/"), org: () => writes("orgs/"),
    async ago(secs) {
      for (let i = 0; i < secs; i += 1) {
        t.mock.timers.tick(SEC);
        if (board.op) board.log.look(board.op);
        await settle();
      }
    },
    /** The timers that came due meanwhile run once the PC is awake again. */
    async sleep(ms) { t.mock.timers.tick(ms); await settle(); },
    async put(changes) { hub.put(changes); await settle(); },
    line: () => hub.tree().accounts.me.ops?.[CODE],
    record: (part) => hub.tree().orgs[ORG][part]?.[CODE],
    turnout: () => hub.tree().orgs[ORG].turnout,
    listens: () => hub.listening().filter((path) => path.startsWith("orgs/")),
  });
}
const TURN = TURN_MS / SEC;

// ---- a player's own line ----

test("a signed-in board writes its player's line at the first tie, every five minutes, and once more when it closes", async (t) => {
  const board = await openLog(t, treeOf({ by: "vex" }));
  assert.deepEqual(board.own().length, 1);
  assert.deepEqual(board.line(), { s: "squad", n: "NIGHT RAID", o: ORG, ot: "NX7", u: "ALPHA", t0: NOW, t1: NOW });
  await board.ago(TURN - 1);
  assert.equal(board.own().length, 1);
  await board.put({ [`ops/${CODE}/assign`]: { rme: { role: "medic", lead: "squad" } } });
  await board.ago(1);
  assert.deepEqual([board.own().length, board.line()], [2, { s: "squad", n: "NIGHT RAID", o: ORG, ot: "NX7", u: "ALPHA", r: "medic", l: "squad", t0: NOW, t1: NOW + TURN_MS }]);
  await board.ago(60);
  board.log.stop();
  await settle();
  assert.deepEqual([board.own().length, board.line().t0, board.line().t1], [3, NOW, NOW + TURN_MS + 60_000]);
  await board.ago(TURN);
  assert.deepEqual([board.own().length, board.hub.refusals], [3, []]);
});

test("the line is written only while the board is tied to the player it shows as you the proven way", async (t) => {
  const others = { rme: ["Nomad", "me"], rvex: ["Vex", "vex"], rwren: ["Wren", null] };
  const cases = {
    "nobody is you": [others, null], "THIS IS ME on another row": [others, "rvex"], "a row without a page": [others, "rwren"],
    "a link that names somebody, and no tie at all": [{ rwren: ["Wren", null] }, "rwren"], "somebody else's page says so": [{ rvex: ["Vex", "vex"] }, "rvex"],
  };
  for (const [name, [players, shown]] of Object.entries(cases)) await t.test(name, async (each) => {
    const board = await openLog(each, treeOf({ players, by: "vex" }), { shown });
    await board.ago(TURN);
    board.log.leave();
    board.log.stop();
    await settle();
    assert.deepEqual([board.own(), board.hub.refusals], [[], []]);
  });
});

test("a tie that comes later writes at once, and one that is let go writes no more", async (t) => {
  const board = await openLog(t, treeOf({ by: "vex" }), { shown: null });
  await board.ago(30);
  assert.equal(board.own().length, 0);
  board.shown = "rme";
  await board.ago(1);
  assert.deepEqual([board.own().length, board.line().t0], [1, NOW + 31_000]);
  await board.put({ [`ops/${CODE}/pages/me`]: null });
  await board.ago(TURN);
  board.log.stop();
  await settle();
  assert.equal(board.own().length, 1);
});

test("a browser without an account writes nothing, keeps nothing and listens to nothing more", async (t) => {
  const board = await openLog(t, treeOf({ by: "me" }), { signedUp: false });
  await board.ago(2 * TURN);
  assert.equal(await board.log.last(), null);
  board.log.leave();
  board.log.stop();
  await settle();
  assert.deepEqual([board.own(), board.org(), board.listens(), board.confirms, board.log.text()], [[], [], [], 0, null]);
  assert.ok(![...board.hub.ever].some((path) => /^(orgs|accounts)/.test(path)));
});

test("after a reload the line keeps the time it began, and what is no longer so is gone from it", async (t) => {
  const tree = treeOf({ by: "vex", forOrg: false });
  tree.accounts.me.ops = { [CODE]: { s: "squad", t0: NOW - 900_000, t1: NOW - 60_000, n: "OLD NAME", u: "ALPHA", r: "pilot", l: "squad" } };
  const board = await openLog(t, tree);
  assert.deepEqual(board.line(), { s: "squad", n: "NIGHT RAID", u: "ALPHA", t0: NOW - 900_000, t1: NOW });
  assert.deepEqual(board.hub.refusals, []);
});

test("a line that the hub refuses is dropped, and not tried again before the next turn", async (t) => {
  const tree = treeOf({ by: "vex" });
  delete tree.accounts.me; // signed up, and still without a callsign: the hub has no account to put it in
  const board = await openLog(t, tree);
  assert.equal(board.own().length, 1);
  await board.ago(TURN - 1);
  assert.equal(board.own().length, 1);
  await board.put({ "accounts/me": { n: "Nomad", at: 1 } });
  await board.ago(1);
  assert.deepEqual([board.own().length, board.line().t0], [2, NOW + TURN_MS]);
});

test("without a connection nothing is written, neither then nor when it is back, until the next turn", async (t) => {
  const board = await openLog(t);
  const written = () => [board.own().length, board.org().length];
  board.live = false;
  await board.ago(TURN + 10);
  board.log.leave();
  await settle();
  assert.deepEqual([await board.log.last(), written()], [null, [1, 1]]);
  board.live = true;
  await board.ago(TURN - 11);
  assert.deepEqual(written(), [1, 1]);
  await board.ago(1);
  assert.deepEqual([written(), board.hub.refusals], [[2, 2], []]);
});

test("a PC that slept through the end of an op does not claim the time it slept", async (t) => {
  const board = await openLog(t, treeOf({ by: "vex" }));
  await board.ago(60);
  await board.sleep(5 * 3_600_000);
  board.log.look(board.op);
  await board.put({ [`ops/${CODE}`]: null, [`ended/${CODE}`]: true });
  assert.equal(board.line().t1, NOW, "what it wrote before");
});

test("whoever sees the op end writes their line a last time, and the hub takes it", async (t) => {
  const board = await openLog(t, treeOf({ by: "vex" }));
  await board.ago(90);
  await board.put({ [`ops/${CODE}`]: null, [`ended/${CODE}`]: true });
  assert.deepEqual([board.line().t1, board.hub.refusals], [NOW + 90_000, []]);
});

test("when the player leaves the op their line gets its last time at that moment, once", async (t) => {
  for (const shape of ["squad", "platoon"]) await t.test(shape, async (each) => {
    const board = await openLog(each, treeOf({ by: "vex", players: { rme: ["Nomad", "me"], rvex: ["Vex", "vex"] }, shape, brief: shape === "platoon" }));
    board.watching.setDetail(["rme"]);
    await board.ago(90);
    await board.put({ [`ops/${CODE}/assign`]: { rme: { role: "medic" } } });
    const { t0, t1, ...before } = board.line();
    const count = board.own().length;
    await board.put({ [`ops/${CODE}/roster/rme`]: null, [`ops/${CODE}/brief/rme`]: null });
    await board.ago(1);
    const last = board.line();
    assert.deepEqual([board.own().length, last], [count + 1, { ...before, r: "medic", t0, t1: last.t1 }]);
    assert.ok(last.t1 >= NOW + 90_000 && last.t1 <= NOW + 91_000, String(last.t1 - NOW));
    await board.ago(2 * TURN);
    await board.put({ [`ops/${CODE}`]: null, [`ended/${CODE}`]: true });
    assert.deepEqual([board.own().length, board.line(), board.hub.refusals], [count + 1, last, []]);
  });
});

test("whoever leaves and comes back has a last time for each", async (t) => {
  const board = await openLog(t, treeOf({ by: "vex" }));
  await board.put({ [`ops/${CODE}/roster/rme`]: null });
  await board.ago(60);
  assert.equal(board.own().length, 2);
  await board.put({ [`ops/${CODE}/roster/rme`]: person("Nomad", "me") });
  await board.ago(TURN - 60);
  assert.equal(board.own().length, 3);
  await board.put({ [`ops/${CODE}/roster/rme`]: null });
  await board.ago(1);
  assert.deepEqual([board.own().length, board.hub.refusals], [4, []]);
});

test("a player who left while the connection was away gets the last time when it is back, unless that took long", async (t) => {
  for (const [secs, isWritten] of [[20, true], [600, false]]) await t.test(String(secs), async (each) => {
    const board = await openLog(each, treeOf({ by: "vex" }));
    await board.ago(10);
    board.live = false;
    await board.put({ [`ops/${CODE}/roster/rme`]: null });
    assert.equal(board.own().length, 1);
    await board.sleep(secs * SEC);
    board.live = true;
    await board.ago(TURN);
    assert.equal(board.own().length, isWritten ? 2 : 1);
  });
});

test("a player whom the board was let go of before they left gets no last time", async (t) => {
  const board = await openLog(t, treeOf({ by: "vex" }));
  await board.put({ [`ops/${CODE}/pages/me`]: null });
  await board.ago(5);
  await board.put({ [`ops/${CODE}/roster/rme`]: null });
  await board.ago(TURN);
  assert.equal(board.own().length, 1);
});

test("a player whose line was never taken gets no last time", async (t) => {
  const tree = treeOf({ by: "vex" });
  delete tree.accounts.me;
  const board = await openLog(t, tree);
  await board.put({ [`ops/${CODE}/roster/rme`]: null });
  await board.ago(TURN);
  assert.equal(board.own().length, 1);
});

// ---- the org's record ----

const CROWD = { rme: ["Nomad", "me"], rvex: ["Vex", "vex"], rwren: ["Wren", null], rzed: ["Zed", "stranger"] };

test("the owner's board writes the org's record when it starts and every five minutes, after asking for the whole op once each time", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  assert.deepEqual([board.org().length, board.confirms, board.listens()], [1, 1, [`orgs/${ORG}/members`]]);
  await board.ago(TURN - 1);
  assert.deepEqual([board.org().length, board.confirms], [1, 1]);
  await board.ago(1);
  assert.deepEqual([board.org().length, board.confirms], [2, 2]);
  assert.deepEqual(board.record("ops"), { s: "squad", by: "me", c: 4, n: "NIGHT RAID", t0: NOW, t1: NOW + TURN_MS });
  assert.deepEqual(board.record("people"), {
    rme: { n: "Nomad", t: 5, u: "ALPHA", a: "me" }, rvex: { n: "Vex", t: 5, u: "ALPHA", a: "vex" }, rwren: { n: "Wren", t: 5, u: "ALPHA" }, rzed: { n: "Zed", t: 5, u: "ALPHA" },
  }, "a page that is not in the org is not named");
  assert.deepEqual([board.turnout(), board.hub.refusals], [{ me: { [CODE]: 5 }, vex: { [CODE]: 5 } }, []]);
  await board.ago(60);
  board.log.stop();
  await settle();
  assert.deepEqual([board.org().length, board.confirms, board.record("people").rvex.t, board.listens()], [3, 2, 6, []]);
});

test("in a platoon, whom the board has only a brief record of is tied by the whole op that it asks for", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD, shape: "platoon", brief: true }));
  await board.ago(15);
  await board.put({ [`ops/${CODE}/roster/rkes`]: person("Kestrel", "kes"), [`ops/${CODE}/brief/rkes`]: { handle: "Kestrel", lvl: "up", seen: NOW, jn: nonceOf("kes") } });
  await board.put({ [`ops/${CODE}/pages/kes`]: "rkes", [`ops/${CODE}/claims/${claimKey(nonceOf("kes"))}`]: { by: "kes", slot: "0" } });
  // Told to this question alone, as while the board has still to draw what came with it.
  board.answer = async () => ({ ...board.hub.tree().ops[CODE], whole: true });
  await board.ago(TURN - 15);
  assert.ok(board.op.roster.rvex.brief && board.op.roster.rkes.brief, "the board itself does not load them");
  assert.deepEqual([Object.entries(board.record("people")).map(([rec, { a }]) => [rec, a]), board.hub.refusals], [[["rme", "me"], ["rvex", "vex"], ["rwren", undefined], ["rzed", undefined], ["rkes", "kes"]], []]);
});

test("a player who leaves keeps their minutes and the account they were tied to", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  await board.ago(120);
  await board.put({ [`ops/${CODE}/roster/rvex`]: null });
  await board.ago(TURN - 120);
  assert.deepEqual([board.record("people").rvex, board.turnout().vex, board.record("ops").c], [{ n: "Vex", t: 2, u: "ALPHA", a: "vex" }, { [CODE]: 2 }, 4]);
});

test("who has left the org since is still in the record, without an account, and the record is taken", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  await board.put({ [`orgs/${ORG}/members/vex`]: null });
  await board.ago(TURN);
  assert.deepEqual([board.record("people").rvex, board.hub.refusals], [{ n: "Vex", t: 5, u: "ALPHA" }, []]);
});

test("nothing is written of an op that nobody is in yet, and the first turn with somebody writes it", async (t) => {
  const board = await openLog(t, treeOf({ players: {} }), { shown: null });
  assert.deepEqual([board.org(), board.confirms], [[], 1]);
  await board.put({ [`ops/${CODE}/roster/rwren`]: person("Wren") });
  await board.ago(TURN);
  assert.deepEqual([board.org().length, board.record("ops").t0, board.hub.refusals], [1, NOW + TURN_MS, []]);
});

test("the owner's board writes no record, asks for nothing and listens to nothing more, when it is not the one to", async (t) => {
  const cases = {
    "no org": { forOrg: false }, "somebody else holds the op": { by: "vex" }, "a member who does not lead": { role: "member" }, "no member any more": { role: null },
  };
  for (const [name, how] of Object.entries(cases)) await t.test(name, async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD, ...how }));
    await board.ago(2 * TURN);
    assert.equal(await board.log.last(), null);
    board.log.leave();
    board.log.stop();
    await settle();
    assert.deepEqual([board.org(), board.confirms, board.listens(), [...board.hub.ever].filter((path) => path.startsWith("orgs/")), board.hub.refusals], [[], 0, [], [], []]);
  });
});

test("an owner who stops leading the org writes no more from then on, and is told nothing of the org", async (t) => {
  for (const change of [{ [`orgs/${ORG}/members/me/r`]: "member" }, { [`orgs/${ORG}/members/me`]: null }]) await t.test(JSON.stringify(change), async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD }));
    await board.put(change);
    assert.deepEqual(board.listens(), []);
    await board.ago(2 * TURN);
    assert.equal(await board.log.last(), null);
    assert.deepEqual([board.org().length, board.confirms, board.hub.refusals], [1, 1, []]);
  });
});

test("when the op changes hands the old owner's board stops, and the new owner's goes on from its own count, if it leads the org", async (t) => {
  await t.test("away", async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD }));
    await board.put({ [`ops/${CODE}/meta/by`]: "vex" });
    await board.ago(TURN);
    assert.deepEqual([board.org().length, board.confirms, board.listens(), await board.log.last()], [1, 1, [], null]);
  });
  await t.test("to me", async (each) => {
    const tree = treeOf({ players: CROWD, by: "vex" });
    tree.orgs[ORG].ops = { [CODE]: { s: "squad", by: "vex", t0: NOW - 600_000, t1: NOW - 1000, c: 9 } };
    const board = await openLog(each, tree);
    await board.ago(120);
    assert.deepEqual([board.org(), board.listens()], [[], []]);
    await board.put({ [`ops/${CODE}/meta/by`]: "me" });
    assert.deepEqual([board.record("ops"), board.record("people").rwren.t, board.hub.refusals], [{ s: "squad", by: "me", c: 4, n: "NIGHT RAID", t0: NOW - 600_000, t1: NOW + 120_000 }, 2, []]);
  });
});

test("a record that the hub refuses is not tried again before the next turn", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  board.hub.failure = "PERMISSION_DENIED";
  await board.ago(TURN);
  assert.equal(board.org().length, 2);
  await board.ago(TURN - 1);
  assert.equal(board.org().length, 2);
  board.hub.failure = null;
  await board.ago(1);
  assert.deepEqual([board.org().length, board.record("ops").t0, board.record("people").rvex.t], [3, NOW, 10]);
});

test("while the hub does not say who is in the op, it is asked once each turn and nothing is written", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  board.answer = () => new Promise(() => {});
  await board.ago(3 * TURN);
  assert.deepEqual([board.org().length, board.confirms], [1, 4]);
});

test("a turn that never ends, or that throws, is followed by a turn that works", async (t) => {
  const broken = { "never ends": () => new Promise(() => {}), throws: () => { throw new Error("broken"); }, "has no use for the answer": async () => ({ whole: true, get meta() { throw new Error("broken"); } }) };
  for (const [name, answer] of Object.entries(broken)) await t.test(name, async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD }));
    board.answer = answer;
    await board.ago(TURN);
    assert.deepEqual([board.org().length, board.confirms], [1, 2]);
    board.answer = null;
    await board.ago(TURN);
    assert.deepEqual([board.org().length, board.confirms, board.record("people").rvex.t, board.hub.refusals], [2, 3, 10, []]);
  });
});

test("an answer that comes once the next turn has begun writes nothing of its own", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  let answer;
  board.answer = () => new Promise((resolve) => { answer = resolve; });
  await board.ago(TURN);
  board.answer = null;
  await board.ago(TURN);
  answer(null);
  await settle();
  assert.deepEqual([board.org().length, board.hub.refusals], [2, []]);
});

test("whoever holds the op and is made an officer later starts the record at the next turn, and again after a while as a member", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD, role: "member" }));
  await board.ago(TURN + 60);
  assert.deepEqual([board.org(), board.listens()], [[], []]);
  await board.put({ [`orgs/${ORG}/members/me/r`]: "officer" });
  await board.ago(TURN - 61);
  assert.equal(board.org().length, 0);
  await board.ago(1);
  assert.deepEqual([board.org().length, board.record("people").rvex.t, board.listens()], [1, 10, [`orgs/${ORG}/members`]]);
  await board.put({ [`orgs/${ORG}/members/me/r`]: "member" });
  await board.ago(TURN);
  assert.deepEqual([board.org().length, board.listens()], [1, []]);
  await board.put({ [`orgs/${ORG}/members/me/r`]: "officer" });
  await board.ago(TURN);
  assert.deepEqual([board.org().length, board.hub.refusals], [2, []]);
});

test("a write of either kind that the hub never answers is not tried again before the next turn, and then once", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  const { update } = globalThis.fakeHub;
  const sent = { accounts: 0, orgs: 0 };
  globalThis.fakeHub.update = (path, writes) => {
    const [kind] = path || Object.keys(writes)[0].split("/");
    if (path || !(kind in sent)) return update(path, writes);
    sent[kind] += 1;
    return new Promise(() => {});
  };
  await board.ago(TURN);
  assert.deepEqual(sent, { accounts: 1, orgs: 1 });
  await board.ago(TURN - 1);
  assert.deepEqual(sent, { accounts: 1, orgs: 1 });
  await board.ago(1);
  assert.deepEqual(sent, { accounts: 2, orgs: 2 });
  globalThis.fakeHub.update = update;
  await board.ago(TURN);
  assert.deepEqual([board.line().t1, board.record("people").rvex.t, board.hub.refusals], [NOW + 3 * TURN_MS, 15, []]);
});

test("a record that the org's owner dropped meanwhile begins anew at the next turn", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  await board.put({ [`orgs/${ORG}/ops`]: null, [`orgs/${ORG}/people`]: null });
  await board.ago(TURN);
  assert.deepEqual([board.record("ops").t0, board.hub.refusals], [NOW + TURN_MS, []]);
});

test("without the whole op the record is written all the same, with the ties that are known", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  board.answer = async () => { throw new Error("no answer"); };
  await board.ago(TURN);
  assert.deepEqual([board.record("people").rvex, board.hub.refusals], [{ n: "Vex", t: 5, u: "ALPHA", a: "vex" }, []]);
});

test("the count of this tab goes on after a reload", async (t) => {
  const tree = treeOf({ players: CROWD });
  let count = newAttendance(NOW - 121_000);
  for (const at of [-121_000, -61_000, -1000]) count = attend(count, cleanOp(tree.ops[CODE]), NOW + at);
  const board = await openLog(t, tree, { kept: JSON.stringify(count) });
  assert.equal(board.record("people").rwren.t, 2);
  assert.deepEqual(Object.keys(JSON.parse(board.log.text()).people), Object.keys(CROWD));
});

/** The op as another board has recorded it before: with Wren still there, and two who have left. */
const RECORDED = { rwren: { n: "Wren", t: 40, u: "ALPHA" }, rold: { n: "Old", t: 33, u: "BRAVO", r: "pilot", l: "squad", a: "kes" }, rleft: { n: "Left", t: 7, a: "nomember" } };
function recordedTree(how = {}) {
  const tree = treeOf({ players: CROWD, ...how });
  Object.assign(tree.orgs[ORG], { ops: { [CODE]: { s: "squad", by: "vex", t0: NOW - 3_000_000, t1: NOW - 1000, c: 3 } }, people: { [CODE]: RECORDED }, turnout: { kes: { [CODE]: 33 } } });
  return tree;
}

test("a board that takes the op over keeps who left before it came, and minutes go on", async (t) => {
  const board = await openLog(t, recordedTree({ by: "vex" }));
  await board.ago(120);
  await board.put({ [`ops/${CODE}/meta/by`]: "me" });
  const { rold, rleft, rwren, rvex } = board.record("people");
  assert.deepEqual([rold, rleft, rwren.t, rvex.t], [RECORDED.rold, { n: "Left", t: 7 }, 40, 2], "and who is no member any more has no account");
  assert.deepEqual([board.record("ops").c, board.record("ops").t0, board.turnout().kes], [6, NOW - 3_000_000, { [CODE]: 33 }]);
  await board.ago(TURN);
  assert.deepEqual([board.record("people").rold, board.record("people").rwren.t, board.hub.refusals], [RECORDED.rold, 43, []]);
});

test("an op that is handed away and comes back is read again: what the other board recorded meanwhile stays", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  await board.put({ [`ops/${CODE}/meta/by`]: "vex" });
  await board.put({ [`orgs/${ORG}/people/${CODE}/rold`]: RECORDED.rold });
  await board.put({ [`ops/${CODE}/meta/by`]: "me" });
  assert.deepEqual([board.record("people").rold, board.record("ops").c, board.hub.refusals], [RECORDED.rold, 5, []]);
});

test("the owner's board in a new tab goes on from the record, and with a count of its own the larger number wins", async (t) => {
  const tree = recordedTree();
  let count = newAttendance(NOW - 121_000);
  for (const at of [-121_000, -61_000, -1000]) count = attend(count, cleanOp(tree.ops[CODE]), NOW + at);
  count.people.rwren.ms = 50 * 60_000;
  for (const [kept, minutes] of [[null, 40], [JSON.stringify(count), 50]]) await t.test(String(minutes), async (each) => {
    const board = await openLog(each, tree, { kept });
    assert.deepEqual([board.record("people").rwren.t, board.record("people").rold, board.hub.refusals], [minutes, RECORDED.rold, []]);
  });
});

test("without having read the record that is there nothing is written, and the next turn reads again", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD, by: "vex" }));
  const { get } = globalThis.fakeHub;
  let reads = 0;
  let fails = true;
  globalThis.fakeHub.get = async (path) => {
    if (!path.startsWith(`orgs/${ORG}/people/`)) return get(path);
    reads += 1;
    if (fails) throw new Error("Permission denied");
    return get(path);
  };
  await board.put({ [`orgs/${ORG}/people`]: { [CODE]: RECORDED } });
  await board.put({ [`ops/${CODE}/meta/by`]: "me" });
  await board.ago(10);
  board.log.leave();
  await settle();
  assert.deepEqual([reads, board.org(), await board.log.last()], [2, [], null], "nor when the page is left or the op ends");
  fails = false;
  await board.ago(TURN - 11);
  assert.deepEqual([reads, board.org()], [3, []]);
  await board.ago(1);
  assert.deepEqual([reads, board.org().length, board.record("people").rold], [4, 1, RECORDED.rold]);
  await board.ago(2 * TURN);
  assert.deepEqual([reads, board.org().length, board.hub.refusals], [6, 3, []], "once for each write");
});

test("the first board of an op writes at once: a record that is not there is an answer too", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  assert.deepEqual([board.org().length, Object.keys(board.record("people")), board.record("ops").t0], [1, Object.keys(CROWD), NOW]);
});

/** What another device of this player's account writes of the op meanwhile. */
const byAnother = (people, at) => ({ [`orgs/${ORG}/people/${CODE}`]: people, [`orgs/${ORG}/ops/${CODE}`]: { s: "squad", by: "me", t0: NOW, t1: at, c: Object.keys(people).length } });

test("a board that slept while another one of its owner recorded does not undo that, at its turn or at the end of the op", async (t) => {
  for (const how of ["turn", "end"]) await t.test(how, async (each) => {
    const { rme, rvex } = CROWD;
    const board = await openLog(each, treeOf({ players: { rme, rvex } }));
    await board.ago(180);
    await board.sleep(3_600_000);
    const recorded = { rvex: { n: "Vex", t: 60, u: "ALPHA", a: "vex" }, rwren: { n: "Wren", t: 30, u: "ALPHA", r: "medic" } };
    await board.put(byAnother(recorded, Date.now()));
    await board.ago(1);
    await board.put({ [`ops/${CODE}/roster/rvex/seen`]: Date.now() });
    await board.ago(1);
    if (how === "turn") await board.ago(TURN);
    else await board.store.endOp(CODE, await board.log.last());
    const { rvex: vex, rwren } = board.record("people");
    assert.deepEqual([rwren, vex.t >= 60 && vex.t <= 65, vex.a, board.record("ops").c, board.hub.refusals], [recorded.rwren, true, "vex", 3, []], JSON.stringify(vex));
  });
});

test("two boards of one owner: the list has everybody either of them saw, and nobody's minutes go down", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  // The other one saw Kestrel, and has its own idea of the rest. It reads and merges as this one does.
  let other = { rvex: { n: "Vex", t: 9, a: "vex" }, rkes: { n: "Kestrel", t: 4, a: "kes" } };
  let before = board.record("people");
  const check = (now) => {
    for (const [rec, { t }] of Object.entries(before)) assert.ok(now[rec]?.t >= t, `${rec}: ${t}, then ${now[rec]?.t}`);
    before = now;
  };
  for (let round = 1; round <= 4; round += 1) {
    const merged = { ...before };
    for (const [rec, line] of Object.entries(other)) merged[rec] = { ...merged[rec], ...line, t: Math.max(line.t, before[rec]?.t ?? 0) };
    await board.put(byAnother(merged, Date.now()));
    check(board.record("people"));
    await board.ago(TURN);
    check(board.record("people"));
    other = { ...other, rvex: { ...other.rvex, t: other.rvex.t + 5 } };
  }
  assert.deepEqual([Object.keys(before).sort(), before.rkes, before.rvex.t, before.rwren.t, board.hub.refusals], [["rkes", "rme", "rvex", "rwren", "rzed"], { n: "Kestrel", t: 4, a: "kes" }, 24, 20, []]);
});

test("an answer that comes after the op has changed hands is not used, also when the op has come back since", async (t) => {
  for (const isBack of [false, true]) await t.test(isBack ? "and back" : "away", async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD }));
    const { get } = globalThis.fakeHub;
    const answers = [];
    globalThis.fakeHub.get = (path) => (path.startsWith(`orgs/${ORG}/people/`) ? new Promise((resolve) => { answers.push(() => resolve(get(path))); }) : get(path));
    await board.ago(TURN);
    assert.equal(answers.length, 1);
    await board.put({ [`ops/${CODE}/meta/by`]: "vex" });
    if (isBack) await board.put({ [`ops/${CODE}/meta/by`]: "me" });
    answers[0]();
    await settle();
    assert.deepEqual([board.org().length, board.hub.refusals], [1, []]);
  });
});

test("an account with two records at the same time has no more turnout than the record is long", async (t) => {
  const tree = recordedTree();
  tree.orgs[ORG].ops[CODE].t0 = NOW - 40 * 60_000;
  tree.orgs[ORG].people[CODE] = { rold: { n: "Vex", t: 40, a: "vex" }, rvex: { n: "Vex", t: 40, a: "vex" } };
  const board = await openLog(t, tree);
  assert.equal(board.turnout().vex[CODE], 40);
  await board.ago(TURN);
  assert.deepEqual([board.turnout().vex[CODE], board.hub.refusals], [45, []]);
});

test("a line whose write is under way when the player leaves, or the op ends, gets its last time after that", async (t) => {
  for (const [how, change] of [["leaves", { [`ops/${CODE}/roster/rme`]: null }], ["ends", { [`ops/${CODE}`]: null, [`ended/${CODE}`]: true }]]) await t.test(how, async (each) => {
    const board = await openLog(each, treeOf({ by: "vex" }));
    const { update } = globalThis.fakeHub;
    let settleWrite = null;
    globalThis.fakeHub.update = async (path, writes) => {
      if (path || settleWrite) return update(path, writes);
      await new Promise((resolve) => { settleWrite = resolve; });
      return update(path, writes);
    };
    await board.ago(TURN);
    await board.put(change);
    await board.ago(5);
    if (how === "ends") await board.sleep(5000);
    assert.equal(board.own().length, 1, "still under way");
    settleWrite();
    await settle();
    assert.deepEqual([board.own().length, board.line().t0, board.hub.refusals], [3, NOW, []]);
  });
});

test("a line that the hub never took is not sent when the op ends", async (t) => {
  const tree = treeOf({ by: "vex" });
  delete tree.accounts.me;
  const board = await openLog(t, tree);
  await board.put({ [`ops/${CODE}`]: null, [`ended/${CODE}`]: true });
  assert.equal(board.own().length, 1);
});

// ---- the end of the op ----

test("ending the op writes the record and the end in one write", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  await board.ago(120);
  await board.put({ [`ops/${CODE}/roster/rkes`]: person("Kestrel", "kes"), [`ops/${CODE}/pages/kes`]: "rkes", [`ops/${CODE}/claims/${claimKey(nonceOf("kes"))}`]: { by: "kes", slot: "0" } });
  await board.ago(60);
  const before = board.org().length;
  const last = await board.log.last();
  assert.equal(last.org, ORG);
  await board.store.endOp(CODE, last);
  await settle();
  const [write] = board.org().slice(before);
  assert.equal(board.org().length, before + 1);
  assert.deepEqual([write[`ops/${CODE}`], write[`ended/${CODE}`]], [null, true]);
  const tree = board.hub.tree();
  assert.deepEqual([tree.ops, tree.ended, board.hub.refusals], [undefined, { [CODE]: true }, []]);
  assert.deepEqual([board.record("ops").t0, board.record("ops").t1, board.record("people").rvex.t, board.record("people").rkes], [NOW, NOW + 180_000, 3, { n: "Kestrel", t: 1, u: "ALPHA", a: "kes" }]);
  assert.equal(board.line().t1, NOW + 180_000, "and my own line, when the board hears of the end");
});

test("when the write that ends the op is the first of the record, each member's turnout is their minutes in it", async (t) => {
  const joins = (rec, handle, page) => ({
    [`ops/${CODE}/roster/${rec}`]: person(handle, page), [`ops/${CODE}/pages/${page}`]: rec, [`ops/${CODE}/claims/${claimKey(nonceOf(page))}`]: { by: page, slot: "0" },
  });
  const board = await openLog(t, treeOf({ players: {} }), { shown: null });
  await board.put(joins("rvex", "Vex", "vex"));
  await board.ago(120);
  await board.put(joins("rkes", "Kestrel", "kes"));
  await board.ago(60);
  assert.deepEqual(board.org(), [], "nobody was there at the first turn");
  await board.store.endOp(CODE, await board.log.last());
  const { rvex, rkes } = board.record("people");
  assert.deepEqual([rvex.t, rkes.t, board.turnout(), board.hub.refusals], [3, 1, { vex: { [CODE]: 3 }, kes: { [CODE]: 1 } }, []]);
});

const recordOf = (tree) => orgRecord(attend(newAttendance(NOW), cleanOp(tree.ops[CODE]), NOW), cleanOp(tree.ops[CODE]));

test("an op whose last record is refused ends without it", async (t) => {
  const tree = treeOf({ players: CROWD, role: "member" });
  const { hub, store } = await openLog(t, tree);
  await store.endOp(CODE, { org: ORG, record: recordOf(tree) });
  assert.deepEqual([hub.tree().ops, hub.tree().ended, hub.tree().orgs[ORG].ops, hub.refusals.length], [undefined, { [CODE]: true }, undefined, 1]);
});

test("an op ends without its record when the hub does not say in time when that began", async (t) => {
  const tree = treeOf({ players: CROWD, role: "member" });
  const { hub, store } = await openLog(t, tree);
  const { get } = globalThis.fakeHub;
  globalThis.fakeHub.get = (path) => (path.startsWith("orgs/") ? new Promise(() => {}) : get(path));
  const ending = store.endOp(CODE, { org: ORG, record: recordOf(tree) });
  await settle();
  t.mock.timers.tick(2000);
  await ending;
  assert.deepEqual([hub.tree().ended, hub.refusals], [{ [CODE]: true }, []]);
});

test("a hub that takes neither says no, as before, and while it is under way the end is this page's own word", async (t) => {
  const tree = treeOf({ players: CROWD });
  const { hub, store } = await openLog(t, tree);
  hub.failure = "PERMISSION_DENIED";
  const ending = store.endOp(CODE, { org: ORG, record: recordOf(tree) });
  const asked = store.ended(CODE);
  await assert.rejects(ending);
  assert.equal(await asked, false);
  assert.ok(hub.tree().ops[CODE]);
});

test("an op without an org ends as it always did", async (t) => {
  const { hub, store } = await openLog(t, treeOf({ forOrg: false }));
  const before = hub.writes.length;
  await store.endOp(CODE);
  assert.deepEqual(hub.writes[before], ["", { [`ops/${CODE}`]: null, [`partyInvites/${CODE}`]: null, [`ended/${CODE}`]: true }]);
});

test("the stand-in refuses what the hub refuses in a record: a stranger's account, a field from the game, another's op", () => {
  const me = { uid: "me", signedUp: true };
  const tree = treeOf({ players: CROWD });
  const write = (people, summary = {}) => ({ [`orgs/${ORG}/ops/${CODE}`]: { s: "squad", by: "me", c: 1, t0: { ".sv": "timestamp" }, t1: { ".sv": "timestamp" }, ...summary }, [`orgs/${ORG}/people/${CODE}`]: people });
  assert.ok(afterWrites(tree, write({ rvex: { n: "Vex", t: 1, a: "vex" } }), me).tree);
  for (const [people, summary] of [[{ rzed: { n: "Zed", t: 1, a: "stranger" } }], [{ rvex: { n: "Vex", t: 1, hp: 40 } }], [{ rvex: { n: "Vex", t: 1 } }, { place: "Lorville" }]]) assert.ok(afterWrites(tree, write(people, summary), me).refused);
  assert.ok(afterWrites(treeOf({ players: CROWD, by: "vex" }), write({ rvex: { n: "Vex", t: 1 } }), me).refused);
});

test("the account in a record is a member's plain id: a path to a part of that member is refused", () => {
  const tree = treeOf({ players: CROWD });
  const write = (a) => afterWrites(tree, { [`orgs/${ORG}/ops/${CODE}`]: { s: "squad", by: "me", c: 1, t0: STAMP, t1: STAMP }, [`orgs/${ORG}/people/${CODE}`]: { rvex: { n: "Vex", t: 1, a } } }, { uid: "me", signedUp: true });
  assert.equal(write("vex").tree?.orgs[ORG].people[CODE].rvex.a, "vex");
  assert.equal(write("vex/r").refused, `orgs/${ORG}/people/${CODE}/rvex/a: validate`);
});

test("the end of an op waits two seconds for its last record, and no longer", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  const { get } = globalThis.fakeHub;
  globalThis.fakeHub.get = (path) => (path.startsWith(`orgs/${ORG}/people/`) ? new Promise(() => {}) : get(path));
  let last;
  board.log.last().then((news) => { last = news; });
  await board.sleep(1999);
  assert.equal(last, undefined);
  await board.sleep(1);
  assert.equal(last, null);
});

test("leaving gives a promise that settles once its writes are answered, whatever the answer is", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  const { get, update } = globalThis.fakeHub;
  for (const answer of ["taken", "refused", "not read"]) {
    await board.ago(60);
    const before = board.record("ops").t1;
    let arrive = null;
    if (answer === "not read") globalThis.fakeHub.get = (path) => (path.startsWith(`orgs/${ORG}/people/`) ? new Promise((_, reject) => { arrive = () => reject(new Error("no answer")); }) : get(path));
    else globalThis.fakeHub.update = (path, writes) => (Object.keys(writes).some((key) => key.startsWith("orgs/"))
      ? new Promise((resolve, reject) => { arrive = () => (answer === "taken" ? resolve(update(path, writes)) : reject(new Error("refused"))); }) : update(path, writes));
    let isDone = false;
    board.log.leave().then(() => { isDone = true; });
    await settle();
    assert.deepEqual([Boolean(arrive), isDone], [true, false], answer);
    arrive();
    await settle();
    assert.deepEqual([isDone, board.record("ops").t1 > before], [true, answer === "taken"], answer);
    Object.assign(globalThis.fakeHub, { get, update });
  }
  board.log.stop();
  await board.log.leave();
});

// ---- when the record begins ----

test("an op that ends before its first turn has its real length", async (t) => {
  const board = await openLog(t, treeOf({ players: {}, meta: { created: NOW - 60_000 } }), { shown: null });
  await board.ago(100);
  await board.put({ [`ops/${CODE}/roster/rwren`]: person("Wren") });
  await board.ago(80);
  assert.equal(board.org().length, 0);
  await board.store.endOp(CODE, await board.log.last());
  const { t0, t1 } = board.record("ops");
  assert.deepEqual([t0, t1, board.record("people").rwren.t, board.hub.tree().ended, board.hub.refusals], [NOW - 60_000, NOW + 180_000, 1, { [CODE]: true }, []]);
});

test("the first write of a record begins it with the op, later ones keep that, and one that began otherwise stays as it is", async (t) => {
  const created = NOW - 90_000;
  await t.test("new", async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD, meta: { created } }));
    assert.deepEqual([board.record("ops").t0, board.record("ops").t1], [created, NOW]);
    await board.ago(TURN);
    assert.deepEqual([board.record("ops").t0, board.record("ops").t1], [created, NOW + TURN_MS]);
    await board.put({ [`orgs/${ORG}/ops`]: null, [`orgs/${ORG}/people`]: null });
    await board.ago(TURN);
    await board.store.endOp(CODE, await board.log.last());
    assert.deepEqual([board.record("ops").t0, board.org().length, board.hub.refusals], [created, 4, []]);
  });
  await t.test("there already", async (each) => {
    const board = await openLog(each, recordedTree({ meta: { created: NOW - 3_600_000 } }));
    await board.store.endOp(CODE, await board.log.last());
    assert.deepEqual([board.record("ops").t0, board.hub.refusals], [NOW - 3_000_000, []]);
  });
});

test("somebody with two records is counted for no longer than the op is old at the record's first write", async (t) => {
  const tree = treeOf({ players: { ra: ["Wren", null], rb: ["Wren", null] }, meta: { created: NOW - 300_000 } });
  const kept = JSON.stringify({ at: NOW, people: { ra: { n: "Wren", ms: 180_000, here: true, a: "kes" }, rb: { n: "Wren", ms: 180_000, here: true, a: "kes" } } });
  const board = await openLog(t, tree, { shown: null, kept });
  assert.deepEqual([board.turnout(), board.hub.refusals], [{ kes: { [CODE]: 5 } }, []]);
});

// ---- the debrief ----

/** A debrief as the board keeps it. `people`: by record `[downs, deaths, ups, seconds down]`; `contracts`: by squad `[title, done, complete]` each. */
const debriefOf = (people, contracts = {}) => ({
  startedAt: NOW, at: NOW, events: [], cut: false,
  members: Object.fromEntries(Object.entries(people).map(([rec, [downs, deaths, ups, secs]]) => [rec, { handle: "?", squad: "", downs, deaths, ups, downMs: secs * 1000, lowestHp: 7 }])),
  contracts: Object.fromEntries(Object.entries(contracts).map(([id, list]) => [id, list.map(([title, done, complete]) => ({ id: "", title, objective: "Go", done, complete }))])),
});
const countsOf = (board) => Object.fromEntries(Object.entries(board.record("people")).map(([rec, { d, k, b, s }]) => [rec, [d, k, b, s]]).filter(([, counts]) => counts.some((count) => count !== undefined)));
const tasksOf = (board) => Object.values(board.record("tasks") ?? {});
/** Everybody at the hub's limits, and as many contracts as it takes, each with the longest title and squad. */
const FULL = { people: Object.fromEntries(Object.keys(CROWD).map((rec) => [rec, [9999, 9999, 9999, 360_000]])), contracts: { s1: Array.from({ length: 60 }, (_, i) => [`${i}`.padEnd(80, "x"), 99, true]) } };

test("the five minute write carries the debrief: the counts on each line, the contracts beside them", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  assert.deepEqual([countsOf(board), board.record("tasks")], [{}, undefined]);
  board.debrief = () => debriefOf({ rvex: [3, 1, 2, 250.7], rwren: [0, 0, 0, 0], rgone: [1, 0, 0, 5] }, { s1: [["Clear the Bunker [300 REP]", 2, false], ["Escort", 4, true]] });
  await board.ago(TURN);
  assert.equal(board.org().length, 2, "in the write that was due anyway");
  assert.deepEqual(board.record("people"), {
    rme: { n: "Nomad", t: 5, u: "ALPHA", a: "me" }, rvex: { n: "Vex", t: 5, u: "ALPHA", a: "vex", d: 3, k: 1, b: 2, s: 250 }, rwren: { n: "Wren", t: 5, u: "ALPHA" }, rzed: { n: "Zed", t: 5, u: "ALPHA" },
  });
  assert.deepEqual([board.record("tasks"), board.hub.refusals], [{ 0: { u: "ALPHA", t: "Clear the Bunker", n: 2 }, 1: { u: "ALPHA", t: "Escort", n: 4, c: true } }, []]);
});

test("the write that ends the op is taken with a full debrief", async (t) => {
  const tree = treeOf({ players: CROWD });
  tree.ops[CODE].units.s1.name = "A".repeat(24);
  const board = await openLog(t, tree);
  board.debrief = () => debriefOf(FULL.people, FULL.contracts);
  await board.ago(60);
  await board.store.endOp(CODE, await board.log.last());
  assert.deepEqual([board.hub.refusals, board.hub.tree().ended, board.record("ops").t1], [[], { [CODE]: true }, NOW + 60_000]);
  assert.deepEqual([Object.values(countsOf(board)), tasksOf(board).length], [Object.values(FULL.people), 60]);
  assert.deepEqual(tasksOf(board)[59], { u: "A".repeat(24), t: "59".padEnd(80, "x"), n: 99, c: true });
});

test("numbers beyond the limits are cut to them, at a turn and at the end of the op", async (t) => {
  for (const how of ["turn", "end"]) await t.test(how, async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD }));
    const contracts = Array.from({ length: 70 }, (_, i) => [`${i}`.padEnd(200, "x"), i ? 500 : 2.5, i % 2 === 1]);
    board.debrief = () => debriefOf({ rvex: [20_000, 20_000, 20_000, 400_000], rwren: [NaN, -3, undefined, Infinity], rzed: [1.5, null, "7", 0.4] }, { s1: contracts });
    if (how === "turn") await board.ago(TURN);
    else await board.store.endOp(CODE, await board.log.last());
    assert.deepEqual([board.hub.refusals, countsOf(board)], [[], { rvex: [9999, 9999, 9999, 360_000], rwren: [undefined, undefined, undefined, 360_000], rzed: [1, undefined, undefined, undefined] }]);
    const tasks = tasksOf(board);
    assert.deepEqual([tasks.length, tasks[0], tasks[59]], [60, { u: "ALPHA", t: "0".padEnd(80, "x"), n: 2 }, { u: "ALPHA", t: "59".padEnd(80, "x"), n: 99, c: true }]);
  });
});

/** The debrief that another board has recorded before. */
function debriefedTree(how) {
  const tree = recordedTree(how);
  Object.assign(tree.orgs[ORG].people[CODE], { rwren: { ...RECORDED.rwren, d: 4, k: 2, s: 300 }, rold: { ...RECORDED.rold, d: 1, b: 1, s: 20 } });
  tree.orgs[ORG].tasks = { [CODE]: { 0: { u: "BRAVO", t: "Dig", n: 2 }, 1: { u: "ALPHA", t: "Escort", n: 3, c: true } } };
  return structuredClone(tree);
}

test("a board that saw less keeps what the record holds, and one that saw more adds to it", async (t) => {
  const board = await openLog(t, debriefedTree());
  assert.deepEqual([countsOf(board), tasksOf(board)], [{ rwren: [4, 2, undefined, 300], rold: [1, undefined, 1, 20] }, [{ u: "BRAVO", t: "Dig", n: 2 }, { u: "ALPHA", t: "Escort", n: 3, c: true }]], "before it has a debrief");
  board.debrief = () => debriefOf({ rwren: [1, 0, 1, 10], rvex: [0, 1, 0, 0] }, { s1: [["Mine", 1, false], ["Escort", 1, false]] });
  await board.ago(TURN);
  const both = [{ rwren: [4, 2, 1, 300], rvex: [undefined, 1, undefined, undefined], rold: [1, undefined, 1, 20] }, [{ u: "BRAVO", t: "Dig", n: 2 }, { u: "ALPHA", t: "Escort", n: 3, c: true }, { u: "ALPHA", t: "Mine", n: 1 }]];
  assert.deepEqual([countsOf(board), tasksOf(board)], both);
  // As after a reload that has lost it.
  board.debrief = () => debriefOf({});
  await board.store.endOp(CODE, await board.log.last());
  assert.deepEqual([countsOf(board), tasksOf(board), board.hub.refusals], [...both, []]);
});

test("an op in which no squad had a contract ends, and nothing at all is written about contracts", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  board.debrief = () => debriefOf({ rvex: [1, 0, 1, 12] });
  await board.ago(TURN);
  await board.store.endOp(CODE, await board.log.last());
  assert.deepEqual([board.org().length, board.org().flatMap(Object.keys).filter((path) => path.includes("/tasks/"))], [3, []]);
  assert.deepEqual([board.hub.tree().ended, countsOf(board), board.record("tasks"), board.hub.refusals], [{ [CODE]: true }, { rvex: [1, undefined, 1, 12] }, undefined, []]);
});

test("the contracts that a record has stay when the board that ends the op has none of its own", async (t) => {
  const board = await openLog(t, debriefedTree());
  board.debrief = () => debriefOf({ rvex: [1, 0, 1, 12] });
  const before = tasksOf(board);
  await board.ago(TURN);
  await board.store.endOp(CODE, await board.log.last());
  assert.deepEqual([before.length, tasksOf(board), board.hub.tree().ended, board.hub.refusals], [2, before, { [CODE]: true }, []]);
});

test("a debrief that cannot be read or merged does not stop the record, and what the hub has of it stays", async (t) => {
  const MINE = () => debriefOf({ rwren: [9, 9, 9, 900], rvex: [1, 0, 0, 3] }, { s1: [["Mine", 1, false]] });
  const failing = (answer) => (board) => {
    board.debrief = MINE;
    const { get } = globalThis.fakeHub;
    globalThis.fakeHub.get = (path) => (path.startsWith(`orgs/${ORG}/tasks/`) ? answer() : get(path));
  };
  // Nobody's counts need the contracts: without those on the hub, the board's own counts are written all the same.
  const withMine = { rwren: [9, 9, 9, 900], rvex: [1, undefined, undefined, 3] };
  const cases = {
    "the read of the contracts is refused": failing(async () => { throw new Error("Permission denied"); }),
    "the read of the contracts is never answered": failing(() => new Promise(() => {})),
    "the board's debrief throws": (board) => { board.debrief = () => { throw new Error("broken"); }; },
    "the board's debrief is broken": (board) => { board.debrief = () => ({ members: null, contracts: {} }); },
    "its contracts are broken": (board) => { board.debrief = () => ({ ...MINE(), contracts: null }); },
  };
  for (const [name, breaks] of Object.entries(cases)) for (const how of ["turn", "end"]) await t.test(`${name}, ${how}`, async (each) => {
    const board = await openLog(each, debriefedTree());
    const before = [countsOf(board), tasksOf(board)];
    assert.deepEqual([before[0].rwren, before[1].length], [[4, 2, undefined, 300], 2]);
    breaks(board);
    if (how === "turn") await board.ago(TURN + 15);
    else {
      await board.ago(60);
      const last = board.log.last();
      await settle();
      await board.sleep(1000);
      await board.store.endOp(CODE, await last);
      assert.deepEqual(board.hub.tree().ended, { [CODE]: true });
    }
    const written = board.org().at(-1);
    assert.deepEqual([board.org().length, board.record("people").rwren.t, `orgs/${ORG}/tasks/${CODE}` in written], [2, how === "turn" ? 45 : 41, false]);
    const counts = name.startsWith("the read") ? { ...before[0], ...withMine } : before[0];
    assert.deepEqual([countsOf(board), tasksOf(board), board.hub.refusals], [counts, before[1], []]);
  });
});

test("the last write of a board that closes has the debrief too", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  board.debrief = () => debriefOf({ rvex: [1, 0, 1, 12] }, { s1: [["Escort", 1, false]] });
  await board.ago(30);
  board.log.stop();
  await settle();
  assert.deepEqual([countsOf(board), tasksOf(board), board.hub.refusals], [{ rvex: [1, undefined, 1, 12] }, [{ u: "ALPHA", t: "Escort", n: 1 }], []]);
});

test("an op that is not run for an org, or that somebody else holds, writes nothing of the debrief", async (t) => {
  for (const [name, how] of Object.entries({ "no org": { forOrg: false }, "somebody else holds the op": { by: "vex" }, "a member who does not lead": { role: "member" } })) await t.test(name, async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD, ...how }));
    let asked = 0;
    board.debrief = () => { asked += 1; return debriefOf(FULL.people, FULL.contracts); };
    await board.ago(TURN);
    const last = await board.log.last();
    if (how.by) board.log.stop();
    else await board.store.endOp(CODE, last);
    await settle();
    assert.deepEqual([last, asked, board.org(), board.record("people"), board.record("tasks"), board.hub.refusals], [null, 0, [], undefined, undefined, []]);
    assert.ok(!JSON.stringify(board.own()).includes("9999"));
  });
});

/** The board keeps a debrief of what it sees. `sees(changes)`: the op changes, and it looks. */
function watchful(board) {
  let state = newDebrief(NOW);
  board.debrief = () => state;
  return async (changes) => {
    await board.put({ [`ops/${CODE}/roster/rvex/in_game`]: true, [`ops/${CODE}/roster/rvex/seen`]: Date.now(), ...changes });
    state = debriefStep(state, board.op, Date.now());
  };
}
const tracks = (t, n, id = "") => ({ [`ops/${CODE}/roster/rvex/ct`]: { t, id, o: "Go", n, m: 3 } });
const named = (name) => ({ [`ops/${CODE}/units/s1/name`]: name });

test("a squad that is renamed during the op does not have its contracts twice, and one that begins after it has the new name", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  const sees = watchful(board);
  await sees(tracks("Escort", 3, "c1"));
  await sees(tracks("Dig", 3, "c2"));
  await board.ago(TURN);
  const two = [{ u: "ALPHA", t: "Dig", n: 3, c: true }, { u: "ALPHA", t: "Escort", n: 3, c: true }];
  assert.deepEqual(tasksOf(board), two);
  for (const name of ["HAMMER", "ANVIL"]) {
    await sees(named(name));
    await board.ago(TURN);
    assert.deepEqual([board.record("people").rvex.u, tasksOf(board)], [name, two]);
  }
  await sees(tracks("Mine", 1, "c3"));
  await board.store.endOp(CODE, await board.log.last());
  assert.deepEqual([tasksOf(board), board.hub.refusals], [[...two, { u: "ANVIL", t: "Mine", n: 1 }], []]);
});

test("a contract without an id that is finished and taken again within one turn is written as finished", async (t) => {
  const board = await openLog(t, treeOf({ players: CROWD }));
  const sees = watchful(board);
  for (const n of [1, 3, 0]) await sees(tracks("Escort", n));
  await board.ago(TURN);
  assert.deepEqual([tasksOf(board), board.hub.refusals], [[{ u: "ALPHA", t: "Escort", n: 3, c: true }], []]);
});

test("a hub that takes its time gets the debrief at the five minute turn, and what waits goes out in time with the counts alone", async (t) => {
  for (const how of ["end", "close"]) await t.test(how, async (each) => {
    const board = await openLog(each, debriefedTree());
    const { get } = globalThis.fakeHub;
    globalThis.fakeHub.get = async (path) => {
      if (path.startsWith("orgs/")) await new Promise((resolve) => { setTimeout(resolve, 1100); });
      return get(path);
    };
    board.debrief = () => debriefOf({ rvex: [1, 0, 1, 12] }, { s1: [["Mine", 1, false]] });
    // First the contracts, then the people.
    await board.ago(TURN + 5);
    const written = [countsOf(board), tasksOf(board)];
    assert.deepEqual([written[0].rvex, written[1].at(-1)], [[1, undefined, 1, 12], { u: "ALPHA", t: "Mine", n: 1 }]);
    board.debrief = () => debriefOf({ rvex: [2, 0, 2, 20] }, { s1: [["Mine", 3, true]] });
    await board.ago(60);
    const last = how === "end" ? board.log.last() : board.log.stop();
    await settle();
    await board.sleep(1000);
    await board.sleep(100);
    if (how === "end") await board.store.endOp(CODE, await last);
    assert.deepEqual([board.record("ops").t1, `orgs/${ORG}/tasks/${CODE}` in board.org().at(-1)], [NOW + TURN_MS + 66_100, false]);
    assert.deepEqual([countsOf(board), tasksOf(board), board.hub.refusals], [{ ...written[0], rvex: [2, undefined, 2, 20] }, written[1], []]);
  });
});

test("one damaged entry in the board's debrief does not keep the rest from the record", async (t) => {
  const good = () => debriefOf({ rvex: [1, 0, 1, 12] }, { s1: [["Escort", 1, false]] });
  const cases = {
    "a contract whose title is no text": (state) => state.contracts.s1.unshift({ id: "", title: 7, objective: "", done: 1, complete: false }),
    "nothing in a squad's list": (state) => state.contracts.s1.unshift(null),
    "a member that is nothing": (state) => { state.members = { rwren: null, ...state.members }; },
  };
  for (const [name, damage] of Object.entries(cases)) await t.test(name, async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD }));
    const state = good();
    damage(state);
    board.debrief = () => state;
    await board.ago(TURN);
    assert.deepEqual([countsOf(board), tasksOf(board), board.hub.refusals], [{ rvex: [1, undefined, 1, 12] }, [{ u: "ALPHA", t: "Escort", n: 1 }], []]);
  });
});

/** Holds back one answer of the hub, that to the read number `which` from now of a path with this in it: what was there when it was asked. */
function holdAnswer(part, which = 1) {
  const { get } = globalThis.fakeHub;
  let reads = 0;
  const held = {};
  globalThis.fakeHub.get = async (path) => {
    if (path.includes(part)) reads += 1;
    if (!path.includes(part) || reads !== which || held.answer) return get(path);
    const found = await get(path);
    return new Promise((resolve, reject) => { Object.assign(held, { answer: () => resolve(found), fail: () => reject(new Error("no answer")) }); });
  };
  return held;
}
const downOf = (board) => board.record("people").rvex.d;

test("a turn that still waits for the hub when the board closes writes nothing over the closing write", async (t) => {
  for (const [part, how] of [["/tasks/", "fail"], ["/tasks/", "answer"], ["/people/", "answer"]]) await t.test(`${part} ${how}`, async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD }));
    board.debrief = () => debriefOf({ rvex: [1, 0, 0, 5] });
    await board.ago(TURN);
    assert.equal(downOf(board), 1);
    const held = holdAnswer(part);
    await board.ago(TURN);
    assert.ok(held.answer, "the turn waits");
    // Another device of the holder has seen more by now, and so has this board.
    await board.put({ [`orgs/${ORG}/people/${CODE}/rwren/k`]: 4 });
    board.debrief = () => debriefOf({ rvex: [3, 0, 0, 5] });
    board.log.stop();
    await settle();
    const [writes, people] = [board.org().length, board.record("people")];
    assert.deepEqual([people.rvex.d, people.rwren.k], [3, 4]);
    held[how]();
    await settle();
    assert.deepEqual([board.org().length, board.record("people"), board.hub.refusals], [writes, people, []]);
  });
});

test("nor does a turn whose write is the first of the record and waits to hear when that began", async (t) => {
  const board = await openLog(t, treeOf({ players: {} }), { shown: null });
  await board.put({ [`ops/${CODE}/roster/rvex`]: person("Vex") });
  const held = holdAnswer(`orgs/${ORG}/ops/${CODE}/t0`, 2);
  await board.ago(TURN);
  assert.deepEqual([Boolean(held.answer), board.org().length], [true, 0]);
  board.debrief = () => debriefOf({ rvex: [3, 0, 0, 5] });
  board.log.stop();
  await settle();
  held.answer();
  await settle();
  assert.deepEqual([board.org().length, downOf(board), board.hub.refusals], [1, 3, []]);
});

test("what another device writes while a turn waits for the contracts is not put back", async (t) => {
  for (const how of ["fail", "answer"]) await t.test(how, async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD }));
    board.debrief = () => debriefOf({ rvex: [1, 0, 0, 5] });
    const held = holdAnswer("/tasks/");
    await board.ago(TURN);
    await board.put({ [`orgs/${ORG}/people/${CODE}/rvex/d`]: 7, [`orgs/${ORG}/people/${CODE}/rvex/t`]: 40 });
    const before = board.org().length;
    held[how]();
    await settle();
    assert.deepEqual([board.org().length, downOf(board), board.record("people").rvex.t, board.hub.refusals], [before + 1, 7, 40, []]);
  });
});

test("a last write that does not hear of the contracts in time puts no count back, also not one that a turn wrote just before it", async (t) => {
  for (const how of ["end", "close"]) await t.test(how, async (each) => {
    const board = await openLog(each, treeOf({ players: CROWD }));
    board.debrief = () => debriefOf({ rvex: [1, 0, 0, 5] }, { s1: [["Escort", 1, false]] });
    await board.ago(TURN);
    const { get } = globalThis.fakeHub;
    globalThis.fakeHub.get = async (path) => {
      if (path.startsWith("orgs/")) await new Promise((resolve) => { setTimeout(resolve, path.includes("/tasks/") ? 1500 : 100); });
      return get(path);
    };
    await board.ago(TURN);
    board.debrief = () => debriefOf({ rvex: [3, 0, 0, 5] }, { s1: [["Escort", 1, false]] });
    const before = board.org().length;
    await board.sleep(700);
    const last = how === "end" ? board.log.last() : board.log.stop();
    await settle();
    for (const ms of [100, 700, 100]) await board.sleep(ms);
    assert.deepEqual([board.org().length - before, downOf(board)], how === "end" ? [1, 3] : [0, 1], "what the waiting turn wrote");
    await board.sleep(100);
    if (how === "end") await board.store.endOp(CODE, await last);
    const written = board.org().at(-1);
    assert.deepEqual([written[`orgs/${ORG}/people/${CODE}`].rvex.d, `orgs/${ORG}/tasks/${CODE}` in written], [3, false]);
    assert.deepEqual([downOf(board), tasksOf(board).length, board.record("ops").t1, board.hub.refusals], [3, 1, NOW + 2 * TURN_MS + 1700, []]);
  });
});
