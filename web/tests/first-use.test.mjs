// The board and the home page themselves, on a page that only knows what they use, with the demo's op.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEMO_ME } from "../demo.js";
import { NOTICES } from "../sharing.js";
import { openBoard, settle } from "./board-page.mjs";
import { fakePage } from "./fake-dom.mjs";

test("the dialog asks by itself once per op and tab, a reload included", async (t) => {
  const { page, board, load } = await openBoard(t, "#demo=newcomer");
  assert.equal(page("pick").open, true);
  page("pick").close();
  board.render();
  assert.equal(page("pick").open, false, "not again on the next redraw");
  board.close();
  await load();
  assert.equal(page("pick").open, false, "nor after a reload");
  assert.equal(page("pick-band").hidden, false, "the band still says it");
});

test("one press on a band button, or on JOIN, writes your squad and nothing else, and shows it", async (t) => {
  for (const [button, unit] of [[(page) => page("pick-band").all("btn")[1], "s2"], [(page) => page("platoon").all("unit-join")[2], "s3"]]) {
    await t.test(unit, async (sub) => {
      const { page, writes, location } = await openBoard(sub, "#demo=newcomer");
      if (page("pick").open) page("pick").close();
      button(page).click();
      await settle();
      assert.deepEqual(writes, [[DEMO_ME, { unit }]]);
      assert.equal(location.hash, `#demo=newcomer&v=${unit}`);
    });
  }
});

test("the line beside Already sharing? Pick my row speaks only while a row is picked or the program is waited for", async (t) => {
  const { page, board } = await openBoard(t, "#demo=squad");
  const hint = () => page("own-hint").textContent;
  page("own").all("claim")[0].click();
  await settle();
  assert.deepEqual([page("own-watching").hidden, hint()], [false, ""], "whoever only watches");
  page("share").click();
  await settle();
  board.render();
  assert.equal(hint(), NOTICES.waiting);
  page("pick-row").click();
  assert.equal(hint(), "Press THIS IS ME on your row.");
});

test("HOW TO JOIN holds the steps and nothing after them", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const how = html.slice(html.indexOf('<dialog id="how"'));
  assert.match(how.slice(0, how.indexOf("</dialog>")), /<div data-steps><\/div>\s*<\/div>\s*$/);
});

test("Esc goes up a level, but not from under a dialog or a field", async (t) => {
  const { page, location, press } = await openBoard(t, "#demo=newcomer&v=s2");
  if (page("pick").open) page("pick").close();
  const at = "#demo=newcomer&v=s2";
  page("role").showModal();
  press("Escape");
  assert.equal(location.hash, at, "a dialog is open");
  page("role").close();
  for (const tag of ["input", "textarea", "select"]) {
    globalThis.document.createElement(tag).focus();
    press("Escape");
    assert.equal(location.hash, at, tag);
  }
  globalThis.document.createElement("button").focus();
  press("Escape", { defaultPrevented: true });
  press("Escape", { repeat: true });
  press("Enter");
  assert.equal(location.hash, at);
  press("Escape");
  assert.equal(location.hash, "#demo=newcomer&v=p1");
});

test("the home page forgets an op only when the hub says that it is gone", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const page = fakePage(t);
  const { createLanding } = await import("../views/landing.js");
  const op = (code, name) => ({ code, name, shape: "squad", mine: false, at: Date.now(), view: null });
  let list = [op("K7QM2XPA9RT1", "THERE"), op("K7QM2XPA9RT2", "GONE"), op("K7QM2XPA9RT3", "NO ANSWER")];
  const answers = { K7QM2XPA9RT1: () => Promise.resolve(true), K7QM2XPA9RT2: () => Promise.resolve(false), K7QM2XPA9RT3: () => Promise.reject(new Error("offline")) };
  const forgotten = [];
  const landing = createLanding({
    kept: () => list, forget: (code, isTheirWish) => { forgotten.push([code.at(-1), isTheirWish]); list = list.filter((each) => each.code !== code); },
    exists: (code) => answers[code](), reopen() {}, create() {}, open() {},
  });
  const names = () => page("my-ops-list").all("my-op-name").map(({ textContent }) => textContent);
  landing.show();
  assert.deepEqual(names(), ["THERE", "GONE", "NO ANSWER"], "all of them until the hub has answered");
  await settle();
  assert.deepEqual([names(), list.length], [["THERE", "NO ANSWER"], 2]);
  page("my-ops-list").all("my-op-forget")[0].click();
  assert.deepEqual([names(), forgotten], [["NO ANSWER"], [["2", false], ["1", true]]], "or when the player says so, which it tells apart");
});

test("one setup: a squad at first, the counts within their limits, and what was typed stays", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const page = fakePage(t);
  const { createLanding } = await import("../views/landing.js");
  const plans = [];
  const landing = createLanding({ kept: () => [], forget() {}, exists: async () => true, reopen() {}, create: async (plan) => { plans.push(plan); }, open() {} });
  landing.show();
  page("setup-name").value = "night run";
  const choose = (value) => page("setup-shape").fire("change", { target: { value } });
  const press = (id, times) => { for (let i = 0; i < times; i += 1) page(id).click(); };
  const create = async () => {
    page("setup").fire("submit");
    await settle();
    const { meta, units } = plans.at(-1);
    return [meta.shape, Object.values(units).filter(({ kind }) => kind === "platoon").length, Object.values(units).filter(({ kind }) => kind === "squad").length];
  };
  const hidden = () => [page("setup-platoons").hidden, page("setup-squads").hidden];
  assert.deepEqual([hidden(), await create()], [[true, true], ["squad", 0, 1]]);
  choose("platoon");
  assert.deepEqual([hidden(), page("setup-squads-label").textContent, await create()], [[true, false], "Squads", ["platoon", 1, 3]]);
  press("setup-squads-more", 9);
  assert.deepEqual([page("setup-squads-count").textContent, page("setup-squads-more").getAttribute("aria-disabled"), await create()], ["8", "true", ["platoon", 1, 8]]);
  const [name] = page("setup-units").all("setup-name").slice(1);
  name.value = "reapers";
  name.fire("input");
  choose("company");
  press("setup-platoons-more", 9);
  assert.deepEqual([hidden(), page("setup-squads-label").textContent, await create()], [[false, false], "Squads in each platoon", ["company", 6, 48]]);
  assert.deepEqual([plans.at(-1).units.s2.name, plans.at(-1).units.s48.name, plans.at(-1).meta.name], ["REAPERS", "SQUAD 48", "NIGHT RUN"]);
  press("setup-platoons-less", 9);
  press("setup-squads-less", 9);
  assert.deepEqual([page("setup-platoons-less").getAttribute("aria-disabled"), await create()], ["true", ["company", 2, 4]]);
  landing.show();
  assert.deepEqual([hidden(), await create()], [[true, true], ["squad", 0, 1]], "coming back starts over");
});

test("the home page says which of the ops this browser holds, whoever made them", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const page = fakePage(t);
  const { createLanding } = await import("../views/landing.js");
  // `mine` is kept by the board: the op is this browser's now, also when it was taken over.
  const list = [["K7QM2XPA9RT1", true], ["K7QM2XPA9RT2", false]].map(([code, mine]) => ({ code, name: "", shape: "squad", mine, at: Date.now(), view: null }));
  createLanding({ kept: () => list, forget() {}, exists: async () => true, reopen() {}, create() {}, open() {} }).show();
  assert.deepEqual(page("my-ops-list").all("my-op-about").map(({ textContent }) => textContent), ["squad · held here · just now", "squad · just now"]);
});
