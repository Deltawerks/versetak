// Who this browser is to the hub: the identity it holds stays, a sign-in is attached to it, and a failure says no more than why.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeHub, fakeSignIn } from "./fake-hub.mjs";
import { demoStore } from "../demo-store.js";

const EMAIL = "pat@example.test";
const PASSWORD = "correct horse";
const GOOGLE = { uid: "me", how: "google.com", email: EMAIL };
const MAIL = { uid: "me", how: "password", email: EMAIL };
const CONFIG = async () => ({ databaseURL: "https://stand-in-default-rtdb.firebaseio.com" });
const REASONS = {
  "in-use": ["auth/credential-already-in-use", "auth/email-already-in-use"],
  wrong: ["auth/wrong-password", "auth/invalid-credential", "auth/user-not-found"],
  weak: ["auth/weak-password"],
  "bad-email": ["auth/invalid-email"],
  popup: ["auth/popup-closed-by-user", "auth/popup-blocked", "auth/cancelled-popup-request"],
  again: ["auth/requires-recent-login"],
  unreachable: ["auth/network-request-failed"],
  refused: ["auth/operation-not-allowed", "auth/toString", "constructor", "", undefined, null],
};
/** The library's error, which carries what was typed. */
const refusal = (code) => Object.assign(new Error(`${code} ${EMAIL} ${PASSWORD}`), { code, customData: { email: EMAIL, password: PASSWORD } });

let loads = 0;
/** The module as a page that has just been loaded has it, in a browser that holds this identity. `reloads` is among the `calls`. */
async function newPage(t, held = null) {
  const hub = fakeSignIn(t, held);
  const before = Object.getOwnPropertyDescriptor(globalThis, "location");
  globalThis.location = { reload: () => hub.calls.push(["reload"]) };
  t.after(() => (before ? Object.defineProperty(globalThis, "location", before) : delete globalThis.location));
  // The store has the same session as the page.
  const session = await import(`../session.js?page=${(loads += 1)}`);
  const { firebaseStore } = await import(`../store.js?page=${loads}`);
  return { ...hub, session, firebaseStore, names: () => hub.calls.map(([name]) => name) };
}
/** The same after its first contact with the hub, with `calls` empty. */
async function connected(t, held) {
  const page = await newPage(t, held);
  await page.session.connect(CONFIG);
  page.calls.length = 0;
  return page;
}

test("a browser that holds a signed-up identity is that identity again", async (t) => {
  for (const [held, how] of [[GOOGLE, "google"], [MAIL, "password"]]) {
    const { session, calls } = await newPage(t, held);
    assert.equal(session.who(), null, "before the first contact");
    const { user } = await session.connect(CONFIG);
    assert.equal(user.uid, "me");
    assert.deepEqual(session.who(), { uid: "me", signedUp: true, how, email: EMAIL });
    assert.deepEqual(calls, [], "nobody signs in anonymously");
  }
});

test("a browser that holds an anonymous identity keeps it", async (t) => {
  const { session, calls } = await newPage(t, { uid: "earlier" });
  await session.connect(CONFIG);
  assert.deepEqual(session.who(), { uid: "earlier", signedUp: false, how: "anonymous", email: null });
  assert.deepEqual(calls, []);
});

test("a browser that holds none signs in anonymously, once", async (t) => {
  const { session, names } = await newPage(t);
  const [first, second] = await Promise.all([session.connect(CONFIG), session.connect(CONFIG)]);
  assert.equal(first.user, second.user);
  await session.connect(CONFIG);
  assert.deepEqual(names(), ["signInAnonymously"]);
  assert.deepEqual(session.who(), { uid: "page", signedUp: false, how: "anonymous", email: null });
});

test("a first contact that fails is made anew by the next call", async (t) => {
  const { session, fail } = await newPage(t);
  await assert.rejects(session.connect(async () => { throw new Error("no configuration"); }), /no configuration/);
  fail.signInAnonymously = refusal("auth/network-request-failed");
  await assert.rejects(session.connect(CONFIG));
  assert.equal(session.who(), null);
  delete fail.signInAnonymously;
  await session.connect(CONFIG);
  assert.equal(session.who().uid, "page");
});

test("a contact that was made is kept: whoever asks later gets the same identity", async (t) => {
  const { session, names, auth } = await newPage(t);
  const first = await session.connect(CONFIG);
  // As after the browser has lost what it held.
  auth.currentUser = null;
  const second = await session.connect(async () => { throw new Error("asked for the configuration again"); });
  assert.equal(second.user, first.user);
  assert.deepEqual(names(), ["signInAnonymously"]);
});

test("when the rest of the library fails to load after the sign-in, the next try goes on with the same identity and still hears of a change once", async (t) => {
  const { firebaseStore, calls, tell, names } = await newPage(t);
  let listeners = 0;
  const { onAuthStateChanged } = globalThis.fakeAuth;
  globalThis.fakeAuth.onAuthStateChanged = (...rest) => { listeners += 1; return onAuthStateChanged(...rest); };
  fakeHub(t, {});
  const store = firebaseStore();
  globalThis.missingPart = "firebase-database.js";
  t.after(() => { delete globalThis.missingPart; });
  await assert.rejects(store.ready(), { reason: "unreachable" });
  assert.deepEqual([store.uid, store.me().uid], [null, "page"], "signed in, but without a database");
  delete globalThis.missingPart;
  assert.equal((await store.ready()).uid, "page");
  assert.equal(store.uid, "page");
  assert.deepEqual([names(), listeners], [["signInAnonymously"], 1]);
  calls.length = 0;
  tell({ uid: "another" });
  assert.deepEqual(calls, [["reload"]]);
});

test("signing up keeps the id and asks for a fresh token", async (t) => {
  const google = await connected(t);
  await google.session.signUp("google");
  assert.deepEqual(google.calls, [["linkWithPopup", "page", "google.com"], ["getIdToken", "page"]]);
  assert.deepEqual(google.session.who(), { uid: "page", signedUp: true, how: "google", email: "google@example.test" });

  const mail = await connected(t);
  await mail.session.signUp("password", { email: ` ${EMAIL} `, password: PASSWORD });
  assert.deepEqual(mail.calls, [["linkWithCredential", "page", "password", EMAIL, PASSWORD], ["getIdToken", "page"], ["sendEmailVerification", "page"]]);
  assert.deepEqual(mail.session.who(), { uid: "page", signedUp: true, how: "password", email: EMAIL });
});

test("a sign-up that is attached stays one when the message or the fresh token fails", async (t) => {
  const { session, fail, auth } = await connected(t);
  fail.sendEmailVerification = refusal("auth/too-many-requests");
  auth.currentUser.getIdToken = async () => { throw refusal("auth/network-request-failed"); };
  await session.signUp("password", { email: EMAIL, password: PASSWORD });
  assert.equal(session.who().signedUp, true);
});

test("a sign-in that already has an account fails with reason \"in-use\"", async (t) => {
  for (const [how, call, code] of [["google", "linkWithPopup", "auth/credential-already-in-use"], ["password", "linkWithCredential", "auth/email-already-in-use"]]) {
    const { session, fail, names } = await connected(t);
    fail[call] = refusal(code);
    await assert.rejects(session.signUp(how, { email: EMAIL, password: PASSWORD }), { reason: "in-use" });
    assert.deepEqual(names(), [call], "nothing after it");
    assert.equal(session.who().signedUp, false);
  }
});

test("signing in reloads the page", async (t) => {
  const google = await connected(t);
  await google.session.signIn("google");
  assert.deepEqual(google.calls, [["signInWithPopup", "google.com"], ["reload"]]);

  const mail = await connected(t);
  await mail.session.signIn("password", { email: ` ${EMAIL}`, password: PASSWORD });
  assert.deepEqual(mail.calls, [["signInWithEmailAndPassword", EMAIL, PASSWORD], ["reload"]]);

  const wrong = await connected(t);
  wrong.fail.signInWithEmailAndPassword = refusal("auth/invalid-credential");
  await assert.rejects(wrong.session.signIn("password", { email: EMAIL, password: PASSWORD }), { reason: "wrong" });
  assert.ok(!wrong.names().includes("reload"), "a failure leaves the page as it is");
});

test("signing out reloads the page", async (t) => {
  const { session, names, auth } = await connected(t, MAIL);
  await session.signOut();
  assert.deepEqual(names(), ["signOut", "reload"]);
  assert.equal(auth.currentUser, null, "so the page signs in anonymously when it is there again");
});

test("a tab whose identity is replaced by another tab reloads", async (t) => {
  for (const held of [null, MAIL]) {
    const { tell, calls } = await connected(t, held);
    tell({ uid: "account", ...(held ? {} : { how: "password", email: EMAIL }) });
    assert.deepEqual(calls, [["reload"]]);
    tell({ uid: "another" });
    assert.deepEqual(calls, [["reload"]], "once, whatever comes while the page goes");
  }
});

test("a tab whose identity is signed out by another tab reloads", async (t) => {
  const { tell, calls } = await connected(t, MAIL);
  tell(null);
  assert.deepEqual(calls, [["reload"]]);
});

test("a tab that is told its own identity again does not reload", async (t) => {
  const { session, tell, names } = await connected(t);
  tell({ uid: "page" });
  await session.signUp("password", { email: EMAIL, password: PASSWORD });
  tell({ uid: "page", how: "password", email: EMAIL });
  assert.ok(!names().includes("reload"));
});

test("this tab's own sign-in reloads once, not twice", async (t) => {
  // The library tells of the change before the call that made it is over.
  for (const [call, step, person] of [
    ["signInWithEmailAndPassword", (session) => session.signIn("password", { email: EMAIL, password: PASSWORD }), { uid: "account", how: "password", email: EMAIL }],
    ["signOut", (session) => session.signOut(), null],
    ["deleteUser", (session) => session.deleteSignIn(), null],
  ]) {
    const { session, tell, names } = await connected(t, MAIL);
    const before = globalThis.fakeAuth[call];
    globalThis.fakeAuth[call] = async (...rest) => { const done = await before(...rest); tell(person); return done; };
    await step(session);
    tell(person);
    assert.deepEqual(names(), [call, "reload"]);
  }
});

test("a new password is asked for by email, without a reload", async (t) => {
  const { session, calls } = await connected(t);
  await session.resetPassword(`${EMAIL} `);
  assert.deepEqual(calls, [["sendPasswordResetEmail", EMAIL]]);
});

test("deleting the sign-in reloads the page, and never opens a window or asks for the password by itself", async (t) => {
  const page = await connected(t, GOOGLE);
  page.fail.deleteUser = refusal("auth/requires-recent-login");
  await assert.rejects(page.session.deleteSignIn(), { reason: "again" });
  assert.deepEqual([page.names(), page.session.isRecent()], [["deleteUser"], false], "and what the page knew of the sign-in's age counts no more");
  delete page.fail.deleteUser;
  await page.session.deleteSignIn();
  assert.deepEqual(page.names(), ["deleteUser", "deleteUser", "reload"]);
});

test("signing in once more: Google in its window, email with the password, and no reload", async (t) => {
  const google = await connected(t, GOOGLE);
  await google.session.signInAgain();
  assert.deepEqual(google.calls, [["reauthenticateWithPopup", "me", "google.com"]]);
  const mail = await connected(t, MAIL);
  await assert.rejects(mail.session.signInAgain(), { reason: "again" });
  assert.deepEqual(mail.calls, [], "without the password there is nothing to sign in with");
  await mail.session.signInAgain(PASSWORD);
  assert.deepEqual(mail.calls, [["reauthenticateWithCredential", "me", EMAIL, PASSWORD]]);
});

test("a sign-in is recent for three minutes, well within the hub's five, by the hub's clock; when nobody can tell, it is not", async (t) => {
  const at = Date.parse("2026-12-25T12:00:00Z");
  const { session } = await connected(t, { ...MAIL, signedInAt: at });
  assert.deepEqual([0, 179_000, 180_000, 86_400_000, -86_400_000].map((later) => session.isRecent(at + later)), [true, true, false, false, false]);
  assert.equal((await connected(t)).session.isRecent(), false, "an anonymous one");
  assert.equal((await newPage(t, MAIL)).session.isRecent(), false, "before the first contact");
});

test("reasonOf: every code has its reason, and an unknown one is \"refused\"", async (t) => {
  const { session } = await newPage(t);
  for (const [reason, codes] of Object.entries(REASONS)) for (const code of codes) assert.equal(session.reasonOf(code), reason, code);
});

/** Everything that one can do, by the call to the library that it makes. */
const STEPS = {
  linkWithPopup: (from) => from.signUp("google"),
  linkWithCredential: (from) => from.signUp("password", { email: EMAIL, password: PASSWORD }),
  signInWithPopup: (from) => from.signIn("google"),
  signInWithEmailAndPassword: (from) => from.signIn("password", { email: EMAIL, password: PASSWORD }),
  signOut: (from) => from.signOut(),
  sendPasswordResetEmail: (from) => from.resetPassword(EMAIL),
  reauthenticateWithPopup: (from) => from.signInAgain(PASSWORD),
  reauthenticateWithCredential: (from) => from.signInAgain(PASSWORD),
  deleteUser: (from) => from.deleteSignIn(),
};

test("no failure text carries the email or the password", async (t) => {
  const said = [];
  for (const name of ["log", "info", "warn", "error"]) t.mock.method(console, name, (...rest) => said.push(rest));
  const clean = (error) => {
    const all = [String(error), error.stack, error.cause, JSON.stringify(Object.getOwnPropertyDescriptors(error))].join(" ");
    return !all.includes(EMAIL) && !all.includes(PASSWORD);
  };
  for (const [call, step] of Object.entries(STEPS)) {
    for (const [reason, [code]] of Object.entries(REASONS)) {
      const { session, fail } = await connected(t, call === "reauthenticateWithPopup" ? GOOGLE : MAIL);
      fail[call] = refusal(code);
      await assert.rejects(step(session), (error) => error.reason === reason && clean(error), `${call}: ${code}`);
    }
  }
  const { session, fail } = await connected(t);
  fail.sendEmailVerification = refusal("auth/too-many-requests");
  await STEPS.linkWithCredential(session);
  const text = said.flat().map((each) => `${each} ${each?.stack} ${JSON.stringify(each)}`).join(" ");
  assert.ok(!text.includes(EMAIL) && !text.includes(PASSWORD), "nor does the console");
});

test("before the first contact there is no one to sign up or out: \"unreachable\"", async (t) => {
  const { session, calls } = await newPage(t);
  for (const step of Object.values(STEPS)) await assert.rejects(step(session), { reason: "unreachable" });
  assert.deepEqual(calls, []);
});

test("the online store is whom the browser holds, and signs in and out through the session", async (t) => {
  const { calls, firebaseStore } = await newPage(t, MAIL);
  fakeHub(t, {});
  const store = firebaseStore();
  assert.equal(store.uid, null);
  await store.exists("K7QM2XPA9RTD");
  assert.equal(store.uid, "me");
  assert.deepEqual([store.me(), calls], [{ uid: "me", signedUp: true, how: "password", email: EMAIL }, []]);
  await store.signOut();
  assert.deepEqual(calls, [["signOut"], ["reload"]]);
});

test("the online store makes its first contact for a sign-in that comes before it", async (t) => {
  const { calls, fail, names, firebaseStore } = await newPage(t);
  fakeHub(t, {});
  const store = firebaseStore();
  fail.signInAnonymously = refusal("auth/network-request-failed");
  await assert.rejects(store.signUp("google"), { reason: "unreachable" });
  delete fail.signInAnonymously;
  calls.length = 0;
  await store.signUp("google");
  assert.deepEqual(names(), ["signInAnonymously", "linkWithPopup", "getIdToken"]);
  assert.deepEqual([store.uid, store.me().uid, store.me().signedUp], ["page", "page", true]);
  await store.resetPassword(EMAIL);
  await store.signIn("password", { email: EMAIL, password: PASSWORD });
  assert.deepEqual(calls.slice(-3), [["sendPasswordResetEmail", EMAIL], ["signInWithEmailAndPassword", EMAIL, PASSWORD], ["reload"]]);
});

test("the demo has no accounts: nobody is signed in, and every step says \"offline\"", async () => {
  const store = demoStore("squad");
  assert.equal(store.me(), null);
  for (const name of ["ready", "signUp", "signIn", "signOut", "resetPassword", "saveName", "deleteAccount"]) await assert.rejects(store[name]("google"), { reason: "offline" }, name);
});
