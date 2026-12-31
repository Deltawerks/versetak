// The board itself with the online store, on a hub that goes by its own rules: what it writes down of who showed up, from opening an op
// to the click that ends it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claimKey, parseOpHash } from "../op.js";
import { readDebrief } from "../debrief.js";
import { keysFrom, recall, recallInTab, remember, rememberInTab } from "../memory.js";
import { TURN_MS } from "../usage.js";
import { fakePage } from "./fake-dom.mjs";
import { fakeHub, fakeSignIn } from "./fake-hub.mjs";

const NOW = 1_800_000_000_000;
const CODE = "K7QM2XPA9RTD";
const ORG = "aaaaAAAA00001111";
const NONCE = "c-AZaz09AAAAAAAAAB";
const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const person = (handle, more = {}) => ({ handle, lvl: "up", seen: NOW, ver: "0.2.8", place: { 0: "Lorville" }, ...more });

/** An op for the org that this page holds and whose player joined by its link, with somebody else in it. `role`: mine in the org. */
const treeOf = (role, created = 1) => ({
  accounts: { me: { n: "Nomad", at: 1, in: { 0: ORG } } },
  orgs: { [ORG]: { profile: { n: "Night Owls", tag: "NX7", key: "nightowls", by: "yak", at: 1 }, members: { yak: { r: "owner", n: "Yak", at: 1, p: "0" }, me: { r: role, n: "Nomad", at: 1, p: "0" } } } },
  ops: { [CODE]: {
    meta: { shape: "squad", by: "me", created, name: "NIGHT RAID", org: ORG, on: "Night Owls", ot: "NX7" }, units: { s1: { kind: "squad", name: "ALPHA", order: 0 } },
    roster: { rme: person("Nomad", { jn: NONCE }), rvex: person("Vex") }, pages: { me: "rme" }, claims: { [claimKey(NONCE)]: { by: "me", slot: "0" } }, slots: { me: { 0: claimKey(NONCE) } },
  } },
});

/** A tab that has not had this op open. */
const newTab = () => { for (const what of ["attendance", "debrief"]) rememberInTab(`vt.${what}.${CODE}`, ""); };

let loads = 0;
async function openBoard(t, { role = "officer", signedUp = true, created } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  const open = [];
  t.after(async () => {
    for (const board of open) board.close();
    await settle();
    t.mock.timers.tick(60_000);
  });
  const page = fakePage(t);
  document.hidden = true; // nothing waits for the pace
  const leaving = [];
  globalThis.addEventListener = (type, listener) => { if (type === "pagehide") leaving.push(listener); };
  globalThis.location = { hash: `#r=${CODE}`, reload() {} };
  globalThis.history = { replaceState() {} };
  t.after(() => { delete globalThis.location; delete globalThis.history; });
  for (const what of ["me", "nonce", "names"]) remember(`vt.${what}.${CODE}`, null);
  newTab();
  remember(`vt.debrief-copy.${CODE}`, null);
  fakeSignIn(t, { uid: "me", how: signedUp ? "google.com" : "anonymous", email: signedUp ? "pat@example.test" : null });
  const hub = fakeHub(t, treeOf(role, created), { as: { uid: "me", signedUp } });
  const { createBoard } = await import("../board.js");
  page("org-confirm").append(page("org-cancel"), page("org-really"));
  const nothing = () => {};
  let store = null;
  let left = 0;
  /** The page as it has just been loaded. */
  async function load() {
    const { firebaseStore } = await import(`../store.js?page=attendance-board-${(loads += 1)}`);
    const board = createBoard({
      settings: { layout: "board", alert: false, tones: false, threshold: 40 }, sound: { playDown: nothing, playLow: nothing, playVoice: nothing },
      openSettings: nothing, site: "https://example.test", leave() { left += 1; }, setLayout: nothing, keep: nothing, forget: nothing,
    });
    store = firebaseStore();
    board.open(store, parseOpHash(location.hash));
    await settle();
    open.push(board);
    return board;
  }
  const board = await load();
  /** Time goes on, with a redraw each second as in app.js. */
  async function ago(secs, shown = board) {
    for (let i = 0; i < secs; i += 1) {
      t.mock.timers.tick(1000);
      shown.render();
      if (i % 30 === 29) await settle();
    }
    await settle();
  }
  const kept = () => hub.writes.filter(([, fields]) => Object.keys(fields).some((path) => /^(accounts|orgs)\//.test(path))).length;
  return { page, hub, store, board, load, ago, kept, left: () => left, leave: async () => { for (const listener of leaving) listener(); await settle(); }, org: () => hub.tree().orgs[ORG], line: () => hub.tree().accounts.me.ops?.[CODE] };
}

test("the board of an op for an org keeps the player's line and the org's record, and the click that ends the op writes the last of it", async (t) => {
  const { page, hub, ago, org, line } = await openBoard(t);
  assert.deepEqual(line(), { s: "squad", n: "NIGHT RAID", o: ORG, ot: "NX7", u: "ALPHA", t0: NOW, t1: NOW });
  assert.deepEqual([org().ops[CODE].c, org().people[CODE].rme.a], [2, "me"]);
  await ago(TURN_MS / 1000 + 60);
  assert.deepEqual([org().people[CODE].rvex, org().turnout], [{ n: "Vex", t: 5, u: "ALPHA" }, { me: { [CODE]: 5 } }]);
  page("end-open").click();
  await ago(1);
  page("org-really").click();
  await settle();
  assert.deepEqual([hub.tree().ops, hub.tree().ended, page("message-text").textContent], [undefined, { [CODE]: true }, "This op has ended."]);
  assert.deepEqual([org().people[CODE].rvex.t, org().ops[CODE].t1, line().t1, hub.refusals], [6, NOW + TURN_MS + 61_000, NOW + TURN_MS + 61_000, []]);
  assert.ok(!JSON.stringify([org(), line()]).includes("Lorville"));
});

/** What the hub was asked to write of the org's record, the end of the op aside. */
const orgWrites = (hub) => hub.writes.filter(([, fields]) => !(`ended/${CODE}` in fields) && Object.keys(fields).some((path) => path.startsWith("orgs/"))).length;

test("once the write that ends the op is out, the board sends nothing more of the org's record, at a turn or when it closes", async (t) => {
  for (const how of ["turn", "close"]) await t.test(how, async (each) => {
    const { page, hub, board, ago } = await openBoard(each);
    await ago(60);
    const before = orgWrites(hub);
    // The hub takes it, and neither its answer nor the news has come back yet.
    const { update } = globalThis.fakeHub;
    let arrive = null;
    globalThis.fakeHub.update = (path, fields) => {
      if (!(`ended/${CODE}` in fields)) return update(path, fields);
      return new Promise((resolve) => { arrive = () => resolve(update(path, fields)); });
    };
    page("end-open").click();
    await ago(1);
    page("org-really").click();
    await settle();
    assert.ok(arrive, "it is on its way");
    if (how === "turn") await ago(TURN_MS / 1000);
    else board.close();
    await settle();
    arrive();
    await settle();
    assert.deepEqual([orgWrites(hub), hub.tree().ended, hub.refusals], [before, { [CODE]: true }, []]);
  });
});

test("a board that closes right after its op has ended sends nothing the hub would refuse", async (t) => {
  const { page, hub, board, ago } = await openBoard(t);
  await ago(60);
  // The news that the op is gone is still on its way.
  for (const path of hub.listening()) if (path.startsWith(`ops/${CODE}`)) hub.held.add(path);
  page("end-open").click();
  await ago(1);
  page("org-really").click();
  await settle();
  assert.deepEqual(hub.tree().ended, { [CODE]: true });
  await ago(TURN_MS / 1000);
  board.close();
  await settle();
  assert.deepEqual(hub.refusals.filter((place) => place.startsWith("orgs/")), []);
});

test("an op that the hub did not end goes on, and so does its record", async (t) => {
  const { page, hub, ago, org } = await openBoard(t);
  await ago(60);
  page("end-open").click();
  await ago(1);
  hub.failure = "PERMISSION_DENIED";
  page("org-really").click();
  await settle();
  hub.failure = null;
  assert.equal(page("org-note").textContent, "The hub did not end the op.");
  await ago(TURN_MS / 1000);
  assert.ok(org().ops[CODE].t1 >= NOW + TURN_MS, "the turn after it writes again");
  assert.deepEqual([org().people[CODE].rvex.t, hub.refusals], [5, []]);
});

test("an op whose owner no longer leads the org ends as any other, without a record", async (t) => {
  const { page, hub, ago, org } = await openBoard(t, { role: "member" });
  page("end-open").click();
  await ago(1);
  page("org-really").click();
  await settle();
  assert.deepEqual([hub.tree().ended, org().ops, hub.refusals], [{ [CODE]: true }, undefined, []]);
});

test("a page that is left writes once more, and after the reload the count goes on", async (t) => {
  const { hub, board, load, ago, leave, org } = await openBoard(t);
  await ago(120);
  await leave();
  assert.equal(org().people[CODE].rvex.t, 2);
  board.close();
  await settle();
  const again = await load();
  await ago(60, again);
  await leave();
  assert.deepEqual([org().people[CODE].rvex.t, org().ops[CODE].t0, hub.refusals], [3, NOW, []]);
});

test("after the PC slept nothing is written until there is news from the hub, and then the board goes on", async (t) => {
  const { hub, ago, org, line } = await openBoard(t);
  t.mock.timers.tick(TURN_MS);
  await ago(TURN_MS / 1000);
  assert.deepEqual([org().ops[CODE].t1, line().t1], [NOW, NOW]);
  // The gap counts two minutes, and all after it as it is.
  hub.put({ [`ops/${CODE}/roster/rvex/seen`]: NOW + 2 * TURN_MS });
  await ago(TURN_MS / 1000);
  assert.deepEqual([org().ops[CODE].t1, line().t1, org().people[CODE].rvex.t, hub.refusals], [NOW + 3 * TURN_MS, NOW + 3 * TURN_MS, 11, []]);
});

test("the board of a browser without an account writes only what it always did", async (t) => {
  const { hub, ago, kept, leave } = await openBoard(t, { signedUp: false });
  await ago(TURN_MS / 1000);
  await leave();
  assert.deepEqual([kept(), [...hub.ever].filter((path) => /^(accounts|orgs)/.test(path)), hub.refusals], [0, [], []]);
});

/** Vex goes down for ten seconds and comes back up, then dies, while the player's squad finishes a contract. */
async function play({ hub, ago }) {
  const vex = (lvl) => ({ [`ops/${CODE}/roster/rvex/lvl`]: lvl, [`ops/${CODE}/roster/rvex/seen`]: Date.now() });
  const contract = (n) => ({ [`ops/${CODE}/roster/rme/ct`]: { t: "Clear the Bunker [300 REP]", id: "c1", o: "Go", n, m: 3 }, [`ops/${CODE}/roster/rme/in_game`]: true, [`ops/${CODE}/roster/rme/seen`]: Date.now(), [`ops/${CODE}/roster/rvex/in_game`]: true });
  hub.put(contract(1));
  await ago(1);
  hub.put(vex("down"));
  await settle();
  await ago(10);
  hub.put(vex("up"));
  await settle();
  await ago(5);
  hub.put({ ...vex("dead"), ...contract(3) });
  await ago(4);
}
const DEBRIEFED = [{ n: "Vex", u: "ALPHA", d: 1, k: 1, b: 1, s: 10 }, [{ u: "ALPHA", t: "Clear the Bunker", n: 3, c: true }]];
const debriefed = (org) => {
  const { t, ...vex } = org().people[CODE].rvex;
  return [vex, Object.values(org().tasks[CODE])];
};

test("what the board saw of an op is in the org's record when the op ends, also an op that ends soon after it was made", async (t) => {
  const opened = await openBoard(t, { created: NOW - 60_000 });
  const { page, hub, ago, org } = opened;
  await play(opened);
  await ago(99);
  page("end-open").click();
  await ago(1);
  page("org-really").click();
  await settle();
  const { t0, t1 } = org().ops[CODE];
  assert.deepEqual([t1 - t0, hub.tree().ended, hub.refusals], [180_000, { [CODE]: true }, []]);
  assert.deepEqual(debriefed(org), DEBRIEFED);
  for (const left of ["Lorville", "hp", "300 REP"]) assert.ok(!JSON.stringify(org()).includes(left), left);
});

test("what the board saw is written as well when it closes, and a board that opens after it takes nothing away", async (t) => {
  const opened = await openBoard(t);
  const { hub, board, load, ago, org } = opened;
  await play(opened);
  board.close();
  await settle();
  assert.deepEqual(debriefed(org), DEBRIEFED);
  rememberInTab(`vt.debrief.${CODE}`, "");
  remember(`vt.debrief-copy.${CODE}`, null);
  await ago(TURN_MS / 1000, await load());
  assert.deepEqual([debriefed(org), hub.refusals], [DEBRIEFED, []]);
});

test("a new tab goes on from the debrief that the browser has, unless that is more than a day old", async (t) => {
  const opened = await openBoard(t);
  const { board, load, ago } = opened;
  const [tab, copy] = [`vt.debrief.${CODE}`, `vt.debrief-copy.${CODE}`];
  const kept = () => readDebrief(recallInTab(tab));
  await play(opened);
  board.close();
  const before = kept();
  assert.deepEqual([before.startedAt, before.members.rvex.downs, recall(copy)], [NOW, 1, recallInTab(tab)]);
  newTab();
  const second = await load();
  await ago(2, second);
  second.close();
  assert.deepEqual([kept().startedAt, kept().members.rvex.downs, kept().events], [NOW, 1, before.events]);
  newTab();
  remember(copy, JSON.stringify({ ...before, at: Date.now() - 24 * 60 * 60_000 - 1 }));
  const third = await load();
  await ago(2, third);
  third.close();
  assert.ok(kept().startedAt > NOW);
  assert.deepEqual([kept().members.rvex.downs, kept().events], [0, []]);
});

test("the debrief of an op that has ended is still there for a new tab", async (t) => {
  const opened = await openBoard(t);
  const { page, board, load, ago } = opened;
  await play(opened);
  page("end-open").click();
  await ago(1);
  page("org-really").click();
  await settle();
  board.close();
  newTab();
  await load();
  assert.deepEqual([page("message-text").textContent, page("message-debrief").hidden], ["This op has ended.", false]);
});

test("once they have signed out the browser keeps nothing of any op, also not when the page then leaves, and this tab keeps the open one's debrief", async (t) => {
  const opened = await openBoard(t);
  const { hub, board, leave, ago } = opened;
  const copies = () => keysFrom("vt.debrief-copy.");
  const entries = () => keysFrom("vt.").filter((key) => /[0-9A-Z]{12}/.test(key));
  await play(opened);
  remember("vt.debrief-copy.K7QM2XPA9RT0", "{}");
  assert.equal(copies().length, 1 + 1);
  board.background();
  remember("vt.names.K7QM2XPA9RT0", "{}");
  rememberInTab("vt.debrief.K7QM2XPA9RT0", "{}");
  assert.ok(["me", "names"].every((what) => entries().includes(`vt.${what}.${CODE}`)));
  board.forgetAll();
  hub.put({ [`ops/${CODE}/roster/rnew`]: person("Newcomer") });
  await ago(2);
  await leave();
  assert.deepEqual([entries(), recallInTab("vt.debrief.K7QM2XPA9RT0")], [[], null]);
  assert.ok(readDebrief(recallInTab(`vt.debrief.${CODE}`)), "as long as the tab is there");
});

// ---- the board behind the profile or an org's page ----

const SEC = 1000;
/** Vex's minutes, and the last times of the org's record and of the player's own line, from the start of the test on. */
const writtenOf = ({ org, line }) => [org().people[CODE].rvex.t, org().ops[CODE].t1 - NOW, line().t1 - NOW];

test("a board that goes behind another page writes the record at that moment, once, and its turns go on", async (t) => {
  const opened = await openBoard(t);
  const { hub, board, ago } = opened;
  await ago(290);
  assert.deepEqual([writtenOf(opened), orgWrites(hub)], [[0, 0, 0], 1]);
  const address = board.background();
  await settle();
  assert.deepEqual([writtenOf(opened), orgWrites(hub)], [[4, 290 * SEC, 290 * SEC], 2]);
  // On to the org's page: the board is behind that one too.
  assert.equal(board.background(), address);
  await settle();
  assert.equal(orgWrites(hub), 2, "nothing has changed since");
  await ago(10);
  assert.deepEqual([writtenOf(opened), orgWrites(hub), hub.refusals], [[5, 300 * SEC, 300 * SEC], 3, []]);
});

/** The account's page, or an org's, in front of the board. Gives a press of a button there that is then answered with yes. */
async function openPage(t, { page, store, board }, which) {
  const isAccount = which === "account";
  const id = isAccount ? "account" : "org-page";
  page(`${id}-ask`).append(page(`${id}-no`), page(`${id}-yes`));
  page(`${id}-ask`).hidden = true;
  const nothing = () => {};
  const on = { settle: () => board.settle(), site: "https://example.test/", madeOps: () => 0, callsign: () => "", known: nothing, openOrg: nothing, left: nothing, met: nothing, leave: nothing };
  const { createAccount } = await import("../views/account.js");
  const { createOrgPage } = await import("../views/org-page.js");
  const view = isAccount ? createAccount(on) : createOrgPage(on);
  view.show(store, isAccount ? null : { org: ORG, key: null });
  await settle();
  return async (button) => {
    page(button).click();
    await settle();
    t.mock.timers.tick(500);
    page(`${id}-ask`).fire("submit");
    await settle();
  };
}

test("whoever deletes their account or leaves the org after a while on that page loses nothing of the record", async (t) => {
  const ways = { "delete the account": ["account", "account-delete"], "leave the org": ["org", "org-page-leave"] };
  for (const [name, [which, button]] of Object.entries(ways)) await t.test(name, async (each) => {
    const opened = await openBoard(each);
    const { hub, board, ago, org } = opened;
    await ago(100);
    board.background();
    const press = await openPage(each, opened, which);
    await ago(50);
    await press(button);
    assert.deepEqual([org().members.me, org().people[CODE].rvex.t, org().ops[CODE].t1 - NOW, hub.refusals], [undefined, 2, 150 * SEC + 500, []]);
  });
});

test("a step that ends the membership waits two seconds for a hub that does not answer, no longer, and not at all without an op", async (t) => {
  const { hub, board, ago } = await openBoard(t);
  await ago(60);
  board.background();
  await settle();
  const { get } = globalThis.fakeHub;
  globalThis.fakeHub.get = (path) => (path.startsWith("orgs/") ? new Promise(() => {}) : get(path));
  let isDone = false;
  board.settle().then(() => { isDone = true; });
  await settle();
  t.mock.timers.tick(1999);
  await settle();
  assert.equal(isDone, false);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(isDone, true);
  board.close();
  await board.settle();
  assert.deepEqual(hub.refusals, []);
});

test("an op that ends once its owner has gone on to their profile leaves them there", async (t) => {
  for (const isBehind of [false, true]) await t.test(isBehind ? "behind" : "in front", async (each) => {
    const { page, hub, board, ago, left } = await openBoard(each);
    await ago(60);
    const { update } = globalThis.fakeHub;
    let arrive = null;
    globalThis.fakeHub.update = (path, fields) => (`ended/${CODE}` in fields ? new Promise((resolve) => { arrive = () => resolve(update(path, fields)); }) : update(path, fields));
    page("end-open").click();
    await ago(1);
    page("org-really").click();
    await settle();
    if (isBehind) board.background();
    arrive();
    await settle();
    assert.deepEqual([hub.tree().ended, left()], [{ [CODE]: true }, isBehind ? 0 : 1]);
  });
});
