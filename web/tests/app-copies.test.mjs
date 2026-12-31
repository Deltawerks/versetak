// The app as a whole on the fake page, online: what stays of the ops in the browser, from the start of the page to the sign-out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePage } from "./fake-dom.mjs";
import { fakeHub, fakeSignIn } from "./fake-hub.mjs";

const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const HOUR = 60 * 60_000;
const COPY = "vt.debrief-copy.";
const [HERE, ENDED, OLD, OTHER] = ["K7QM2XPA9RT1", "K7QM2XPA9RT2", "K7QM2XPA9RT3", "K7QM2XPA9RT4"];

test("old copies go when the page starts, one goes with its op by the player's hand, and all go when they sign out", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const now = Date.now();
  const debrief = (age) => JSON.stringify({ startedAt: 1, at: now - age, members: {}, contracts: {}, events: [] });
  const op = (code) => ({ code, name: code.at(-1), shape: "squad", mine: false, at: now - 1000, view: null });
  const stored = new Map([
    ["vt.ops", JSON.stringify([op(HERE), op(ENDED)])], ["vt.account", "yes"],
    [`vt.me.${HERE}`, "row:rvex"], [`vt.names.${ENDED}`, "{}"], [`vt.nonce.${OTHER}`, "{}"], [`vt.fold.s1.${HERE}`, "open"], ["vt.theme", "ice"],
    [COPY + HERE, debrief(HOUR)], [COPY + ENDED, debrief(HOUR)], [COPY + OLD, debrief(25 * HOUR)], [COPY + OTHER, debrief(2 * HOUR)],
  ]);
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    get length() { return stored.size; }, key: (i) => [...stored.keys()][i] ?? null,
    getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key),
  } });
  t.after(() => { if (before) Object.defineProperty(globalThis, "localStorage", before); else delete globalThis.localStorage; });
  const page = fakePage(t);
  const listeners = {};
  globalThis.addEventListener = (type, listener) => { (listeners[type] ??= []).push(listener); };
  let reloads = 0;
  globalThis.location = { hash: "", href: "https://example.test/", reload() { reloads += 1; } };
  t.after(() => { delete globalThis.location; });
  fakeSignIn(t, { uid: "me", how: "google.com", email: "pat@example.test" });
  fakeHub(t, {
    accounts: { me: { n: "Nomad", at: 1 } },
    ops: { [HERE]: { meta: { shape: "squad", by: "me", created: 1 }, units: { s1: { kind: "squad", name: "ALPHA", order: 0 } } } },
  }, { as: { uid: "me", signedUp: true } });
  const copies = () => [...stored.keys()].filter((key) => key.startsWith(COPY)).map((key) => key.slice(COPY.length)).sort();
  const names = () => page("my-ops-list").all("my-op-name").map(({ textContent }) => textContent);

  await import("../app.js");
  await settle();
  assert.deepEqual([names(), copies()], [["1"], [HERE, ENDED, OTHER]], "an op that has ended leaves the list and keeps its copy");
  page("my-ops-list").all("my-op-forget")[0].click();
  assert.deepEqual([names(), copies()], [[], [ENDED, OTHER]]);
  assert.deepEqual([...stored.keys()].filter((key) => key.includes(HERE) || key === `vt.names.${ENDED}`), []);

  globalThis.location.hash = "#account";
  for (const listener of listeners.hashchange) listener();
  await settle();
  page("account-sign-out").click();
  await settle();
  assert.deepEqual([reloads, copies(), stored.has("vt.account")], [1, [], false]);
  assert.deepEqual([...stored.keys()].filter((key) => key.startsWith("vt.")), ["vt.theme"], "the settings");
});
