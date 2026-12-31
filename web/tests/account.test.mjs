// The account's rules, and what the online store asks of the hub and of the sign-in for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { accountWrites, cleanAccount, deleteWrites, freePlace, isRefusal, nameWrites, ownLineWrites, typedName } from "../account.js";
import { keepDebriefCopy, shownAsYou } from "../my-ops.js";
import { recall, remember, rememberInTab } from "../memory.js";
import { fakeHub, fakeSignIn } from "./fake-hub.mjs";

const CODE = "K7QM2XPA9RTD";
const OTHER = "A7QM2XPA9RTD";
const ORG = "abcDEF0123456789";
const EMAIL = "pat@example.test";
const PASSWORD = "correct horse";
const HOUR = 3_600_000;
const LINE = { s: "company", t0: 1, t1: 2, n: "Night raid", o: ORG, ot: "TAG", u: "ALPHA 2", r: "medic", l: "squad" };

test("typedName: trimmed, up to 40 plain characters, else nothing", () => {
  assert.equal(typedName("  Nomad_7 the-2nd "), "Nomad_7 the-2nd");
  assert.equal(typedName("x".repeat(40)), "x".repeat(40));
  for (const text of ["x".repeat(41), "", "   ", "<b>", "No\nmad", "Zoë", "a@b", null, undefined, 7]) assert.equal(typedName(text), "", String(text));
});

test("a new account is a callsign and the hub's time, each at a path of its own; a later change is the callsign alone", () => {
  assert.deepEqual(accountWrites("u1", "Nomad", "stamp"), { "accounts/u1/n": "Nomad", "accounts/u1/at": "stamp" });
  assert.deepEqual(nameWrites("u1", "Vex"), { "accounts/u1/n": "Vex" });
});

test("cleanAccount: three and ten places, and nothing in it that does not belong there, the game's fields among them", () => {
  const none = Array(10).fill(null);
  assert.deepEqual(cleanAccount({ n: "Nomad", at: 5, hp: 40, place: ["Lorville"], email: EMAIL, ops: { [CODE]: { ...LINE, hp: 3, place: "Lorville" } } }),
    { n: "Nomad", at: 5, made: [null, null, null], in: none, ops: { [CODE]: LINE } });
  // The database tells a short run of numbers as a list and others as a record.
  const { made, in: joined } = cleanAccount({ n: "Nomad", at: 5, made: [ORG, null, "<b>"], in: { 1: ORG, 9: ORG, 10: ORG } });
  assert.deepEqual(made, [ORG, null, null]);
  assert.deepEqual(joined, [null, ORG, ...Array(7).fill(null), ORG]);
});

test("cleanAccount: whatever is stored, nothing fails, and a line that is none is left out", () => {
  const empty = { n: "", at: null, made: [null, null, null], in: Array(10).fill(null), ops: {} };
  for (const raw of [null, undefined, "x", 7, [], { n: "<b>", at: "x", made: 1, in: "abc", ops: "x" }, { ops: { nope: LINE, [CODE]: { s: "army", t0: 1, t1: 2 }, [OTHER]: { s: "squad" } } }]) {
    assert.deepEqual(cleanAccount(raw), empty);
  }
  assert.deepEqual(cleanAccount({ ops: { [CODE]: { s: "squad", t0: 1, t1: 2, n: "", o: "x", ot: "toolong", r: "boss", l: "army" } } }).ops, { [CODE]: { s: "squad", t0: 1, t1: 2 } });
});

test("an op's line: only its nine fields, the first time stays, and what is not known is left out", () => {
  assert.deepEqual(ownLineWrites("u1", CODE, { ...LINE, hp: 40, place: "Lorville", t1: 9 }, "stamp"), { [`accounts/u1/ops/${CODE}`]: { ...LINE, t0: 1, t1: "stamp" } });
  assert.deepEqual(ownLineWrites("u1", CODE, { s: "squad", n: "", u: null }, "stamp"), { [`accounts/u1/ops/${CODE}`]: { s: "squad", t0: "stamp", t1: "stamp" } });
});

test("freePlace is the first free one", () => {
  assert.equal(freePlace(["a", null, "c"]), 1);
  assert.equal(freePlace(["a", "b", "c"]), -1);
});

test("isRefusal: the hub's no by its code or its words, however they are written, and nothing else", () => {
  const error = (message, code) => Object.assign(new Error(message), code && { code });
  for (const [what, refused] of [
    [error("Permission denied"), true], [error("permission_denied at /orgs/x: Client doesn't have permission to access the desired data."), true],
    [error("PERMISSION_DENIED: Permission denied", "PERMISSION_DENIED"), true], [error("no", "permission_denied"), true], [error("no", "database/permission-denied"), true],
    [error("Permission denied", "unknown"), true], [error("PermissionDenied"), true], ["Permission denied", true],
    [error("Client is offline"), false], [error("unavailable", "UNAVAILABLE"), false], [error("unreachable"), false], [error("denied"), false], [{ reason: "refused" }, false],
    [null, false], [undefined, false], [{}, false], [{ code: 7, message: null }, false],
  ]) assert.equal(isRefusal(what), refused, String(what?.code ?? what?.message ?? what));
});

test("deleting takes every part by a path of its own, also a line that the page would not show", () => {
  assert.deepEqual(deleteWrites("u1", { n: "Nomad", at: 1, ops: { [CODE]: LINE, [OTHER]: { s: "odd" } } }),
    { "accounts/u1/n": null, "accounts/u1/at": null, [`accounts/u1/ops/${CODE}`]: null, [`accounts/u1/ops/${OTHER}`]: null });
  // The places as well, which the database tells as a list or as a record.
  assert.deepEqual(deleteWrites("u1", { n: "Nomad", at: 1, made: [null, ORG], in: { 7: ORG } }), { "accounts/u1/n": null, "accounts/u1/at": null, "accounts/u1/made/1": null, "accounts/u1/in/7": null });
});

test("the callsign for a new account: of the player this browser is tied to, from the latest op whose board this tab has had open, or else this browser, and only a plain one", () => {
  const at = Date.now();
  const op = (code, before) => ({ code, name: "", shape: "squad", mine: false, at: at - before, view: null });
  const debrief = (handle) => JSON.stringify({ startedAt: 1, at: 2, members: { me: { handle }, mate: { handle: "Kestrel" } }, contracts: {}, events: [] });
  assert.equal(shownAsYou(), "");
  remember("vt.ops", JSON.stringify([op(CODE, 0), op(OTHER, 1000)]));
  rememberInTab(`vt.debrief.${CODE}`, debrief("Vex"));
  assert.equal(shownAsYou(), "", "nobody is you there");
  remember(`vt.me.${OTHER}`, "pin:me");
  rememberInTab(`vt.debrief.${OTHER}`, debrief("Nomad"));
  assert.equal(shownAsYou(), "Nomad", "an older op will do when the latest knows nobody");
  for (const by of ["link", "row"]) {
    remember(`vt.me.${CODE}`, `${by}:mate`);
    assert.equal(shownAsYou(), "Nomad", `a row by ${by} is anybody's`);
  }
  remember(`vt.me.${CODE}`, "pin:me");
  assert.equal(shownAsYou(), "Vex");
  rememberInTab(`vt.debrief.${CODE}`, debrief("?"));
  assert.equal(shownAsYou(), "Nomad", "\"?\" is no callsign");
  rememberInTab(`vt.debrief.${CODE}`, "");
  const kept = (before) => keepDebriefCopy(CODE, JSON.stringify({ startedAt: 1, at: at - before, members: { me: { handle: "Rook" } }, contracts: {}, events: [] }), at);
  kept(60_000);
  assert.equal(shownAsYou(at), "Rook", "a tab that has none goes by the browser's");
  kept(24 * 60 * 60_000 + 1);
  assert.equal(shownAsYou(at), "Nomad", "one from before yesterday is not used");
  assert.ok(recall(`vt.debrief-copy.${CODE}`), "but stays until the hub's time says that it is old");
});

// ---- the online store ----

let loads = 0;
/** The store of a page that has just been loaded, in a browser that holds this identity. `steps`: what was asked of the sign-in and written, in order. */
async function newStore(t, held, tree = {}) {
  const signIn = fakeSignIn(t, held);
  const hub = fakeHub(t, tree);
  const { firebaseStore } = await import(`../store.js?page=account-${(loads += 1)}`);
  const steps = signIn.calls;
  const { update } = globalThis.fakeHub;
  globalThis.fakeHub.update = (path, writes) => {
    steps.push(["write", path, writes]);
    return update(path, writes);
  };
  globalThis.fakeHub.serverTimestamp = () => "stamp";
  const before = Object.getOwnPropertyDescriptor(globalThis, "location");
  globalThis.location = { reload: () => steps.push(["reload"]) };
  t.after(() => (before ? Object.defineProperty(globalThis, "location", before) : delete globalThis.location));
  return { hub, steps, fail: signIn.fail, store: firebaseStore() };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const mail = (ago = 0) => ({ uid: "me", how: "password", email: EMAIL, signedInAt: Date.now() - ago });
const google = (ago = 0) => ({ uid: "me", how: "google.com", email: EMAIL, signedInAt: Date.now() - ago });
const REFUSED = Object.assign(new Error("no"), { code: "auth/popup-closed-by-user" });

test("ready makes the first contact and says who this browser is", async (t) => {
  const { store } = await newStore(t, mail());
  assert.equal(store.me(), null);
  assert.deepEqual(await store.ready(), { uid: "me", signedUp: true, how: "password", email: EMAIL });
  assert.deepEqual(store.me(), await store.ready());
});

test("the account is followed at its own path, and nobody is told after stopping", async (t) => {
  const { store, hub } = await newStore(t, mail());
  const told = [];
  const stop = store.watchAccount((account) => told.push(account && account.n));
  await settle();
  hub.put({ "accounts/me": { n: "Nomad", at: 1 } });
  assert.deepEqual([told, hub.listening()], [[null, "Nomad"], ["accounts/me"]]);
  stop();
  hub.put({ "accounts/me/n": "Vex" });
  assert.deepEqual([told, hub.listening()], [[null, "Nomad"], []]);
});

test("the first callsign makes the account, a later one changes nothing else, and one that is none is not written", async (t) => {
  const first = await newStore(t, mail());
  await first.store.saveName(" Nomad ");
  assert.deepEqual(first.steps, [["write", "", { "accounts/me/n": "Nomad", "accounts/me/at": "stamp" }]]);
  await assert.rejects(first.store.saveName("<b>"), { reason: "refused" });
  assert.equal(first.steps.length, 1);
  const later = await newStore(t, mail(), { accounts: { me: { n: "Nomad", at: 1 } } });
  await later.store.saveName("Vex");
  assert.deepEqual(later.steps, [["write", "", { "accounts/me/n": "Vex" }]]);
});

test("without a connection a callsign and a delete fail after a while, and nothing is written then or later", async (t) => {
  const { store, hub, steps } = await newStore(t, mail(), { ".info": { connected: false }, accounts: { me: { n: "Nomad", at: 1 } } });
  await store.ready();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const step of [() => store.saveName("Vex"), () => store.deleteAccount()]) {
    const failed = assert.rejects(step(), { reason: "unreachable" });
    await settle();
    t.mock.timers.tick(12_000);
    await failed;
  }
  hub.put({ ".info/connected": true });
  await settle();
  assert.deepEqual(steps, []);
});

test("a write or a question that the hub never answers fails after a while, and a delete goes no further", async (t) => {
  for (const [silent, tried] of [["update", ["saveName", "deleteAccount"]], ["get", ["saveName", "deleteAccount"]]]) {
    const { store, steps } = await newStore(t, mail(), { accounts: { me: { n: "Nomad", at: 1 } } });
    await store.ready();
    globalThis.fakeHub[silent] = () => new Promise(() => {});
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const step of tried) {
      let reason = null;
      const failed = store[step]("Vex").catch((error) => { reason = error.reason; });
      await settle();
      t.mock.timers.tick(11_999);
      await settle();
      assert.equal(reason, null, "not before");
      t.mock.timers.tick(1);
      await failed;
      assert.equal(reason, "unreachable", `${silent}: ${step}`);
    }
    t.mock.timers.reset();
    assert.deepEqual(steps, [], "the sign-in is left alone");
  }
});

const TREE = { accounts: { me: { n: "Nomad", at: 1, ops: { [CODE]: LINE } } } };
const GONE = ["write", "", { "accounts/me/n": null, "accounts/me/at": null, [`accounts/me/ops/${CODE}`]: null }];

test("deleting after a recent sign-in: the account first, then the sign-in, then the page loads anew", async (t) => {
  const { store, steps } = await newStore(t, mail(), TREE);
  await store.ready();
  assert.equal(store.isRecent(), true);
  await store.deleteAccount();
  assert.deepEqual(steps, [GONE, ["deleteUser", "me"], ["reload"]]);
});

test("deleting after an old one: they sign in once more before anything else, and nothing is removed when that fails", async (t) => {
  for (const [held, password, again] of [[google(HOUR), undefined, ["reauthenticateWithPopup", "me", "google.com"]], [mail(HOUR), PASSWORD, ["reauthenticateWithCredential", "me", EMAIL, PASSWORD]]]) {
    const { store, steps, fail } = await newStore(t, held, TREE);
    await store.ready();
    assert.equal(store.isRecent(), false);
    fail[again[0]] = REFUSED;
    await assert.rejects(store.deleteAccount(password), { reason: "popup" });
    assert.deepEqual(steps, [again]);
    delete fail[again[0]];
    await store.deleteAccount(password);
    assert.deepEqual(steps.slice(1), [again, GONE, ["deleteUser", "me"], ["reload"]]);
  }
  const untyped = await newStore(t, mail(HOUR), TREE);
  await untyped.store.ready();
  await assert.rejects(untyped.store.deleteAccount(), { reason: "again" });
  assert.deepEqual(untyped.steps, []);
});

test("the Google window opens before the hub is asked anything", async (t) => {
  const { store, steps } = await newStore(t, google(HOUR), TREE);
  await store.ready();
  const { get, onValue } = globalThis.fakeHub;
  const note = (name, step) => (...rest) => { steps.push([name]); return step(...rest); };
  Object.assign(globalThis.fakeHub, { get: note("asked", get), onValue: note("asked", onValue) });
  await store.deleteAccount();
  assert.equal(steps[0][0], "reauthenticateWithPopup");
  assert.ok(steps.some(([name]) => name === "asked"));
});

test("whether a sign-in is recent goes by the hub's clock, not by this PC's", async (t) => {
  const { store } = await newStore(t, mail(HOUR), { ".info": { connected: true, serverTimeOffset: -HOUR } });
  await store.ready();
  await settle();
  assert.equal(store.isRecent(), true);
});

test("a refused removal leaves the sign-in alone", async (t) => {
  const { store, steps, hub } = await newStore(t, mail(), TREE);
  await store.ready();
  hub.failure = "PERMISSION_DENIED";
  await assert.rejects(store.deleteAccount());
  assert.deepEqual(steps, [GONE]);
});
