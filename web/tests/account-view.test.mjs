// The account view: what it shows, and what a press does. The store is a stand-in that notes what it was asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { demoStore } from "../demo-store.js";
import { fakePage } from "./fake-dom.mjs";

const EMAIL = "pat@example.test";
const PASSWORD = "correct horse";
const CODE = "K7QM2XPA9RTD";
const ORG = "abcDEF0123456789";
const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const failure = (reason) => Object.assign(new Error(reason), { reason });
const who = (how) => ({ uid: "me", signedUp: how !== "anonymous", how, email: how === "anonymous" ? null : EMAIL });
const account = (more = {}) => ({ n: "Nomad", at: 1, made: [null, null, null], in: Array(10).fill(null), ops: {}, ...more });

/**
 * The view, open. `how`: who the browser is; `raw`: its account; `made`: how many ops it holds; `callsign`: what it last showed as
 * you; `orgs`: those it is in, as the store lists them; `then`: where the page goes on to; `silent`: the hub does not tell the account by itself; `fail`: by step, the reason it fails with; `recent`: whether they have just signed in;
 * `settled`: what the board behind the page still has to write.
 */
async function openView(t, { how = "anonymous", raw = null, silent = false, made = 0, callsign = "", fail = {}, recent = true, store = null, orgs = [], then = null, settled = () => Promise.resolve() } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Before the page goes: what is set up last is not taken down first.
  t.after(() => t.mock.timers.tick(60_000));
  const page = fakePage(t);
  const calls = [];
  const known = [];
  const went = [];
  const state = { how, recent, told: null, stay: false, lost: null, orgs };
  const step = (name, then = () => {}) => async (...rest) => {
    calls.push([name, ...rest]);
    if (fail[name]) throw failure(fail[name]);
    then(...rest);
  };
  store ??= {
    me: () => who(state.how),
    ready: async () => { if (fail.ready) throw failure(fail.ready); return who(state.how); },
    isRecent: () => state.recent,
    watchAccount(told, lost) { Object.assign(state, { told, lost }); if (!silent) queueMicrotask(() => told(raw)); return () => {}; },
    signUp: step("signUp", (way) => { state.how = way; }),
    signIn: step("signIn"), signOut: step("signOut"), resetPassword: step("resetPassword"),
    saveName: step("saveName", (n) => state.told(account({ n }))),
    deleteAccount: step("deleteAccount"),
    orgsIn: async () => { if (fail.orgsIn) throw failure(fail.orgsIn); return state.orgs; },
    async createOrg(plan) { await step("createOrg")(plan); return ORG; },
  };
  // On the fake page nothing is inside anything by itself, and nothing starts hidden.
  page("account-ask").append(page("account-again"), page("account-no"), page("account-yes"));
  for (const id of ["account-ask", "account-use", "account-org-form", "account-orgs-retry"]) page(id).hidden = true;
  const { createAccount } = await import("../views/account.js");
  const view = createAccount({ madeOps: () => made, callsign: () => callsign, known: (name) => known.push(name), openOrg: (org) => went.push(org), left: () => went.push("left"), settle: () => settled() });
  view.show(store, then);
  await settle();
  const isShown = (id) => !page(id).hidden;
  return {
    page, view, store, calls, known, went, fail, state, isShown,
    says: () => page("account-error").textContent,
    news: () => page("account-news").textContent,
    asks: () => (isShown("account-ask") ? page("account-question").textContent : null),
    type(id, text) { page(id).value = text; page(id).fire("input"); },
    async press(id) { page(id).click(); await settle(); },
    async submit(id) { page(id).fire("submit"); await settle(); },
    /** The yes, once the question has been there for long enough. */
    async yes() { t.mock.timers.tick(500); page("account-ask").fire("submit"); await settle(); },
    wait: async (ms) => { t.mock.timers.tick(ms); await settle(); },
  };
}
const fill = (view, password = PASSWORD) => {
  view.type("account-email", EMAIL);
  view.type("account-password", password);
};

test("signed out: the Google button and the email form, and the page says that an account is optional", async (t) => {
  const { isShown } = await openView(t);
  assert.deepEqual(["account-out", "account-in", "account-wait", "account-ask"].map(isShown), [true, false, false, false]);
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8").replace(/\r/g, "");
  const out = html.match(/<section id="account-out"[\s\S]*?<\/section>/)[0];
  for (const part of ["You can use VerseTAK without one.", ">Continue with Google</button>", 'type="email"', 'type="password"', ">Create account</button>", ">Sign in</button>", ">Forgot your password?</button>"]) assert.ok(out.includes(part), part);
  // Whatever of it depends on the hub starts hidden.
  for (const id of ["account", "account-wait", "account-out", "account-in", "account-record", "account-ask"]) assert.match(html, new RegExp(`id="${id}"[^>]* hidden>`), id);
});

test("the view makes contact with the hub when it opens, and can try again", async (t) => {
  const { page, isShown, fail, press } = await openView(t, { fail: { ready: "unreachable" } });
  assert.deepEqual([page("account-wait-text").textContent, isShown("account-retry"), isShown("account-out")], ["The hub cannot be reached. Check your connection and try again.", true, false]);
  delete fail.ready;
  await press("account-retry");
  assert.deepEqual([isShown("account-wait"), isShown("account-out")], [false, true]);
});

const UNREACHABLE = "The hub cannot be reached. Check your connection and try again.";
/** What the page says while it has no account to show, and which buttons it has. */
const waiting = (view) => [view.page("account-wait-text").textContent, view.isShown("account-wait"), view.isShown("account-retry"), view.isShown("account-leave"), view.isShown("account-in")];

test("a signed-up player whose account the hub does not tell: after 12 seconds the page says so, can try again and can sign out", async (t) => {
  const view = await openView(t, { how: "google", silent: true });
  await view.wait(11_999);
  assert.deepEqual(waiting(view), ["Connecting…", true, false, false, false]);
  await view.wait(1);
  assert.deepEqual(waiting(view), [UNREACHABLE, true, true, true, false]);
  await view.press("account-retry");
  assert.deepEqual(waiting(view), ["Connecting…", true, false, false, false]);
  await view.wait(12_000);
  assert.deepEqual(waiting(view), [UNREACHABLE, true, true, true, false]);
  await view.press("account-leave");
  assert.deepEqual(view.calls, [["signOut"]]);
});

test("an account that is told after the limit shows after all", async (t) => {
  const view = await openView(t, { how: "google", silent: true });
  await view.wait(12_000);
  view.state.told(account());
  assert.deepEqual([view.isShown("account-wait"), view.isShown("account-in"), view.page("account-name").value], [false, true, "Nomad"]);
  await view.wait(12_000);
  assert.ok(view.isShown("account-in"));
});

test("somebody who has just signed up is not left waiting either", async (t) => {
  const view = await openView(t, { silent: true });
  await view.press("account-google");
  await view.wait(12_000);
  assert.deepEqual(waiting(view), [UNREACHABLE, true, true, true, false]);
  view.state.told(null);
  assert.deepEqual([view.isShown("account-new"), document.activeElement === view.page("account-name")], [true, true]);
});

test("a callsign or a delete that the hub does not answer: the page says so, and its buttons work again", async (t) => {
  const view = await openView(t, { how: "google", raw: account(), fail: { saveName: "unreachable", deleteAccount: "unreachable" } });
  await view.submit("account-name-form");
  assert.equal(view.says(), UNREACHABLE);
  await view.press("account-delete");
  await view.yes();
  assert.equal(view.says(), UNREACHABLE);
  await view.press("account-sign-out");
  assert.deepEqual(view.calls.map(([name]) => name), ["saveName", "deleteAccount", "signOut"]);
});

test("the demo says that it has no accounts", async (t) => {
  const { page, isShown } = await openView(t, { store: demoStore("squad") });
  assert.equal(page("account-wait-text").textContent, "Accounts are not part of the demo.");
  assert.deepEqual(["account-wait", "account-retry", "account-out", "account-in"].map(isShown), [true, false, false, false]);
});

test("signing up asks for a callsign before anything is saved", async (t) => {
  for (const [callsign, field] of [["Nomad", "Nomad"], ["", ""]]) await t.test(callsign || "none known", async (each) => {
    const view = await openView(each, { callsign });
    await view.press("account-google");
    assert.deepEqual(view.calls, [["signUp", "google", undefined]], "nothing is saved yet");
    assert.deepEqual([view.isShown("account-in"), view.isShown("account-new"), view.isShown("account-record"), view.page("account-name").value], [true, true, false, field]);
    assert.equal(document.activeElement, view.page("account-name"));
    await view.submit("account-name-form");
    if (!callsign) {
      assert.deepEqual([view.calls.length, view.says()], [1, "A callsign has up to 40 letters, digits, spaces, - and _."]);
      view.type("account-name", " Vex ");
      await view.submit("account-name-form");
    }
    const name = callsign || "Vex";
    assert.deepEqual(view.calls.at(-1), ["saveName", name]);
    assert.deepEqual([view.isShown("account-new"), view.isShown("account-record"), view.known.at(-1)], [false, true, name]);
  });
});

test("after an email sign-up a mail is on its way, and no part of the address is offered as a callsign", async (t) => {
  const view = await openView(t);
  fill(view);
  await view.press("account-sign-up");
  assert.deepEqual(view.calls, [["signUp", "password", { email: EMAIL, password: PASSWORD }]]);
  assert.equal(view.news(), "A mail to check your address is on its way. You can use your account meanwhile.");
  assert.deepEqual(["account-name", "account-email", "account-password"].map((id) => view.page(id).value), ["", "", ""]);
});

test("a sign-in that has an account: one button signs in to it, with what was typed", async (t) => {
  const mail = await openView(t, { fail: { signUp: "in-use" } });
  fill(mail);
  await mail.press("account-sign-up");
  assert.deepEqual([mail.says(), mail.isShown("account-use"), document.activeElement === mail.page("account-use")], ["That sign-in already has an account.", true, true]);
  await mail.press("account-use");
  assert.deepEqual(mail.calls.at(-1), ["signIn", "password", { email: EMAIL, password: PASSWORD }]);
});

test("the same with Google", async (t) => {
  const view = await openView(t, { fail: { signUp: "in-use" } });
  await view.press("account-google");
  await view.press("account-use");
  assert.deepEqual(view.calls.at(-1), ["signIn", "google", undefined]);
});

test("every other failure is one plain sentence, and what was typed stays but the password", async (t) => {
  const said = {
    wrong: "That email and password do not match an account.", weak: "Use a password of at least six characters.", "bad-email": "That is not an email address.",
    popup: "The Google window was closed before it finished. Try again.", again: "Sign in once more to do this.",
    unreachable: "The hub cannot be reached. Check your connection and try again.", offline: "Accounts are not part of the demo.",
    refused: "That did not work. Try again in a moment.", constructor: "That did not work. Try again in a moment.",
  };
  const view = await openView(t);
  for (const [reason, text] of Object.entries(said)) {
    for (const [step, act] of [["signUp", () => view.press("account-sign-up")], ["signIn", () => view.submit("account-form")]]) {
      view.fail[step] = reason;
      fill(view);
      await act();
      assert.deepEqual([view.says(), view.isShown("account-use"), view.page("account-email").value, view.page("account-password").value], [text, false, EMAIL, ""], `${step}: ${reason}`);
      assert.ok(view.isShown("account-out"));
    }
  }
});

test("an empty form asks the hub nothing", async (t) => {
  const view = await openView(t);
  await view.press("account-sign-up");
  assert.equal(view.says(), "That is not an email address.");
  view.type("account-email", EMAIL);
  await view.press("account-sign-up");
  assert.equal(view.says(), "Use a password of at least six characters.");
  await view.submit("account-form");
  assert.equal(view.says(), "That email and password do not match an account.");
  assert.deepEqual(view.calls, []);
});

test("Forgot your password: a mail is on its way, whether or not the address has an account", async (t) => {
  const view = await openView(t);
  view.type("account-email", EMAIL);
  for (const reason of [undefined, "wrong"]) {
    view.fail.resetPassword = reason;
    await view.press("account-forgot");
    assert.deepEqual([view.news(), view.says()], ["A mail to choose a new password is on its way.", ""]);
  }
  view.fail.resetPassword = "unreachable";
  await view.press("account-forgot");
  assert.deepEqual([view.news(), view.says()], ["", "The hub cannot be reached. Check your connection and try again."]);
});

test("signed in: the callsign, how they are signed in, and where their ops will show", async (t) => {
  const mail = await openView(t, { how: "password", raw: account() });
  assert.deepEqual([mail.page("account-name").value, mail.page("account-how").textContent, mail.known], ["Nomad", `signed in with email, ${EMAIL}`, ["Nomad"]]);
  assert.deepEqual([mail.isShown("account-out"), mail.isShown("account-record"), mail.isShown("account-no-ops")], [false, true, true]);
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(html.includes("Ops show here when you share your status from a browser where you are signed in."));
  for (const title of ["Org affiliations", "Op history"]) assert.ok(html.includes(`>${title}</h2>`), title);
  assert.equal(mail.page("profile-callsign").textContent, "Nomad");
  assert.equal(mail.page("profile-summary").textContent, "No org yet · 0 ops");
  assert.equal(mail.page("account-settings").hidden, true);
  await mail.press("profile-edit");
  assert.equal(mail.page("account-settings").hidden, false);
  assert.equal(document.activeElement, mail.page("account-name"));
});

test("with Google the address is not shown", async (t) => {
  const { page } = await openView(t, { how: "google", raw: account() });
  assert.equal(page("account-how").textContent, "signed in with Google");
});

test("their ops: the latest first, with the unit, what they did and what they led, and for how long", async (t) => {
  const at = new Date(new Date().getFullYear(), 0, 2, 20).getTime();
  const ops = {
    [CODE]: { s: "squad", t0: at - 86_400_000 * 40, t1: at - 86_400_000 * 40 + 48 * 60_000, n: "Salvage run", l: "squad", r: "medic" },
    A7QM2XPA9RTD: { s: "company", t0: at, t1: at + 130 * 60_000, n: "Night raid", ot: "TAG", u: "ALPHA 2", r: "medic" },
    B7QM2XPA9RTD: { s: "platoon", t0: at - 1, t1: at - 1, u: "BRAVO", r: "member", l: "platoon" },
  };
  const { page, isShown } = await openView(t, { how: "google", raw: account({ ops }) });
  assert.deepEqual(page("account-ops").children.map((row) => row.children.map((cell) => cell.textContent)), [
    ["2 Jan", "Night raid", "[TAG]", "company", "ALPHA 2 · medic", "2 h 10 min"],
    ["2 Jan", "B7QM-2XPA-9RTD", "", "platoon", "BRAVO · platoon leader", "0 min"],
    [`23 Nov ${new Date().getFullYear() - 1}`, "Salvage run", "", "squad", "medic · squad leader", "48 min"],
  ]);
  assert.equal(isShown("account-no-ops"), false);
});

test("a callsign that is being typed is not replaced by news from the hub, and one that is not typed is", async (t) => {
  const view = await openView(t, { how: "google", raw: account() });
  view.state.told(account({ n: "Kestrel" }));
  assert.equal(view.page("account-name").value, "Kestrel");
  view.type("account-name", "Ve");
  view.state.told(account({ n: "Raven" }));
  assert.equal(view.page("account-name").value, "Ve");
});

test("ops that this browser made: signing in and out say once that they stay behind, and only a yes goes on", async (t) => {
  const text = (how) => `This browser made 2 ops. After this you can still open them${how}, but not end them or hand them over from here.`;
  const ways = {
    in: { open: {}, act: (view) => { fill(view); return view.submit("account-form"); }, call: ["signIn", "password", { email: EMAIL, password: PASSWORD }], says: text("") },
    out: { open: { how: "google", raw: account() }, act: (view) => view.press("account-sign-out"), call: ["signOut"], says: text(" with their links") },
  };
  for (const [name, { open, act, call, says }] of Object.entries(ways)) await t.test(name, async (each) => {
    const view = await openView(each, { ...open, made: 2 });
    await act(view);
    assert.deepEqual([view.asks(), view.calls, document.activeElement === view.page("account-no")], [says, [], true]);
    await view.submit("account-ask");
    assert.deepEqual(view.calls, [], "the rest of a double click is no yes");
    await view.press("account-no");
    assert.deepEqual([view.asks(), view.calls], [null, []]);
    await act(view);
    await view.yes();
    assert.deepEqual([view.asks(), view.calls], [null, [call]]);
  });
});

test("one op is one, and without any there is no question", async (t) => {
  const one = await openView(t, { how: "google", raw: account(), made: 1 });
  await one.press("account-sign-out");
  assert.equal(one.asks(), "This browser made 1 op. After this you can still open it with its link, but not end it or hand it over from here.");
});

test("signing out without ops is one click, and nothing more can be pressed while the page goes", async (t) => {
  const view = await openView(t, { how: "google", raw: account() });
  await view.press("account-sign-out");
  await view.press("account-sign-out");
  await view.press("account-delete");
  assert.deepEqual([view.calls, view.asks()], [[["signOut"]], null]);
});

test("deleting asks once, with the harmless button in focus, and takes no yes for half a second", async (t) => {
  const view = await openView(t, { how: "password", raw: account() });
  await view.press("account-delete");
  assert.deepEqual([view.asks(), view.isShown("account-again-box"), document.activeElement === view.page("account-no")], ["Delete your account? This cannot be undone.", false, true]);
  await view.wait(499);
  await view.submit("account-ask");
  assert.deepEqual(view.calls, []);
  await view.yes();
  assert.deepEqual(view.calls, [["deleteAccount", undefined]]);
});

test("deleting says how many ops this browser made that they can no longer end or hand over after it", async (t) => {
  const asked = "Delete your account? This cannot be undone.";
  for (const [made, text] of [[0, asked], [1, `${asked} This browser made 1 op. Once your account is gone, you can no longer end it or hand it over.`], [3, `${asked} This browser made 3 ops. Once your account is gone, you can no longer end them or hand them over.`]]) await t.test(String(made), async (each) => {
    const view = await openView(each, { how: "google", raw: account(), made });
    await view.press("account-delete");
    assert.deepEqual([view.asks(), view.calls], [text, []]);
    await view.yes();
    assert.deepEqual(view.calls.map(([name]) => name), ["deleteAccount"]);
  });
});

test("CANCEL, 30 seconds and leaving the page take the question away", async (t) => {
  const view = await openView(t, { how: "google", raw: account() });
  for (const leave of [() => view.press("account-no"), () => view.wait(30_000), () => view.view.close()]) {
    await view.press("account-delete");
    assert.ok(view.asks());
    await leave();
    assert.equal(view.asks(), null);
    await view.yes();
    assert.deepEqual(view.calls, []);
  }
});

test("whoever owns an org hands it over or deletes it first: nothing is asked and nothing removed", async (t) => {
  const view = await openView(t, { how: "google", raw: account({ in: IN }), orgs: [LISTED, { ...LISTED, org: "x", n: "Day Owls", r: "owner" }] });
  await view.press("account-delete");
  assert.deepEqual([view.says(), view.asks(), view.calls], ["Hand over or delete Day Owls first.", null, []]);
});

test("somebody who is only in an org can delete their account, and one that the store finds to be theirs is named", async (t) => {
  const view = await openView(t, { how: "google", raw: account({ in: IN }), orgs: [LISTED] });
  view.store.deleteAccount = async () => { throw Object.assign(failure("owner"), { org: "Night Owls" }); };
  await view.press("account-delete");
  assert.ok(view.asks());
  await view.yes();
  assert.equal(view.says(), "Hand over or delete Night Owls first.");
});

// ---- orgs ----

const IN = [ORG, ...Array(9).fill(null)];
const LISTED = { org: ORG, n: "Night Owls", tag: "NX7", r: "officer" };
const orgRows = (view) => view.page("account-orgs").children.map((row) => row.children.map((cell) => cell.textContent));

test("their orgs: tag, name, role and the way in, and the line about invite links below", async (t) => {
  const view = await openView(t, { how: "google", raw: account({ in: IN }), orgs: [LISTED] });
  assert.deepEqual(orgRows(view), [["[NX7]", "Night Owls", "officer", "Open"]]);
  const open = view.page("account-orgs").children[0].children[3];
  assert.deepEqual([open.getAttribute("href"), open.getAttribute("aria-label")], [`#org=${ORG}`, "Open Night Owls"]);
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8").replace(/\r/g, "");
  assert.match(html, /<ul id="account-orgs"[^>]*><\/ul>[\s\S]*<p class="help">Have an invite link\? Open it and press JOIN\.<\/p>\s*<\/section>/);
  assert.match(html, /<button id="account-orgs-retry"[^>]* hidden>Try again<\/button>/);
  assert.match(html, /id="account-org-form"[^>]* hidden>/);
});

test("the list is asked for again when the account's places change, and an org that is gone drops out", async (t) => {
  const view = await openView(t, { how: "google", raw: account({ in: IN }), orgs: [LISTED] });
  view.state.orgs = [];
  view.state.told(account({ in: IN, n: "Vex" }));
  await settle();
  assert.equal(orgRows(view).length, 1, "a new callsign is no reason to ask");
  view.state.told(account());
  await settle();
  assert.deepEqual(orgRows(view), []);
});

test("a page that is opened again asks anew, and holds no org from before", async (t) => {
  const view = await openView(t, { how: "google", raw: account({ in: IN }), orgs: [{ ...LISTED, r: "owner" }] });
  view.view.close();
  view.state.orgs = [LISTED];
  view.view.show(view.store);
  await settle();
  assert.deepEqual(orgRows(view), [["[NX7]", "Night Owls", "officer", "Open"]]);
});

test("a list that does not come is told in a sentence, and can be asked for again", async (t) => {
  const view = await openView(t, { how: "google", raw: account({ in: IN }), fail: { orgsIn: "unreachable" } });
  assert.deepEqual([view.page("account-orgs-note").textContent, orgRows(view), view.isShown("account-orgs-retry")], [UNREACHABLE, [], true]);
  await view.press("account-orgs-retry");
  assert.deepEqual([view.page("account-orgs-note").textContent, view.isShown("account-orgs-retry")], [UNREACHABLE, true]);
  delete view.fail.orgsIn;
  view.state.orgs = [LISTED];
  await view.press("account-orgs-retry");
  assert.deepEqual([view.page("account-orgs-note").textContent, orgRows(view).length, view.isShown("account-orgs-retry")], ["", 1, false]);
});

const orgsTold = (view) => [view.isShown("account-orgs-retry"), view.page("account-orgs-note").textContent];

test("TRY AGAIN under the orgs goes when they sign out", async (t) => {
  const view = await openView(t, { how: "google", raw: account({ in: IN }), fail: { orgsIn: "unreachable" } });
  assert.deepEqual(orgsTold(view), [true, UNREACHABLE]);
  await view.press("account-sign-out");
  assert.deepEqual(orgsTold(view), [false, ""], "while the page is on its way to load anew");
});

test("a page that opens signed out has nothing left of a list that did not come before", async (t) => {
  const view = await openView(t, { how: "google", raw: account({ in: IN }), fail: { orgsIn: "unreachable" } });
  view.view.close();
  view.state.how = "anonymous";
  view.view.show(view.store);
  await settle();
  assert.deepEqual([view.isShown("account-out"), ...orgsTold(view)], [true, false, ""]);
  view.state.how = "google";
  view.view.show(view.store);
  await settle();
  assert.deepEqual(orgsTold(view), [true, UNREACHABLE], "signed in again, and it does not come again");
});

test("a list that fails only once they have signed out shows no TRY AGAIN", async (t) => {
  const view = await openView(t, { how: "google", raw: account({ in: IN }), orgs: [LISTED] });
  let fail;
  view.store.orgsIn = () => new Promise((_, reject) => { fail = () => reject(failure("unreachable")); });
  view.state.told(account());
  await settle();
  await view.press("account-sign-out");
  fail();
  await settle();
  assert.deepEqual(orgsTold(view), [false, ""]);
});

test("a sign-out that fails leaves TRY AGAIN where it was", async (t) => {
  const view = await openView(t, { how: "google", raw: account({ in: IN }), fail: { orgsIn: "unreachable", signOut: "unreachable" } });
  await view.press("account-sign-out");
  assert.deepEqual(orgsTold(view), [true, UNREACHABLE]);
});

test("MAKE AN ORG: a name and a tag, and then the new org opens", async (t) => {
  const view = await openView(t, { how: "google", raw: account() });
  await view.press("account-make");
  assert.deepEqual([view.isShown("account-org-form"), document.activeElement === view.page("account-org-name")], [true, true]);
  view.type("account-org-name", " Night Owls ");
  view.type("account-org-tag", "nx7");
  await view.submit("account-org-form");
  assert.deepEqual([view.calls, view.went, view.isShown("account-org-form"), view.page("account-org-name").value], [[["createOrg", { name: " Night Owls ", tag: "nx7" }]], [ORG], false, ""]);
});

test("an org that is not made: why, and what was typed stays", async (t) => {
  const said = {
    taken: "That name is taken.", "org-name": "A name is 2 to 40 letters, digits, spaces, _ or -. A tag is 2 to 6 letters or digits.",
    three: "You have made three orgs. Delete or hand over one first.", ten: "You are in ten orgs. Leave one first.", unreachable: UNREACHABLE,
  };
  const view = await openView(t, { how: "google", raw: account() });
  await view.press("account-make");
  view.type("account-org-name", "Night Owls");
  for (const [reason, text] of Object.entries(said)) {
    view.fail.createOrg = reason;
    await view.submit("account-org-form");
    assert.deepEqual([view.says(), view.went, view.isShown("account-org-form"), view.page("account-org-name").value], [text, [], true, "Night Owls"], reason);
  }
  await view.press("account-org-cancel");
  assert.deepEqual([view.isShown("account-org-form"), view.says(), document.activeElement === view.page("account-make")], [false, "", true]);
});

test("whoever came from an invite goes back to it once they have a callsign, and only once", async (t) => {
  for (const [name, open] of Object.entries({ "just signed up": {}, "signed in to an account": { how: "google", raw: account() } })) await t.test(name, async (each) => {
    let back = 0;
    const view = await openView(each, { ...open, then: () => { back += 1; } });
    if (!open.how) {
      await view.press("account-google");
      view.type("account-name", "Vex");
      assert.equal(back, 0);
      await view.submit("account-name-form");
    }
    view.state.told(account({ n: "Raven" }));
    assert.equal(back, 1);
  });
});

test("a callsign that was not saved leads nowhere", async (t) => {
  let back = 0;
  const view = await openView(t, { how: "google", raw: null, then: () => { back += 1; } });
  // The library shows a write before the hub has answered, and takes it back when the hub says no.
  view.store.saveName = async (n) => {
    view.state.told(account({ n }));
    await settle();
    view.state.told(null);
    throw failure("refused");
  };
  view.type("account-name", "Vex");
  await view.submit("account-name-form");
  assert.equal(back, 0);
});

test("after a no to the question behind SIGN IN TO IT, the sentence and its button are still there, with the focus", async (t) => {
  for (const no of [(view) => view.press("account-no"), (view) => view.wait(30_000)]) await t.test(String(no), async (each) => {
    const view = await openView(each, { made: 1, fail: { signUp: "in-use" } });
    fill(view);
    await view.press("account-sign-up");
    await view.press("account-use");
    assert.ok(view.asks());
    await no(view);
    assert.deepEqual([view.asks(), view.says(), view.isShown("account-use"), document.activeElement === view.page("account-use"), view.calls.length], [null, "That sign-in already has an account.", true, true, 1]);
    await view.press("account-use");
    await view.yes();
    assert.deepEqual(view.calls.at(-1), ["signIn", "password", { email: EMAIL, password: PASSWORD }]);
  });
});

test("a watch that fails during a step is followed up after it", async (t) => {
  const view = await openView(t, { how: "google", raw: account(), fail: { signOut: "refused" } });
  const { signOut } = view.store;
  view.store.signOut = () => { view.state.lost(); return signOut(); };
  await view.press("account-sign-out");
  assert.deepEqual([view.isShown("account-in"), view.page("account-wait-text").textContent, view.isShown("account-retry")], [false, UNREACHABLE, true]);
  await view.press("account-retry");
  assert.deepEqual([view.isShown("account-in"), view.isShown("account-wait")], [true, false]);
});

test("a watch that fails while the page is on its way to somebody else is not told", async (t) => {
  const view = await openView(t, { how: "google", raw: account() });
  view.store.signOut = async () => view.state.lost();
  await view.press("account-sign-out");
  assert.ok(view.isShown("account-in"));
});

test("after an older sign-in the password is asked for with the question, and nothing goes on without it", async (t) => {
  const view = await openView(t, { how: "password", raw: account(), recent: false });
  await view.press("account-delete");
  assert.deepEqual([view.page("account-more").textContent, view.isShown("account-again-box"), document.activeElement === view.page("account-no")], ["Sign in once more to do this.", true, true]);
  await view.yes();
  assert.deepEqual([view.calls, document.activeElement === view.page("account-again")], [[], true]);
  await view.wait(29_000);
  view.type("account-again", PASSWORD);
  await view.wait(29_000);
  assert.ok(view.asks(), "nobody is hurried while they type");
  view.fail.deleteAccount = "wrong";
  await view.yes();
  assert.deepEqual([view.calls, view.says(), view.page("account-again").value], [[["deleteAccount", PASSWORD]], "That email and password do not match an account.", ""]);
});

test("with Google the yes itself goes to the window, inside the click", async (t) => {
  const view = await openView(t, { how: "google", raw: account(), recent: false });
  await view.press("account-delete");
  assert.deepEqual([view.page("account-more").textContent, view.isShown("account-again-box")], ["Sign in once more to do this.", false]);
  await view.wait(500);
  view.page("account-ask").fire("submit");
  assert.deepEqual(view.calls, [["deleteAccount", undefined]], "before anything is waited for");
});

test("a sign-in that became too old while the question was there: it is asked once more, with the password", async (t) => {
  const view = await openView(t, { how: "password", raw: account(), fail: { deleteAccount: "again" } });
  await view.press("account-delete");
  view.state.recent = false;
  await view.yes();
  assert.deepEqual([view.asks(), view.page("account-more").textContent, view.isShown("account-again-box")], ["Delete your account? This cannot be undone.", "Sign in once more to do this.", true]);
});

test("the address shows in its one line only, and nothing that was typed stays when the page is left", async (t) => {
  const view = await openView(t, { how: "password", raw: account(), fail: { signOut: "refused" } });
  await view.press("account-sign-out");
  for (const id of ["account-error", "account-news", "account-question", "account-more", "account-name"]) assert.ok(!`${view.page(id).textContent}${view.page(id).value ?? ""}`.includes(EMAIL), id);
  fill(view);
  view.view.close();
  assert.deepEqual([view.page("account-email").value, view.page("account-password").value], ["", ""]);
});

test("another page of the app can learn the callsign, and an anonymous browser is not followed", async (t) => {
  const view = await openView(t);
  assert.equal(view.state.told, null);
  view.state.how = "google";
  view.view.know(view.store);
  view.state.told(account());
  view.state.told(null);
  assert.deepEqual(view.known, ["Nomad", ""]);
});

test("whoever signs out or deletes their account is no more remembered as having one, and not when that fails", async (t) => {
  for (const [name, button, step] of [["sign out", "account-sign-out", "signOut"], ["delete", "account-delete", "deleteAccount"]]) for (const fails of [false, true]) await t.test(`${name} ${fails}`, async (each) => {
    const view = await openView(each, { how: "google", raw: account(), fail: fails ? { [step]: "unreachable" } : {} });
    await view.press(button);
    if (step === "deleteAccount") await view.yes();
    assert.deepEqual([view.calls.map(([call]) => call), view.went], [[step], fails ? [] : ["left"]]);
  });
});

test("signing out and deleting wait for what the board behind the page still writes, but a Google window does not", async (t) => {
  const cases = [["account-sign-out", "signOut", true, true], ["account-delete", "deleteAccount", true, true], ["account-delete", "deleteAccount", false, false]];
  for (const [button, step, recent, waits] of cases) await t.test(`${step} ${recent}`, async (each) => {
    let done = null;
    const view = await openView(each, { how: "google", raw: account(), recent, settled: () => new Promise((resolve) => { done = resolve; }) });
    await view.press(button);
    if (step === "deleteAccount") await view.yes();
    assert.ok(done, "the board has been told");
    assert.deepEqual(view.calls.map(([name]) => name), waits ? [] : [step]);
    done();
    await settle();
    assert.deepEqual([view.calls.map(([name]) => name), view.went], [[step], ["left"]]);
  });
});
