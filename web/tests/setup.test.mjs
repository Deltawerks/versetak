// The new-op form's "Run it for", and the org's tag on the board: what shows, and what a press makes of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanOp, newOpPlan } from "../op.js";
import { withWrites } from "../store-rules.js";
import { recall, remember } from "../memory.js";
import { ANSWER_LIMIT_MS } from "../timing.js";
import { openBoard } from "./board-page.mjs";
import { fakePage } from "./fake-dom.mjs";
import { fakeHub, fakeSignIn } from "./fake-hub.mjs";

const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const OWLS = { org: "aaaaAAAA00001111", n: "Night Owls", tag: "NX7", r: "officer" };
const DAYS = { org: "bbbbBBBB00001111", n: "<b>Day</b>", tag: "DAY", r: "owner" };

/** The form, open. `orgs`: what the store lists; `create`: what becomes of the op. */
async function openForm(t, orgs, create = async () => {}) {
  const page = fakePage(t);
  for (const name of ["platoons", "squads"]) page("setup").append(page(`setup-${name}`));
  const plans = [];
  const { createSetup } = await import("../views/setup.js");
  const reset = createSetup((plan) => { plans.push(plan); return create(plan); }, orgs);
  reset();
  await settle();
  return {
    page, plans, reset, isOffered: () => !page("setup-for").hidden, choices: () => page("setup-org").children.map((option) => [option.value, option.textContent]),
    async submit() { page("setup").fire("submit"); await settle(); },
  };
}

test("whoever leads an org can run an op for it, with nobody first and chosen", async (t) => {
  const form = await openForm(t, async () => [DAYS, OWLS]);
  assert.deepEqual([form.isOffered(), form.choices()], [true, [["", "nobody"], [DAYS.org, "[DAY] <b>Day</b>"], [OWLS.org, "[NX7] Night Owls"]]]);
  assert.equal(form.page("setup-org").value, "");
  await form.submit();
  form.page("setup-org").value = OWLS.org;
  await form.submit();
  assert.deepEqual(form.plans.map(({ meta }) => [meta.org, meta.on, meta.ot]), [[undefined, undefined, undefined], [OWLS.org, "Night Owls", "NX7"]]);
  assert.ok(!("org" in form.plans[0].meta));
});

test("whoever leads none, or of whom the hub does not say, has no such line", async (t) => {
  for (const [name, orgs] of [["none", async () => []], ["no answer", async () => { throw new Error("unreachable"); }]]) await t.test(name, async (each) => {
    const form = await openForm(each, orgs);
    assert.equal(form.isOffered(), false);
    await form.submit();
    assert.ok(!("org" in form.plans[0].meta));
  });
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /<label id="setup-for" class="setup-part" hidden><span class="legend">Run it for<\/span>/);
  assert.match(html, /<select id="setup-org" class="field select"><\/select><\/label>\s*<p id="setup-org-note" class="setup-note" role="status"><\/p>/);
});

test("the form that opens anew asks anew, and an answer for an earlier one is history", async (t) => {
  const answers = [];
  const form = await openForm(t, () => new Promise((resolve) => { answers.push(resolve); }));
  form.reset();
  answers[1]([]);
  answers[0]([OWLS]);
  await settle();
  assert.equal(form.isOffered(), false);
  form.reset();
  answers[2]([OWLS]);
  await settle();
  assert.equal(form.isOffered(), true);
  form.reset();
  assert.equal(form.isOffered(), false);
});

test("a form that opens for an org has it chosen, once; one that is not in the list leaves the usual first choice", async (t) => {
  const form = await openForm(t, async () => [DAYS, OWLS]);
  const chosen = async (org) => { form.reset(org); await settle(); return form.page("setup-org").value; };
  assert.deepEqual([await chosen(OWLS.org), await chosen("ccccCCCC00001111"), await chosen(DAYS.org), await chosen()], [OWLS.org, "", DAYS.org, ""]);
  await chosen(OWLS.org);
  await form.submit();
  assert.equal(form.plans[0].meta.org, OWLS.org);
});

const NO_ORGS = "Could not reach your orgs. This op would not be run for an org.";

test("a form that opens for an org takes no CREATE before the list is there, and then makes the op for that org", async (t) => {
  let answer;
  const form = await openForm(t, () => new Promise((resolve) => { answer = resolve; }));
  form.reset(OWLS.org);
  await settle();
  assert.deepEqual([form.page("setup-create").disabled, form.page("setup-create").textContent], [true, "Create"]);
  await form.submit();
  assert.deepEqual(form.plans, []);
  answer([DAYS, OWLS]);
  await settle();
  assert.deepEqual([form.page("setup-create").disabled, form.page("setup-org").value, form.page("setup-org-note").textContent], [false, OWLS.org, ""]);
  await form.submit();
  assert.deepEqual(form.plans.map(({ meta }) => meta.org), [OWLS.org]);
});

test("a form that opens for an org whose list fails or never comes says so, and makes the op for nobody", async (t) => {
  for (const [name, orgs] of [["fails", async () => { throw new Error("unreachable"); }], ["never comes", () => new Promise(() => {})]]) await t.test(name, async (each) => {
    each.mock.timers.enable({ apis: ["setTimeout"] });
    const form = await openForm(each, orgs);
    const said = () => [form.page("setup-create").disabled, form.page("setup-org-note").textContent];
    form.reset(OWLS.org);
    if (name === "never comes") {
      each.mock.timers.tick(ANSWER_LIMIT_MS - 1);
      await settle();
      assert.deepEqual(said(), [true, ""]);
      each.mock.timers.tick(1);
    }
    await settle();
    assert.deepEqual([said(), form.isOffered(), form.choices(), form.page("setup-org").value], [[false, NO_ORGS], true, [["", "nobody"]], ""]);
    await form.submit();
    assert.ok(form.plans.length === 1 && !("org" in form.plans[0].meta));
    form.reset();
    await settle();
    assert.deepEqual([said(), form.isOffered()], [[false, ""], false], "the plain form after it");
  });
});

const LEADS_NO_MORE = "You no longer lead that org. This op would not be run for an org.";

test("a form that opens for an org the player no longer leads says so, and leaves CREATE to them", async (t) => {
  for (const [name, orgs, choices] of [["leads another", [DAYS], [["", "nobody"], [DAYS.org, "[DAY] <b>Day</b>"]]], ["leads none", [], [["", "nobody"]]]]) await t.test(name, async (each) => {
    const form = await openForm(each, async () => orgs);
    const said = () => [form.page("setup-create").disabled, form.page("setup-org-note").textContent];
    form.reset(OWLS.org);
    assert.deepEqual(said(), [true, ""]);
    await settle();
    assert.deepEqual([said(), form.isOffered(), form.choices(), form.page("setup-org").value], [[false, LEADS_NO_MORE], true, choices, ""]);
    await form.submit();
    assert.ok(form.plans.length === 1 && !("org" in form.plans[0].meta));
    form.reset();
    await settle();
    assert.deepEqual(said(), [false, ""], "the plain form after it");
  });
});

test("the line about an org they no longer lead goes once they choose another one, and is back with nobody", async (t) => {
  const form = await openForm(t, async () => [DAYS]);
  form.reset(OWLS.org);
  await settle();
  const choose = (org) => { form.page("setup-org").value = org; form.page("setup-org").fire("change"); return form.page("setup-org-note").textContent; };
  assert.deepEqual([choose(DAYS.org), choose("")], ["", LEADS_NO_MORE]);
  form.reset();
  await settle();
  assert.deepEqual([choose(DAYS.org), choose("")], ["", ""], "the plain form never had it");
});

test("a list that comes after the form said that it could not be reached changes nothing any more", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answer;
  const form = await openForm(t, () => new Promise((resolve) => { answer = resolve; }));
  form.reset(OWLS.org);
  t.mock.timers.tick(ANSWER_LIMIT_MS);
  await settle();
  answer([OWLS]);
  await settle();
  assert.deepEqual([form.choices(), form.page("setup-org-note").textContent], [[["", "nobody"]], NO_ORGS]);
});

test("a form that was not opened for an org waits for no list", async (t) => {
  const form = await openForm(t, () => new Promise(() => {}));
  assert.deepEqual([form.page("setup-create").disabled, form.isOffered()], [false, false]);
  await form.submit();
  assert.equal(form.plans.length, 1);
});

test("an op that the hub refuses for an org says what else there is to do", async (t) => {
  const form = await openForm(t, async () => [OWLS], async () => { throw Object.assign(new Error("no"), { reason: "refused" }); });
  await form.submit();
  assert.equal(form.page("setup-error").textContent, "The hub did not accept the op. Press CREATE to try again.");
  form.page("setup-org").value = OWLS.org;
  await form.submit();
  assert.equal(form.page("setup-error").textContent, "The hub did not accept the op for that org. You may not lead it any more: choose nobody, or press CREATE to try again.");
});

/** The demo's op as one that runs for an org. */
const forOrg = (store) => {
  const { watch } = store;
  store.watch = (code, onChange, ...rest) => watch(code, (raw) => onChange(raw.meta ? withWrites(raw, { "meta/org": OWLS.org, "meta/on": OWLS.n, "meta/ot": OWLS.tag }) : raw), ...rest);
};

test("the board shows the org's tag before the op's name, also where the name stands in the trail", async (t) => {
  for (const demo of ["squad", "company"]) await t.test(demo, async (each) => {
    const { page } = await openBoard(each, `#demo=${demo}`, { prepare: forOrg });
    const name = page("op-title").title.replace("[NX7] ", "");
    const first = demo === "company" ? page("trail-list").children[0] : page("op-title");
    assert.equal(first.textContent, `[NX7] ${name}`);
    assert.ok(page("op-title").title.startsWith("[NX7] ") && document.title.startsWith("[NX7] "));
  });
});

test("an op without an org has no brackets, and a company without a name has the tag before its code", async (t) => {
  await t.test("no org", async (each) => {
    const { page } = await openBoard(each, "#demo=company");
    assert.ok(![page("op-title").title, page("trail-list").textContent, document.title].join().includes("["));
  });
  await t.test("no name", async (each) => {
    const { page } = await openBoard(each, "#demo=company", { prepare(store) {
      forOrg(store);
      const { watch } = store;
      store.watch = (code, onChange, ...rest) => watch(code, (raw) => onChange(withWrites(raw, { "meta/name": null })), ...rest);
    } });
    assert.equal(page("op-title").textContent, "[NX7] DEM0-DEM0-DEM0");
    assert.equal(page("trail-list").children[0].textContent, "COMPANY");
  });
});

test("an op's plan for an org reads back as that org's", () => {
  assert.equal(cleanOp(newOpPlan("company", { org: { id: OWLS.org, n: OWLS.n, tag: OWLS.tag } })).meta.ot, "NX7");
});

// ---- the home page itself ----

/** The site's home page as it has just been loaded, on the stand-in for the hub. */
async function openHome(t, name, held, hash = "") {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const page = fakePage(t);
  const { querySelectorAll } = document;
  document.querySelectorAll = (selector) => (selector === "[data-account]" ? [page("an-account-link")] : querySelectorAll(selector));
  const listeners = {};
  globalThis.addEventListener = (type, listener) => { listeners[type] = listener; };
  globalThis.location = { hash, href: "https://example.test/" };
  t.after(() => { delete globalThis.location; });
  const signIn = fakeSignIn(t, held);
  const line = (r, p) => ({ r, n: "Nomad", at: 1, p });
  const org = ({ n, tag }, r, p) => ({ profile: { n, tag, key: n.toLowerCase().replace(" ", ""), by: "yak", at: 1 }, members: { me: line(r, p) } });
  const hub = fakeHub(t, {
    accounts: { me: { n: "Nomad", at: 1, in: { 0: OWLS.org, 1: DAYS.org } } }, orgs: { [OWLS.org]: org(OWLS, "officer", "0"), [DAYS.org]: org({ n: "Day Owls", tag: "DAY" }, "member", "1") },
  }, { as: { uid: "me", signedUp: Boolean(held) } });
  await import(`../app.js?home-${name}`);
  await settle();
  return { page, hub, signIn, async arrive() { listeners.hashchange(); await settle(); } };
}

// First of these: the contact with the hub is kept from one of them to the next, and here it has to be the page's first.
test("the home page's band names a signed-in player who has no ops here", async (t) => {
  remember("vt.account", "yes");
  const { page } = await openHome(t, "named", { uid: "me", how: "google.com", email: "pat@example.test" });
  assert.equal(page("an-account-link").textContent, "PROFILE · Nomad");
});

test("the home page asks the hub for nothing in a browser that has no account", async (t) => {
  remember("vt.account", null);
  const { page, hub, signIn } = await openHome(t, "none", null);
  assert.deepEqual([page("setup-for").hidden, signIn.calls, [...hub.ever], hub.writes], [true, [], [], []]);
});

test("in one that has an account it offers the orgs that the player leads, and no others", async (t) => {
  remember("vt.account", "yes");
  const { page, hub } = await openHome(t, "account", { uid: "me", how: "google.com", email: "pat@example.test" });
  assert.deepEqual([page("setup-for").hidden, page("setup-org").children.map((option) => option.textContent), hub.refusals], [false, ["nobody", "[NX7] Night Owls"], []]);
  assert.equal(recall("vt.account"), "yes");
});


test("START AN OP FOR THIS ORG leads to the form with that org chosen, and only that time", async (t) => {
  remember("vt.account", "yes");
  const { page, arrive } = await openHome(t, "starting", { uid: "me", how: "google.com", email: "pat@example.test" }, `#org=${OWLS.org}`);
  assert.deepEqual([page("org-page").hidden, page("org-page-start").hidden], [false, false]);
  let seen = null;
  page("setup-title").scrollIntoView = () => { seen = page("landing").hidden ? "hidden" : "shown"; };
  page("org-page-start").click();
  assert.equal(location.hash, "#", "the address says nothing of it");
  await arrive();
  assert.deepEqual([page("landing").hidden, seen, page("setup-for").hidden, page("setup-org").value], [false, "shown", false, OWLS.org]);
  location.hash = `#org=${DAYS.org}`;
  await arrive();
  assert.equal(page("org-page-start").hidden, true, "a plain member there");
  seen = null;
  location.hash = "#";
  await arrive();
  assert.deepEqual([page("setup-org").value, seen], ["", null]);
});

test("signing out takes away what the home page goes by", async (t) => {
  remember("vt.account", "yes");
  const { page } = await openHome(t, "leaving", { uid: "me", how: "google.com", email: "pat@example.test" });
  location.reload = () => {};
  location.hash = "#account";
  t.after(() => remember("vt.account", null));
  await import("../app.js?home-leaving-account");
  await settle();
  page("account-sign-out").click();
  await settle();
  assert.equal(recall("vt.account"), null);
});
