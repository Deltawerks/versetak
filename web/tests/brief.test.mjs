// The board on brief records: which slow records each view loads, what is shown of whom without one, and who is on an older program.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boardOp } from "../board-op.js";
import { demoStore } from "../demo-store.js";
import { DEMO_LOOP_SECS, DEMO_ME, demoOp } from "../demo.js";
import { FLEETS, fleetOp } from "../demo-fleet.js";
import { debriefStep, newDebrief } from "../debrief.js";
import { pipFill, pipText } from "../echelon.js";
import {
  BRIEF, DEMOS, casualties, claimKey, cleanOp, companySummary, detailInterest, earlierSelves, members, membersWithNonce, newOpPlan, parseOpHash, platoonSummary, ride, squadSummary,
} from "../op.js";
import { personCard } from "../person.js";
import { onlyDetail } from "../store-rules.js";
import { recallInTab, remember, rememberInTab } from "../memory.js";
import { aloneNames, forgetNames, mergeNames, readNames, stepNames } from "../names.js";
import { pinned } from "../you.js";
import { openBoard, settle } from "./board-page.mjs";
import { fakePage, hiddenPage, shown } from "./fake-dom.mjs";
import { fakeHub } from "./fake-hub.mjs";

const CODE = "K7QM2XPA9RTD";
const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
/** How long a listener outlives its use, and how long the hub is left alone after a question. */
const REST = 5000;
const at = (path) => `ops/${CODE}/${path}`;
const PARTS = ["meta", "units", "assign", "brief", "pages", "claims"];
const slowOf = (uid, more = {}) => ({ handle: uid.toUpperCase(), lvl: "up", hb: 5, in_game: true, shard: "s-1", ver: "0.2.7", loco: "on_foot", place: ["Stanton", "Daymar"], seen: NOW - 1000, ...more });
const briefOf = (slow) => ({ ...Object.fromEntries(Object.entries(slow).filter(([key]) => BRIEF.includes(key))), ...(slow.place && { pl: slow.place.at(-1) }) });

/** An op on the hub. `people`: `[squad or null, what differs in the slow record]` by uid; those in `old` have no brief record. */
function opOf(shape, people, old = []) {
  const { meta, units } = newOpPlan(shape, { platoons: 2, squadsPerPlatoon: 2 });
  const each = (value) => Object.fromEntries(Object.entries(people).map(([uid, person]) => [uid, value(uid, person)]));
  const roster = each((uid, [, more]) => slowOf(uid, more));
  return {
    meta: { ...meta, by: "owner", created: NOW }, units, roster,
    assign: Object.fromEntries(Object.entries(people).filter(([, [unit]]) => unit).map(([uid, [unit]]) => [uid, { unit }])),
    brief: Object.fromEntries(Object.entries(roster).filter(([uid]) => !old.includes(uid)).map(([uid, slow]) => [uid, briefOf(slow)])),
    vitals: each(() => ({ hp: 90, seen: NOW - 1000 })),
  };
}
/** Two platoons of two squads: s1 and s2, s3 and s4. */
const PEOPLE = () => ({ me: ["s1"], a: ["s1"], b: ["s2"], c: ["s3"], d: ["s4"], loose: [null] });

/** The board on the fake page over the online store, on a stand-in for the hub. */
async function open(t, op, address = "", { idsFail = null } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  let board = null;
  t.after(() => {
    board?.close();
    t.mock.timers.tick(60_000);
  });
  const page = fakePage(t);
  document.hidden = true; // so that nothing waits for the pace
  globalThis.location = { hash: "" };
  globalThis.history = { replaceState() {} };
  t.after(() => { delete globalThis.location; delete globalThis.history; });
  const hub = Object.assign(fakeHub(t, { ops: { [CODE]: op } }), { idsFail });
  const { createBoard } = await import("../board.js");
  const nothing = () => {};
  const heard = { down: 0 };
  board = createBoard({
    settings: { layout: "board", alert: false, tones: false, threshold: 40 }, sound: { playDown() { heard.down += 1; }, playLow: nothing, playVoice: nothing },
    openSettings: nothing, site: "https://example.test", leave: nothing, setLayout: nothing, keep: nothing, forget: nothing,
  });
  const go = async (view) => {
    board.open(hub.store, parseOpHash(`#r=${CODE}${view}`));
    await settle();
  };
  const under = (part) => hub.listening().filter((path) => path.startsWith(at(`${part}/`))).map((path) => path.split("/").at(-1));
  await go(address);
  return {
    hub, page, board, go, heard, slow: () => under("roster"), fast: () => under("vitals"),
    async put(changes) {
      hub.put(Object.fromEntries(Object.entries(changes).map(([path, value]) => [at(path), value])));
      await settle();
    },
    async wait(ms) {
      t.mock.timers.tick(ms);
      await settle();
    },
  };
}

// ---- what is listened to ----

const EVERYONE = ["a", "b", "c", "d", "loose", "me"];
const FALLEN = { ...PEOPLE(), c: ["s3", { lvl: "down", hb: 0, st_at: NOW - 40_000 }], d: ["s4", { lvl: "dead", hb: 0 }] };
for (const [shape, view, people, wanted] of [
  ["platoon", "s1", { me: ["s1"], a: ["s1"], b: ["s2"], loose: [null] }, ["a", "me"]],
  ["platoon", "s2", { me: ["s1"], a: ["s1"], b: ["s2"], loose: [null] }, ["b", "me"]],
  ["platoon", "p1", { me: ["s1"], a: ["s1"], b: ["s2"], loose: [null] }, ["a", "b", "loose", "me"]],
  ["platoon", "fl", { me: ["s1"], a: ["s1"], b: ["s2"], loose: [null] }, ["a", "b", "loose", "me"]],
  ["company", "s1", PEOPLE(), ["a", "me"]],
  ["company", "s3", PEOPLE(), ["c", "me"]],
  ["company", "p1", PEOPLE(), ["a", "b", "me"]],
  ["company", "p2", PEOPLE(), ["c", "d", "me"]],
  ["company", "co", PEOPLE(), ["me"]],
  ["company", "co", FALLEN, ["me"]],
  ["company", "fl", PEOPLE(), EVERYONE],
]) {
  test(`a ${shape} op at ${view}${people === FALLEN ? " with two fallen" : ""}: all brief records and the slow ones of ${wanted.join(", ")}`, async (t) => {
    const { hub, slow } = await open(t, opOf(shape, people), `&me=me&v=${view}`);
    assert.deepEqual(slow(), wanted);
    assert.deepEqual(hub.listening().filter((path) => path.split("/").length === 3), PARTS.map(at).sort());
    assert.ok(!hub.ever.has(at("roster")) && !hub.ever.has(at("vitals")), "never a whole one");
    // When it opens nobody is known, and then whoever has a place; the view adds its own.
    assert.deepEqual([...hub.ever].filter((path) => path.startsWith(at("roster/"))).map((path) => path.split("/").at(-1)).sort(), wanted);
  });
}

test("a view that is left lets go of whom it showed, and closing the board of everything", async (t) => {
  const { hub, go, slow, put, board, wait } = await open(t, opOf("company", PEOPLE()), "&me=me&v=fl");
  assert.deepEqual(slow(), EVERYONE);
  await go("&v=p2");
  assert.deepEqual(slow(), EVERYONE, "not at once");
  await wait(REST);
  assert.deepEqual(slow(), ["c", "d", "me"]);
  await go("&v=co");
  await wait(REST);
  assert.deepEqual(slow(), ["me"]);
  await put({ "assign/c": { unit: "s3", lead: "squad" } });
  assert.deepEqual(slow(), ["c", "me"]);
  await put({ "assign/c": { unit: "s3" } });
  await wait(REST);
  assert.deepEqual(slow(), ["me"]);
  board.close();
  assert.deepEqual(hub.listening(), []);
});

const SHIP = "Anvil Carrack : C";
const PILOT = { ship: SHIP, loco: "seated", crew: "pilot", veh: "spaceship", qt: { n: "Carrack", state: "traveling", dest: "Hurston", eta: NOW + 42_000 } };
const FLYING = () => ({ me: ["s1", { ship: SHIP }], a: ["s1", { ship: SHIP }], b: ["s2"], c: ["s3", PILOT], d: ["s4", { ship: "Sabre : D", loco: "seated", crew: "pilot" }] });

test("the company loads each squad's leader and whoever flies a squad's ship, and of these the fast record of the pilots", async (t) => {
  const op = opOf("company", { ...FLYING(), e: ["s4"], f: ["s4"] });
  op.assign.b.lead = "squad";
  op.vitals.c = { hp: 90, seen: NOW - 1000, al: { h: 1 } };
  const { page, slow, fast, put, wait } = await open(t, op, "&me=me&v=co");
  assert.deepEqual([slow(), fast()], [["b", "c", "d", "me"], ["c", "d", "me"]]);
  const alpha = page("company").all("tile")[0];
  const says = () => ["ready", "alert", "tile-calm"].map((name) => alpha.all(name)[0].textContent);
  assert.deepEqual(says(), ["QUANTUM 0:42", "UNDER FIRE", "Daymar"]);
  // The two records come one after the other, in either order, and what is loaded does not change what is asked for.
  await put({ "brief/c/crew": null, "brief/c/ship": null, "brief/c/loco": "on_foot", "brief/c/seen": NOW });
  await wait(REST);
  assert.deepEqual([slow(), says()], [["b", "d", "me"], ["AT SHIP", "", "Daymar"]]);
  await put({ "brief/c/crew": "pilot", "brief/c/ship": SHIP, "brief/c/loco": "seated", "brief/c/seen": NOW + 1 });
  assert.deepEqual([slow(), says()[0]], [["b", "c", "d", "me"], "QUANTUM 0:37"]);
});

test("a folded squad beside the one in view keeps its chip and alarm: its pilot is loaded, and nobody else of it", async (t) => {
  const op = opOf("company", { me: ["s2"], a: ["s1", { ship: SHIP }], x: ["s1", { ship: SHIP }], c: ["s3", PILOT], d: ["s4"] });
  op.vitals.c = { hp: 90, seen: NOW - 1000, al: { m: 1 } };
  const { page, slow } = await open(t, op, "&me=me&v=s2");
  assert.deepEqual(slow(), ["c", "me"]);
  const [, alpha] = page("squads").all("squad-block");
  assert.deepEqual([alpha.all("squad-name")[0].textContent, alpha.all("ready")[0].textContent, alpha.all("alert")[0].textContent], ["ALPHA", "QUANTUM 0:42", "MISSILE"]);
});

test("ORG loads everyone while it is open, and a person's card them and their squad", async (t) => {
  const { page, slow, wait } = await open(t, opOf("company", { ...PEOPLE(), e: ["s3"] }), "&me=me&v=co");
  page("org-open").click();
  await settle();
  assert.deepEqual(slow(), [...EVERYONE, "e"].sort());
  page("org").close();
  await wait(REST);
  assert.deepEqual(slow(), ["me"]);
  page("company").all("pip").find((pip) => pip.getAttribute("aria-label").startsWith("C:")).click();
  await settle();
  assert.deepEqual(slow(), ["c", "e", "me"]);
  page("person").close();
  await wait(REST);
  assert.deepEqual(slow(), ["me"]);
});

test("somebody outside beside a flown ship: the summary says AT SHIP, with nobody of the squad loaded", () => {
  const people = { a: ["s1", { ship: SHIP }], b: ["s1", { ship: SHIP }], c: ["s1", { ...PILOT, qt: undefined }] };
  const chip = (op, uids) => squadSummary(cleanOp(onlyDetail(op, uids)), "s1", NOW, null).readiness.kind;
  assert.equal(chip(opOf("company", people), []), "ABOARD");
  people.b[1] = { ship: SHIP, loco: "eva" };
  for (const uids of [[], ["c"], ["a", "b", "c"]]) assert.equal(chip(opOf("company", people), uids), "AT SHIP");
});

test("someone who goes down is heard once, by their brief record alone and by both, in either order", async (t) => {
  for (const [name, view, paths] of [
    ["the brief one alone", "co", [["brief"]]], ["both at once", "s1", [["brief", "roster"]]],
    ["the brief one first", "s1", [["brief"], ["roster"]]], ["the slow one first", "s1", [["roster"], ["brief"]]],
  ]) await t.test(name, async (each) => {
    const { put, heard, wait } = await open(each, opOf("company", { me: ["s1"], a: ["s1"] }), `&me=me&v=${view}`);
    let seen = NOW;
    const change = async (lvl) => {
      for (const parts of paths) {
        seen += 10;
        await put(Object.fromEntries(parts.flatMap((part) => [[`${part}/a/lvl`, lvl], [`${part}/a/seen`, seen]])));
      }
    };
    await change("down");
    assert.equal(heard.down, 1);
    await change("dead");
    assert.equal(heard.down, 1, "death after a down is silent");
    await change("up");
    await change("dead");
    assert.equal(heard.down, 1, "a direct death is silent too");
    await change("up");
    await change("down");
    assert.equal(heard.down, 1, "not twice in ten seconds");
    await change("up");
    await wait(10_000);
    await change("down");
    assert.equal(heard.down, 2, "and once more the next time");
  });
});

test("whoever flies the ship of someone in view is found by the brief records, from another squad and without owning it", () => {
  const people = FLYING();
  for (const uid of ["me", "a", "c"]) people[uid][1] = { ...people[uid][1], ship: "Anvil Carrack : SOMEBODY" };
  const op = opOf("company", people);
  const loaded = (uids) => cleanOp(onlyDetail(op, uids));
  for (const uids of [[], ["a", "me"], ["a", "c", "me"]]) assert.deepEqual(detailInterest(loaded(uids), { kind: "squad", id: "s1" }, "me", NOW), ["a", "c", "me"]);
  const clean = loaded(["a", "c", "me"]);
  const everyone = members(clean, NOW);
  assert.equal(everyone.find(({ uid }) => uid === "a").where.text, "ABOARD Anvil Carrack");
  assert.equal(ride(everyone.filter(({ unit }) => unit === "s1"), everyone, "me", NOW).pilot, "C");
});

// ---- from brief records alone ----

test("the counts, the boxes, who is down and since when, the names, the shards and your own player need brief records only", () => {
  for (const script of ["platoon", "company", "full-company"]) for (let secs = 0; secs < DEMO_LOOP_SECS; secs += 11) {
    const now = NOW + secs * 1000;
    const raw = demoOp(script, now, NOW);
    const whole = cleanOp(raw);
    const view = { kind: script === "platoon" ? "platoon" : "company" };
    const op = cleanOp(onlyDetail(raw, []));
    assert.ok(Object.values(op.roster).every(({ brief }) => brief));
    assert.deepEqual(earlierSelves(op), earlierSelves(whole));
    const read = (each) => {
      const summary = view.kind === "platoon" ? platoonSummary(each, "p1", now, DEMO_ME) : companySummary(each, now, DEMO_ME);
      return {
        strength: summary.strength, shards: summary.shards, leader: summary.leader,
        squads: (summary.platoons ?? [summary]).flatMap(({ squads }) => squads).map(({ leader, strength, exceptions }) => ({ leader, strength, exceptions })),
        boxes: summary.views.map((member) => [member.uid, member.level, pipFill(member), member.level === "notingame" ? "" : pipText(member)]),
        down: casualties(summary.views, each).down,
        me: membersWithNonce(each, raw.roster[DEMO_ME].jn),
        places: (summary.platoons ?? [summary]).flatMap(({ squads }) => squads).map(({ place }) => place),
        names: Object.entries(stepNames(null, each.roster, now, true).players).map(([uid, { names }]) => [uid, names]).sort(),
        alone: Object.keys(each.roster).filter(aloneNames(each.roster, null).isAlone),
      };
    };
    assert.deepEqual(read(op), read(whole), `${script} at ${secs} s`);
  }
});

test("the earlier self of someone who came back under a new identity is hidden, both known from brief records alone", () => {
  const [before, after] = ["c-aaaaaaaaaaaaaaaa", "c-bbbbbbbbbbbbbbbb"];
  const claims = { [claimKey(before)]: { by: "page", slot: "0" }, [claimKey(after)]: { by: "page", slot: "1" } };
  const earlier = { handle: "Kestrel", lvl: "up", seen: NOW - 100_000, jn: before };
  const later = { handle: "KESTREL", lvl: "up", id: "new", seen: NOW - 1000, jn: after };
  const read = (part, before, after) => {
    const op = cleanOp({ ...newOpPlan("company"), assign: { before: { unit: "s1" }, after: { unit: "s1" } }, pages: { page: "after" }, claims, [part]: { before, after } });
    const { views, strength } = companySummary(op, NOW, null);
    return [views.map(({ uid }) => uid), strength.text, [...earlierSelves(op)]];
  };
  for (const part of ["brief", "roster"]) {
    assert.deepEqual(read(part, earlier, later), [["after"], "1/1", ["before"]], part);
    assert.deepEqual(read(part, earlier, { ...later, id: undefined })[0], ["after", "before"], `${part}: a callsign proves nothing`);
    assert.deepEqual(read(part, { ...earlier, seen: NOW - 80_000 }, later)[0], ["after", "before"], `${part}: it has not missed a refresh`);
  }
});

test("what only the slow record says is not told of someone without it, neither as unknown nor of their squad", () => {
  const ct = { id: "1", t: "ESCORT", n: 1, m: 3 };
  const op = opOf("company", { a: ["s1", { ship: SHIP, ct }], b: ["s1", { ship: SHIP, ct }] });
  const summary = (uids) => squadSummary(cleanOp(onlyDetail(op, uids)), "s1", NOW, null);
  const part = summary(["a"]);
  assert.deepEqual([part.mission, part.readiness.kind, part.place], [null, "AT SHIP", "Daymar"], "nobody leads, so what A tracks need not be the squad's");
  op.assign.a.lead = "squad";
  assert.deepEqual([summary(["a"]).mission.title, summary(["a"]).mission.of, summary(["b"]).mission], ["ESCORT", null, null]);
  delete op.assign.a.lead;
  const whole = summary(["a", "b"]);
  assert.deepEqual([whole.mission.title, whole.mission.of, whole.readiness.kind, whole.place], ["ESCORT", 2, "AT SHIP", "Daymar"]);
  const card = (uids) => {
    const clean = cleanOp(onlyDetail(op, uids));
    const everyone = members(clean, NOW);
    return personCard({ op: clean, everyone, row: { view: everyone[0], trace: "" }, meUid: null, now: NOW }).mission.whose;
  };
  assert.deepEqual([card(["a"]), card(["a", "b"])], ["", "the squad's mission"]);
});

test("how someone is comes from the newer record, also what has gone from it; who they are never comes from a brief one", () => {
  const slow = slowOf("a", { lvl: "down", st_at: NOW - 5000, seen: NOW - 2000 });
  const read = (brief) => cleanOp({ ...opOf("squad", {}), roster: { a: slow }, brief: { a: brief } }).roster.a;
  const newer = read({ handle: "A", lvl: "up", seen: NOW - 1000 });
  assert.deepEqual([newer.lvl, newer.st_at, newer.place, newer.brief], ["up", undefined, ["Stanton", "Daymar"], undefined]);
  assert.equal(read({ handle: "A", lvl: "up", seen: NOW - 3000 }).lvl, "down");
  const other = read({ handle: "SOMEBODY ELSE", lvl: "up", jn: "c-aaaaaaaaaaaaaaaa", id: "new", seen: NOW });
  assert.deepEqual([other.handle, other.jn, other.id], ["A", "", undefined]);
});

test("the debrief has the place of someone who goes down wherever they are, from the brief record", () => {
  const op = (lvl) => cleanOp(onlyDetail(opOf("company", { a: ["s1", { lvl }] }), []));
  const state = debriefStep(debriefStep(newDebrief(NOW), op("up"), NOW), op("down"), NOW + 1000);
  assert.deepEqual(state.events, [{ at: NOW + 1000, kind: "down", handle: "A", squad: "ALPHA", place: "Daymar", by: "member a" }]);
});

// ---- older programs ----

const pips = (page) => page("company").all("pip").map((pip) => pip.getAttribute("aria-label").split(":")[0]).sort();

test("someone on an older program is found by the list of ids, there from the first look, and shown in every view", async (t) => {
  const { hub, page, slow, go } = await open(t, opOf("company", { me: ["s1"], c: ["s3"], old: [null] }, ["old"]), "&me=me&v=co");
  assert.deepEqual(hub.asked, [at("roster")]);
  assert.deepEqual([pips(page), slow()], [["C", "ME", "OLD"], ["me", "old"]]);
  await go("&v=p1");
  assert.deepEqual(slow(), ["me", "old"]);
  await go("&v=fl");
  assert.deepEqual(page("fleet").all("pip").length, 3);
});

test("a whole op on older programs looks as it did", async (t) => {
  const people = { me: ["s1"], a: ["s1"], c: ["s3"] };
  const { page, slow } = await open(t, opOf("company", people, Object.keys(people)), "&v=co");
  assert.deepEqual([pips(page), slow()], [["A", "C", "ME"], ["a", "c", "me"]]);
  assert.ok(page("company").all("tile-calm").some(({ textContent }) => textContent === "Daymar"));
});

test("whoever joins later on an older program comes with the next list, or as soon as they have a place in the op", async (t) => {
  const { hub, page, put, wait, slow } = await open(t, opOf("company", { me: ["s1"] }), "&v=co");
  await put({ "roster/late": slowOf("late"), "roster/placed": slowOf("placed") });
  assert.deepEqual(pips(page), ["ME"]);
  await put({ "assign/placed": { unit: "s2" } });
  assert.deepEqual(pips(page), ["ME", "PLACED"]);
  await wait(MINUTE);
  assert.equal(hub.asked.length, 2);
  assert.deepEqual(pips(page).filter((name) => name !== "ME"), ["LATE", "PLACED"]);
  // They come back with a new program: the brief record is enough.
  await put({ "brief/late": briefOf(slowOf("late")) });
  await wait(REST);
  assert.ok(!slow().includes("late") && pips(page).includes("LATE"));
});

test("while somebody is expected by this page the hub is asked often, and then no more", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  hiddenPage(t);
  t.mock.method(performance, "now", () => Date.now());
  const hub = fakeHub(t, { ops: { [CODE]: opOf("company", { me: [null] }) } });
  const watching = hub.store.watch(CODE, () => {}, () => {});
  await settle();
  const asked = async (ms) => {
    const before = hub.asked.length;
    for (let i = 0; i < ms / 5000; i += 1) {
      t.mock.timers.tick(5000);
      await settle();
    }
    return hub.asked.length - before;
  };
  watching.expect(true);
  assert.equal(await asked(20_000), 4);
  watching.expect(false);
  assert.equal(await asked(20_000), 0);
  watching.expect(true);
  assert.ok(await asked(120_000) >= 23);
  assert.equal(await asked(60_000), 1, "not for ever: only the turn");
  watching.stop();
  assert.equal(await asked(5 * MINUTE), 0);
});

for (const idsFail of ["refused", "offline", "silent"]) {
  test(`the list of ids ${idsFail}: the board goes on with what it has, says nothing, and asks again after 5, 10, 20 seconds and then once a minute`, async (t) => {
    const { hub, page, wait } = await open(t, opOf("company", { me: ["s1"], old: [null] }, ["old"]), "&v=co", { idsFail });
    if (idsFail === "silent") await wait(3000);
    assert.deepEqual(pips(page), ["ME"]);
    assert.deepEqual([page("toast").textContent, page("company").hidden], ["", false]);
    assert.equal(hub.asked.length, 1);
    // A silent hub is given up after 10 seconds.
    const limit = idsFail === "silent" ? 10_000 : 0;
    if (limit) await wait(limit - 3000);
    for (const [i, secs] of [5, 10, 20, 40, 60, 60].entries()) {
      await wait(secs * 1000 - 1);
      assert.equal(hub.asked.length, i + 1);
      await wait(1);
      assert.equal(hub.asked.length, i + 2, `after ${secs} s`);
      if (limit) await wait(limit);
    }
    hub.idsFail = null;
    await wait(MINUTE);
    assert.ok(pips(page).includes("OLD"));
  });
}

// ---- an op that ends ----

test("an op that ends, in whatever order its records go: nobody is told gone before the page is told that it ended", async (t) => {
  const orders = { forth: (all) => all, back: (all) => all.toReversed(), "records first": (all) => all.toSorted((a, b) => b.includes("/roster/") - a.includes("/roster/")) };
  for (const [name, order] of Object.entries(orders)) {
    await t.test(name, async (each) => {
      each.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
      hiddenPage(each);
      const hub = fakeHub(each, { ops: { [CODE]: opOf("company", { ...PEOPLE(), old: [null] }, ["old"]) } });
      const told = [];
      const watching = hub.store.watch(CODE, (raw) => told.push(raw), () => {});
      watching.setDetail(["me", "a"]);
      await settle();
      const { roster } = told.at(-1);
      assert.deepEqual(Object.keys(roster).sort(), ["a", "me", "old"]);
      const before = told.length;
      hub.put({ [`ops/${CODE}`]: null, [`ended/${CODE}`]: true }, order);
      await settle();
      assert.equal(told.at(-1).ended, true);
      for (const raw of told.slice(before).filter(({ meta }) => meta)) assert.deepEqual(raw.roster, roster);
      watching.stop();
      assert.deepEqual(hub.listening(), []);
    });
  }
});

test("someone who leaves an op that lives goes, on an older program as well", async (t) => {
  const { page, put } = await open(t, opOf("company", { ...PEOPLE(), old: [null] }, ["old"]), "&me=me&v=co");
  await put({ "roster/old": null });
  await put({ "roster/c": null, "brief/c": null });
  await put({ "brief/a": null, "roster/a": null });
  assert.deepEqual(pips(page), ["B", "D", "LOOSE", "ME"]);
});

// ---- who somebody is, and whom the op may go to: slow records only ----

const NONCE = "c-AAAAAAAAAAAAAAAA";
/** An op that this page's player may join: the page has made the link's nonce. */
function linkedOp(people, old) {
  const op = opOf("company", { x: ["s1"], ...people }, old);
  op.claims = { [claimKey(NONCE)]: { by: "page", slot: "0" } };
  remember(`vt.nonce.${CODE}`, JSON.stringify({ nonce: NONCE, seen: false, owner: null }));
  remember(`vt.me.${CODE}`, null);
  return op;
}
const pins = (hub) => hub.writes.filter(([, fields]) => "pages/page" in fields).map(([, fields]) => fields["pages/page"]);
const forget = (t) => t.after(() => { for (const name of ["nonce", "me", "names"]) remember(`vt.${name}.${CODE}`, null); });

test("the page acts for the one whose slow record carries its nonce, with everyone loaded for that moment only", async (t) => {
  forget(t);
  const { hub, slow, put, wait } = await open(t, linkedOp({ c: ["s3"] }), "&v=co");
  assert.deepEqual([slow(), pins(hub)], [[], []], "an unused link loads nobody");
  const mine = slowOf("mine", { jn: NONCE });
  await put({ "roster/mine": mine, "brief/mine": briefOf(mine) });
  assert.deepEqual(pins(hub), [], "not before a new list");
  await wait(REST);
  assert.deepEqual([pins(hub), hub.asked.length, slow()], [["mine"], 2, ["c", "mine", "x"]]);
  await wait(REST);
  assert.deepEqual(slow(), ["mine"]);
});

test("a brief record with somebody's nonce never makes them this page's player", async (t) => {
  forget(t);
  const op = linkedOp({ thief: ["s2"], stranger: ["s2"] });
  op.brief.thief.jn = NONCE; // their slow record says otherwise
  op.brief.thief.seen = NOW;
  op.brief.stranger.jn = NONCE;
  delete op.roster.stranger;
  const { hub, page, board, wait } = await open(t, op, "&v=co");
  board.render();
  await settle();
  assert.deepEqual([pins(hub), pips(page)], [[], ["THIEF", "X"]]);
  const mine = slowOf("mine", { jn: NONCE });
  hub.put({ [at("roster/mine")]: mine, [at("brief/mine")]: briefOf(mine) });
  await wait(REST);
  assert.deepEqual(pins(hub), ["mine"], "nor do they stand in the way of the one who is");
});

test("pages that point at a player known by a brief record alone act for nobody", () => {
  const raw = demoOp("platoon", NOW, NOW);
  assert.deepEqual([pinned(cleanOp(onlyDetail(raw, [])), raw.meta.by), pinned(cleanOp(onlyDetail(raw, [DEMO_ME])), raw.meta.by)], [null, DEMO_ME]);
});

test("two slow records with the nonce, one of them known only by the list: unclear, and the page acts for nobody", async (t) => {
  forget(t);
  const { hub, page, put, wait } = await open(t, linkedOp({}), "&v=co");
  const copy = slowOf("copy", { jn: NONCE });
  // The true one is on an older program, and the list the page has is from before they came.
  await put({ "roster/mine": slowOf("mine", { jn: NONCE }), "roster/copy": copy, "brief/copy": briefOf(copy) });
  await wait(REST);
  assert.deepEqual(pins(hub), []);
  assert.equal(page("waiting").open, true, "it says that it could not tell");
});

test("without a list the page acts for nobody, and tries again", async (t) => {
  forget(t);
  const { hub, put, wait } = await open(t, linkedOp({}), "&v=co");
  hub.idsFail = "refused";
  const mine = slowOf("mine", { jn: NONCE });
  await put({ "roster/mine": mine, "brief/mine": briefOf(mine) });
  assert.deepEqual(pins(hub), []);
  hub.idsFail = null;
  await wait(REST);
  await put({ "meta/name": "SECOND" });
  await wait(REST);
  assert.deepEqual(pins(hub), ["mine"]);
});

/** An op of this page's, with A who joined from a page of their own, and X. */
function ownedOp(more = {}, old = []) {
  const op = opOf("company", { a: ["s1", { handle: "KESTREL", jn: NONCE }], x: ["s3"], ...more }, old);
  op.meta.by = "page";
  op.claims = { [claimKey(NONCE)]: { by: "other", slot: "0" } };
  op.pages = { other: "a" };
  return op;
}
const handOver = (page) => page("org-people").all("org-hand-over").filter(({ hidden }) => !hidden);
const offers = (hub) => hub.writes.filter(([, fields]) => "meta/offer" in fields).map(([, fields]) => fields["meta/offer"]);
const takes = (hub) => hub.writes.filter(([, fields]) => fields["meta/by"] === "page").length;
const press = async (button) => { button.click(); await settle(); };

test("handing over is off until a new list and every slow record are there, and the listeners go when ORG closes", async (t) => {
  forget(t);
  const { hub, page, slow, wait } = await open(t, ownedOp(), "&v=co");
  assert.deepEqual([slow(), hub.asked.length], [[], 1]);
  await press(page("org-open"));
  assert.deepEqual([handOver(page), slow()], [[], ["a", "x"]], "the list is from before");
  await wait(REST);
  assert.deepEqual([handOver(page).length, hub.asked.length], [1, 2]);
  await press(handOver(page)[0]);
  assert.deepEqual(offers(hub), []);
  await press(page("org-hand-yes"));
  assert.deepEqual([offers(hub), page("org-hand-text").textContent, handOver(page)], [[], "Offering…", []], "not on the list of a moment ago");
  await wait(REST);
  assert.deepEqual([offers(hub), hub.asked.length], [["other"], 3]);
  page("org").close();
  await wait(REST);
  assert.deepEqual(slow(), []);
});

test("one slow record that is late keeps HAND OVER, the offer and TAKE IT off until it is there", async (t) => {
  // X comes under KESTREL's name, which is why everyone has to be known.
  await t.test("the button", async (each) => {
    forget(each);
    const { hub, page, wait } = await open(each, ownedOp(), "&v=co");
    hub.held.add(at("roster/x"));
    await press(page("org-open"));
    await wait(REST);
    assert.deepEqual([hub.asked.length, handOver(page)], [2, []], "the list is there, X is not");
    hub.release(at("roster/x"));
    await settle();
    assert.equal(handOver(page).length, 1);
  });
  for (const [name, twin] of [["somebody else", "LATE"], ["somebody of the same name", "KESTRE1"]]) await t.test(`the offer: ${name}`, async (each) => {
    forget(each);
    const { hub, page, put, wait } = await open(each, ownedOp(), "&v=co");
    await press(page("org-open"));
    await wait(REST);
    await press(handOver(page)[0]);
    hub.held.add(at("roster/late"));
    await put({ "roster/late": slowOf("late", { handle: twin }) });
    await press(page("org-hand-yes"));
    await wait(REST);
    assert.deepEqual([hub.asked.length, offers(hub)], [3, []], "the new list names them, their record is still to come");
    hub.release(at("roster/late"));
    await settle();
    assert.deepEqual(offers(hub), twin === "LATE" ? ["other"] : []);
  });
  await t.test("the offer: they never come", async (each) => {
    forget(each);
    const { hub, page, put, wait } = await open(each, ownedOp(), "&v=co");
    await press(page("org-open"));
    await wait(REST);
    await press(handOver(page)[0]);
    hub.held.add(at("roster/late"));
    await put({ "roster/late": slowOf("late") });
    await press(page("org-hand-yes"));
    await wait(REST);
    await wait(10_000);
    assert.deepEqual([offers(hub), page("org-note").textContent], [[], "No connection. Try again when the board is live."]);
  });
  await t.test("the band and TAKE IT", async (each) => {
    forget(each);
    const op = ownedOp();
    Object.assign(op.meta, { by: "other", offer: "page" });
    const { hub, page, put, wait } = await open(each, op, "&v=co");
    hub.held.add(at("roster/late"));
    await put({ "roster/late": slowOf("late"), "brief/late": briefOf(slowOf("late")) });
    await wait(REST);
    assert.equal(page("hand-band").hidden, true);
    hub.release(at("roster/late"));
    await settle();
    assert.equal(page("hand-band").hidden, false);
    hub.held.add(at("roster/later"));
    await put({ "roster/later": slowOf("later") });
    await press(page("hand-take"));
    await wait(REST);
    assert.deepEqual([takes(hub), page("hand-take").disabled], [0, true]);
    hub.release(at("roster/later"));
    await settle();
    assert.equal(takes(hub), 1);
  });
});

test("HAND OVER does not show on the list the page had for another reason", async (t) => {
  forget(t);
  const { hub, page, wait } = await open(t, ownedOp(), "&v=co");
  // The page waits for its player, and so has everyone.
  await press(page("share"));
  await wait(REST);
  await wait(REST);
  assert.ok(hub.asked.length >= 2);
  // No answer comes, and so there is no news either that would take the button away.
  hub.idsFail = "silent";
  await press(page("org-open"));
  assert.deepEqual(handOver(page), []);
  await wait(REST);
  assert.deepEqual(handOver(page), []);
});

test("an offer can be called off while the page finds out who is here: with CANCEL, and by closing ORG", async (t) => {
  for (const [name, id] of [["CANCEL", "org-hand-no"], ["closing ORG", null]]) await t.test(name, async (each) => {
    forget(each);
    const { hub, page, wait } = await open(each, ownedOp(), "&v=co");
    const askIt = async () => {
      await press(handOver(page)[0]);
      await press(page("org-hand-yes"));
    };
    await press(page("org-open"));
    await wait(REST);
    await askIt();
    assert.deepEqual([page("org-hand-text").textContent, page("org-hand-no").hidden, page("org-hand-yes").hidden], ["Offering…", false, true]);
    if (id) await press(page(id));
    else page("org").close();
    await settle();
    await wait(REST);
    await wait(REST);
    assert.deepEqual([offers(hub), page("org-note").textContent], [[], ""]);
    if (!id) await press(page("org-open"));
    await wait(REST);
    assert.equal(handOver(page).length, 1);
    // One that was called off does not stand in the way of the next, nor does the next bring it back.
    await askIt();
    await wait(REST);
    assert.deepEqual(offers(hub), ["other"]);
  });
});

test("an offer that is being written cannot be called off any more", async (t) => {
  forget(t);
  const { hub, page, wait } = await open(t, ownedOp(), "&v=co");
  await press(page("org-open"));
  await wait(REST);
  await press(handOver(page)[0]);
  let written = null;
  const { update } = globalThis.fakeHub;
  globalThis.fakeHub.update = (path, writes) => update(path, writes).then(() => ("meta/offer" in writes ? new Promise((resolve) => { written = resolve; }) : undefined));
  await press(page("org-hand-yes"));
  await wait(REST);
  assert.deepEqual([offers(hub), page("org-hand-text").textContent, page("org-hand-no").hidden], [["other"], "Offering…", true]);
  written();
  await settle();
  assert.notEqual(page("org-hand-text").textContent, "Offering…");
});

test("without a list nothing can be offered: not when ORG opens, and not when the list fails after that", async (t) => {
  for (const idsFail of ["refused", "offline"]) await t.test(idsFail, async (each) => {
    forget(each);
    const { hub, page, wait } = await open(each, ownedOp(), "&v=co");
    hub.idsFail = idsFail;
    await press(page("org-open"));
    await wait(REST);
    assert.deepEqual([hub.asked.length, handOver(page)], [2, []]);
    // It is asked again by itself, and then the button comes.
    hub.idsFail = null;
    await wait(REST);
    await press(handOver(page)[0]);
    hub.idsFail = idsFail;
    await press(page("org-hand-yes"));
    await wait(REST);
    assert.deepEqual([offers(hub), page("org-note").textContent], [[], "No connection. Try again when the board is live."]);
  });
});

test("somebody with the same name on an older program, whom only a new list shows, stops the offer", async (t) => {
  forget(t);
  const { hub, page, put, wait } = await open(t, ownedOp(), "&v=co");
  await press(page("org-open"));
  await wait(REST);
  await press(handOver(page)[0]);
  await put({ "roster/twin": slowOf("twin", { handle: "KESTRE1" }) });
  await press(page("org-hand-yes"));
  await wait(REST);
  assert.deepEqual([offers(hub), page("org-note").textContent], [[], "The hub did not accept that change."]);
});

test("an offer is shown and taken only with everyone's record there", async (t) => {
  const offered = () => {
    const op = ownedOp();
    Object.assign(op.meta, { by: "other", offer: "page" });
    return op;
  };
  await t.test("with", async (each) => {
    forget(each);
    const { hub, page, slow, wait } = await open(each, offered(), "&v=co");
    await wait(REST);
    assert.deepEqual([page("hand-band").hidden, page("hand-text").textContent], [false, "KESTREL hands this op to you."]);
    hub.idsFail = "refused";
    await press(page("hand-take"));
    await wait(REST);
    assert.deepEqual([takes(hub), page("toast").textContent, page("hand-take").disabled], [0, "No connection. Try again when the board is live.", false]);
    hub.idsFail = null;
    await press(page("hand-take"));
    await wait(REST);
    assert.equal(takes(hub), 1);
    assert.deepEqual(slow(), ["a", "x"]);
    await press(page("hand-later"));
    await wait(REST);
    assert.deepEqual(slow(), [], "NOT NOW, and nobody needs to be known any more");
    globalThis.sessionStorage?.clear?.();
    rememberInTab(`vt.later.${CODE}`, "");
  });
  await t.test("without", async (each) => {
    forget(each);
    const { page, wait } = await open(each, offered(), "&v=co", { idsFail: "refused" });
    await wait(REST);
    assert.equal(page("hand-band").hidden, true);
  });
});

test("a brief record without a slow one is no member once the hub has said so: not shown, not counted, no lead, and no name", async (t) => {
  forget(t);
  const op = ownedOp({ stranger: ["s1", { handle: "KESTREL" }] });
  op.assign.stranger.lead = "squad";
  delete op.roster.stranger;
  const { hub, page, go, put, wait } = await open(t, op, "&v=co");
  // The list has not got them, and so the hub is asked for their record.
  assert.deepEqual([pips(page), page("echelon-strip").all("echelon-value")[0].textContent], [["KESTREL", "X"], "2/2"]);
  await press(page("org-open"));
  await wait(REST);
  assert.equal(handOver(page).length, 1, "and the name is KESTREL's alone");
  page("org").close();
  await go("&v=s1");
  assert.deepEqual(page("squads").all("row").length, 1);
  assert.ok(hub.listening().includes(at("roster/stranger")), "they may come yet");
  await put({ "roster/stranger": slowOf("stranger", { handle: "LATE" }), "brief/stranger/handle": "LATE" });
  assert.equal(page("squads").all("row").length, 2);
});

test("a stranger's brief record that comes later is shown until their slow record has been asked for", async (t) => {
  forget(t);
  const { page, put, wait } = await open(t, ownedOp(), "&v=co");
  await put({ "brief/stranger": briefOf(slowOf("stranger")) });
  assert.deepEqual(pips(page), ["KESTREL", "STRANGER", "X"]);
  await wait(MINUTE);
  assert.ok(!page("company").all("pip").some((pip) => pip.getAttribute("aria-label").startsWith("STRANGER")));
});

test("names known by brief records alone are forgotten when they were no members, and kept when they were", () => {
  const roster = (more) => ({ a: { handle: "KESTREL", plain: true, ...more } });
  const brief = stepNames(null, roster({ brief: true }), NOW);
  assert.deepEqual(readNames(JSON.stringify(brief)), brief);
  assert.deepEqual(forgetNames(brief, ["a"]).players, {});
  const slow = stepNames(brief, roster(), NOW + 1);
  assert.deepEqual(slow.players.a, { at: NOW, first: false, names: ["kestrei"] });
  for (const names of [slow, stepNames(slow, roster({ brief: true }), NOW + 2), mergeNames(brief, slow), mergeNames(slow, brief)]) assert.equal(forgetNames(names, ["a"]), names);
});

// ---- what a stranger can make a board do ----

test("a brief record with a nonce that had its owner costs a board nothing", async (t) => {
  const costs = [];
  for (const [name, has] of [["without it", false], ["with it", true]]) await t.test(name, async (each) => {
    forget(each);
    const op = linkedOp({ y: ["s2"], thief: ["s3"] });
    if (has) op.brief.thief.jn = NONCE;
    remember(`vt.nonce.${CODE}`, JSON.stringify({ nonce: NONCE, seen: true, owner: "gone" }));
    const { hub, wait } = await open(each, op, "&v=co");
    for (let i = 0; i < 80; i += 1) await wait(250);
    costs.push([hub.asked.length, hub.opened]);
  });
  assert.deepEqual(costs[1], costs[0]);
  assert.deepEqual([costs[0][0], costs[0][1].roster], [1, 1], "one list, and one look for whom the nonce had");
});

test("whatever a board changes its mind about: a list at most every 5 seconds, and no record begun more often", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  hiddenPage(t);
  const hub = fakeHub(t, { ops: { [CODE]: opOf("company", PEOPLE()) } });
  const watching = hub.store.watch(CODE, () => {}, () => {});
  await settle();
  for (let i = 0; i < 400; i += 1) {
    watching.setWhole(i % 2 ? null : "player");
    watching.setDetail(i % 2 ? [] : ["a", "b"]);
    watching.setInterest(i % 2 ? [] : ["a"]);
    if (i % 3 === 0) watching.confirm();
    t.mock.timers.tick(50);
    for (let j = 0; j < 3; j += 1) await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(hub.asked.length <= 5, `${hub.asked.length} lists in 20 seconds`);
  assert.deepEqual([hub.opened.roster, hub.opened.vitals], [EVERYONE.length, 1]);
  watching.stop();
  assert.deepEqual(hub.listening(), []);
});

/** What a board hears, on a hub whose list of ids is answered by hand. */
function handAsked(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  const { brief, roster, ...rest } = opOf("company", { a: ["s1"] });
  const parts = { ...rest, brief, "roster/a": roster.a };
  const asked = []; // what answers each question
  const op = boardOp({
    listen: (path, told) => {
      queueMicrotask(() => told(parts[path] ?? null));
      return () => {};
    },
    ids: () => new Promise((resolve, reject) => { asked.push({ yes: () => resolve(["a"]), no: () => reject(new Error("refused")) }); }),
    isEnded: async () => false, changed() {},
  });
  t.after(() => op.stop());
  return { op, asked, wait: async (ms) => { t.mock.timers.tick(ms); await settle(); } };
}

test("the list is asked for again whatever the clock does", async (t) => {
  for (const [name, by] of [["back 2 seconds", -2000], ["back an hour", -60 * MINUTE], ["on an hour", 60 * MINUTE]]) await t.test(name, async (each) => {
    const { asked, wait } = handAsked(each);
    await settle();
    asked[0].no();
    await settle();
    const real = Date.now;
    Date.now = () => real() + by;
    each.after(() => { Date.now = real; });
    await wait(REST);
    assert.equal(asked.length, 2, "after 5 seconds");
    asked[1].yes();
    await settle();
    for (let turn = 3; turn < 8; turn += 1) {
      await wait(MINUTE);
      assert.equal(asked.length, turn);
      asked.at(-1).yes();
      await settle();
    }
  });
});

test("a look inside the rest is not lost", async (t) => {
  const { op, asked, wait } = handAsked(t);
  await settle();
  asked[0].no();
  await settle();
  op.look();
  assert.equal(asked.length, 1);
  await wait(REST);
  assert.equal(asked.length, 2);
});

test("one question at a time, and none within 5 seconds of another, however many want it", async (t) => {
  const { op, asked, wait } = handAsked(t);
  await settle();
  // The first is still without an answer when its rest is over.
  op.confirm();
  op.confirm();
  await wait(REST);
  op.look();
  op.confirm();
  await settle();
  assert.equal(asked.length, 1);
  asked[0].yes();
  await settle();
  assert.equal(asked.length, 2, "one for all who waited");
  asked[1].yes();
  await settle();
  const sure = op.confirm();
  op.look();
  await wait(REST - 1);
  assert.equal(asked.length, 2);
  // The clock says that it is long over, and the timer has not run yet.
  const real = Date.now;
  Date.now = () => real() + MINUTE;
  t.after(() => { Date.now = real; });
  op.confirm();
  op.look();
  await settle();
  assert.equal(asked.length, 2);
  await wait(1);
  assert.equal(asked.length, 3);
  asked[2].yes();
  assert.equal((await sure).whole, true);
  await wait(REST);
  assert.equal(asked.length, 3);
});

test("SHARE MY STATUS loads everyone for two minutes and looks out for the player, and then no more", async (t) => {
  forget(t);
  const { hub, page, slow, wait, put } = await open(t, opOf("company", { a: ["s1"], b: ["s2"] }), "&v=co");
  await press(page("share"));
  await settle();
  await put({ "meta/name": "SECOND" });
  assert.deepEqual(slow(), ["a", "b"]);
  for (let i = 0; i < 24; i += 1) await wait(REST);
  const asked = hub.asked.length;
  assert.ok(asked >= 23, `${asked} lists`);
  await put({ "meta/name": "THIRD" });
  for (let i = 0; i < 4; i += 1) await wait(REST);
  assert.deepEqual([slow(), hub.asked.length <= asked + 1], [[], true]);
});

test("in an op that is one squad the slow records are heard as one, without a list, and whoever joins is there at once", async (t) => {
  forget(t);
  for (const view of ["s1", "fl"]) await t.test(view, async (each) => {
    const { hub, page, put, wait } = await open(each, opOf("squad", { me: [null], a: [null] }, ["a"]), `&me=me&v=${view}`);
    assert.deepEqual(hub.listening().filter((path) => path.split("/").length === 3), ["meta", "units", "assign", "roster", "pages", "claims"].map(at).sort());
    assert.ok(![...hub.ever].some((path) => path.startsWith(at("roster/"))));
    await put({ "roster/new": slowOf("new") });
    const names = () => (view === "s1" ? page("squads").all("handle") : page("fleet").all("pip").map((pip) => pip.getAttribute("aria-label").split(":")[0]));
    assert.equal(names().length, view === "s1" ? 2 : 3);
    await wait(5 * MINUTE);
    assert.deepEqual(hub.asked, []);
  });
});

test("handing over in an op that is one squad: at once, as everyone is there", async (t) => {
  forget(t);
  const op = { ...ownedOp(), ...newOpPlan("squad"), assign: {} };
  Object.assign(op.meta, { by: "page", created: NOW });
  const { hub, page } = await open(t, op, "&v=s1");
  await press(page("org-open"));
  await press(handOver(page)[0]);
  await press(page("org-hand-yes"));
  assert.deepEqual([offers(hub), hub.asked], [["other"], []]);
});

// ---- the demo ----

test("the demo's brief records have what the hub's have", async () => {
  const store = demoStore("company");
  let raw = null;
  const watching = store.watch(store.code, (news) => { raw = news; }, () => {});
  await settle();
  watching.stop();
  const all = Object.values(raw.brief);
  // Over the whole script, as nobody is in a ship at its beginning.
  const ever = [0, 28, 70, 160].flatMap((secs) => Object.values(onlyDetail(demoOp("company", NOW + secs * 1000, NOW), []).brief));
  for (const key of [...BRIEF, "pl"]) assert.ok([...all, ...ever].some((brief) => key in brief), key);
  assert.ok(all.every((brief) => Object.keys(brief).every((key) => key === "pl" || BRIEF.includes(key))));
});

test("how many slow records each view of the largest op loads", () => {
  const most = {};
  for (let secs = 0; secs < DEMO_LOOP_SECS; secs += 5) {
    const now = NOW + secs * 1000;
    const op = cleanOp(onlyDetail(demoOp("full-company", now, NOW), []));
    for (const [name, view] of Object.entries({ company: { kind: "company" }, platoon: { kind: "platoon", id: "p1" }, squad: { kind: "squad", id: "s1" }, fleet: { kind: "fleet" } })) {
      const count = detailInterest(op, view, DEMO_ME, now).length;
      most[name] = [Math.min(count, most[name]?.[0] ?? Infinity), Math.max(count, most[name]?.[1] ?? 0)];
    }
    most.all = Object.keys(op.roster).length;
  }
  assert.ok(most.company[1] < most.all / 4 && most.squad[1] < 25, JSON.stringify(most));
});

const VIEWS = { squad: ["s1", "fl"], platoon: ["s1", "p1", "fl"], company: ["s1", "p1", "p2", "co", "fl"] };
const shapeOf = (demo) => ({ newcomer: "platoon", handover: "squad", fleet: "platoon", "fleet-12": "company", "fleet-14": "company" })[demo] ?? demo.replace("full-", "");
const PLACES = ["squads", "own", "strip", "vehicle-line", "ride-pilot-name", "echelon-strip", "ticker", "company", "platoon", "fleet", "upcount", "server", "ping", "own-chip", "shard", "mission-name", "mission-objective", "mission-count", "mission-on", "mission-off", "vehicle-model", "vehicle-missing"];

/** What a demo address shows at some moments. `whole`: with everyone's slow record loaded whoever asks, as before there was a brief one. */
async function looks(t, hash, whole) {
  const real = Date.now;
  let now = NOW;
  Date.now = () => now;
  t.after(() => { Date.now = real; });
  const { page, board } = await openBoard(t, hash, { prepare(store) {
    if (!whole) return;
    const { watch } = store;
    store.watch = (code, onChange, onStatus) => {
      const watching = watch(code, (raw) => {
        watching?.setDetail(Object.keys(raw.brief ?? {}));
        onChange(raw);
      }, onStatus);
      return { ...watching, setDetail() {} };
    };
  } });
  const all = [];
  for (const secs of [0, 28, 40, 70, 110]) {
    now = NOW + secs * 1000;
    for (let i = 0; i < 3; i += 1) {
      t.mock.timers.tick(1000);
      await settle();
    }
    all.push(Object.fromEntries(PLACES.map((id) => [id, shown(page(id))])));
  }
  assert.match(all.at(-1).upcount.join(), /\d+\/\d+ up/, "the elements are there");
  const link = parseOpHash(hash);
  const kept = `vt.debrief.${link.demo}.DEM0DEM0DEM0`;
  board.close();
  const { events, cut, members: people } = JSON.parse(recallInTab(kept));
  rememberInTab(kept, "");
  // The units in view: what is not loaded has no contract there.
  const op = cleanOp((Object.hasOwn(FLEETS, link.demo) ? fleetOp : demoOp)(link.demo, NOW, NOW));
  const inView = (name) => link.view.kind !== "squad" && link.view.kind !== "platoon" ? true
    : Object.values(op.units).some((unit) => unit.name === name && (unit.id === link.view.id || unit.parent === link.view.id));
  // Which records were loaded is what differs here, and only a loaded one says what somebody quit.
  const isPerson = ({ kind }) => !["objective", "complete", "quit", "failed"].includes(kind);
  return { all, cut, debrief: { events: events.filter((event) => isPerson(event) || inView(event.squad)), people: Object.entries(people).map(([uid, { lowestHp, full, cqAt, had, on, ...rest }]) => [uid, rest]) } };
}

/** A box in the company view does not say why someone is not in game. */
const withoutWhy = (line) => (line.startsWith("name pip | level=notingame") ? line.replace(/: Not in game · [^|]*?(?=\. Details|$)/g, ": Not in game") : line);

for (const demo of DEMOS) for (const view of VIEWS[shapeOf(demo)]) {
  test(`#demo=${demo}&v=${view} shows what it showed`, async (t) => {
    const read = {};
    for (const whole of [true, false]) await t.test(whole ? "with every record" : "as it is", async (each) => { read[whole] = await looks(each, `#demo=${demo}&v=${view}`, whole); });
    // With more events than are kept, those of the squads that are not loaded push others out.
    if (read[true].cut) read[true].debrief.events = read[false].debrief.events = [];
    assert.deepEqual(read[false].debrief, read[true].debrief, "the debrief");
    read[true].all.forEach((before, i) => {
      for (const id of PLACES) {
        const said = (lines) => (view === "co" && id === "company" ? lines.map(withoutWhy) : lines);
        assert.deepEqual(said(read[false].all[i][id]), said(before[id]), `${id}, moment ${i}`);
      }
    });
  });
}
