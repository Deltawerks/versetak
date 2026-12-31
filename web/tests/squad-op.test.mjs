// What the overlay listens to on the hub, and beside it what the board does; for the board's views see brief.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { demoStore } from "../demo-store.js";
import { DEMO_ME } from "../demo.js";
import { claimKey, cleanOp, members, newOpPlan, parseOpHash } from "../op.js";
import { onlySquad, squadOf } from "../store-rules.js";
import { settle } from "./board-page.mjs";
import { fakePage, hiddenPage } from "./fake-dom.mjs";
import { fakeHub } from "./fake-hub.mjs";

const CODE = "K7QM2XPA9RTD";
const NOW = 1_800_000_000_000;
const INFO = [".info/connected", ".info/serverTimeOffset"];
const slow = (uid) => ({ handle: uid.toUpperCase(), lvl: "up", hb: 5, in_game: true, seen: NOW - 1000 });
/** An op of some people, each with their squad (null for none). `left`: people who are assigned but gone. */
const opOf = (shape, people, left = {}) => {
  const { meta, units } = newOpPlan(shape);
  return {
    meta: { ...meta, by: "owner", created: NOW }, units,
    assign: Object.fromEntries(Object.entries({ ...people, ...left }).filter(([, unit]) => unit).map(([uid, unit]) => [uid, { unit }])),
    roster: Object.fromEntries(Object.keys(people).map((uid) => [uid, slow(uid)])),
    vitals: Object.fromEntries(Object.keys(people).map((uid) => [uid, { hp: 90, seen: NOW - 1000 }])),
    pages: { page: "me" }, claims: { ["k".repeat(32)]: { by: "page", slot: "0" } },
  };
};
const COMPANY = () => opOf("company", { me: "s2", a: "s2", b: "s1", c: "s4", d: null }, { gone: "s2", away: "s1" });
const at = (path) => `ops/${CODE}/${path}`;
const paths = (...list) => [...INFO, ...list.map(at)].sort();
const PLACES = ["meta", "units", "assign", "pages", "claims"];
const PARTS = [...PLACES, "roster"];

/** The overlay on the fake page over the online store, on a stand-in for the hub. */
async function open(t, op) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  let view = null;
  t.after(() => view?.close());
  const page = fakePage(t);
  document.hidden = true; // so that nothing waits for the pace
  const hub = fakeHub(t, { ops: { [CODE]: op } });
  const { createOverlay } = await import("../views/overlay.js");
  view = createOverlay();
  view.open(hub.store, parseOpHash(`#r=${CODE}&me=me&v=ov`));
  await settle();
  return {
    hub, view, page,
    names: () => page("overlay").children.map((line) => line.all("overlay-text")[0].textContent),
    async put(changes, order) {
      hub.put(Object.fromEntries(Object.entries(changes).map(([path, value]) => [/^(assign|roster|vitals)\//.test(path) ? at(path) : path, value])), order);
      await settle();
    },
  };
}

test("the overlay draws live server FPS and personal ping, clears stale readings and keeps teammates separate", async (t) => {
  const op = COMPANY();
  op.roster.me.shard = "s-1";
  const { page, names, put, view } = await open(t, op);
  const bar = page("overlay-network");
  const numbers = () => ["server", "ping"].map(id => {
    const el = page(`overlay-${id}`);
    return [el.textContent, el.dataset.tone];
  });
  assert.equal(bar.hidden, true);
  await put({ "vitals/me": { seen: NOW, sv: 25, ping: 70 } });
  assert.equal(bar.hidden, false);
  assert.deepEqual(numbers(), [["25", ""], ["70", ""]]);
  assert.deepEqual(names(), ["A"]);
  await put({ "vitals/me": { seen: NOW, sv: 7, ping: 290 } });
  assert.deepEqual(numbers(), [["7", "bad"], ["290", "warn"]]);
  await put({ "vitals/me": { seen: NOW, ping: 0 } });
  assert.deepEqual(numbers(), [["—", "missing"], ["0", ""]]);
  await put({ ".info/connected": false });
  assert.equal(bar.hidden, true);
  view.close();
  assert.equal(bar.hidden, true);
});

test("in a company only the player's squad is listened to: slow records of who is assigned, fast ones of who is there", async (t) => {
  const { hub, names } = await open(t, COMPANY());
  assert.deepEqual(names(), ["A"]);
  assert.deepEqual(hub.listening(), paths(...PLACES, "vitals/me", "roster/me", "roster/a", "roster/gone", "vitals/a"));
  assert.deepEqual([...hub.ever].sort(), hub.listening(), "nor was anything else before");
  assert.deepEqual(hub.writes.filter(([path]) => !path.startsWith("log/")), []);
});

const [LINK, NEXT, OTHER] = ["c-aaaaaaaaaaaaaaaa", "c-bbbbbbbbbbbbbbbb", "c-cccccccccccccccc"];
/** Somebody silent, `a`, and somebody new under their callsign, `b`, who is in this squad. `page`: whom the page that made A's links acts for; `link`: the one B joined by. */
function cameBack(shape, unit, { page = "b", link = NEXT } = {}) {
  const op = opOf(shape, { me: "s1", a: "s1", b: unit });
  Object.assign(op.roster.a, { seen: NOW - 200_000, jn: LINK });
  Object.assign(op.roster.b, { handle: "A", id: "new", jn: link });
  delete op.vitals.a;
  op.pages = { page };
  op.claims = { [claimKey(LINK)]: { by: "page", slot: "0" }, [claimKey(NEXT)]: { by: "page", slot: "1" }, [claimKey(OTHER)]: { by: "eve", slot: "0" } };
  return op;
}
/** The squad as the board has it, but for the player: `[callsign, level]`. */
const onBoard = (op) => members(cleanOp(op), NOW).filter(({ uid, unit }) => uid !== "me" && unit === "s1").map(({ handle, level }) => [handle, level]).sort();
const inOverlay = (page) => page("overlay").children.map((line) => [line.all("overlay-text")[0].textContent, line.dataset.level]).sort();

test("a player who came back with a new id is there once in every shape of op, and not at all while the new one is in no squad, as on the board", async (t) => {
  for (const shape of ["squad", "platoon", "company"]) for (const unit of ["s1", null]) await t.test(`${shape}, ${unit}`, async (each) => {
    const op = cameBack(shape, unit);
    const { page, hub } = await open(each, op);
    assert.deepEqual(inOverlay(page), unit || shape === "squad" ? [["A", "up"]] : []);
    assert.deepEqual(inOverlay(page), onBoard(op));
    if (shape !== "squad") assert.ok(hub.listening().includes(at("roster/b")), "without it nobody could tell");
  });
});

test("an impostor under a silent player's callsign is a second row in the overlay too, as on the board", async (t) => {
  for (const shape of ["squad", "platoon", "company"]) for (const how of [{ page: "a", link: OTHER }, { page: "a", link: LINK }]) await t.test(`${shape}, ${how.link}`, async (each) => {
    const op = cameBack(shape, "s1", how);
    const { page } = await open(each, op);
    assert.deepEqual(inOverlay(page), [["A", "offline"], ["A", "up"]]);
    assert.deepEqual(inOverlay(page), onBoard(op));
  });
});

test("somebody who comes back while the overlay shows is there once as soon as their page says so", async (t) => {
  const op = cameBack("company", null, { page: "a" });
  const { page, hub, put } = await open(t, op);
  assert.deepEqual(inOverlay(page), [["A", "offline"]]);
  assert.ok(!hub.ever.has(at("roster/b")));
  await put({ [at("pages/page")]: "b" });
  assert.deepEqual(inOverlay(page), []);
  await put({ "assign/b": { unit: "s1" } });
  assert.deepEqual(inOverlay(page), [["A", "up"]]);
});

test("a device that slept: the overlay shows nobody as current until the hub's time is known", async (t) => {
  const { page, hub, put, view } = await open(t, COMPANY());
  let steady = 1000;
  t.mock.method(performance, "now", () => steady);
  await put({ ".info/serverTimeOffset": 1 }); // measured with that steady clock
  t.mock.timers.setTime(NOW + 300_000);
  view.render();
  await settle();
  assert.deepEqual([hub.connects, inOverlay(page)], [1, [["A", "offline"], ["NO CONNECTION", "warning"]]]);
  await put({ "roster/a": { ...slow("a"), seen: NOW + 300_000 } });
  steady += 3000;
  t.mock.timers.tick(3000);
  await settle();
  assert.deepEqual(inOverlay(page), [["A", "up"]]);
});

test("the demos show each player once in the overlay", async (t) => {
  for (const shape of ["platoon", "company"]) await t.test(shape, async (each) => {
    each.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    let view = null;
    each.after(() => view?.close());
    const page = fakePage(each);
    const { createOverlay } = await import("../views/overlay.js");
    view = createOverlay();
    view.open(demoStore(shape), parseOpHash(`#demo=${shape}&me=${DEMO_ME}&v=ov`));
    await settle();
    const names = page("overlay").children.map((line) => line.all("overlay-text")[0].textContent);
    assert.deepEqual([names.length, new Set(names).size], [8, 8]);
  });
});

test("a platoon is the same", async (t) => {
  const { hub, names } = await open(t, opOf("platoon", { me: "s1", a: "s1", b: "s2", c: null }));
  assert.deepEqual(names(), ["A"]);
  assert.deepEqual(hub.listening(), paths(...PLACES, "vitals/me", "roster/me", "roster/a", "vitals/a"));
});

test("whoever is put into the squad appears, and whoever is moved out goes, with what is listened to", async (t) => {
  const { hub, names, put } = await open(t, COMPANY());
  await put({ "assign/b": { unit: "s2" } });
  assert.deepEqual(names(), ["A", "B"]);
  assert.deepEqual(hub.listening(), paths(...PLACES, "vitals/me", "roster/me", "roster/a", "roster/b", "roster/gone", "vitals/a", "vitals/b"));
  await put({ "assign/a": { unit: "s1" } });
  assert.deepEqual(names(), ["B"]);
  assert.deepEqual(hub.listening(), paths(...PLACES, "vitals/me", "roster/me", "roster/b", "roster/gone", "vitals/b"));
  // Somebody new joins, and is nobody's business until the squad has them.
  await put({ "roster/e": slow("e"), "vitals/e": { hp: 50, seen: NOW } });
  assert.deepEqual(names(), ["B"]);
  assert.ok(!hub.ever.has(at("roster/e")));
  await put({ "assign/e": { unit: "s2" } });
  assert.deepEqual(names(), ["B", "E"]);
  assert.ok(hub.listening().includes(at("vitals/e")));
  assert.deepEqual(["c", "d", "away"].filter((uid) => hub.ever.has(at(`roster/${uid}`)) || hub.ever.has(at(`vitals/${uid}`))), []);
});

test("someone who leaves goes, and is there again when they come back to their squad", async (t) => {
  const { hub, names, put } = await open(t, COMPANY());
  await put({ "roster/a": null, "vitals/a": null });
  assert.deepEqual([names(), hub.listening()], [[], paths(...PLACES, "vitals/me", "roster/me", "roster/a", "roster/gone")]);
  await put({ "roster/gone": slow("gone"), "vitals/gone": { hp: 90, seen: NOW } });
  assert.deepEqual(names(), ["GONE"]);
  assert.ok(hub.listening().includes(at("vitals/gone")));
});

test("the player moves to another squad, and out of every squad: only their own record is left", async (t) => {
  const { hub, names, put } = await open(t, COMPANY());
  await put({ "assign/me": { unit: "s1" } });
  assert.deepEqual([names(), hub.listening()], [["B"], paths(...PLACES, "vitals/me", "roster/me", "roster/b", "roster/away", "vitals/b")]);
  await put({ "assign/me": null });
  assert.deepEqual([names(), hub.listening()], [["PICK YOUR SQUAD ON THE BOARD"], paths(...PLACES, "roster/me")]);
  await put({ "roster/me": null });
  assert.deepEqual(names(), [], "a player who is not in the op is told nothing");
});

test("an op that is one squad: everyone, by the same paths as on the board", async (t) => {
  const { hub, names, put } = await open(t, opOf("squad", { me: null, a: null, b: "s1" }));
  assert.deepEqual(names(), ["A", "B"]);
  assert.deepEqual(hub.listening(), paths(...PARTS, "vitals/me", "vitals/a", "vitals/b"));
  await put({ "roster/c": slow("c") });
  assert.deepEqual(names(), ["A", "B", "C"]);
  assert.ok(hub.listening().includes(at("vitals/c")));
});

test("an op that ends leaves nothing and is told as ended, in whatever order its parts go; before that nothing false is told", async (t) => {
  for (const shape of ["squad", "company"]) {
    for (const [name, order] of Object.entries({ forth: (all) => all, back: (all) => all.toReversed(), "assign first": (all) => all.toSorted((a, b) => b.endsWith("assign") - a.endsWith("assign")) })) {
      await t.test(`${shape}, ${name}`, async (each) => {
        each.mock.timers.enable({ apis: ["setTimeout"] });
        hiddenPage(each);
        const hub = fakeHub(each, { ops: { [CODE]: { ...COMPANY(), ...(shape === "squad" && opOf("squad", { me: null, a: null })) } } });
        const told = [];
        const watching = hub.store.watchSquad(CODE, "me", (raw) => told.push(raw), () => {});
        await settle();
        const { units, assign } = told.at(-1);
        const before = told.length;
        hub.put({ [`ops/${CODE}`]: null, [`ended/${CODE}`]: true }, order);
        await settle();
        assert.equal(told.at(-1).ended, true);
        assert.equal(told.at(-1).meta, undefined);
        for (const raw of told.slice(before).filter(({ meta }) => meta)) assert.deepEqual([raw.units, raw.assign], [units, assign]);
        watching.stop();
        assert.deepEqual(hub.listening(), []);
      });
    }
  }
});

test("a view that closes while news is under way listens to nothing afterwards", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  hiddenPage(t);
  const hub = fakeHub(t, { ops: { [CODE]: COMPANY() } });
  const watching = hub.store.watchSquad(CODE, "me", () => {}, () => {});
  await settle();
  hub.put({ [at("assign")]: null }); // a part goes, and the store asks whether the op has ended
  watching.stop(); // the view closes before the answer is there
  await settle();
  assert.deepEqual(hub.listening(), []);
});

test("the overlay of an op that ends is empty, and nobody is listened to any more", async (t) => {
  const { hub, names, put } = await open(t, COMPANY());
  await put({ [`ops/${CODE}`]: null, [`ended/${CODE}`]: true });
  assert.deepEqual([names(), hub.listening()], [[], paths(...PLACES)]);
});

test("the connection is told as before", async (t) => {
  const { names, put } = await open(t, COMPANY());
  await put({ ".info/connected": false });
  assert.deepEqual(names(), ["NO CONNECTION", "A"]);
  await put({ ".info/connected": true });
  t.mock.timers.tick(3000);
  await settle();
  assert.deepEqual(names(), ["A"]);
});

test("the first news has the whole squad; nobody comes in one by one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  hiddenPage(t);
  const op = COMPANY();
  const told = [];
  const hub = fakeHub(t, { ops: { [CODE]: op } });
  const watching = hub.store.watchSquad(CODE, "me", (raw) => told.push(raw), () => {});
  watching.setInterest(["a", "b"]);
  await settle();
  assert.deepEqual(Object.keys(told[0].roster), ["me", "a"]);
  assert.deepEqual(told.at(-1), { meta: op.meta, units: op.units, assign: op.assign, pages: op.pages, claims: op.claims, ended: false, roster: { me: slow("me"), a: slow("a") }, vitals: { a: op.vitals.a } });
  assert.ok(!hub.ever.has(at("vitals/b")), "asked for, but not of the squad");
  watching.stop();
});

test("the board's watch listens to everyone's brief record and to the slow and fast records it asks for, and hands over all of it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const BOARD = [...PLACES, "brief"];
  const LINGER_MS = 5000;
  hiddenPage(t);
  for (const given of [COMPANY(), opOf("platoon", { me: "s1", b: "s2" })]) {
    const { roster } = given;
    const op = { ...given, brief: roster, assign: given.assign && Object.fromEntries(Object.entries(given.assign).filter(([uid]) => roster[uid])), pages: { page: "me" } };
    const hub = fakeHub(t, { ops: { [CODE]: op } });
    const told = [];
    const watching = hub.store.watch(CODE, (raw) => told.push(raw), () => {});
    await settle();
    assert.deepEqual(hub.listening(), paths(...BOARD));
    assert.deepEqual(told.at(-1), { ...op, roster: {}, vitals: {}, ended: false, whole: false, ghosts: [] });
    watching.setDetail(["b"]);
    watching.setInterest(["me", "b"]);
    await settle();
    assert.deepEqual(hub.listening(), paths(...BOARD, "roster/b", "vitals/me", "vitals/b"));
    assert.deepEqual(told.at(-1).roster, { b: roster.b });
    assert.deepEqual(told.at(-1).vitals, { me: op.vitals.me, b: op.vitals.b });
    watching.setDetail([]);
    watching.setInterest(["b"]);
    t.mock.timers.tick(LINGER_MS);
    await settle();
    assert.deepEqual(hub.listening(), paths(...BOARD, "vitals/b"));
    assert.equal(hub.ever.size, INFO.length + BOARD.length + 3);
    watching.stop();
    assert.deepEqual(hub.listening(), []);
  }
});

test("who is in the squad: a squad without a platoon and a unit that is none are no squad", () => {
  const op = COMPANY();
  assert.deepEqual(squadOf(op, "me"), ["me", "a", "gone"]);
  assert.deepEqual(squadOf(op, "d"), ["d"]);
  assert.deepEqual(squadOf(op, "constructor"), ["constructor"]);
  assert.deepEqual(squadOf({ ...op, assign: { me: { unit: "s99" }, a: { unit: "s99" } } }, "me"), ["me"]);
  assert.equal(squadOf(opOf("squad", { me: null }), "me"), null);
});

test("the demo hands the overlay what it would have online: the player's squad only", async () => {
  assert.deepEqual(onlySquad({ ended: true }, "me"), { ended: true });
  for (const shape of ["squad", "platoon", "company"]) {
    const store = demoStore(shape);
    const told = {};
    const all = store.watch(store.code, (raw) => { told.all = raw; }, () => {});
    const squad = store.watchSquad(store.code, DEMO_ME, (raw) => { told.squad = raw; }, () => {});
    await settle();
    all.stop();
    squad.stop();
    const { assign } = told.all;
    const roster = told.all.brief ?? told.all.roster;
    const mine = Object.keys(roster).filter((uid) => shape === "squad" || assign[uid]?.unit === assign[DEMO_ME].unit);
    assert.deepEqual(Object.keys(told.squad.roster), mine);
    if (shape !== "squad") assert.ok(mine.length < Object.keys(roster).length);
  }
});
