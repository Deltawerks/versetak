import { test } from "node:test";
import assert from "node:assert/strict";
import { demoStore } from "../demo-store.js";
import { DEMO_ME } from "../demo.js";
import { cleanOp, membersWithNonce, members, newOpPlan } from "../op.js";
import {
  PARTS, assignWrites, createWrites, endWrites, interestChange, leadWrites, onlyVitals, opNameWrites, routeOf, unitWrites, wholeOp, withWrites,
} from "../store-rules.js";

const CODE = "K7QM2XPA9RTD";

test("createWrites: meta with its stamp, and every unit at its own path", () => {
  const stamp = { ".sv": "timestamp" };
  const writes = createWrites(newOpPlan("platoon", { name: "Test op", squadsPerPlatoon: 2 }), { by: "me", created: stamp });
  assert.deepEqual(Object.keys(writes), ["meta", "units/p1", "units/s1", "units/s2"]);
  assert.deepEqual(writes.meta, { shape: "platoon", name: "TEST OP", by: "me", created: stamp });
  assert.deepEqual(writes["units/s2"], { kind: "squad", name: "BRAVO", parent: "p1", order: 1 });
});

test("names are written at their own paths, cleaned; an empty title or op name goes, an empty unit name changes nothing", () => {
  assert.deepEqual(unitWrites("s2", { name: " bravo\n ", title: "heavy weapons" }), { "units/s2/name": "BRAVO", "units/s2/title": "HEAVY WEAPONS" });
  assert.deepEqual(unitWrites("s2", { name: "  ", title: " " }), { "units/s2/title": null });
  assert.deepEqual(unitWrites("p1", { name: "x".repeat(60) }), { "units/p1/name": "X".repeat(24) });
  assert.equal(unitWrites("p1", { name: "ß".repeat(24) })["units/p1/name"].length, 24, "upper case can be longer");
  assert.deepEqual(opNameWrites("night shift"), { "meta/name": "NIGHT SHIFT" });
  assert.deepEqual(opNameWrites(""), { "meta/name": null });
});

test("assignWrites touches only the given keys; null removes", () => {
  assert.deepEqual(assignWrites("u1", { unit: "s2", lead: null }), { "assign/u1/unit": "s2", "assign/u1/lead": null });
});

test("a lead moves in one write, so a refusal leaves it where it was", () => {
  const writes = leadWrites("new", "company", ["old"]);
  assert.deepEqual(writes, { "assign/old/lead": null, "assign/new/lead": "company" });
  assert.deepEqual(leadWrites("new", null, []), { "assign/new/lead": null });
  const op = { assign: { old: { unit: "s1", lead: "company" }, new: { unit: "s2" } } };
  assert.deepEqual(withWrites(op, writes), { assign: { old: { unit: "s1" }, new: { unit: "s2", lead: "company" } } });
});

test("endWrites removes the op and marks its code in the same write", () => {
  assert.deepEqual(endWrites(CODE), { [`ops/${CODE}`]: null, [`partyInvites/${CODE}`]: null, [`ended/${CODE}`]: true });
});

test("interestChange: which listeners to add and to remove", () => {
  assert.deepEqual(interestChange(["a", "b"], ["b", "c"]), { add: ["c"], remove: ["a"] });
  assert.deepEqual(interestChange(["a"], ["a", "a"]), { add: [], remove: [] });
  assert.deepEqual(interestChange(new Map([["a", 1]]).keys(), []), { add: [], remove: ["a"] });
});

test("withWrites sets and removes by path, keeps no empty records and leaves the given op alone", () => {
  const op = { meta: { shape: "squad", name: "A" }, assign: { u1: { unit: "s1" } } };
  const next = withWrites(op, { "meta/name": "B", "assign/u1/unit": null, "assign/u2/role": "medic", "units/s1": { name: "X" } });
  assert.deepEqual(next, { meta: { shape: "squad", name: "B" }, assign: { u2: { role: "medic" } }, units: { s1: { name: "X" } } });
  assert.deepEqual(withWrites(next, { "assign/u2/role": null }).assign, undefined);
  assert.deepEqual(op, { meta: { shape: "squad", name: "A" }, assign: { u1: { unit: "s1" } } });
});

test("onlyVitals keeps the fast records of interest", () => {
  assert.deepEqual(onlyVitals({ roster: { a: 1 }, vitals: { a: 1, b: 2 } }, ["b", "c"]), { roster: { a: 1 }, vitals: { b: 2 } });
  assert.deepEqual(onlyVitals({}, ["a"]), { vitals: {} });
});

test("routeOf: landing, board, demo board and the demo's landing page", () => {
  const route = (hash) => { const { page, offline } = routeOf(hash); return [page, offline]; };
  assert.deepEqual(route(""), ["landing", false]);
  assert.deepEqual(route("#"), ["landing", false]);
  assert.deepEqual(route(`#r=${CODE}`), ["board", false]);
  assert.deepEqual(route("#r=nonsense"), ["board", false], "a bad code gets the message screen");
  assert.deepEqual(route("#demo"), ["board", true]);
  assert.deepEqual(route(`#demo=company&r=${CODE}`), ["board", true]);
  assert.deepEqual(route("#demo=landing"), ["landing", true]);
  assert.deepEqual(route("#demo=nonsense"), ["landing", false]);
  assert.equal(routeOf("#demo=company&v=p1").link.demo, "company");
});

test("routeOf: the account has an address of its own, also in the demo, and an address of an op stays one", () => {
  const route = (hash) => { const { page, offline } = routeOf(hash); return [page, offline]; };
  assert.deepEqual(route("#account"), ["account", false]);
  assert.deepEqual(route("#demo=landing&account"), ["account", true]);
  assert.deepEqual(route(`#account&r=${CODE}`), ["board", false]);
  assert.deepEqual(route("#account&r=nonsense"), ["board", false]);
  assert.deepEqual(route("#demo&account"), ["board", true]);
  for (const hash of ["#accounts", "#account=1", "#Account", "#my-account"]) assert.deepEqual(route(hash), ["landing", false], hash);
});

/** Lets the promises and microtasks that are ready run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

// ---- an op from its parts ----

/** The parts of an op with somebody in it, as the hub tells them. */
const partsOfOp = () => ({
  meta: { shape: "squad", by: "owner", created: 1 }, units: { s1: { kind: "squad", name: "ALPHA", order: 0 } }, assign: { a: { role: "medic" } },
  roster: { a: { handle: "A", lvl: "up", seen: 1 } }, pages: { page: "a" }, claims: { key: { by: "page", slot: "0" } },
});
/** Every order of some things. */
const orders = (things) => (things.length < 2 ? [things] : things.flatMap((first, i) => orders(things.filter((_, j) => j !== i)).map((rest) => [first, ...rest])));

/**
 * A page that hears an op part by part: `hear` and `read` as the store has them. `asked`: how often the hub was asked whether the
 * op ended; `answer(ended)`: it answers every question that waits; `news`: how often there was something new to read.
 */
function listening() {
  const waiting = [];
  const page = { asked: 0, news: 0 };
  const op = wholeOp(PARTS, () => new Promise((resolve) => { page.asked += 1; waiting.push(resolve); }), () => { page.news += 1; });
  return Object.assign(page, {
    hear: op.hear,
    read: op.read,
    async answer(ended) {
      for (const resolve of waiting.splice(0)) resolve(ended);
      await settle();
    },
    /** Hears a whole op at once: what is not in it is not there. */
    all(raw) { for (const part of PARTS) op.hear(part, raw[part] ?? null); },
  });
}

test("an op from its parts: whole once every part is heard, and a part that is empty from the start is no question", () => {
  const page = listening();
  const raw = { ...partsOfOp(), assign: null, pages: null };
  for (const part of PARTS.slice(0, -1)) {
    page.hear(part, raw[part]);
    assert.equal(page.read(), null, `after ${part}`);
  }
  page.hear(PARTS.at(-1), raw[PARTS.at(-1)]);
  assert.deepEqual([page.read(), page.asked, page.news], [{ ...raw, ended: false }, 0, PARTS.length]);
});

test("an op that ends, its parts told gone in every order: the page reads the op as it was, and then that it has ended", async () => {
  const all = orders([...PARTS].sort());
  assert.equal(all.length, 720);
  for (const order of all) {
    const page = listening();
    page.all(partsOfOp());
    const news = page.news;
    for (const part of order) {
      page.hear(part, null);
      await Promise.resolve();
      assert.deepEqual([page.read(), page.news], [{ ...partsOfOp(), ended: false }, news], `${order.join(", ")}: after ${part}`);
    }
    assert.equal(page.asked, PARTS.length, "one question for each part that was there");
    await page.answer(true);
    assert.deepEqual([page.read(), page.news > news], [{ ended: true }, true], order.join(", "));
  }
});

test("an op that ends when some of its parts were empty: the hub is asked for the others only, and one yes is enough", async () => {
  const page = listening();
  page.all({ ...partsOfOp(), assign: null, pages: null });
  for (const part of ["assign", "claims", "pages", "roster"]) page.hear(part, null);
  assert.deepEqual([page.read(), page.asked], [{ ...partsOfOp(), assign: null, pages: null, ended: false }, 2]);
  await page.answer(true);
  assert.deepEqual(page.read(), { ended: true });
  // What is told of an op that has ended changes nothing any more, and is no question.
  const news = page.news;
  page.hear("units", null);
  page.hear("roster", { b: { handle: "B", lvl: "up", seen: 2 } });
  await page.answer(false);
  assert.deepEqual([page.read(), page.asked, page.news], [{ ended: true }, 2, news]);
});

test("a part that is emptied in an op that lives is taken over once the hub has said that the op has not ended", async () => {
  const page = listening();
  page.all(partsOfOp());
  const news = page.news;
  // The last member leaves, and the page that acted for them lets go.
  page.hear("roster", null);
  page.hear("pages", null);
  assert.deepEqual([page.read(), page.news, page.asked], [{ ...partsOfOp(), ended: false }, news, 2]);
  await page.answer(false);
  assert.deepEqual([page.read(), page.news], [{ ...partsOfOp(), roster: null, pages: null, ended: false }, news + 2]);
  // Empty already, or filled again: taken as it is told.
  page.hear("pages", null);
  page.hear("roster", { b: { handle: "B", lvl: "up", seen: 2 } });
  assert.deepEqual([page.read().roster, page.asked], [{ b: { handle: "B", lvl: "up", seen: 2 } }, 2]);
});

test("an answer about a part that has been told anew meanwhile is history", async () => {
  const page = listening();
  page.all(partsOfOp());
  // The last member leaves and another joins before the hub has answered.
  page.hear("roster", null);
  page.hear("roster", { b: { handle: "B", lvl: "up", seen: 2 } });
  const news = page.news;
  await page.answer(false);
  assert.deepEqual([page.read().roster, page.news], [{ b: { handle: "B", lvl: "up", seen: 2 } }, news]);
  // The owner's own page ends the op, the hub refuses, and every part is put back: nothing was ever missing.
  const owner = listening();
  owner.all(partsOfOp());
  for (const part of PARTS) owner.hear(part, null);
  owner.all(partsOfOp());
  await owner.answer(false);
  assert.deepEqual([owner.read(), owner.asked], [{ ...partsOfOp(), ended: false }, PARTS.length]);
});

test("without meta there is no op, and the page reads whether it ended", async () => {
  for (const ended of [false, true]) {
    const page = listening();
    page.all({});
    assert.deepEqual([page.read(), page.asked], [null, 1], "not before the hub has said which");
    await page.answer(ended);
    assert.deepEqual(page.read(), { ended });
  }
  // An op that lived: its meta goes last of all, and the hub's answer for any part says the same.
  const page = listening();
  page.all(partsOfOp());
  page.hear("meta", null);
  assert.deepEqual(page.read(), { ...partsOfOp(), ended: false });
  await page.answer(true);
  assert.deepEqual(page.read(), { ended: true });
});

test("demoStore: create, watch, edit, join and end, with the fast records of interest only", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const store = demoStore("squad");
  const creating = store.createOp(newOpPlan("platoon"));
  t.mock.timers.tick(5000);
  const code = await creating;
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{12}$/);

  let raw = null;
  let status = null;
  const watch = store.watch(code, (op) => { raw = op; }, (news) => { status = news; });
  await settle();
  assert.deepEqual(status, { offset: 0, connected: true, problem: null });
  assert.equal(raw.meta.by, store.uid);
  assert.deepEqual(members(cleanOp(raw), Date.now()), []);

  await store.setUnit(code, "s1", { name: "First", title: "Rifles" });
  await store.setOpName(code, "Renamed");
  await settle();
  assert.deepEqual([raw.meta.name, raw.units.s1.name, raw.units.s1.title], ["RENAMED", "FIRST", "RIFLES"]);

  const joining = store.simulateJoin(code, "nonce-123");
  t.mock.timers.tick(5000);
  await joining;
  await settle();
  assert.equal(membersWithNonce(cleanOp(raw), "nonce-123")[0], DEMO_ME);
  assert.deepEqual(raw.vitals, {}, "nobody has asked for the fast records");
  watch.setInterest([DEMO_ME]);
  await settle();
  assert.deepEqual(Object.keys(raw.vitals), [DEMO_ME]);
  await store.setAssign(code, DEMO_ME, { unit: "s2" });
  await settle();
  assert.equal(raw.assign[DEMO_ME].unit, "s2");

  await store.endOp(code);
  await settle();
  assert.deepEqual([raw.meta, raw.ended], [undefined, true]);
  raw = null;
  watch.stop();
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(raw, null, "silent after stop");
});

test("demoStore: moving a lead never shows two holders or none", async () => {
  const store = demoStore("company");
  const seen = [];
  const watch = store.watch(store.code, ({ assign }) => seen.push(Object.keys(assign).filter((uid) => assign[uid].lead === "company")), () => {});
  await settle();
  const [before] = seen[0];
  await store.setLead(store.code, DEMO_ME, "company", [before]);
  await settle();
  watch.stop();
  assert.deepEqual(seen, [[before], [DEMO_ME]]);
});

test("demoStore: an unknown code is no op, and has not ended", async () => {
  const seen = [];
  const watch = demoStore("squad").watch(CODE, (raw) => seen.push(raw), () => {});
  await settle();
  watch.stop();
  assert.deepEqual(seen, [{ ended: false, vitals: {} }]);
});

test("demoStore: whoever stops sharing is gone, and can join again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
  const store = demoStore("squad");
  let op = null;
  const watch = store.watch(store.code, (raw) => { op = cleanOp(raw); }, () => {});
  const isHere = async (after) => {
    t.mock.timers.tick(after);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    return Object.hasOwn(op.roster, DEMO_ME);
  };
  assert.equal(await isHere(0), true);
  store.simulateLeave(store.code);
  assert.equal(await isHere(1500), false);
  assert.equal(await isHere(5000), false);
  store.simulateJoin(store.code, "Abcd1234");
  assert.equal(await isHere(3000), true);
  assert.equal(membersWithNonce(op, "Abcd1234")[0], DEMO_ME);
  watch.stop();
});
