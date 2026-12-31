// The orgs' rules, and what the online store writes and hears of an org. The stand-in goes by the hub's own rules here
// (hub-rules.mjs), so a write that they do not have fails the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanAccount } from "../account.js";
import {
  accountHash, allowWrites, cleanOrg, cleanPeople, cleanTasks, createOrgWrites, deleteOrgWrites, dropOpsWrites, handWrites, joinWrites, keyWrites, leaveWrites, lowerWrites, may, memberNameWrites, nameKey, newKey, newOrgId,
  orgHash, placeWrites, removeWrites, roleWrites, roster, typedOrgName, typedTag,
} from "../orgs.js";
import { demoStore } from "../demo-store.js";
import { newOpPlan } from "../op.js";
import { routeOf } from "../store-rules.js";
import { fakeHub, fakeSignIn } from "./fake-hub.mjs";
import { STAMP, afterWrites } from "./hub-rules.mjs";

const A = "aaaaAAAA00001111";
const B = "bbbbBBBB00001111";
const KEY = "abcdefghijklABCDEFGHIJKL";
const KEY2 = "mnopqrstuvwxMNOPQRSTUVWX";
const CODE = "K7QM2XPA9RTD";
const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

// ---- the rules on their own ----

test("nameKey: what two names have to differ in", () => {
  assert.equal(nameKey("Night Owls_7"), "nightowls7");
  assert.equal(nameKey("a-B c_D  e"), "abcde");
});

test("typedOrgName: trimmed, 2 to 40 plain characters with two letters or digits among them, else nothing", () => {
  assert.equal(typedOrgName("  Night Owls_7 "), "Night Owls_7");
  assert.equal(typedOrgName("x".repeat(40)), "x".repeat(40));
  for (const text of ["", "x", "x".repeat(41), "_ab", "-ab", "a-", "a _", "<b>", "Zoë 1", "a\nb", null, undefined, 7]) assert.equal(typedOrgName(text), "", String(text));
});

test("typedTag: in capitals, 2 to 6 letters or digits, else nothing", () => {
  assert.equal(typedTag(" nx7 "), "NX7");
  assert.equal(typedTag("ABCDEF"), "ABCDEF");
  for (const text of ["A", "ABCDEFG", "", "A B", "A-B", "ÄB", "ß1", null, undefined]) assert.equal(typedTag(text), "", String(text));
});

test("a new id has 16 and a new invite key 24 plain characters", () => {
  const random = (count) => crypto.getRandomValues(new Uint32Array(count));
  assert.match(newOrgId(random), /^[A-Za-z0-9]{16}$/);
  assert.match(newKey(random), /^[A-Za-z0-9]{24}$/);
  assert.notEqual(newKey(random), newKey(random));
});

test("createOrgWrites: the org, its owner, its name, its key and both places, and nothing else", () => {
  assert.deepEqual(createOrgWrites("me", { org: A, name: "Night Owls_7", tag: "NX7", key: KEY, made: 1, into: 9, callsign: "Nomad" }, "stamp"), {
    [`orgs/${A}/profile`]: { n: "Night Owls_7", tag: "NX7", key: "nightowls7", by: "me", at: "stamp" },
    [`orgs/${A}/members/me`]: { r: "owner", n: "Nomad", at: "stamp", p: "9" },
    "orgnames/nightowls7": A, [`orgkeys/${A}`]: KEY, "accounts/me/made/1": A, "accounts/me/in/9": A,
  });
});

test("joinWrites: the member line, the key they had, and the place", () => {
  assert.deepEqual(joinWrites("me", { org: A, key: KEY, into: 0, callsign: "Nomad" }, "stamp"), {
    [`orgs/${A}/members/me`]: { r: "member", n: "Nomad", at: "stamp", p: "0" }, [`orgjoins/${A}/me`]: KEY, "accounts/me/in/0": A,
  });
});

test("leaving, removing, roles, handing over, a new link, allowing back and deleting", () => {
  assert.deepEqual(leaveWrites("me", A, "3"), { [`orgs/${A}/members/me`]: null, "accounts/me/in/3": null, [`orgjoins/${A}/me`]: null });
  assert.deepEqual(memberNameWrites("me", [A, B], "Vex"), { [`orgs/${A}/members/me/n`]: "Vex", [`orgs/${B}/members/me/n`]: "Vex" });
  assert.deepEqual(removeWrites(A, "vex", KEY2, "Vex 2"), { [`orgs/${A}/members/vex`]: null, [`orgs/${A}/out/vex`]: "Vex 2", [`orgkeys/${A}`]: KEY2 });
  assert.deepEqual(roleWrites(A, "vex", "officer"), { [`orgs/${A}/members/vex/r`]: "officer" });
  assert.deepEqual(lowerWrites(A, "vex", KEY2), { [`orgs/${A}/members/vex/r`]: "member", [`orgkeys/${A}`]: KEY2 });
  assert.deepEqual(handWrites(A, "me", "vex"), { [`orgs/${A}/profile/by`]: "vex", [`orgs/${A}/members/vex/r`]: "owner", [`orgs/${A}/members/me/r`]: "officer" });
  assert.deepEqual(keyWrites(A, KEY2), { [`orgkeys/${A}`]: KEY2 });
  assert.deepEqual(allowWrites(A, "vex"), { [`orgs/${A}/out/vex`]: null });
  assert.deepEqual(deleteOrgWrites(A, { key: "nightowls7" }), {
    [`orgs/${A}`]: null, "orgnames/nightowls7": null, [`orgkeys/${A}`]: null, [`orgjoins/${A}`]: null, [`orggone/${A}`]: true,
  });
  const account = cleanAccount({ made: { 2: A }, in: { 0: B, 4: A } });
  assert.deepEqual(placeWrites("me", account, (org) => org === A), { "accounts/me/made/2": null, "accounts/me/in/4": null });
});

test("may: a member nothing, an officer the invite link and members only, the owner all but themselves", () => {
  const ACTIONS = ["invite", "remove", "role", "hand", "delete", "allow", "history"];
  const allowed = (mine) => ACTIONS.flatMap((action) => ["owner", "officer", "member"].filter((theirs) => may(mine, action, theirs)).map((theirs) => `${action} ${theirs}`));
  const always = (action) => ["owner", "officer", "member"].map((theirs) => `${action} ${theirs}`);
  assert.deepEqual(allowed("member"), []);
  assert.deepEqual(allowed("officer"), [...always("invite"), "remove member", ...always("allow")]);
  assert.deepEqual(allowed("owner"), [...always("invite"), ...["remove", "role", "hand"].flatMap((action) => [`${action} officer`, `${action} member`]), ...always("delete"), ...always("allow"), ...always("history")]);
  for (const mine of [undefined, null, "boss", "constructor"]) assert.deepEqual(allowed(mine), []);
  assert.equal(may("owner", "constructor"), false);
});

const PROFILE = { n: "Night Owls", tag: "NX7", key: "nightowls", by: "me", at: 5 };

test("cleanOrg: whatever does not belong there is left out, and without a profile there is no org", () => {
  const op = { s: "squad", by: "me", t0: 1, t1: 2, c: 4, n: "Night raid" };
  assert.deepEqual(cleanOrg({
    profile: { ...PROFILE, email: "x" }, members: { me: { r: "owner", n: "Nomad", at: 1, p: "0", hp: 40 }, odd: { r: "boss", n: "X", at: 1, p: "0" }, "a/b": { r: "member", n: "X", at: 1, p: "0" } },
    out: { vex: "Vex", kes: 1, old: true, odd: "<b>" }, ops: { [CODE]: { ...op, place: "Lorville" }, nope: op }, turnout: { me: { [CODE]: 12, nope: 3 }, vex: "x" }, key: KEY, people: {},
  }), { profile: PROFILE, members: { me: { r: "owner", n: "Nomad", at: 1, p: "0" } }, out: { vex: "Vex" }, ops: { [CODE]: op }, turnout: { me: { [CODE]: 12 } }, key: KEY });
  assert.deepEqual(cleanOrg({ profile: PROFILE, key: "<b>" }), { profile: PROFILE, members: {}, out: {}, ops: {}, turnout: {}, key: null });
  for (const raw of [null, undefined, 7, {}, { profile: null }, { profile: { ...PROFILE, n: "<b>" } }, { profile: { ...PROFILE, tag: "x" } }]) assert.equal(cleanOrg(raw), null);
});

test("cleanOrg: a callsign of nothing but spaces does not hide anybody", () => {
  const { members, out } = cleanOrg({ profile: PROFILE, members: { vex: { r: "member", n: "  ", at: 1, p: "0" } }, out: { kes: " " } });
  assert.deepEqual([members.vex.n, out.kes], ["?", "?"]);
});

test("the roster: the owner, the officers, the members, each by name", () => {
  const line = (r, n) => ({ r, n, at: 1, p: "0" });
  assert.deepEqual(roster({ a: line("member", "vex"), b: line("member", "Kestrel"), c: line("officer", "Zed"), d: line("owner", "Yak"), e: line("member", "Vex") }).map(({ uid }) => uid), ["d", "c", "b", "a", "e"]);
});

test("an org has an address of its own, with a key for an invite, and the way there over the account", () => {
  const route = (hash) => { const { page, offline, org, key } = routeOf(hash); return [page, offline, org, key]; };
  assert.deepEqual([orgHash(A), orgHash(A, KEY), accountHash(A, KEY)], [`#org=${A}`, `#org=${A}&k=${KEY}`, `#account&org=${A}&k=${KEY}`]);
  assert.deepEqual(route(orgHash(A)), ["org", false, A, null]);
  assert.deepEqual(route(orgHash(A, KEY)), ["org", false, A, KEY]);
  assert.deepEqual(route(accountHash(A, KEY)), ["account", false, A, KEY]);
  assert.deepEqual(route(`#demo=landing&org=${A}`), ["org", true, A, null]);
  assert.deepEqual(route("#org=nonsense"), ["org", false, null, null]);
  assert.deepEqual(route(`#org=${A}&k=short`), ["org", false, A, "short"], "a link that was cut off is still an invite, which no longer works");
  assert.deepEqual(route(`#org=${A}&k=<b>`), ["org", false, A, null]);
  assert.deepEqual(route("#account"), ["account", false, null, null]);
  assert.deepEqual(route("#org="), ["landing", false, null, null]);
  assert.deepEqual(route(`#org=${A}&r=${CODE}`), ["board", false, A, null], "an address of an op stays one");
});

// ---- the online store, on a hub with its own rules ----

const member = (r, n, p = "0") => ({ r, n, at: 1, p });
/** An org on the hub, of these members `{ uid: [role, callsign, place] }`. */
function orgTree(org, name, people, { key = KEY, out } = {}) {
  const members = Object.fromEntries(Object.entries(people).map(([uid, line]) => [uid, member(...line)]));
  const owner = Object.keys(people).find((uid) => people[uid][0] === "owner");
  return { orgs: { [org]: { profile: { n: name, tag: "NX7", key: nameKey(name), by: owner, at: 1 }, members, ...(out && { out }) } }, orgnames: { [nameKey(name)]: org }, orgkeys: { [org]: key } };
}
const merge = (...trees) => trees.reduce((all, tree) => {
  for (const [name, part] of Object.entries(tree)) all[name] = { ...all[name], ...part };
  return all;
}, {});
const account = (places = {}, uid = "me", n = "Nomad") => ({ accounts: { [uid]: { n, at: 1, ...places } } });

let loads = 0;
/** The store of a page just loaded, for somebody who is signed up, on a hub that goes by its rules. */
async function newStore(t, tree = {}, { uid = "me" } = {}) {
  const signIn = fakeSignIn(t, { uid, how: "google.com", email: "pat@example.test" });
  const hub = fakeHub(t, tree, { as: { uid, signedUp: true } });
  const { firebaseStore } = await import(`../store.js?page=orgs-${(loads += 1)}`);
  const before = Object.getOwnPropertyDescriptor(globalThis, "location");
  globalThis.location = { reload: () => signIn.calls.push(["reload"]) };
  t.after(() => (before ? Object.defineProperty(globalThis, "location", before) : delete globalThis.location));
  return { hub, store: firebaseStore(), steps: signIn.calls };
}

test("the stand-in goes by the hub's rules: what they do not have is refused", () => {
  const me = { uid: "me", signedUp: true };
  const tree = merge(account(), orgTree(A, "Night Owls", { vex: ["owner", "Vex"] }));
  assert.ok(afterWrites(tree, joinWrites("me", { org: A, key: KEY, into: 0, callsign: "Nomad" }, STAMP), me).tree);
  assert.ok(afterWrites(tree, joinWrites("me", { org: A, key: KEY2, into: 0, callsign: "Nomad" }, STAMP), me).refused);
  assert.ok(afterWrites(tree, joinWrites("me", { org: A, key: KEY, into: 0, callsign: "Nomad" }, STAMP), { uid: "me", signedUp: false }).refused);
  const { "accounts/me/in/0": _, ...unplaced } = joinWrites("me", { org: A, key: KEY, into: 0, callsign: "Nomad" }, STAMP);
  assert.ok(afterWrites(tree, unplaced, me).refused);
});

test("making an org: the hub takes it in one write, with a fresh id and key", async (t) => {
  const { hub, store } = await newStore(t, account());
  const org = await store.createOrg({ name: " Night Owls ", tag: "nx7" });
  assert.match(org, /^[A-Za-z0-9]{16}$/);
  assert.equal(hub.writes.length, 1);
  const { orgs, orgnames, orgkeys, accounts } = hub.tree();
  assert.deepEqual([orgs[org].profile.n, orgs[org].profile.tag, orgs[org].profile.by, orgs[org].members.me.r, orgs[org].members.me.n, orgs[org].members.me.p], ["Night Owls", "NX7", "me", "owner", "Nomad", "0"]);
  assert.deepEqual([orgnames, accounts.me.made, accounts.me.in], [{ nightowls: org }, { 0: org }, { 0: org }]);
  assert.match(orgkeys[org], /^[A-Za-z0-9]{24}$/);
});

test("an org is not made without an account, with a name or tag the hub refuses, or with a name that is taken", async (t) => {
  const { store, hub } = await newStore(t, merge(account(), orgTree(A, "Night Owls", { vex: ["owner", "Vex"] })));
  for (const plan of [{ name: "x", tag: "NX7" }, { name: "Day Owls", tag: "N" }]) await assert.rejects(store.createOrg(plan), { reason: "org-name" });
  await assert.rejects(store.createOrg({ name: "night_OWLS", tag: "NO" }), { reason: "taken" });
  assert.deepEqual(hub.writes, []);
  const none = await newStore(t, {});
  await assert.rejects(none.store.createOrg({ name: "Day Owls", tag: "DO" }), { reason: "account" });
  assert.deepEqual(none.hub.writes, []);
});

test("a name that somebody else takes at the same moment is taken too", async (t) => {
  const { store, hub } = await newStore(t, account());
  const { update } = globalThis.fakeHub;
  globalThis.fakeHub.update = (...rest) => {
    hub.put(Object.fromEntries(Object.entries(orgTree(A, "Night Owls", { vex: ["owner", "Vex"] })).flatMap(([part, tree]) => Object.entries(tree).map(([key, value]) => [`${part}/${key}`, value]))));
    return update(...rest);
  };
  await assert.rejects(store.createOrg({ name: "Night Owls", tag: "NO" }), { reason: "taken" });
});

/** Orgs of mine, or of Vex's with me in them, on the hub: `count` of them, with my places. */
function manyOrgs(count, owner) {
  const ids = Array.from({ length: count }, (_, i) => `org${String(i).padStart(13, "0")}`);
  const people = (i) => (owner === "me" ? { me: ["owner", "Nomad", String(i)] } : { vex: ["owner", "Vex"], me: ["member", "Nomad", String(i)] });
  return { ids, tree: merge(...ids.map((id, i) => orgTree(id, `Org ${i}`, people(i)))), places: Object.fromEntries(ids.map((id, i) => [i, id])) };
}

test("three made at once: one that is gone or was handed over frees its place", async (t) => {
  const { ids, tree, places } = manyOrgs(3, "me");
  const full = await newStore(t, merge(account({ made: places, in: places }), tree));
  await assert.rejects(full.store.createOrg({ name: "One more", tag: "OM" }), { reason: "three" });
  assert.deepEqual(full.hub.writes, []);
  full.hub.put({ [`orgs/${ids[1]}/profile/by`]: "vex", [`orgs/${ids[1]}/members/vex`]: member("owner", "Vex"), [`orgs/${ids[1]}/members/me/r`]: "officer" });
  const org = await full.store.createOrg({ name: "One more", tag: "OM" });
  assert.deepEqual(full.hub.tree().accounts.me.made, { 0: ids[0], 1: org, 2: ids[2] });
  assert.deepEqual(full.hub.refusals, []);
});

test("ten joined at once: one they were removed from frees its place, and the member line names that place", async (t) => {
  const { ids, tree, places } = manyOrgs(10, "vex");
  const { store, hub } = await newStore(t, merge(account({ in: places }), tree, orgTree(A, "Night Owls", { vex: ["owner", "Vex"] })));
  await assert.rejects(store.joinOrg(A, KEY), { reason: "ten" });
  await assert.rejects(store.createOrg({ name: "One more", tag: "OM" }), { reason: "ten" });
  assert.deepEqual(hub.writes, []);
  hub.put({ [`orgs/${ids[7]}/members/me`]: null, [`orgs/${ids[7]}/out`]: { me: "Nomad" } });
  await store.joinOrg(A, KEY);
  assert.deepEqual([hub.tree().accounts.me.in[7], hub.tree().orgs[A].members.me.p, hub.refusals], [A, "7", []]);
});

test("whoever comes back to an org takes the place that still names it, also when a lower one is free", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ in: { 1: A } }), orgTree(A, "Night Owls", { vex: ["owner", "Vex"] })));
  await store.joinOrg(A, KEY);
  assert.deepEqual([hub.tree().accounts.me.in, hub.tree().orgs[A].members.me.p, hub.refusals], [{ 1: A }, "1", []]);
});

test("an org that two places name is listed once, and the left-over place is cleared", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ in: { 0: A, 1: A } }), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad", "0"] })));
  assert.deepEqual((await store.orgsIn()).map(({ org }) => org), [A]);
  await settle();
  assert.deepEqual([hub.tree().accounts.me.in, hub.writes, hub.refusals], [{ 0: A }, [["", { "accounts/me/in/1": null }]], []]);
});

test("a left-over place is no place taken: it is cleared before a new org goes into it", async (t) => {
  for (const step of [(store) => store.joinOrg(A, KEY), (store) => store.createOrg({ name: "One more", tag: "OM" })]) {
    const { ids, tree, places } = manyOrgs(9, "vex");
    const { store, hub } = await newStore(t, merge(account({ in: { ...places, 9: ids[2] } }), tree, orgTree(A, "Night Owls", { vex: ["owner", "Vex"] })));
    await step(store);
    const { in: now } = hub.tree().accounts.me;
    assert.deepEqual([Object.keys(now).length, now[2], hub.tree().orgs[now[9]].members.me.p, hub.refusals], [10, ids[2], "9", []]);
  }
});

test("a join with a wrong or an old key, after a removal, or to an org that is gone is one refusal, and changes nothing", async (t) => {
  const { store, hub } = await newStore(t, merge(account(), orgTree(A, "Night Owls", { vex: ["owner", "Vex"] }), orgTree(B, "Day Owls", { vex: ["owner", "Vex", "1"] }, { out: { me: "Nomad" } })));
  const before = hub.tree();
  for (const [org, key] of [[A, KEY2], [A, "short"], [A, null], [B, KEY], ["ccccCCCC00001111", KEY]]) await assert.rejects(store.joinOrg(org, key), { reason: "invite" }, `${org} ${key}`);
  assert.deepEqual(hub.tree(), before);
});

test("joining needs an account, and joining twice is no failure", async (t) => {
  const tree = orgTree(A, "Night Owls", { vex: ["owner", "Vex"] });
  const none = await newStore(t, tree);
  await assert.rejects(none.store.joinOrg(A, KEY), { reason: "account" });
  const { store, hub } = await newStore(t, merge(account(), tree));
  await store.joinOrg(A, KEY);
  await store.joinOrg(A, KEY);
  assert.deepEqual([hub.writes.length, hub.tree().orgs[A].members.me.r], [1, "member"]);
});

test("a join that the hub never answers is told as unreachable, not as a bad link", async (t) => {
  const { store } = await newStore(t, merge(account(), orgTree(A, "Night Owls", { vex: ["owner", "Vex"] })));
  await store.ready();
  globalThis.fakeHub.update = () => new Promise(() => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const failed = assert.rejects(store.joinOrg(A, KEY), { reason: "unreachable" });
  await settle();
  t.mock.timers.tick(12_000);
  await failed;
});

test("leaving takes the line and its place, and the owner cannot", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ in: { 4: A, 5: B } }), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["officer", "Nomad", "4"] }), orgTree(B, "Day Owls", { me: ["owner", "Nomad", "5"] }), { orgjoins: { [A]: { me: KEY, kes: KEY } } }));
  await store.leaveOrg(A);
  assert.deepEqual([hub.tree().orgs[A].members.me, hub.tree().accounts.me.in], [undefined, { 5: B }]);
  assert.deepEqual(hub.tree().orgjoins, { [A]: { kes: KEY } }, "their own key goes, and nobody else's");
  assert.equal(hub.tree().orgkeys[A], KEY, "nobody was removed, so the link stays");
  await store.leaveOrg(A);
  assert.equal(hub.writes.length, 1, "somebody who is out already has nothing to leave");
  await assert.rejects(store.leaveOrg(B));
  assert.ok(hub.tree().orgs[B].members.me);
});

test("the owner's steps: roles, removing, allowing back, a new link, handing over", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ made: { 0: A }, in: { 0: A } }), orgTree(A, "Night Owls", { me: ["owner", "Nomad"], vex: ["member", "Vex", "2"], kes: ["officer", "Kestrel", "1"] })));
  const org = () => hub.tree().orgs[A];
  await store.setRole(A, "vex", "officer");
  assert.deepEqual([org().members.vex.r, hub.tree().orgkeys[A]], ["officer", KEY]);
  await store.removeMember(A, "vex", "Vex");
  assert.deepEqual([org().members.vex, org().out], [undefined, { vex: "Vex" }]);
  const replaced = hub.tree().orgkeys[A];
  assert.match(replaced, /^[A-Za-z0-9]{24}$/);
  assert.notEqual(replaced, KEY, "the link they still have opens nothing, for another account of theirs either");
  await store.allowBack(A, "vex");
  assert.equal(org().out, undefined);
  await store.newInvite(A);
  assert.match(hub.tree().orgkeys[A], /^[A-Za-z0-9]{24}$/);
  assert.ok(![KEY, replaced].includes(hub.tree().orgkeys[A]));
  await store.handOrg(A, "kes");
  assert.deepEqual([org().profile.by, org().members.kes.r, org().members.me.r, hub.refusals], ["kes", "owner", "officer", []]);
});

test("an officer who becomes a member again leaves the owner with a new invite key, and nobody joins with the old one", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", { me: ["owner", "Nomad"], vex: ["member", "Vex"] })));
  await store.setRole(A, "vex", "officer");
  assert.equal(hub.tree().orgkeys[A], KEY, "an officer may know it");
  await store.setRole(A, "vex", "member");
  const { orgs, orgkeys } = hub.tree();
  assert.equal(orgs[A].members.vex.r, "member");
  assert.match(orgkeys[A], /^[A-Za-z0-9]{24}$/);
  assert.notEqual(orgkeys[A], KEY);
  assert.deepEqual(hub.refusals, []);
  const join = (key) => afterWrites(merge(hub.tree(), { accounts: { new: { n: "Vex 2", at: 1 } } }), joinWrites("new", { org: A, key, into: 0, callsign: "Vex 2" }, STAMP), { uid: "new", signedUp: true }).refused;
  assert.ok(join(KEY));
  assert.equal(join(orgkeys[A]), undefined);
});

test("an officer's steps: members only", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", { own: ["owner", "Yak"], me: ["officer", "Nomad"], kes: ["officer", "Kestrel"], vex: ["member", "Vex"] })));
  await store.newInvite(A);
  const before = hub.tree().orgkeys[A];
  await store.removeMember(A, "vex", "Vex");
  assert.notEqual(hub.tree().orgkeys[A], before);
  await store.allowBack(A, "vex");
  assert.deepEqual(hub.refusals, []);
  await assert.rejects(store.removeMember(A, "kes", "Kestrel"));
  await assert.rejects(store.setRole(A, "kes", "member"));
  await assert.rejects(store.handOrg(A, "kes"));
  await assert.rejects(store.deleteOrg(A));
  assert.ok(hub.tree().orgs[A].members.kes);
});

test("deleting an org takes all of it and the owner's own places, also when it was handed to them, and its id is spent", async (t) => {
  for (const made of [{ 1: A }, undefined]) {
    const { store, hub } = await newStore(t, merge(account({ ...(made && { made }), in: { 2: A } }), orgTree(A, "Night Owls", { me: ["owner", "Nomad", "2"], vex: ["member", "Vex"] }), { orgjoins: { [A]: { vex: KEY } } }));
    await store.deleteOrg(A);
    const { accounts, orgs, orgnames, orgkeys, orgjoins, orggone } = hub.tree();
    assert.deepEqual([orgs, orgnames, orgkeys, orgjoins, orggone, accounts.me], [undefined, undefined, undefined, undefined, { [A]: true }, { n: "Nomad", at: 1 }]);
  }
});

test("the orgs somebody is in, by name with their role; a place that names something gone is cleared, once", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ made: { 0: "goneGONE00001111", 1: B }, in: { 0: "goneGONE00001111", 1: A, 2: B, 3: "outOUTout0001111" } }),
    orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["officer", "Nomad", "1"] }), orgTree(B, "Day Owls", { me: ["owner", "Nomad", "2"] }),
    orgTree("outOUTout0001111", "Others", { vex: ["owner", "Vex", "1"] }, { out: { me: "Nomad" } })));
  assert.deepEqual(await store.orgsIn(), [{ org: B, n: "Day Owls", tag: "NX7", r: "owner" }, { org: A, n: "Night Owls", tag: "NX7", r: "officer" }]);
  await settle();
  assert.deepEqual([hub.tree().accounts.me.made, hub.tree().accounts.me.in, hub.refusals], [{ 1: B }, { 1: A, 2: B }, []]);
  await store.orgsIn();
  assert.equal(hub.writes.length, 1);
});

test("an answer that does not come is not taken for an org that is gone", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad"] })));
  await store.ready();
  const { get } = globalThis.fakeHub;
  globalThis.fakeHub.get = async (path) => { if (path.includes("/members/")) throw new Error("Client is offline"); return get(path); };
  await assert.rejects(store.orgsIn());
  assert.deepEqual(hub.writes, []);
});

test("a clearing that the hub refuses is not tried again and again", async (t) => {
  const { store, hub } = await newStore(t, account({ in: { 0: A } }));
  hub.failure = "PERMISSION_DENIED";
  assert.deepEqual([await store.orgsIn(), await store.orgsIn(), hub.writes.length], [[], [], 1]);
});

test("the profile of an org can be read by anybody with an identity; null when there is none", async (t) => {
  const { store } = await newStore(t, orgTree(A, "Night Owls", { vex: ["owner", "Vex"] }));
  assert.equal((await store.orgProfile(A)).n, "Night Owls");
  assert.equal(await store.orgProfile(B), null);
});

/** Follows an org; `told` is what the page was told, latest last. */
function follow(store, org) {
  const told = [];
  return { told, stop: store.watchOrg(org, (news) => told.push(news), () => told.push("failed")) };
}
const paths = (org, ...parts) => [...parts.map((part) => `orgs/${org}/${part}`)].sort();

test("following an org: a member hears its parts, one by one, and never the whole or the invite key", async (t) => {
  const { store, hub } = await newStore(t, merge(account(), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad"] })));
  const { told, stop } = follow(store, A);
  await settle();
  assert.deepEqual(hub.listening(), paths(A, "members", "ops", "profile", "turnout"));
  assert.ok(!hub.ever.has(`orgs/${A}/out`), "who was removed is not for members");
  assert.ok(!hub.ever.has(`orgkeys/${A}`) && !hub.ever.has(`orgs/${A}`));
  assert.deepEqual([told.length, told[0].profile.n, Object.keys(told[0].members), told[0].key], [1, "Night Owls", ["vex", "me"], null]);
  stop();
  hub.put({ [`orgs/${A}/members/kes`]: member("member", "Kestrel") });
  await settle();
  assert.deepEqual([told.length, hub.listening()], [1, []]);
});

test("the invite key is listened to while the role allows it", async (t) => {
  const { store, hub } = await newStore(t, merge(account(), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad"] })));
  const { told } = follow(store, A);
  await settle();
  hub.put({ [`orgs/${A}/members/me/r`]: "officer" });
  await settle();
  assert.equal(told.at(-1).key, KEY);
  hub.put({ [`orgkeys/${A}`]: KEY2 });
  await settle();
  assert.equal(told.at(-1).key, KEY2);
  hub.put({ [`orgs/${A}/members/me/r`]: "member" });
  await settle();
  assert.deepEqual([told.at(-1).key, told.at(-1).members.me.r, hub.listening().includes(`orgkeys/${A}`)], [null, "member", false]);
});

test("who was removed is listened to while the role allows it, and is told no more after that", async (t) => {
  const { store, hub } = await newStore(t, merge(account(), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad"] }, { out: { kes: "Kestrel" } })));
  const { told } = follow(store, A);
  await settle();
  assert.deepEqual(told.at(-1).out, {});
  hub.put({ [`orgs/${A}/members/me/r`]: "officer" });
  await settle();
  assert.deepEqual([told.at(-1).out, hub.listening().includes(`orgs/${A}/out`)], [{ kes: "Kestrel" }, true]);
  hub.put({ [`orgs/${A}/members/me/r`]: "member" });
  await settle();
  assert.deepEqual([told.at(-1).out, hub.listening().includes(`orgs/${A}/out`), told.at(-1).members.me.r], [{}, false, "member"]);
});

test("after a removal the page is told the new invite key", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", { own: ["owner", "Yak"], me: ["officer", "Nomad"], vex: ["member", "Vex"] })));
  const { told } = follow(store, A);
  await settle();
  assert.equal(told.at(-1).key, KEY);
  await store.removeMember(A, "vex", "Vex");
  await settle();
  assert.deepEqual([told.at(-1).key === hub.tree().orgkeys[A], told.at(-1).key === KEY, told.at(-1).members.vex], [true, false, undefined]);
});

test("somebody who is not in the org, or is removed while they look, is told its profile and no member", async (t) => {
  const { store, hub } = await newStore(t, merge(account(), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["officer", "Nomad"] }), orgTree(B, "Day Owls", { vex: ["owner", "Vex", "1"] })));
  const outside = follow(store, B);
  const inside = follow(store, A);
  await settle();
  assert.deepEqual([outside.told.length, outside.told[0].profile.n, outside.told[0].members], [1, "Day Owls", {}]);
  hub.put({ [`orgs/${A}/members/me`]: null, [`orgs/${A}/out`]: { me: "Nomad" } });
  await settle();
  assert.deepEqual([inside.told.at(-1).profile.n, inside.told.at(-1).members, inside.told.at(-1).key], ["Night Owls", {}, null]);
  assert.deepEqual(hub.listening(), [...paths(A, "profile"), ...paths(B, "profile")]);
});

test("an org that is gone, or goes while they look, is told as none", async (t) => {
  const { store, hub } = await newStore(t, merge(account(), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad"] })));
  const none = follow(store, B);
  const inside = follow(store, A);
  await settle();
  assert.deepEqual(none.told, [null]);
  hub.put({ [`orgs/${A}`]: null });
  await settle();
  assert.equal(inside.told.at(-1), null);
});

test("deleting the account: every org is left first, then the account goes with every place, then the sign-in", async (t) => {
  const { store, hub, steps } = await newStore(t, merge(account({ made: { 0: B }, in: { 0: A, 3: B, 6: "outOUTout0001111" }, ops: { [CODE]: { s: "squad", t0: 1, t1: 2 } } }),
    orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad", "0"] }), orgTree(B, "Day Owls", { vex: ["owner", "Vex", "1"], me: ["officer", "Nomad", "3"] }), { orgjoins: { [A]: { me: KEY }, [B]: { me: KEY, kes: KEY }, outOUTout0001111: { me: KEY } } }));
  await store.deleteAccount();
  const { accounts, orgs, orgjoins } = hub.tree();
  assert.deepEqual(orgjoins, { [B]: { kes: KEY } });
  assert.deepEqual([accounts, Object.keys(orgs[A].members), Object.keys(orgs[B].members), hub.refusals], [undefined, ["vex"], ["vex"], []]);
  assert.deepEqual(Object.keys(hub.writes[0][1]).sort(), [`accounts/me/in/0`, `accounts/me/in/3`, `orgjoins/${A}/me`, `orgjoins/${B}/me`, "orgjoins/outOUTout0001111/me", `orgs/${A}/members/me`, `orgs/${B}/members/me`]);
  assert.deepEqual(steps, [["deleteUser", "me"], ["reload"]]);
});

test("a new callsign goes to the account and to every roster they are on, in one write", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ in: { 0: A, 3: B, 6: "outOUTout0001111" } }), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad", "0"] }),
    orgTree(B, "Day Owls", { me: ["owner", "Nomad", "3"] }), orgTree("outOUTout0001111", "Others", { vex: ["owner", "Vex", "1"] }, { out: { me: "Nomad" } })));
  await store.saveName("Raven");
  const { accounts, orgs } = hub.tree();
  assert.deepEqual([accounts.me.n, orgs[A].members.me, orgs[B].members.me.n, orgs.outOUTout0001111.out, hub.refusals], ["Raven", member("member", "Raven"), "Raven", { me: "Nomad" }, []]);
  assert.deepEqual(hub.writes.map(([, writes]) => Object.keys(writes).sort()), [["accounts/me/n", `orgs/${A}/members/me/n`, `orgs/${B}/members/me/n`]]);
});

/** An org that I lead as an officer, and Vex, who is on the roster or not. */
const ledBy = (people, more) => merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", { own: ["owner", "Yak"], me: ["officer", "Nomad"], ...people }, more));

test("a removal of somebody who has just left still shuts them out, under the callsign the page showed", async (t) => {
  const { store, hub } = await newStore(t, ledBy({}));
  await store.removeMember(A, "vex", "Vex");
  assert.deepEqual([hub.tree().orgs[A].out, hub.refusals, Object.keys(hub.writes[0][1]).sort(), hub.writes.length], [{ vex: "Vex" }, [], [`orgkeys/${A}`, `orgs/${A}/out/vex`], 1]);
  assert.match(hub.tree().orgkeys[A], /^[A-Za-z0-9]{24}$/);
  assert.notEqual(hub.tree().orgkeys[A], KEY);
});

test("the same for somebody who leaves in the very moment of the removal", async (t) => {
  const { store, hub } = await newStore(t, ledBy({ vex: ["member", "Vex"] }));
  const { update } = globalThis.fakeHub;
  globalThis.fakeHub.update = (...rest) => {
    hub.put({ [`orgs/${A}/members/vex`]: null });
    return update(...rest);
  };
  await store.removeMember(A, "vex", "Vex");
  assert.deepEqual(hub.tree().orgs[A].out, { vex: "Vex" });
  assert.notEqual(hub.tree().orgkeys[A], KEY);
});

test("somebody who is out already is not removed twice", async (t) => {
  const { store, hub } = await newStore(t, ledBy({}, { out: { vex: "Vex" } }));
  await store.removeMember(A, "vex", "Vex");
  assert.deepEqual([hub.writes, hub.tree().orgkeys[A]], [[], KEY]);
});

test("a callsign that the hub would not take as a label does not stop a removal", async (t) => {
  const { store, hub } = await newStore(t, ledBy({}));
  await store.removeMember(A, "vex", "?");
  assert.deepEqual([hub.tree().orgs[A].out, hub.refusals], [{ vex: "Somebody" }, []]);
});

test("whoever is removed is kept by the callsign on the roster at that time, and somebody who is out already is no failure", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", { me: ["owner", "Nomad"], vex: ["member", "Vex"] })));
  await store.ready();
  hub.put({ [`orgs/${A}/members/vex/n`]: "Raven " });
  await store.removeMember(A, "vex", "Vex");
  await store.removeMember(A, "vex", "Vex");
  assert.deepEqual([hub.tree().orgs[A].out, hub.writes.length, hub.refusals], [{ vex: "Raven " }, 1, []]);
});

test("a removal succeeds whatever the member calls themselves at that moment", async (t) => {
  const { store, hub } = await newStore(t, merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", { own: ["owner", "Yak"], me: ["officer", "Nomad"], vex: ["member", "Vex"] })));
  await store.ready();
  const { update } = globalThis.fakeHub;
  globalThis.fakeHub.update = (...rest) => {
    hub.put({ [`orgs/${A}/members/vex/n`]: "Somebody else" });
    return update(...rest);
  };
  await store.removeMember(A, "vex", "Vex");
  assert.deepEqual([hub.tree().orgs[A].members.vex, hub.tree().orgs[A].out, hub.refusals], [undefined, { vex: "Vex" }, []]);
});

test("a listener that ends for another reason than a refusal is not taken for not being in the org", async (t) => {
  const { store, hub } = await newStore(t, merge(account(), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad"] })));
  await store.ready();
  const { onValue } = globalThis.fakeHub;
  globalThis.fakeHub.onValue = (path, told, ended) => {
    if (!path.endsWith("/members")) return onValue(path, told, ended);
    queueMicrotask(() => ended(Object.assign(new Error("unavailable at /members: The service is unavailable"), { code: "UNAVAILABLE" })));
    return () => {};
  };
  const { told } = follow(store, A);
  await settle();
  assert.deepEqual(told, ["failed"]);
  assert.deepEqual(hub.writes, []);
});

test("whoever owns an org is told which, and nothing is removed", async (t) => {
  const { store, hub, steps } = await newStore(t, merge(account({ in: { 0: A, 1: B } }), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad"] }), orgTree(B, "Day Owls", { me: ["owner", "Nomad", "1"] })));
  await assert.rejects(store.deleteAccount(), { reason: "owner", org: "Day Owls" });
  assert.deepEqual([hub.writes, steps], [[], []]);
});

test("in the demo every step of an org says that it is no part of it", async () => {
  const store = demoStore("squad");
  for (const step of ["createOrg", "orgProfile", "joinOrg", "leaveOrg", "removeMember", "setRole", "handOrg", "newInvite", "allowBack", "deleteOrg", "orgsIn"]) await assert.rejects(store[step](A, "x"), { reason: "offline" }, step);
  let failed = 0;
  store.watchOrg(A, () => assert.fail("there is none"), () => { failed += 1; })();
  assert.equal(failed, 1);
});

// ---- an org's ops ----

const OLD = "A7QM2XPA9RTD";
const opRecord = (t0, more = {}) => ({ s: "squad", by: "me", t0, t1: t0 + 60_000, c: 2, ...more });

test("dropOpsWrites: the ops, who was in them, and what they count for each member, and nothing else", () => {
  assert.deepEqual(dropOpsWrites(A, [OLD], { me: { [OLD]: 5, [CODE]: 6 }, vex: { [CODE]: 1 }, kes: { [OLD]: 0 } }), {
    [`orgs/${A}/ops/${OLD}`]: null, [`orgs/${A}/people/${OLD}`]: null, [`orgs/${A}/tasks/${OLD}`]: null, [`orgs/${A}/turnout/me/${OLD}`]: null, [`orgs/${A}/turnout/kes/${OLD}`]: null,
  });
  assert.deepEqual(dropOpsWrites(A, [], { me: { [CODE]: 6 } }), {});
});

test("cleanPeople: whatever does not belong there is left out", () => {
  assert.deepEqual(cleanPeople({ r1: { n: "Nomad", t: 5, u: "ALPHA", r: "medic", l: "squad", a: "me", hp: 4 }, r2: { n: "Vex", t: 0, r: "boss", l: "x", a: "a/b" }, r3: { n: "", t: 1 }, r4: { n: "X" }, "a/b": { n: "X", t: 1 }, r5: 7 }),
    { r1: { n: "Nomad", t: 5, u: "ALPHA", r: "medic", l: "squad", a: "me" }, r2: { n: "Vex", t: 0 } });
  for (const raw of [null, 7, "x"]) assert.deepEqual(cleanPeople(raw), {});
});

test("cleanPeople: how often somebody went down, died and came back up, and for how long, where there is any", () => {
  const of = (more) => cleanPeople({ r1: { n: "Nomad", t: 5, ...more } }).r1;
  assert.deepEqual([of({ d: 3, k: 1, b: 2, s: 250 }), of({ d: 0, k: "2", b: -1, s: null })], [{ n: "Nomad", t: 5, d: 3, k: 1, b: 2, s: 250 }, { n: "Nomad", t: 5 }]);
});

test("cleanTasks: a list or a record, in its order, and whatever is no contract left out", () => {
  const [one, two] = [{ u: "ALPHA", t: "Escort", n: 3, c: true }, { u: "BRAVO", t: "Dig", n: 0 }];
  assert.deepEqual(cleanTasks([one, null, two]), [one, two]);
  assert.deepEqual(cleanTasks({ 10: two, 9: one }), [one, two]);
  assert.deepEqual(cleanTasks([{ ...one, hp: 4, c: "yes" }, { ...one, n: "x" }, { ...one, t: "" }, { ...one, u: 7 }, 5, { ...two, n: 500 }]), [{ u: "ALPHA", t: "Escort", n: 3 }, { ...two, n: 99 }]);
  assert.deepEqual(cleanTasks(["q", "f", "x", "", true, null, ["q"]].map((e) => ({ ...two, e }))).map(({ e }) => e), ["q", "f", ...Array(5).fill(undefined)]);
  for (const raw of [null, undefined, 7, "x", {}]) assert.deepEqual(cleanTasks(raw), []);
});

test("the orgs somebody can run an op for are those they lead", async (t) => {
  const { store } = await newStore(t, merge(account({ made: { 0: B }, in: { 0: A, 1: B, 2: "ccccCCCC00001111" } }), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["officer", "Nomad", "0"] }),
    orgTree(B, "Day Owls", { me: ["owner", "Nomad", "1"] }), orgTree("ccccCCCC00001111", "Others", { vex: ["owner", "Vex"], me: ["member", "Nomad", "2"] })));
  assert.deepEqual((await store.myOrgs()).map(({ org, r }) => [org, r]), [[B, "owner"], [A, "officer"]]);
});

test("an op made for an org: the hub takes it from those who lead it only, with the org's own name and tag", async (t) => {
  const org = { id: A, n: "Night Owls", tag: "NX7" };
  const tree = (role) => merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: [role, "Nomad"] }));
  const { store, hub } = await newStore(t, tree("officer"));
  const code = await store.createOp(newOpPlan("platoon", { name: "raid", org }));
  const { org: id, on, ot, by } = hub.tree().ops[code].meta;
  assert.deepEqual([id, on, ot, by, hub.refusals], [A, "Night Owls", "NX7", "me", []]);
  await assert.rejects(store.createOp(newOpPlan("squad", { org: { ...org, n: "Other" } })), { reason: "refused" });
  const member = await newStore(t, tree("member"));
  await assert.rejects(member.store.createOp(newOpPlan("squad", { org })), { reason: "refused" });
  await member.store.createOp(newOpPlan("squad"));
});

test("who was in an op is read when it is asked for, and by members only", async (t) => {
  const tree = merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad"] }));
  tree.orgs[A].people = { [CODE]: { r1: { n: "Nomad", t: 5 } } };
  const { store, hub } = await newStore(t, tree);
  assert.deepEqual([await store.orgPeople(A, CODE), await store.orgPeople(A, OLD), hub.listening()], [{ r1: { n: "Nomad", t: 5 } }, {}, []]);
  hub.put({ [`orgs/${A}/members/me`]: null });
  await assert.rejects(store.orgPeople(A, CODE));
});

test("the contracts of an op are read when they are asked for", async (t) => {
  const tree = merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", { vex: ["owner", "Vex"], me: ["member", "Nomad"] }));
  tree.orgs[A].tasks = { [CODE]: { 0: { u: "ALPHA", t: "Escort", n: 3 } } };
  const { store, hub } = await newStore(t, tree);
  assert.deepEqual([await store.orgTasks(A, CODE), await store.orgTasks(A, OLD), hub.listening()], [[{ u: "ALPHA", t: "Escort", n: 3 }], [], []]);
});

test("the org's owner drops the records of ops with all that hangs on them, contracts too, and an officer cannot", async (t) => {
  const tree = (mine) => {
    const all = merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", mine === "owner" ? { me: ["owner", "Nomad"], vex: ["member", "Vex"] } : { vex: ["owner", "Vex"], me: [mine, "Nomad"] }));
    Object.assign(all.orgs[A], {
      ops: { [OLD]: opRecord(1), [CODE]: opRecord(2) }, people: { [OLD]: { r1: { n: "Nomad", t: 5 } }, [CODE]: { r1: { n: "Nomad", t: 6 } } }, turnout: { me: { [OLD]: 5, [CODE]: 6 }, gone: { [OLD]: 5 } },
      tasks: { [OLD]: { 0: { u: "ALPHA", t: "Escort", n: 3 } }, [CODE]: { 0: { u: "ALPHA", t: "Dig", n: 1 } } },
    });
    return all;
  };
  const { store, hub } = await newStore(t, tree("owner"));
  await store.dropOrgOps(A, [OLD]);
  const { ops, people, tasks, turnout } = hub.tree().orgs[A];
  assert.deepEqual([Object.keys(ops), Object.keys(people), Object.keys(tasks), turnout, hub.writes.length, hub.refusals], [[CODE], [CODE], [CODE], { me: { [CODE]: 6 } }, 1, []]);
  const officer = await newStore(t, tree("officer"));
  await assert.rejects(officer.store.dropOrgOps(A, [OLD]));
  assert.ok(officer.hub.tree().orgs[A].ops[OLD]);
});

test("the org's owner drops one op from the middle of a short list, and nothing of it is left", async (t) => {
  const LATER = "B7QM2XPA9RTD";
  const codes = [OLD, CODE, LATER];
  const each = (value) => Object.fromEntries(codes.map((code, i) => [code, value(i)]));
  const tree = merge(account({ in: { 0: A } }), orgTree(A, "Night Owls", { me: ["owner", "Nomad"], vex: ["member", "Vex"] }));
  Object.assign(tree.orgs[A], {
    ops: each((i) => opRecord(i + 1)), people: each(() => ({ r1: { n: "Nomad", t: 5, d: 2, b: 1, s: 40 } })), tasks: each(() => ({ 0: { u: "ALPHA", t: "Escort", n: 3 } })),
    turnout: { me: each((i) => i + 5), vex: { [CODE]: 9 } },
  });
  const { store, hub } = await newStore(t, tree);
  await store.dropOrgOps(A, [CODE]);
  const { ops, people, tasks, turnout } = hub.tree().orgs[A];
  assert.deepEqual([ops, people, tasks, turnout.me].map((part) => Object.keys(part).sort()), Array(4).fill([OLD, LATER]));
  assert.deepEqual([JSON.stringify(hub.tree().orgs[A]).includes(CODE), hub.writes.length, hub.refusals], [false, 1, []]);
});

test("in the demo nothing of an org's ops is there, and nobody shows up", async () => {
  const store = demoStore("squad");
  for (const step of ["myOrgs", "orgPeople", "orgTasks", "dropOrgOps", "keepOwnLine", "keepOrgOp", "orgOpSoFar"]) await assert.rejects(store[step](A, CODE), { reason: "offline" }, step);
  let failed = 0;
  store.leadMembers(A, () => assert.fail("there is none"), () => { failed += 1; })();
  assert.equal(failed, 1);
  await store.endOp(store.code, null);
  assert.equal(await store.ended(store.code), true);
});
