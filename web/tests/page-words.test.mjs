// What index.html itself has to say and to hold, whatever the scripts do with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { routeOf } from "../store-rules.js";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8").replace(/\r/g, "");

test("every dialog has a place for announcements: an open one silences the page behind it", () => {
  const dialogs = html.match(/<dialog id="[\s\S]*?<\/dialog>/g);
  assert.ok(dialogs.length > 10);
  const without = dialogs.filter((dialog) => !dialog.includes('<p class="visually-hidden announce" aria-live="polite"></p>')).map((dialog) => /id="([^"]+)"/.exec(dialog)[1]);
  assert.deepEqual(without, []);
});

test("the page of a player's own is their profile, wherever a text or a button speaks of it", () => {
  assert.match(html, /<button id="org-page-to-account"[^>]*>My profile<\/button>/);
  for (const old of ["Your account<", "account page", "delete your account on its page"]) assert.ok(!html.includes(old), old);
});

test("the door reading says that it is about the whole ship", () => {
  assert.match(html, /<span id="drop-doors" title="Doors of the whole ship, not one door\."><\/span>/);
});

test("Settings says which board the overlay goes by, at the theme and at Show myself in overlay", () => {
  const box = html.match(/<fieldset>\s*<legend class="legend">Theme[\s\S]*?<\/fieldset>/)[0];
  // The theme colours any board; only the overlay goes by one board.
  assert.ok(box.includes("Your overlay takes its theme from the board you pressed SHARE MY STATUS on."));
  assert.equal(box.split("Works on the board you pressed SHARE MY STATUS on.").length - 1, 1);
});

test("the home page, how it works and get started lead to the demo of a platoon", () => {
  const landing = html.slice(html.indexOf('<div id="landing"'), html.indexOf('<div id="account"'));
  const [, hash] = landing.match(/<a class="btn see-demo" href="(#[^"]+)">See a demo<\/a>/);
  const { page, offline, link } = routeOf(hash);
  assert.deepEqual([page, offline, link.demo, link.view], ["board", true, "platoon", null]);
  for (const name of ["how.html", "start.html"]) {
    const text = readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
    assert.match(text, new RegExp(`<a class="btn[^"]*" href="\\./${hash}">SEE A DEMO</a>`), name);
  }
});

test("the demo says that it is one, and its way out is the home page without a hash", () => {
  const band = html.match(/<section id="demo-band"[\s\S]*?<\/section>/)[0];
  assert.equal(band.match(/<p[\s\S]*?<\/p>/)[0].replace(/<[^>]*>/g, ""), "DEMO · a made-up team, nothing here is live");
  // An address with a hash, even an empty one, would keep the page and with it the demo's state.
  assert.deepEqual([...band.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)</g)].map(([, href, text]) => [href, text]), [["./", "Exit demo"]]);
});
