import test from "node:test";
import assert from "node:assert/strict";
import { claimKey, parseOpHash } from "../op.js";
import { orgStore } from "../org-store.js";
import { endWrites } from "../store-rules.js";
import { pairedPage } from "../views/party-orgs.js";
import { afterWrites, mayRead } from "./hub-rules.mjs";
import { openBoard, settle } from "./board-page.mjs";

const code = "ABCDEF123456";
const org = "nightOwls0000001";
const key = "X".repeat(24);
const profile = { n: "Night Owls", tag: "OWLS" };
const payload = { ...profile, key, player: "bob" };
const owner = { uid: "chief", signedUp: true };
const officer = { uid: "pilot", signedUp: true };
const invited = { uid: "guest", signedUp: false };
const path = `partyInvites/${code}/guest/${org}`;
const a = "a".repeat(32), b = "b".repeat(32);
function hub() {
  return {
    ops: { [code]: {
      meta: { by: "chief" }, pages: { pilot: "alice", guest: "bob" },
      roster: { alice: { jk: a }, bob: { jk: b } }, claims: { [a]: { by: "pilot" }, [b]: { by: "guest" } },
    } },
    orgkeys: { [org]: key },
    orgs: { [org]: { profile, members: { chief: { r: "owner" }, pilot: { r: "officer" }, stranger: { r: "officer" } } } },
  };
}

test("an org lead can privately invite a paired player. Only the recipient can read or dismiss it", () => {
  const before = hub();
  for (const author of [owner, officer]) {
    const { tree } = afterWrites(before, { [path]: payload }, author);
    assert.ok(tree);
    assert.deepEqual(tree.ops, before.ops);
    assert.deepEqual(tree.orgs, before.orgs);
    assert.ok(mayRead(tree, path, invited));
    assert.ok(!mayRead(tree, `partyInvites/${code}`, invited));
    for (const other of [owner, officer, null]) {
      assert.ok(!mayRead(tree, path, other));
      assert.ok(afterWrites(tree, { [path]: null }, other).refused);
    }
    assert.ok(afterWrites(tree, { [path]: null }, invited).tree);
    const ended = afterWrites(tree, endWrites(code), owner).tree;
    assert.ok(ended.ended[code]);
    assert.ok(!ended.partyInvites?.[code]);
    assert.ok(afterWrites(ended, { [path]: payload }, owner).refused);
  }
});

test("invite authority, membership, paired identities and org details are enforced at the hub", () => {
  const before = hub();
  const denied = (tree, who, data = payload) => assert.ok(afterWrites(tree, { [path]: data }, who).refused);
  denied(before, { uid: "stranger", signedUp: true });
  denied(before, { ...owner, signedUp: false });
  denied(before, invited);
  for (const extra of [{ tag: "LIE" }, { n: "Other" }, { key: "Y".repeat(24) }, { player: "alice" }, { text: "bad" }]) {
    denied(before, owner, { ...payload, ...extra });
  }
  for (const change of [
    (op, group) => { group.members.pilot.r = "member"; },
    (op, group) => { group.members.guest = { r: "member" }; },
    (op, group) => { group.out = { guest: "Guest" }; },
    (op) => { op.pages.guest = "alice"; },
    (op) => { op.claims[b].by = "pilot"; },
    (op) => { delete op.roster.alice.jk; },
    (op) => { delete op.roster.bob.jk; },
  ]) {
    const tree = hub();
    change(tree.ops[code], tree.orgs[org]);
    denied(tree, officer);
  }
});

test("party addressing needs a matching browser claim, tray record and pin", () => {
  const jn = "c-0000000000000000";
  const jk = claimKey(jn);
  const op = { pages: { guest: "bob" }, roster: { bob: { jn, jk } }, claims: { [jk]: "guest" } };
  assert.equal(pairedPage(op, "bob"), "guest");
  op.pages.guest = "other";
  assert.equal(pairedPage(op, "bob"), null);
  op.pages.guest = "bob";
  delete op.roster.bob.jk;
  assert.equal(pairedPage(op, "bob"), null);
});

test("the store uses only the target inbox, validates incoming links, and stops listening", async () => {
  const writes = [];
  let update, stopped = false;
  const { steps } = orgStore({
    uid: () => "guest", online: (step) => step,
    read: async (at) => at === `orgkeys/${org}` ? key : null,
    write: async (changes) => writes.push(changes),
    connect: async () => ({
      db: {}, ref: (_, at) => at,
      onValue(at, tell) {
        assert.equal(at, `partyInvites/${code}/guest`);
        update = tell;
        return () => { stopped = true; };
      },
    }),
  });
  await steps.inviteFromParty(code, "guest", "bob", { org, ...profile });
  assert.deepEqual(writes[0], { [path]: payload });
  const received = [];
  const off = steps.watchPartyInvites(code, (items) => received.push(items));
  await settle();
  update({ val: () => ({ [org]: payload, invalid: payload, ABCDEFGH12345678: { ...payload, key: "invalid" } }) });
  assert.deepEqual(received, [[{ org, ...payload }]]);
  await steps.dismissPartyInvite(code, org);
  assert.deepEqual(writes[1], { [path]: null });
  off();
  update({ val: () => null });
  assert.equal(stopped, true);
  assert.equal(received.length, 1);
});

test("a guest can find account creation on the board and in Party, then sees profile after joining", async (t) => {
  let signedUp = false;
  const { page, board, writes } = await openBoard(t, "#demo=squad&me=demo-me", { prepare(store) {
    store.me = () => ({ signedUp });
    store.orgsIn = async () => [];
    store.watchPartyInvites = () => () => {};
  } });
  const actions = ["board-create", "board-sign-in", "party-create", "party-sign-in"];
  page("org-open").click();
  await settle();
  for (const id of actions) assert.equal(page(id).hidden, false, id);
  assert.equal(page("board-profile").hidden, true);
  assert.equal(page("party-open").hidden, true);
  const before = writes.length;
  signedUp = true;
  board.render();
  await settle();
  for (const id of actions) assert.equal(page(id).hidden, true, id);
  assert.equal(page("board-profile").hidden, false);
  assert.equal(page("party-tools").hidden, false);
  assert.equal(writes.length, before);
  board.close();
});

test("visiting an org keeps the live view and a single subscription without taking over the page", async (t) => {
  let watches = 0;
  const { board, store, page, press, location } = await openBoard(t, "#demo=platoon&me=demo-me&v=s2", { prepare(store) {
    const watch = store.watch;
    store.watch = (...args) => { watches++; return watch(...args); };
  } });
  const back = board.background();
  assert.equal(back, "#demo=platoon&v=s2");
  location.hash = "#org=" + org;
  document.title = "Org";
  page("board").hidden = true;
  board.render();
  press("Escape");
  assert.deepEqual([page("board").hidden, document.title, location.hash, board.background()], [true, "Org", "#org=" + org, back]);
  board.open(store, parseOpHash(back));
  assert.deepEqual([page("board").hidden, watches], [false, 1]);
  board.background();
  document.title = "Org";
  await store.endOp(store.code);
  await settle();
  assert.equal(document.title, "Org", "an op ending does not interrupt the org visit");
  board.open(store, parseOpHash(back));
  assert.equal(page("message").hidden, false);
  assert.match(page("message-text").textContent, /ended/);
});

test("Party chooses among orgs the player leads and sends only on a button press", async (t) => {
  const sent = [];
  const choices = [
    { org, ...profile, r: "owner" },
    { org: "salvage000000001", n: "Union", tag: "DSU", r: "officer" },
    { org: "member0000000001", n: "Elsewhere", tag: "ZZ", r: "member" },
  ];
  const { page, board } = await openBoard(t, "#demo=squad&me=demo-me", { prepare(store) {
    store.me = () => ({ signedUp: true });
    store.orgsIn = async () => choices;
    store.watchPartyInvites = () => () => {};
    store.leadMembers = (_, tell) => { queueMicrotask(() => tell({})); return () => {}; };
    store.inviteFromParty = async (...args) => sent.push(args);
  } });
  assert.equal(page("board-choose").hidden, false);
  page("board-choose").click();
  assert.deepEqual(page("my-org-list").children.map((link) => link.getAttribute("href")), choices.map((item) => `#org=${item.org}`));
  assert.ok(page("my-org-list").children.every((link) => !link.getAttribute("target")));
  page("my-orgs").close();
  page("org-open").click();
  await settle();
  const select = page("party-org");
  assert.deepEqual(select.children.map((item) => item.value), ["", org, choices[1].org]);
  assert.equal(sent.length, 0);
  select.value = org;
  select.fire("change");
  await settle();
  const actions = page("org-people").all("party-send");
  const invite = actions.find((btn) => !btn.hidden && btn.textContent === "Invite");
  assert.ok(invite && !invite.disabled);
  assert.equal(page("party-open").getAttribute("href"), `#org=${org}`);
  invite.click();
  invite.click();
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][3].org, org);
  assert.equal(invite.textContent, "Sent");
  assert.ok(invite.disabled);
  board.close();
  assert.equal(page("party-tools").hidden, true);
});

/** The Party panel of somebody who leads one org. `more`: what else the store does. `alter(raw)` changes the op on its way in. */
async function openParty(t, more, alter = () => {}) {
  const opened = await openBoard(t, "#demo=squad&me=demo-me", { prepare(store) {
    Object.assign(store, {
      me: () => ({ signedUp: true }), orgsIn: async () => [{ org, ...profile, r: "owner" }], watchPartyInvites: () => () => {},
      leadMembers: (_, tell) => { queueMicrotask(() => tell({})); return () => {}; }, ...more,
    });
    // One of them has not pressed SHARE MY STATUS on a board of theirs.
    const { watch } = store;
    store.watch = (code, onChange, ...rest) => watch(code, (raw) => {
      const changed = structuredClone(raw);
      const uid = Object.keys(changed.roster).find((each) => each !== "demo-me" && changed.roster[each].jk);
      delete changed.roster[uid].jk;
      alter(changed, uid);
      onChange(changed);
    }, ...rest);
  } });
  const { page } = opened;
  page("party-link").select = () => {};
  page("org-open").click();
  await settle();
  return {
    ...opened,
    button: (text) => page("org-people").all("party-send").find((each) => !each.hidden && each.getAttribute("aria-label")?.startsWith(text)),
    /** Back at the tab after a look at another one. */
    async comeBack() {
      globalThis.document.fire("visibilitychange");
      await settle();
    },
  };
}

test("an invite that is on its way when they come back to the tab is said to be sent", async (t) => {
  let arrive = null;
  const { page, board, button, comeBack } = await openParty(t, { inviteFromParty: () => new Promise((resolve) => { arrive = resolve; }) });
  const invite = button("Invite");
  invite.click();
  await settle();
  await comeBack();
  arrive();
  await settle();
  assert.deepEqual([invite.textContent, invite.disabled], ["Sent", true]);
  assert.match(page("party-note").textContent, /^Sent a private invite to /);
  board.close();
});

test("coming back to the tab leaves the link that is there to be copied, and asks for no roster again", async (t) => {
  let asked = 0;
  const { page, board, button, comeBack } = await openParty(t, {
    inviteKey: async () => key, leadMembers: (_, tell) => { asked += 1; queueMicrotask(() => tell({})); return () => {}; },
  });
  button("Copy link").click();
  await settle();
  const link = page("party-link");
  const there = () => [link.hidden, link.value, page("party-note").textContent];
  const before = there();
  assert.ok(!link.hidden && link.value.includes(key));
  await comeBack();
  assert.deepEqual([there(), asked], [before, 1]);
  board.close();
});

test("when their orgs cannot be looked up on coming back to the tab, the open panel stays as it was", async (t) => {
  let fails = false;
  let asked = 0;
  const { page, board, button, comeBack } = await openParty(t, {
    inviteKey: async () => key, leadMembers: (_, tell) => { asked += 1; queueMicrotask(() => tell({})); return () => {}; },
    orgsIn: async () => {
      if (fails) throw new Error("no connection");
      return [{ org, ...profile, r: "owner" }];
    },
  });
  button("Copy link").click();
  await settle();
  const there = () => [page("party-org").hidden, page("party-org").value, page("party-link").hidden, page("party-link").value, page("party-note").textContent,
    page("party-open").getAttribute("href"), page("org-people").all("party-send").filter((each) => !each.hidden).length, asked];
  const before = there();
  assert.ok(before[3].includes(key) && before[6] > 1);
  fails = true;
  await comeBack();
  assert.deepEqual(there(), before);
  fails = false;
  await comeBack();
  assert.deepEqual(there(), before);
  // Opened anew there is nothing to keep, and it says so.
  fails = true;
  page("org").close();
  board.render();
  page("org-open").click();
  await settle();
  assert.equal(page("party-note").textContent, "Could not load your orgs. Reopen Party to retry.");
  board.close();
});

test("the words about pressing SHARE MY STATUS lead to a button that is there", async (t) => {
  const cases = {
    "they have not shared from a board": [(raw) => { for (const row of Object.values(raw.roster)) row.ver = "0.2.13"; }, "Not shared yet",
      "They have not pressed SHARE MY STATUS on their board yet. Send them the link, or ask them to press it in PARTY."],
    "their program is old": [(raw, uid) => { raw.roster[uid].ver = "0.2.9"; }, "Old version", "They need VerseTAK 0.2.10 or newer. Ask them to update."],
    // This board shows STOP SHARING, and PARTY has no button either.
    "your own program is old": [(raw) => {
      raw.meta.by = "other";
      raw.roster["demo-me"].ver = "0.2.9";
      delete raw.roster["demo-me"].jk;
    }, "Update first", "Update VerseTAK to 0.2.10 or newer to send an invite straight to a player."],
    "you have not shared from this board": [(raw) => {
      raw.meta.by = "other";
      raw.pages = {};
    }, "Share first", "Press SHARE MY STATUS here in PARTY to send an invite straight to a player."],
  };
  for (const [name, [alter, why, help]] of Object.entries(cases)) await t.test(name, async (each) => {
    const { page, board, button } = await openParty(each, {}, alter);
    assert.match(page("party-note").textContent, /have them press SHARE MY STATUS in PARTY on their board\./);
    const row = button("Copy link");
    assert.deepEqual([row.dataset.hint, row.title, page("party-pair").hidden], [why, help, why !== "Share first"]);
    if (why === "Update first") assert.equal(page("party-pair-note").textContent, "To get org invites here, update VerseTAK to 0.2.10 or newer. If you don’t hold the op, you need it to send them too.");
    board.close();
  });
});
