// The app as a whole on the fake page: which screen an address shows. In the demo, so that nothing asks for a hub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { routeOf } from "../store-rules.js";
import { fakePage } from "./fake-dom.mjs";

const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

test("the demo's account address shows the account's screen, which the link of its landing page leads to", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const page = fakePage(t);
  const back = page("return-link");
  const links = { "[data-home]": page("a-home-link"), "[data-account]": page("an-account-link"), "[data-back-board]": back };
  const { querySelectorAll } = document;
  document.querySelectorAll = (selector) => (links[selector] ? [links[selector]] : querySelectorAll(selector));
  const listeners = {};
  globalThis.addEventListener = (type, listener) => { listeners[type] = listener; };
  globalThis.location = { hash: "#demo=landing", href: "https://example.test/#demo=landing" };
  t.after(() => { delete globalThis.location; });
  // As index.html has it, until the app says otherwise.
  const band = page("demo-band");
  band.hidden = true;
  const shows = () => ["landing", "account", "org-page", "message", "board", "overlay"].filter((id) => !page(id).hidden);
  const go = async (hash) => { location.hash = hash; listeners.hashchange(); await settle(); };

  await import("../app.js");
  await settle();
  assert.deepEqual([shows(), links["[data-account]"].getAttribute("href")], [["landing"], "#demo=landing&account"]);
  assert.equal(band.hidden, false, "the demo's landing page says that it is the demo");
  await go("#demo=landing&account");
  assert.deepEqual(shows(), ["account"]);
  assert.equal(page("account-wait-text").textContent, "Accounts are not part of the demo.");
  assert.deepEqual([links["[data-home]"].getAttribute("href"), document.title], ["#demo=landing", "My profile · VerseTAK"]);
  // An org's address, and the one of an account that goes on to an invite.
  await go("#demo=landing&org=aaaaAAAA00001111&k=abcdefghijklABCDEFGHIJKL");
  assert.deepEqual([shows(), page("org-page-wait-text").textContent, document.title], [["org-page"], "Orgs are not part of the demo.", "Org · VerseTAK"]);
  assert.equal(page("org-page-in").hidden, true, "so there is no op to start for one");
  assert.equal(back.hidden, true, "a direct visit has no board to return to");
  await go("#demo=landing&account&org=aaaaAAAA00001111&k=abcdefghijklABCDEFGHIJKL");
  assert.deepEqual(shows(), ["account"]);
  await go("#demo=landing");
  assert.deepEqual(shows(), ["landing"]);
  globalThis.history = { replaceState(state) { this.state = state; } };
  t.after(() => { delete globalThis.history; });
  await go("#demo=platoon&v=fl");
  assert.deepEqual(shows(), ["board"]);
  assert.equal(band.hidden, false);
  await go("#demo=landing&account");
  assert.deepEqual([back.hidden, back.getAttribute("href")], [false, "#demo=platoon&v=fl"]);
  await go("#demo=landing&org=aaaaAAAA00001111");
  assert.deepEqual([shows(), back.getAttribute("href")], [["org-page"], "#demo=platoon&v=fl"]);
  await go(back.getAttribute("href"));
  assert.deepEqual(shows(), ["board"]);
  // Every view of the demo says so, but never the overlay.
  for (const [hash, hidden] of [["#demo", false], ["#demo=platoon&v=p1", false], ["#demo=company&v=co", false], ["#demo=platoon&me=demo-me&v=ov", true], ["#demo=landing&account", false]]) {
    await go(hash);
    assert.equal(band.hidden, hidden, hash);
  }
  // The real home page, after the demo.
  await go("#");
  assert.deepEqual([shows(), band.hidden], [["landing"], true]);
});

test("the band of the demo goes by the address: a real op, its overlay and the real pages have none", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(html, /<section id="demo-band"[^>]* hidden>/, "hidden until the app says otherwise");
  assert.match(app, /getElementById\("demo-band"\)\.hidden = !route\.offline \|\| link\.view\?\.kind === "overlay";/);
  for (const hash of ["", "#", "#r=ABCDEFGHJKMN", "#r=ABCDEFGHJKMN&v=co", "#r=ABCDEFGHJKMN&me=x&v=ov", "#account", "#org=aaaaAAAA00001111"]) {
    assert.equal(routeOf(hash).offline, false, hash);
  }
});
