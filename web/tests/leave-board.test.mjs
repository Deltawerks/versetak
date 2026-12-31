// The whole app with the online store, on a hub that goes by its own rules: from the board of an op for an org to the profile, and out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claimKey } from "../op.js";
import { fakePage } from "./fake-dom.mjs";
import { fakeHub, fakeSignIn } from "./fake-hub.mjs";

const NOW = 1_800_000_000_000;
const CODE = "K7QM2XPA9RTD";
const ORG = "aaaaAAAA00001111";
const NONCE = "c-AZaz09AAAAAAAAAB";
const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const person = (handle, more = {}) => ({ handle, lvl: "up", seen: NOW, ver: "0.2.13", place: { 0: "Lorville" }, ...more });

test("whoever signs out on their profile, with the op's board behind it, leaves the org's record complete", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  const page = fakePage(t);
  document.hidden = true; // nothing waits for the pace
  const listeners = {};
  globalThis.addEventListener = (type, listener) => { (listeners[type] ??= []).push(listener); };
  const fire = (type) => { for (const listener of listeners[type] ?? []) listener({}); };
  let reloads = 0;
  globalThis.location = { hash: `#r=${CODE}`, href: `https://example.test/#r=${CODE}`, reload() { reloads += 1; } };
  globalThis.history = { replaceState() {} };
  t.after(() => { delete globalThis.location; delete globalThis.history; });
  const signIn = fakeSignIn(t, { uid: "me", how: "google.com", email: "pat@example.test" });
  const as = { uid: "me", signedUp: true };
  const hub = fakeHub(t, {
    accounts: { me: { n: "Nomad", at: 1, in: { 0: ORG } } },
    orgs: { [ORG]: { profile: { n: "Night Owls", tag: "NX7", key: "nightowls", by: "yak", at: 1 }, members: { yak: { r: "owner", n: "Yak", at: 1, p: "0" }, me: { r: "officer", n: "Nomad", at: 1, p: "0" } } } },
    ops: { [CODE]: {
      // Held by this player, and made by them on another device.
      meta: { shape: "squad", by: "me", created: 1, name: "NIGHT RAID", org: ORG, on: "Night Owls", ot: "NX7" }, units: { s1: { kind: "squad", name: "ALPHA", order: 0 } },
      roster: { rme: person("Nomad", { jn: NONCE }), rvex: person("Vex") }, pages: { me: "rme" }, claims: { [claimKey(NONCE)]: { by: "me", slot: "0" } }, slots: { me: { 0: claimKey(NONCE) } },
    } },
  }, { as });
  // Whoever has signed out is nobody to the hub from then on.
  const { signOut } = signIn;
  signIn.signOut = async (...rest) => {
    await signOut(...rest);
    Object.assign(as, { uid: "nobody", signedUp: false });
  };
  const ago = async (secs) => {
    for (let i = 0; i < secs; i += 1) t.mock.timers.tick(1000);
    await settle();
  };
  const record = () => {
    const tree = hub.tree();
    return [tree.orgs[ORG].people[CODE].rvex.t, tree.orgs[ORG].ops[CODE].t1 - NOW, tree.accounts.me.ops[CODE].t1 - NOW];
  };

  page("account-ask").append(page("account-no"), page("account-yes"));
  await import("../app.js");
  await settle();
  assert.deepEqual(record(), [0, 0, 0]);
  await ago(100);
  location.hash = "#account";
  fire("hashchange");
  await settle();
  assert.deepEqual([page("account").hidden, page("board").hidden], [false, true]);
  await ago(50);
  page("account-sign-out").click();
  await settle();
  // This browser holds the op, and is asked first.
  t.mock.timers.tick(500);
  if (!page("account-ask").hidden) page("account-ask").fire("submit");
  await settle();
  assert.equal(reloads, 1);
  fire("pagehide");
  await settle();
  const [minutes, ended, line] = record();
  assert.equal(minutes, 2);
  assert.ok(ended >= 150_000 && line >= 150_000, `${ended} ${line}`);
});
