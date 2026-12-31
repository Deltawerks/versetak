// The org view: what each member sees, and what a press does. The store is a stand-in that notes what it was asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { demoStore } from "../demo-store.js";
import { contractProgress, contractTone } from "../views/record-text.js";
import { fakePage, shown } from "./fake-dom.mjs";

const ORG = "aaaaAAAA00001111";
const KEY = "abcdefghijklABCDEFGHIJKL";
const SITE = "https://example.test/";
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8").replace(/\r/g, "");
/** Long after every op here, but for those of the tests that say so. */
const HOUR = 3_600_000;
const NOW = new Date(new Date().getFullYear(), 0, 5).getTime();
const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const failure = (reason) => Object.assign(new Error(reason), { reason });
const line = (r, n) => ({ r, n, at: 1, p: "0" });
const NOT_IN = "You are not in this org.";
const NO_LINK = "This invite link no longer works. Ask an officer for a new one.";
const UNREACHABLE = "The hub cannot be reached. Check your connection and try again.";

const PROFILE = { n: "Night Owls", tag: "NX7", key: "nightowls", by: "own", at: 1 };
const PEOPLE = { own: line("owner", "Yak"), off: line("officer", "Kestrel"), off2: line("officer", "Raven"), mem: line("member", "Vex"), mem2: line("member", "Wren") };
/** The org as somebody in it is told it; whoever may not have its key or is not in it gets less, as from the store. */
const orgFor = (uid, more = {}) => ({ profile: PROFILE, members: PEOPLE, out: {}, ops: {}, turnout: {}, key: ["owner", "officer"].includes(PEOPLE[uid]?.r) ? KEY : null, ...more });
const OUTSIDE = { profile: PROFILE, members: {}, out: {}, ops: {}, turnout: {}, key: null };

/** The view, open at an address of the org. `uid`: who the browser is; `news`: what it is told of the org; `silent`: not by itself; `fail`: by step, its reason; `wait`: by step, what it waits for; `settled`: what the board behind the page still has to write. */
async function openView(t, { uid = "mem", signedUp = true, news = orgFor(uid), key = null, org = ORG, fail = {}, silent = false, store = null, wait = {}, people = {}, tasks = [], settled = () => Promise.resolve() } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.tick(60_000));
  const page = fakePage(t);
  const calls = [];
  const went = [];
  const state = { told: null, lost: null, watches: 0, stopped: 0 };
  const step = (name) => async (...rest) => {
    calls.push([name, ...rest]);
    await wait[name];
    if (fail[name]) throw failure(fail[name]);
  };
  const me = () => ({ uid, signedUp });
  store ??= {
    me, ready: async () => { if (fail.ready) throw failure(fail.ready); return me(); },
    watchOrg(id, told, lost) { Object.assign(state, { told, lost }); state.watches += 1; if (!silent) queueMicrotask(() => told(news)); return () => { state.stopped += 1; }; },
    ...Object.fromEntries(["joinOrg", "leaveOrg", "removeMember", "setRole", "handOrg", "newInvite", "allowBack", "deleteOrg", "dropOrgOps"].map((name) => [name, step(name)])),
  };
  store.now ??= () => NOW;
  store.orgPeople ??= async (...rest) => {
    await step("orgPeople")(...rest);
    return people;
  };
  store.orgTasks ??= async (...rest) => {
    await step("orgTasks")(...rest);
    return tasks;
  };
  page("org-page-ask").append(page("org-page-no"), page("org-page-yes"));
  page("org-page-ask").hidden = true;
  const { createOrgPage } = await import("../views/org-page.js");
  const view = createOrgPage({
    site: SITE, met: () => went.push("met"), toAccount: (...where) => went.push(["account", ...where]), toOrg: (id) => went.push(["org", id]), leave: () => went.push("left"), startOp: (id) => went.push(["start", id]),
    settle: () => settled(),
  });
  view.show(store, { org, key });
  await settle();
  const isShown = (id) => !page(id).hidden;
  const row = (name, list = "org-page-roster") => page(list).children.find((each) => each.children[0].textContent === name);
  const button = (name, label, list) => row(name, list)?.children.flatMap((each) => [each, ...each.children]).find((each) => each.listeners.click && each.textContent === label && !each.hidden) ?? null;
  return {
    page, view, store, calls, went, fail, state, isShown, row, button,
    tell: async (next) => { state.told(next); await settle(); },
    says: () => page("org-page-error").textContent,
    waits: () => (isShown("org-page-out") ? NOT_IN : isShown("org-page-wait") ? page("org-page-wait-text").textContent : null),
    asks: () => (isShown("org-page-ask") ? page("org-page-question").textContent : null),
    async press(what) { (typeof what === "string" ? page(what) : what).click(); await settle(); },
    async submit() { page("org-page-ask").fire("submit"); await settle(); },
    async yes() { t.mock.timers.tick(500); page("org-page-ask").fire("submit"); await settle(); },
    wait: async (ms) => { t.mock.timers.tick(ms); await settle(); },
    /** Every button of the roster that can be pressed: "Vex: Remove". */
    buttons: () => page("org-page-roster").children.flatMap((each) => [...each.all("btn"), ...each.all("quiet")].filter(({ hidden }) => !hidden).map((every) => `${each.children[0].textContent}: ${every.textContent}`)),
  };
}
const PARTS = ["org-page-invite", "org-page-removed", "org-page-leave", "org-page-delete"];

test("a member sees the org, its roster and its ops, and no button that is not theirs", async (t) => {
  const { page, isShown, buttons, row } = await openView(t);
  assert.deepEqual(["org-page-wait", "org-page-head", "org-page-join", "org-page-in"].map(isShown), [false, true, false, true]);
  assert.deepEqual([page("org-page-tag").textContent, page("org-page-name").textContent, page("org-page-count").textContent], ["[NX7]", "Night Owls", "5 members"]);
  assert.deepEqual(page("org-page-roster").children.map((each) => [each.children[0].textContent, each.children[1].textContent]), [["Yak", "owner"], ["Kestrel", "officer"], ["Raven", "officer"], ["Vex", "member"], ["Wren", "member"]]);
  assert.deepEqual(buttons(), []);
  assert.deepEqual(PARTS.map(isShown), [false, false, true, false]);
  assert.ok(row("Vex"));
});

test("an officer sees the invite link, and REMOVE on members only", async (t) => {
  const { page, isShown, buttons } = await openView(t, { uid: "off" });
  assert.deepEqual(PARTS.map(isShown), [true, false, true, false]);
  assert.equal(page("org-page-link").textContent, `${SITE}#org=${ORG}&k=${KEY}`);
  assert.deepEqual(buttons(), ["Vex: Remove", "Wren: Remove"]);
});

test("the owner sees the roles, HAND OVER for an officer only and Delete this org, and cannot leave", async (t) => {
  const { isShown, buttons } = await openView(t, { uid: "own" });
  assert.deepEqual(PARTS.map(isShown), [true, false, false, true]);
  assert.deepEqual(buttons(), ["Kestrel: Make member", "Kestrel: Hand over", "Kestrel: Remove", "Raven: Make member", "Raven: Hand over", "Raven: Remove",
    "Vex: Make officer", "Vex: Remove", "Wren: Make officer", "Wren: Remove"]);
});

test("the owner and officers can start an op for the org, a plain member cannot", async (t) => {
  for (const [uid, isThere] of [["own", true], ["off", true], ["mem", false]]) await t.test(uid, async (each) => {
    const view = await openView(each, { uid });
    assert.equal(view.isShown("org-page-start"), isThere);
    if (!isThere) return;
    await view.press("org-page-start");
    assert.deepEqual([view.went, view.calls, view.asks()], [["met", ["start", ORG]], [], null]);
    // The button goes with the role.
    await view.tell(orgFor(uid, { members: { ...PEOPLE, [uid]: line("member", "Yak") }, key: null }));
    assert.equal(view.isShown("org-page-start"), false);
  });
  assert.match(html, /<div id="org-page-summary" hidden>[\s\S]*?<button id="org-page-start" class="btn primary" type="button" hidden>Start an op for this org<\/button>/);
  assert.match(html, /<div class="account-line">\s*<button id="org-page-leave"/);
});

test("the page says what it says word for word, and what depends on the hub starts hidden", () => {
  const page = html.match(/<div id="org-page"[\s\S]*?<\/main>\s*<\/div>/)[0];
  const head = page.match(/<div id="org-page-head"[\s\S]*?<\/div>/)[0];
  assert.ok(head.includes("Not verified against the game's org list"));
  for (const part of ["You need an account to join an org.", ">Join</button>", ">Copy</button>", ">New link</button>", ">Roster</h2>", ">Op history</h2>", "No ops yet.", ">Removed</h2>", ">Leave this org</button>", ">Delete this org</button>"]) assert.ok(page.includes(part), part);
  assert.ok(!page.includes("does not keep the callsign"));
  for (const id of ["org-page", "org-page-out", "org-page-wait", "org-page-retry", "org-page-head", "org-page-join", "org-page-in", "org-page-invite", "org-page-removed", "org-page-ask"]) assert.match(page, new RegExp(`id="${id}"[^>]* hidden>`), id);
});

test("that nobody has verified it is there for whoever sees the org's name", async (t) => {
  for (const open of [{}, { uid: "off" }, { uid: "own" }, { uid: "new", news: OUTSIDE, key: KEY }, { uid: "new", news: OUTSIDE, key: KEY, signedUp: false }]) await t.test(JSON.stringify(open.uid ?? "mem"), async (each) => {
    const { isShown, page } = await openView(each, open);
    assert.deepEqual([isShown("org-page-head"), page("org-page-name").textContent], [true, "Night Owls"]);
  });
});

test("every step that cannot be taken back asks once, with the harmless button in focus, and takes no yes for half a second", async (t) => {
  const steps = {
    "new link": { uid: "off", at: () => "org-page-new-link", text: "The old link stops working. Make a new one?", call: ["newInvite", ORG] },
    remove: { uid: "off", at: (view) => view.button("Vex", "Remove"), text: "Remove Vex from Night Owls? The invite link is replaced, so the old one will not bring them back.", call: ["removeMember", ORG, "mem", "Vex"] },
    hand: { uid: "own", at: (view) => view.button("Raven", "Hand over"), text: "Hand Night Owls over to Raven? You become an officer.", call: ["handOrg", ORG, "off2"] },
    delete: { uid: "own", at: () => "org-page-delete", text: "Delete Night Owls for everyone? Its roster and its op records go with it.", call: ["deleteOrg", ORG] },
    leave: { uid: "mem", at: () => "org-page-leave", text: "Leave Night Owls?", call: ["leaveOrg", ORG] },
  };
  for (const [name, { uid, at, text, call }] of Object.entries(steps)) await t.test(name, async (each) => {
    const view = await openView(each, { uid });
    await view.press(at(view));
    assert.deepEqual([view.asks(), view.calls, document.activeElement === view.page("org-page-no")], [text, [], true]);
    await view.wait(499);
    await view.submit();
    assert.deepEqual(view.calls, [], "the rest of a double click is no yes");
    await view.press("org-page-no");
    assert.equal(view.asks(), null);
    await view.press(at(view));
    await view.wait(30_000);
    assert.equal(view.asks(), null, "the question goes away by itself");
    await view.press(at(view));
    await view.yes();
    assert.deepEqual([view.asks(), view.calls], [null, [call]]);
    assert.deepEqual(view.went, ["met", ...(["delete", "leave"].includes(name) ? ["left"] : [])]);
  });
});

test("officer is one press, and back to member a press and a yes, as the invite link is replaced", async (t) => {
  const view = await openView(t, { uid: "own" });
  const button = view.button("Vex", "Make officer");
  await view.press(button);
  await view.tell(orgFor("own", { members: { ...PEOPLE, mem: line("officer", "Vex") } }));
  assert.deepEqual([view.calls, view.button("Vex", "Make member") === button], [[["setRole", ORG, "mem", "officer"]], true]);
  await view.press(button);
  assert.deepEqual([view.calls.length, view.asks()], [1, "Make Vex a member again? The invite link is replaced, so the old one stops working."]);
  await view.press("org-page-no");
  assert.deepEqual([view.calls.length, view.asks()], [1, null]);
  await view.press(button);
  await view.yes();
  assert.deepEqual(view.calls.at(-1), ["setRole", ORG, "mem", "member"]);
});

test("who was removed is listed for the owner and officers, by callsign, and can be allowed back", async (t) => {
  const { mem, ...rest } = PEOPLE;
  const view = await openView(t, { uid: "off" });
  await view.tell(orgFor("off", { members: rest, out: { mem: "Vex", zed: "Zed" } }));
  assert.deepEqual([view.isShown("org-page-removed"), view.page("org-page-removed-list").children.map((each) => each.children[0].textContent)], [true, ["Vex", "Zed"]]);
  await view.press(view.button("Vex", "Allow back", "org-page-removed-list"));
  assert.deepEqual(view.calls, [["allowBack", ORG, "mem"]]);
});

test("an officer who is made a member keeps no name of those who were removed", async (t) => {
  const view = await openView(t, { uid: "off", news: orgFor("off", { out: { zed: "Zed" } }) });
  await view.tell(orgFor("off", { members: { ...PEOPLE, off: line("member", "Kestrel") }, key: null }));
  assert.deepEqual([view.isShown("org-page-removed"), view.page("org-page-removed-list").children.length], [false, 0]);
});

test("somebody who leaves while the question about them is there is still removed, by the callsign it named", async (t) => {
  const { mem, ...rest } = PEOPLE;
  const view = await openView(t, { uid: "off" });
  await view.press(view.button("Vex", "Remove"));
  await view.tell(orgFor("off", { members: rest }));
  await view.yes();
  assert.deepEqual(view.calls, [["removeMember", ORG, "mem", "Vex"]]);
});

test("a question stands under the row it is about, or under the line of its button, and leaves when it is answered", async (t) => {
  const view = await openView(t, { uid: "own", news: orgFor("own", { ops: manyOps(203) }) });
  const form = view.page("org-page-ask");
  const home = view.page("org-page-error").parentElement;
  for (const [name, label] of [["Vex", "Remove"], ["Raven", "Hand over"], ["Wren", "Remove"]]) {
    await view.press(view.button(name, label));
    assert.equal(form.parentElement, view.row(name), `${name}: ${label}`);
    assert.equal(document.activeElement, view.page("org-page-no"));
    // News of the org leaves it where it is.
    await view.tell(orgFor("own", { ops: manyOps(203), turnout: { mem: { x: 1 } } }));
    assert.deepEqual([form.parentElement === view.row(name), form.hidden], [true, false]);
  }
  await view.press("org-page-no");
  assert.deepEqual([form.parentElement === home, form.hidden], [true, true]);
  assert.equal(document.activeElement, view.button("Wren", "Remove"));
  for (const id of ["org-page-new-link", "org-page-delete", "org-page-drop"]) {
    await view.press(id);
    assert.equal(view.page(id).nextSibling, form, id);
  }
  await view.yes();
  assert.equal(form.parentElement, home);
});

test("a question about somebody who leaves moves under the roster with its focus", async (t) => {
  const { mem, ...rest } = PEOPLE;
  const view = await openView(t, { uid: "off" });
  await view.press(view.button("Vex", "Remove"));
  await view.tell(orgFor("off", { members: rest }));
  assert.deepEqual([view.page("org-page-roster").nextSibling === view.page("org-page-ask"), view.asks()?.startsWith("Remove Vex"), document.activeElement === view.page("org-page-no")], [true, true, true]);
});

test("a question goes when its button does", async (t) => {
  const officer = await openView(t, { uid: "off" });
  await officer.press("org-page-new-link");
  await officer.tell(orgFor("off", { members: { ...PEOPLE, off: line("member", "Kestrel") }, key: null }));
  assert.equal(officer.asks(), null);
  await officer.tell(orgFor("off"));
  await officer.press(officer.button("Vex", "Remove"));
  await officer.tell(orgFor("off", { members: { ...PEOPLE, mem: line("officer", "Vex") } }));
  assert.deepEqual([officer.asks(), officer.calls], [null, []]);
});

test("the focus of a question whose button or row has gone goes on in that row, or to the roster's heading", async (t) => {
  assert.match(html, /id="org-page-roster-title" tabindex="-1"/);
  const { off2, ...without } = PEOPLE;
  const heading = (view) => document.activeElement === view.page("org-page-roster-title");
  await t.test("another button of the row", async (each) => {
    const view = await openView(each, { uid: "own" });
    await view.press(view.button("Raven", "Hand over"));
    await view.tell(orgFor("own", { members: { ...PEOPLE, off2: line("member", "Raven") } }));
    assert.deepEqual([view.asks(), document.activeElement === view.button("Raven", "Make officer")], [null, true]);
  });
  await t.test("no other button", async (each) => {
    const view = await openView(each, { uid: "off" });
    await view.press(view.button("Vex", "Remove"));
    await view.tell(orgFor("off", { members: { ...PEOPLE, mem: line("officer", "Vex") } }));
    assert.deepEqual([view.asks(), heading(view)], [null, true]);
  });
  for (const [how, go] of [["a no", (view) => view.press("org-page-no")], ["no answer", (view) => view.wait(30_000)]]) await t.test(`the row has gone, ${how}`, async (each) => {
    const view = await openView(each, { uid: "own" });
    await view.press(view.button("Raven", "Remove"));
    await view.tell(orgFor("own", { members: without }));
    await go(view);
    assert.deepEqual([view.asks(), heading(view)], [null, true]);
  });
  await t.test("somebody who is elsewhere stays there", async (each) => {
    const view = await openView(each, { uid: "off" });
    await view.press(view.button("Vex", "Remove"));
    view.page("org-page-copy").focus();
    await view.tell(orgFor("off", { members: { ...PEOPLE, mem: line("officer", "Vex") } }));
    assert.equal(document.activeElement, view.page("org-page-copy"));
  });
});

test("REMOVE is dimmed like the other buttons while a step runs", () => {
  const css = (name) => readFileSync(new URL(`../css/${name}.css`, import.meta.url), "utf8");
  const look = "{ opacity: .75; cursor: default; }";
  assert.ok(css("account").includes(`.account.busy .btn ${look}`) && css("org-page").includes(`.org-page.busy .org-page-remove ${look}`));
});

const NO_OFFICER = { own: PEOPLE.own, mem: PEOPLE.mem };

test("an owner whose org has no officer is told how to hand it over, until there is one", async (t) => {
  assert.match(html, /<ul id="org-page-roster"><\/ul>\s*<p id="org-page-no-officer" class="help" hidden>To hand the org over, make somebody an officer first\.<\/p>/);
  const view = await openView(t, { uid: "own", news: orgFor("own", { members: NO_OFFICER }) });
  assert.equal(view.isShown("org-page-no-officer"), true);
  await view.tell(orgFor("own", { members: { ...NO_OFFICER, mem: line("officer", "Vex") } }));
  assert.deepEqual([view.isShown("org-page-no-officer"), Boolean(view.button("Vex", "Hand over"))], [false, true]);
});

test("an owner whose org has an officer is not told that", async (t) => {
  const { isShown } = await openView(t, { uid: "own" });
  assert.equal(isShown("org-page-no-officer"), false);
});

test("nobody but the owner is told how to hand the org over", async (t) => {
  const { isShown } = await openView(t, { news: orgFor("mem", { members: NO_OFFICER }) });
  assert.equal(isShown("org-page-no-officer"), false);
});

test("REMOVE is not drawn as the buttons beside it", async (t) => {
  const view = await openView(t, { uid: "own" });
  assert.deepEqual([view.button("Vex", "Remove"), view.button("Vex", "Make officer")].map(({ className }) => className.split(" ")[0]), ["quiet", "btn"]);
});

test("somebody who is not in the org can go on to the account, with or without one", async (t) => {
  assert.match(html, /<div role="status"><h1>You are not in this org\.<\/h1><\/div>\s*<button id="org-page-to-account"[^>]*>My profile<\/button>/);
  for (const signedUp of [true, false]) await t.test(String(signedUp), async (each) => {
    const view = await openView(each, { uid: "new", signedUp, news: OUTSIDE });
    assert.equal(view.waits(), NOT_IN);
    await view.press("org-page-to-account");
    assert.deepEqual(view.went, ["met", "left"]);
  });
});

test("a new invite key shows as the new link", async (t) => {
  const view = await openView(t, { uid: "off" });
  await view.tell(orgFor("off", { key: KEY.toLowerCase() }));
  assert.equal(view.page("org-page-link").textContent, `${SITE}#org=${ORG}&k=${KEY.toLowerCase()}`);
});

test("a member is not told who was removed", async (t) => {
  const { isShown } = await openView(t, { news: orgFor("mem", { out: { zed: "Zed" } }) });
  assert.equal(isShown("org-page-removed"), false);
});

test("an invite: Join NAME?, one button, and then the org without the key in the address", async (t) => {
  const view = await openView(t, { uid: "new", news: OUTSIDE, key: KEY });
  assert.deepEqual([view.isShown("org-page-join"), view.page("org-page-join-text").textContent, view.isShown("org-page-join-yes"), view.isShown("org-page-need"), view.isShown("org-page-in")], [true, "Join Night Owls?", true, false, false]);
  await view.press("org-page-join-yes");
  assert.deepEqual([view.calls, view.went], [[["joinOrg", ORG, KEY]], ["met", ["org", ORG]]]);
});

test("a refused join says that the link no longer works; ten orgs and no answer say so", async (t) => {
  for (const [reason, text] of [["invite", NO_LINK], ["ten", "You are in ten orgs. Leave one first."], ["unreachable", UNREACHABLE], ["refused", "That did not work. Try again in a moment."]]) await t.test(reason, async (each) => {
    const view = await openView(each, { uid: "new", news: OUTSIDE, key: KEY, fail: { joinOrg: reason } });
    await view.press("org-page-join-yes");
    assert.deepEqual([view.says(), view.went, view.isShown("org-page-join")], [text, ["met"], true]);
  });
});

test("an invite without an account: the page says so, and the way to the account takes the invite with it", async (t) => {
  const view = await openView(t, { uid: "new", signedUp: false, news: OUTSIDE, key: KEY });
  assert.deepEqual([view.isShown("org-page-need"), view.isShown("org-page-join-yes")], [true, false]);
  await view.press("org-page-account");
  assert.deepEqual([view.went, view.calls], [["met", ["account", ORG, KEY]], []]);
});

test("signed up but without a callsign is without an account as well", async (t) => {
  const view = await openView(t, { uid: "new", news: OUTSIDE, key: KEY, fail: { joinOrg: "account" } });
  await view.press("org-page-join-yes");
  assert.deepEqual([view.isShown("org-page-need"), view.isShown("org-page-join-yes"), view.says()], [true, false, ""]);
});

test("whoever is in it already sees the org at an invite link", async (t) => {
  const { isShown } = await openView(t, { key: KEY });
  assert.deepEqual([isShown("org-page-join"), isShown("org-page-in")], [false, true]);
});

test("an org that is gone, one they are not in, and an address that names none", async (t) => {
  for (const open of [{ news: null }, { news: null, key: KEY }, { uid: "new", news: OUTSIDE }, { org: null }]) await t.test(JSON.stringify(Object.keys(open)), async (each) => {
    const view = await openView(each, open);
    assert.deepEqual([view.waits(), view.isShown("org-page-head"), view.isShown("org-page-join"), view.isShown("org-page-in"), view.isShown("org-page-retry")], [NOT_IN, false, false, false, false]);
  });
});

test("somebody who is removed while they look is told so, also at an invite link, and a question goes with it", async (t) => {
  const view = await openView(t, { uid: "off", key: KEY });
  await view.press("org-page-new-link");
  await view.tell(OUTSIDE);
  assert.deepEqual([view.waits(), view.isShown("org-page-in"), view.isShown("org-page-join"), view.asks()], [NOT_IN, false, false, null]);
});

test("a step that fails says so in a sentence, and the buttons work again", async (t) => {
  const view = await openView(t, { uid: "own", fail: { setRole: "unreachable" } });
  await view.press(view.button("Vex", "Make officer"));
  assert.equal(view.says(), UNREACHABLE);
  await view.press(view.button("Kestrel", "Make member"));
  await view.yes();
  assert.equal(view.calls.length, 2);
});

test("nothing is redrawn under a step, and what came meanwhile shows after it", async (t) => {
  let done;
  const view = await openView(t, { uid: "own", wait: { setRole: new Promise((resolve) => { done = resolve; }) } });
  await view.press(view.button("Vex", "Make officer"));
  await view.tell(orgFor("own", { members: { own: PEOPLE.own } }));
  assert.equal(view.page("org-page-count").textContent, "5 members");
  done();
  await settle();
  assert.equal(view.page("org-page-count").textContent, "1 member");
});

test("a press that comes during a step, about somebody or an org that is gone, does nothing", async (t) => {
  let done;
  const view = await openView(t, { uid: "own", wait: { setRole: new Promise((resolve) => { done = resolve; }) } });
  const buttons = [["Vex", "Make officer"], ["Vex", "Remove"], ["Raven", "Hand over"]].map(([name, label]) => view.button(name, label));
  await view.press(view.button("Kestrel", "Make member"));
  await view.yes();
  const { mem, off2, ...rest } = PEOPLE;
  for (const news of [orgFor("own", { members: rest }), null]) {
    await view.tell(news);
    for (const button of [...buttons, "org-page-delete", "org-page-leave", "org-page-new-link"]) await view.press(button);
  }
  assert.deepEqual([view.calls.length, view.asks()], [1, null]);
  done();
  await settle();
});

test("leaving waits for what the board behind the page still writes, and leaves that org also when another page is open by then", async (t) => {
  let done = null;
  const view = await openView(t, { settled: () => new Promise((resolve) => { done = resolve; }) });
  await view.press("org-page-leave");
  await view.yes();
  assert.deepEqual([Boolean(done), view.calls], [true, []]);
  view.view.show(view.store, { org: "bbbbBBBB00002222", key: null });
  done();
  await settle();
  assert.deepEqual(view.calls, [["leaveOrg", ORG]]);
});

test("a step that ends after the page was left does nothing there", async (t) => {
  let done;
  const view = await openView(t, { wait: { leaveOrg: new Promise((resolve) => { done = resolve; }) } });
  await view.press("org-page-leave");
  await view.yes();
  view.view.close();
  done();
  await settle();
  assert.deepEqual(view.went, ["met"]);
});

test("without contact the page says so and can try again", async (t) => {
  const view = await openView(t, { fail: { ready: "unreachable" } });
  assert.deepEqual([view.waits(), view.isShown("org-page-retry")], [UNREACHABLE, true]);
  delete view.fail.ready;
  await view.press("org-page-retry");
  assert.ok(view.isShown("org-page-in"));
});

test("an org that the hub does not tell: after 12 seconds the page says so, and it still shows the org when it comes", async (t) => {
  const view = await openView(t, { silent: true });
  await view.wait(11_999);
  assert.deepEqual([view.waits(), view.isShown("org-page-retry")], ["Connecting…", false]);
  await view.wait(1);
  assert.deepEqual([view.waits(), view.isShown("org-page-retry")], [UNREACHABLE, true]);
  await view.tell(orgFor("mem"));
  assert.deepEqual([view.waits(), view.isShown("org-page-in")], [null, true]);
});

test("a watch that fails says so and can be tried again", async (t) => {
  const view = await openView(t);
  view.state.lost();
  assert.deepEqual([view.waits(), view.isShown("org-page-retry"), view.isShown("org-page-in")], [UNREACHABLE, true, false]);
  await view.press("org-page-retry");
  assert.deepEqual([view.state.watches, view.state.stopped, view.isShown("org-page-in")], [2, 1, true]);
});

test("leaving the page stops listening, and news that comes after changes nothing", async (t) => {
  const view = await openView(t);
  view.view.close();
  assert.equal(view.state.stopped, 1);
  await view.tell(null);
  assert.ok(view.isShown("org-page-in"));
});

test("the demo says that it has no orgs", async (t) => {
  const view = await openView(t, { store: demoStore("squad") });
  assert.deepEqual([view.waits(), view.isShown("org-page-retry")], ["Orgs are not part of the demo.", false]);
});

test("nothing that shows or is said has an id or the key in it but the invite link", async (t) => {
  const uid = "Zz9idOfSomebody";
  const view = await openView(t, { uid: "own", news: orgFor("own", { members: { ...PEOPLE, [uid]: line("member", "Zed") }, out: { [`${uid}2`]: "Kes" } }) });
  const seen = ["org-page-head", "org-page-count", "org-page-roster", "org-page-removed-list"].flatMap((id) => shown(view.page(id))).join("\n");
  assert.ok(seen.includes("Zed") && !seen.includes(uid) && !seen.includes(KEY) && !seen.includes(ORG), seen);
});

// ---- the ops ----

const AT = new Date(new Date().getFullYear(), 0, 2, 20).getTime();
const [RAID, RUN, BARE] = ["K7QM2XPA9RTD", "A7QM2XPA9RTD", "B7QM2XPA9RTD"];
const OPS = {
  [RUN]: { s: "squad", by: "own", t0: AT - 3 * HOUR, t1: AT - 2 * HOUR, c: 1, n: "Salvage run" },
  [RAID]: { s: "company", by: "own", t0: AT, t1: AT + 160 * 60_000, c: 31, n: "Night raid" },
  [BARE]: { s: "platoon", by: "off", t0: AT - HOUR, t1: AT - HOUR + 48 * 60_000, c: 9 },
};
const opRows = (view) => view.page("org-page-ops").children;
const cells = (row) => row.children[0].children.map((cell) => cell.textContent);

test("the ops: the newest first, with the day, the name, the shape, how many were there and for how long", async (t) => {
  const view = await openView(t, { news: orgFor("mem", { ops: OPS }) });
  assert.deepEqual(opRows(view).map(cells), [
    ["2 Jan", "Night raid", "company", "31 people · 2 h 40 min"], ["2 Jan", "B7QM-2XPA-9RTD", "platoon", "9 people · 48 min"], ["2 Jan", "Salvage run", "squad", "1 person · 1 h 0 min"],
  ]);
  assert.deepEqual([view.isShown("org-page-no-ops"), view.page("org-page-count").textContent, view.calls], [false, "5 members · 3 ops", []]);
  await view.tell(orgFor("mem"));
  assert.deepEqual([view.isShown("org-page-no-ops"), opRows(view).length, view.page("org-page-count").textContent], [true, 0, "5 members"]);
});

test("the roster says in how many ops each member was, counted from the turnout", async (t) => {
  const view = await openView(t, { news: orgFor("mem", { ops: OPS, turnout: { mem: { [RAID]: 12, [RUN]: 0 }, own: { [RAID]: 90 }, left: { [RAID]: 5 } } }) });
  assert.deepEqual(view.page("org-page-roster").children.map((each) => [each.children[0].textContent, each.children[2].textContent]), [["Yak", "1 op"], ["Kestrel", ""], ["Raven", ""], ["Vex", "2 ops"], ["Wren", ""]]);
});

const CROWD = {
  r1: { n: "Vex", t: 95, u: "BRAVO", r: "medic" }, r2: { n: "Yak", t: 160, u: "BRAVO", r: "member", l: "company", a: "own" }, r3: { n: "Nomad", t: 5, u: "ALPHA", r: "pilot", l: "squad" },
  r4: { n: "Wren", t: 0 }, r5: { n: "Abel", t: 61, u: "BRAVO" },
};

test("opening an op asks who was in it, and shows them by unit with their role, what they led and their time", async (t) => {
  const view = await openView(t, { news: orgFor("mem", { ops: OPS }), people: CROWD });
  const [row] = opRows(view);
  const [open, box] = row.children;
  assert.deepEqual([open.getAttribute("aria-expanded"), box.hidden], ["false", true]);
  await view.press(open);
  assert.deepEqual([view.calls, open.getAttribute("aria-expanded"), box.hidden], [[["orgPeople", ORG, RAID], ["orgTasks", ORG, RAID]], "true", false]);
  assert.deepEqual(partsOf(box), [
    ["ALPHA", [["Nomad", "pilot · squad leader", "5 min"]]],
    ["BRAVO", [["Yak", "commander", "2 h 40 min"], ["Abel", "", "1 h 1 min"], ["Vex", "medic", "1 h 35 min"]]],
    ["No squad", [["Wren", "", "0 min"]]],
  ]);
  // News of the org leaves it open, and a second press closes it.
  await view.tell(orgFor("mem", { ops: { ...OPS, [RAID]: { ...OPS[RAID], c: 32 } } }));
  assert.deepEqual([box.hidden, cells(opRows(view)[0])[3], box.all("org-page-unit").length], [false, "32 people · 2 h 40 min", 3]);
  await view.press(open);
  assert.deepEqual([box.hidden, open.getAttribute("aria-expanded"), view.calls.length], [true, "false", 2]);
});

const COUNTED = {
  r1: { n: "Vex", t: 95, u: "BRAVO", r: "medic", d: 2, k: 1, b: 1, s: 250 }, r2: { n: "Yak", t: 160, u: "BRAVO", l: "company" },
  r3: { n: "Nomad", t: 5, u: "ALPHA", r: "pilot", b: 3 }, r4: { n: "<b>Wren</b>", t: 60, k: 1 },
};
const CONTRACTS = [
  { u: "BRAVO", t: "Clear the <i>bunker</i>", n: 4, c: true }, { u: "ALPHA", t: "Escort", n: 1 }, { u: "BRAVO", t: "Salvage", n: 0 }, { u: "ALPHA", t: "Haul", n: 2 },
];
const texts = (element) => element.children.map((cell) => cell.textContent);
/** What an opened op shows: each part by its heading, with the cells of its lines. */
const partsOf = (box) => box.children.filter(({ tag }) => tag === "section").map((part) => {
  const [heading, list] = part.children;
  if (list.tag === "table") return [heading.textContent, part.all("org-page-person").map((row) =>
    [...texts(row.firstChild.firstChild), ...texts(row).slice(1)])];
  if (part.classList.contains("org-page-contracts")) return [heading.textContent, list.children.map((squad) =>
    [squad.firstChild.textContent, squad.all("org-page-contract").map(texts)])];
  return [heading.textContent, list.children.map(texts)];
});
test("a contract's row says how far it got and how it ended, each in its own tone", () => {
  const row = (task) => [contractProgress(task), contractTone(task)];
  assert.deepEqual([{ n: 0 }, { n: 1 }, { n: 0, e: "q" }, { n: 2, e: "q" }, { n: 0, e: "f" }, { n: 2, e: "f" }, { n: 1, e: "f" }, { n: 3, c: true }, { n: 3, c: true, e: "q" }].map(row), [
    ["Started", ""], ["1 objective in", "progress"], ["Quit", "quit"], ["Quit · 2 objectives in", "quit"], ["Failed", "failed"], ["Failed · 2 objectives in", "failed"],
    ["Failed · 1 objective in", "failed"], ["Done", "done"], ["Done", "done"],
  ]);
  const css = readFileSync(new URL("../css/org-page.css", import.meta.url), "utf8");
  for (const tone of ["done", "progress", "quit", "failed"]) assert.ok(css.includes(`.org-page-contract .${tone} {`), tone);
});

const DEBRIEF = [
  ["Awards", [["Got picked up most", "Nomad (3 times)"], ["Longest down", "Vex (4:10)"], ["Never went down", "Nomad, Yak"], ["Most objectives", "BRAVO (4)"]]],
  ["ALPHA", [["Nomad", "pilot", "0", "3", "0", "5 min"]]],
  ["BRAVO", [["Yak", "commander", "0", "0", "0", "2 h 40 min"], ["Vex", "medic", "2", "1", "1", "1 h 35 min"]]],
  ["No squad", [["<b>Wren</b>", "", "0", "0", "1", "1 h 0 min"]]],
  ["Contracts", [["BRAVO", [["Clear the <i>bunker</i>", "Done"], ["Salvage", "Started"]]], ["ALPHA", [["Escort", "1 objective in"], ["Haul", "2 objectives in"]]]]],
];

test("an op with a debrief shows its awards, then its people with their numbers, then what each squad worked", async (t) => {
  const view = await openView(t, { news: orgFor("mem", { ops: OPS }), people: COUNTED, tasks: CONTRACTS });
  const [open, box] = opRows(view)[0].children;
  await view.press(open);
  assert.deepEqual([partsOf(box), box.own], [DEBRIEF, ""], "nothing of the wait is left");
  for (const unit of box.all("org-page-unit")) {
    assert.deepEqual(texts(unit.children[1].firstChild.firstChild), ["Crew", "Down", "Back up", "Died", "Time"]);
  }
  // Closed and opened again, everything is there once.
  await view.press(open);
  await view.press(open);
  assert.deepEqual([box.hidden, partsOf(box), box.own], [false, DEBRIEF, ""]);
});

test("an op without a debrief shows as before: its people, and no empty heading", async (t) => {
  const view = await openView(t, { news: orgFor("mem", { ops: OPS }), people: CROWD });
  const [open, box] = opRows(view)[0].children;
  await view.press(open);
  assert.deepEqual(partsOf(box).map(([title]) => title), ["ALPHA", "BRAVO", "No squad"]);
  assert.ok(box.all("org-page-person").every(({ children }) => children.length === 2));
});

test("contracts that nobody got anywhere with are listed without an award", async (t) => {
  const view = await openView(t, { news: orgFor("mem", { ops: OPS }), people: { r4: CROWD.r4 }, tasks: [{ u: "ALPHA", t: "Escort", n: 0 }] });
  const [open, box] = opRows(view)[0].children;
  await view.press(open);
  assert.deepEqual(partsOf(box), [["No squad", [["Wren", "", "0 min"]]], ["Contracts", [["ALPHA", [["Escort", "Started"]]]]]]);
});

const NO_CONTRACTS = "The squads' contracts could not be loaded.";
const WITHOUT_CONTRACTS = [["Awards", DEBRIEF[0][1].slice(0, 3)], ...DEBRIEF.slice(1, 4)];

test("contracts that cannot be read leave the people there to see, and the page says so under them", async (t) => {
  const view = await openView(t, { news: orgFor("mem", { ops: OPS }), fail: { orgTasks: "refused" }, people: COUNTED, tasks: CONTRACTS });
  const [open, box] = opRows(view)[0].children;
  await view.press(open);
  assert.deepEqual([partsOf(box), box.children[4].textContent], [WITHOUT_CONTRACTS, NO_CONTRACTS]);
  delete view.fail.orgTasks;
  await view.press(open);
  await view.press(open);
  assert.deepEqual([partsOf(box), box.textContent.includes(NO_CONTRACTS)], [DEBRIEF, false]);
});

test("contracts that never come hold the people back for three seconds at most", async (t) => {
  const view = await openView(t, { news: orgFor("mem", { ops: OPS }), wait: { orgTasks: new Promise(() => {}) }, people: COUNTED, tasks: CONTRACTS });
  const [open, box] = opRows(view)[0].children;
  await view.press(open);
  await view.wait(2999);
  assert.equal(box.textContent, "Loading…");
  await view.wait(1);
  assert.deepEqual([partsOf(box), box.children[4].textContent, box.own], [WITHOUT_CONTRACTS, NO_CONTRACTS, ""]);
});

test("of an op that was closed and opened again only the latest answer is drawn, also when the first one comes last", async (t) => {
  const view = await openView(t, { news: orgFor("mem", { ops: OPS }) });
  const answers = [];
  view.store.orgPeople = () => new Promise((resolve) => { answers.push(resolve); });
  const [open, box] = opRows(view)[0].children;
  for (let i = 0; i < 3; i += 1) await view.press(open);
  answers[1](COUNTED);
  await settle();
  const drawn = partsOf(box);
  assert.deepEqual(drawn.map(([title]) => title), ["Awards", "ALPHA", "BRAVO", "No squad"]);
  answers[0](CROWD);
  await settle();
  assert.deepEqual([answers.length, partsOf(box), box.own], [2, drawn, ""]);
});

test("an op whose people do not come says so, and opening it again asks again", async (t) => {
  const view = await openView(t, { news: orgFor("mem", { ops: OPS }), fail: { orgPeople: "unreachable" }, people: CROWD });
  const [open, box] = opRows(view)[0].children;
  await view.press(open);
  assert.equal(box.textContent, UNREACHABLE);
  delete view.fail.orgPeople;
  await view.press(open);
  await view.press(open);
  assert.equal(box.all("org-page-unit").length, 3);
});

test("an answer that comes after an op was closed, or after the page was left, shows nothing", async (t) => {
  let done;
  const view = await openView(t, { news: orgFor("mem", { ops: OPS }), wait: { orgPeople: new Promise((resolve) => { done = resolve; }) }, people: CROWD });
  const [open, box] = opRows(view)[0].children;
  await view.press(open);
  assert.equal(box.textContent, "Loading…");
  await view.press(open);
  done();
  await settle();
  assert.deepEqual([box.hidden, box.all("org-page-unit").length], [true, 0]);
});

test("nothing of an org stays in the page for somebody who is not in it any more, or for the next org", async (t) => {
  const listed = (view) => [opRows(view).length, view.page("org-page-roster").children.length];
  for (const [how, go] of [["out", (view) => view.tell(OUTSIDE)], ["another org", async (view) => {
    view.view.close();
    view.view.show({ ...view.store, watchOrg: () => () => {} }, { org: "bbbbBBBB00001111", key: null });
    await settle();
  }]]) await t.test(how, async (each) => {
    const view = await openView(each, { news: orgFor("mem", { ops: OPS }), people: CROWD });
    await view.press(opRows(view)[0].children[0]);
    assert.deepEqual(listed(view), [3, 5]);
    await go(view);
    assert.deepEqual([listed(view), view.isShown("org-page-in")], [[0, 0], false]);
  });
});

/** That many ops, the first one the oldest. */
const manyOps = (count) => Object.fromEntries(Array.from({ length: count }, (_, i) => [String(i).padStart(12, "0"), { s: "squad", by: "own", t0: AT + i, t1: AT + i, c: 1 }]));

test("past 200 records the owner, and nobody else, is offered to drop the oldest", async (t) => {
  for (const [uid, count, offered] of [["own", 200, false], ["own", 201, true], ["off", 201, false], ["mem", 201, false]]) await t.test(`${uid} ${count}`, async (each) => {
    const view = await openView(each, { uid, news: orgFor(uid, { ops: manyOps(count) }) });
    assert.equal(view.isShown("org-page-drop"), offered);
  });
});

test("dropping the oldest asks once, takes no yes for half a second, and drops as many as it said", async (t) => {
  const view = await openView(t, { uid: "own", news: orgFor("own", { ops: manyOps(203) }) });
  await view.press("org-page-drop");
  assert.deepEqual([view.asks(), document.activeElement === view.page("org-page-no")], ["Drop the 3 oldest op records? This cannot be undone.", true]);
  await view.submit();
  assert.deepEqual(view.calls, []);
  await view.tell(orgFor("own", { ops: manyOps(204) }));
  await view.yes();
  assert.deepEqual(view.calls, [["dropOrgOps", ORG, ["000000000000", "000000000001", "000000000002"]]]);
  await view.tell(orgFor("own", { ops: manyOps(201) }));
  await view.press("org-page-drop");
  assert.equal(view.asks(), "Drop the oldest op record? This cannot be undone.");
});

test("a record that was written to in the last fifteen minutes is never dropped, also when that was after the question", async (t) => {
  const ops = manyOps(203);
  const [first, second, third] = Object.keys(ops).sort();
  ops[first] = { ...ops[first], t1: NOW - 15 * 60_000 + 1 };
  const view = await openView(t, { uid: "own", news: orgFor("own", { ops }) });
  await view.press("org-page-drop");
  assert.equal(view.asks(), "Drop the 2 oldest op records? This cannot be undone.");
  await view.tell(orgFor("own", { ops: { ...ops, [second]: { ...ops[second], t1: NOW } } }));
  await view.yes();
  assert.deepEqual(view.calls, [["dropOrgOps", ORG, [third]]]);
  await view.tell(orgFor("own", { ops: { ...Object.fromEntries(Object.entries(ops).slice(-200)), [first]: ops[first] } }));
  assert.equal(view.isShown("org-page-drop"), false, "nothing is left to drop");
});

// ---- one record ----

const DELETE = "Delete this record";
/** The button in an opened op, null when it is not there to press. */
const deleteOf = (row) => row.children[1].children.find((each) => each.textContent === DELETE && !each.hidden) ?? null;
const opened = async (t, uid, ops = OPS, more = {}) => {
  const view = await openView(t, { uid, news: orgFor(uid, { ops }), people: COUNTED, tasks: CONTRACTS, ...more });
  await view.press(opRows(view)[0].children[0]);
  return view;
};

test("the owner, and nobody else, can delete the record of an op that nobody wrote to for fifteen minutes", async (t) => {
  const endedAt = (t1) => ({ [RAID]: { ...OPS[RAID], t0: NOW - HOUR, t1 } });
  const [old, fresh] = [endedAt(NOW - 15 * 60_000), endedAt(NOW - 15 * 60_000 + 1)];
  for (const [uid, ops, isThere] of [["own", old, true], ["own", fresh, false], ["off", old, false], ["mem", old, false]]) await t.test(`${uid} ${ops === old}`, async (each) => {
    const view = await opened(each, uid, ops);
    const [row] = opRows(view);
    assert.equal(Boolean(deleteOf(row)), isThere);
    if (isThere) assert.equal(row.children[1].children.at(-1), deleteOf(row), "after everything else");
  });
});

test("the button to delete a record goes and comes with the news of the op and of the role", async (t) => {
  const view = await opened(t, "own");
  const there = () => Boolean(deleteOf(opRows(view)[0]));
  assert.equal(there(), true);
  await view.tell(orgFor("own", { ops: { ...OPS, [RAID]: { ...OPS[RAID], t1: NOW } } }));
  assert.equal(there(), false);
  await view.tell(orgFor("own", { ops: OPS }));
  assert.equal(there(), true);
  await view.tell(orgFor("own", { ops: OPS, members: { ...PEOPLE, own: line("officer", "Yak") } }));
  assert.equal(there(), false);
});

test("deleting a record asks once, and yes drops that one op", async (t) => {
  const view = await opened(t, "own");
  const button = deleteOf(opRows(view)[0]);
  await view.press(button);
  assert.deepEqual([view.asks(), view.page("org-page-yes").textContent, view.page("org-page-yes").classList.contains("danger"), document.activeElement === view.page("org-page-no")],
    ["Delete this op's record? This cannot be undone.", "Yes, delete it", true, true]);
  await view.press("org-page-no");
  assert.deepEqual([view.asks(), document.activeElement === button], [null, true]);
  view.calls.length = 0;
  await view.press(button);
  await view.yes();
  assert.deepEqual(view.calls, [["dropOrgOps", ORG, [RAID]]]);
  const { [RAID]: gone, ...left } = OPS;
  await view.tell(orgFor("own", { ops: left }));
  assert.equal(opRows(view).length, 2);
});

test("the question about a record goes with it, and never leaves the page with the op it stood in", async (t) => {
  const { [RAID]: gone, ...left } = OPS;
  for (const [how, go] of [
    ["the op is closed", (view) => view.press(opRows(view)[0].children[0])],
    ["the op is dropped elsewhere", (view) => view.tell(orgFor("own", { ops: left }))],
    ["somebody writes to it again", (view) => view.tell(orgFor("own", { ops: { ...OPS, [RAID]: { ...OPS[RAID], t1: NOW } } }))],
  ]) await t.test(how, async (each) => {
    const view = await opened(each, "own");
    const [row] = opRows(view);
    await view.press(deleteOf(row));
    assert.ok(row.contains(view.page("org-page-ask")));
    await go(view);
    assert.deepEqual([view.asks(), row.contains(view.page("org-page-ask")), row.contains(view.page("org-page-no"))], [null, false, false]);
    await view.yes();
    assert.ok(view.calls.every(([step]) => step !== "dropOrgOps"));
  });
});

test("news that takes the question about a record away leaves the focus at that op, and at the ops when it has gone", async (t) => {
  const { [RAID]: gone, ...left } = OPS;
  const ownLine = (view, row) => row.children[0];
  const heading = (view) => view.page("org-page-ops-title");
  for (const [how, news, where] of [
    ["written to again", orgFor("own", { ops: { ...OPS, [RAID]: { ...OPS[RAID], t1: NOW } } }), ownLine],
    ["the org was handed over", orgFor("own", { ops: OPS, members: { ...PEOPLE, own: PEOPLE.off, off: PEOPLE.own } }), ownLine],
    ["dropped elsewhere", orgFor("own", { ops: left }), heading],
  ]) await t.test(how, async (each) => {
    const view = await opened(each, "own");
    const [row] = opRows(view);
    await view.press(deleteOf(row));
    await view.tell(news);
    assert.deepEqual([view.asks(), deleteOf(row), document.activeElement === where(view, row)], [null, null, true]);
  });
  await t.test("whoever is elsewhere stays there", async (each) => {
    const view = await opened(each, "own");
    await view.press(deleteOf(opRows(view)[0]));
    view.page("org-page-copy").focus();
    await view.tell(orgFor("own", { ops: left }));
    assert.deepEqual([view.asks(), document.activeElement === view.page("org-page-copy")], [null, true]);
  });
  assert.match(html, /id="org-page-ops-title" tabindex="-1"/);
});

test("a deleted record leaves the focus at the ops, and one that could not be deleted does not", async (t) => {
  for (const [how, fail, elsewhere, where] of [
    ["deleted", {}, null, "org-page-ops-title"],
    ["refused", { dropOrgOps: "unreachable" }, null, "org-page-no"],
    ["deleted, and they went elsewhere meanwhile", {}, "org-page-copy", "org-page-copy"],
  ]) await t.test(how, async (each) => {
    const view = await opened(each, "own", OPS, { fail });
    view.page("org-page-error").scrollIntoView = () => {};
    await view.press(deleteOf(opRows(view)[0]));
    if (elsewhere) view.page(elsewhere).focus();
    await view.yes();
    // Nothing moves it when the step fails: it is where the question had it.
    assert.equal(document.activeElement, view.page(where));
  });
});

test("a record that could not be deleted says so where the owner sees it", async (t) => {
  const view = await opened(t, "own", OPS, { fail: { dropOrgOps: "unreachable" } });
  const seen = [];
  view.page("org-page-error").scrollIntoView = () => seen.push(view.says());
  await view.press(deleteOf(opRows(view)[0]));
  await view.yes();
  assert.deepEqual([seen, view.says(), Boolean(deleteOf(opRows(view)[0]))], [[UNREACHABLE], UNREACHABLE, true]);
  delete view.fail.dropOrgOps;
  await view.press(deleteOf(opRows(view)[0]));
  await view.yes();
  assert.deepEqual([seen.length, view.says()], [1, ""]);
});

test("the fifteen minutes are counted when an op is opened, when its button is pressed and at the yes", async (t) => {
  const { t1 } = OPS[RAID];
  const [early, late] = [() => t1 + 15 * 60_000 - 1, () => t1 + 15 * 60_000];
  const view = await openView(t, { uid: "own", news: orgFor("own", { ops: OPS }), people: COUNTED });
  const [row] = opRows(view);
  view.store.now = early;
  await view.press(row.children[0]);
  assert.equal(deleteOf(row), null);
  await view.press(row.children[0]);
  view.store.now = late;
  await view.press(row.children[0]);
  const button = deleteOf(row);
  assert.ok(button, "they passed without any news of the org");
  // The hub's time, as this browser reckons it, can be set back.
  view.store.now = early;
  await view.press(button);
  assert.equal(view.asks(), null);
  view.store.now = late;
  await view.press(button);
  view.store.now = early;
  view.calls.length = 0;
  await view.yes();
  assert.deepEqual(view.calls, [["dropOrgOps", ORG, []]]);
});
