// What the site's pages say to a browser beside themselves, in firebase.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const { hosting } = JSON.parse(readFileSync(new URL("../../firebase.json", import.meta.url), "utf8"));
const PAGE = {
  "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()", "Content-Security-Policy": "frame-ancestors 'none'",
  "Content-Security-Policy-Report-Only": "default-src 'none'; script-src 'self' https://www.gstatic.com https://apis.google.com https://*.firebaseio.com https://*.firebasedatabase.app; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; media-src 'self'; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://*.firebasedatabase.app wss://*.firebasedatabase.app; frame-src https://versetak-app.firebaseapp.com https://*.firebaseio.com https://*.firebasedatabase.app versetak:; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'",
};
const EVERYWHERE = { "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" };

/** Knows the three forms that the file uses: everything, one path, and a list of names. */
function matches(source, path) {
  if (source === "**") return true;
  const [, before, names, after] = /^(.*)@\(([a-z|]+)\)(.*)$/.exec(source) ?? [];
  return names ? names.split("|").some((name) => before + name + after === path) : source === path;
}
const headersOf = (path) => Object.assign({}, ...hosting.headers.filter(({ source }) => matches(source, path)).map(({ headers }) => Object.fromEntries(headers.map(({ key, value }) => [key, value]))));

test("every page of the site is framed by nobody and asks for no camera, microphone or place", () => {
  const pages = readdirSync(new URL("..", import.meta.url)).filter((name) => name.endsWith(".html"));
  assert.ok(pages.length);
  for (const path of ["/", ...pages.map((name) => `/${name}`)]) assert.deepEqual(headersOf(path), { ...EVERYWHERE, ...PAGE }, path);
});

test("the policy that is only reported so far lets the program be started and has no way in for a script inside a page", () => {
  const policy = Object.fromEntries(PAGE["Content-Security-Policy-Report-Only"].split("; ").map((part) => [part.split(" ")[0], part.split(" ").slice(1)]));
  assert.ok(policy["frame-src"].includes("versetak:"), "SHARE MY STATUS starts it from a hidden frame");
  assert.ok(!Object.values(policy).flat().some((source) => /unsafe|sha256|\*$/.test(source)));
  assert.deepEqual(policy["default-src"], ["'none'"]);
});

test("other files, and the paths that signing in with Google uses in a frame, have no page's headers", () => {
  for (const path of ["/app.js", "/img/splash.webp", "/__/auth/iframe", "/__/auth/handler", "/__/auth/iframe.html"]) assert.deepEqual(headersOf(path), EVERYWHERE, path);
});
