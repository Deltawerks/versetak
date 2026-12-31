// The keys that program 0.2.2 added, about a person: read, cleaned and shown; and nothing changed for whoever does not send them.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DEMO_LOOP_SECS, DEMO_ME, demoOp } from "../demo.js";
import { shortWhere } from "../echelon.js";
import { cleanOp, members, newOpPlan, ownPing, serverRate, squadMembers, opTree } from "../op.js";
import { personCard } from "../person.js";
import {
  activityText, hazardText, injuryCell, levelText, notInGameHelp, pingTone, serverTone, surroundings, vitalsSpoken, whyNotInGame,
} from "../readout.js";
import { createOwnPanel, createRow, updateMember } from "../views/member.js";
import { createPlatoon } from "../views/platoon.js";
import { createVitalsRow, updateVitalsRow } from "../views/vitals.js";
import { platoonSummary } from "../op.js";
import { openBoard, settle } from "./board-page.mjs";
import { fakePage } from "./fake-dom.mjs";
import { looks } from "./without-new-keys.mjs";

const NOW = 1_800_000_000_000;
const BODY = { hp: 100, o2: 98, hr: 72, bt: 37, food: 80, water: 60 };
const MIN = 60_000;
const inj = (p, s, t, minutes) => ({ p, s, t, at: NOW - minutes * MIN });

function everyoneOf(people, shape = "squad") {
  const pick = (index) => Object.fromEntries(Object.entries(people).filter(([, person]) => person[index]).map(([uid, person]) => [uid, person[index]]));
  const roster = Object.fromEntries(Object.entries(pick(0)).map(([uid, record]) => [uid, { handle: uid.toUpperCase(), lvl: "up", in_game: true, seen: NOW, shard: "s-1", loco: "on_foot", ...record }]));
  const vitals = Object.fromEntries(Object.entries(pick(1)).map(([uid, record]) => [uid, { seen: NOW, ...record }]));
  const op = cleanOp({ ...newOpPlan(shape), roster, vitals, assign: pick(2) });
  return { op, everyone: members(op, NOW) };
}
const viewOf = (slow = {}, fast = BODY) => everyoneOf({ a: [slow, fast] }).everyone[0];
const slowOf = (record) => cleanOp({ roster: { a: { handle: "A", ...record } } }).roster.a;
const fastOf = (record) => cleanOp({ vitals: { a: { seen: NOW, ...record } } }).vitals.a;

// ---- reading ----

test("the new slow keys: good values stay, anything else is absent", () => {
  const good = { op: "mining", seat: "Captain's chair", arm: true, gs: "menu", ld: true, mm: "scm" };
  const read = (record) => Object.fromEntries(Object.keys(good).map((key) => [key, slowOf(record)[key]]));
  assert.deepEqual(read(good), good);
  const none = { op: undefined, seat: "", arm: undefined, gs: undefined, ld: undefined, mm: undefined };
  assert.deepEqual(read({}), none);
  for (const odd of [7, true, {}, ["mining"], "constructor", "MINING"]) {
    assert.deepEqual([slowOf({ op: odd }).op, slowOf({ gs: odd }).gs, slowOf({ mm: odd }).mm], [undefined, undefined, undefined], JSON.stringify(odd));
  }
  for (const odd of ["true", 1, {}, false]) assert.deepEqual([slowOf({ arm: odd }).arm, slowOf({ ld: odd }).ld], [undefined, undefined]);
  assert.deepEqual([slowOf({ seat: 5 }).seat, slowOf({ seat: `a\u202E${"b".repeat(50)}` }).seat], ["", `a${"b".repeat(31)}`]);
});

test("injuries: at most four, newest first, each whole or not at all", () => {
  const read = (value) => slowOf({ inj: value }).inj.map(({ p, s, t }) => `${p} ${s} ${t}`);
  assert.deepEqual(read(undefined), []);
  assert.deepEqual(read([inj("Head", "severe", 1, 1), inj("Left arm", "minor", 3, 5)]), ["Head severe 1", "Left arm minor 3"]);
  assert.deepEqual(read([inj("Old", "minor", 3, 9), inj("New", "minor", 3, 1)]), ["New minor 3", "Old minor 3"]);
  assert.deepEqual(read({ 0: inj("Head", "severe", 1, 1), 2: inj("Torso", "minor", 3, 2) }), ["Head severe 1", "Torso minor 3"], "a list with a gap comes as an object");
  assert.equal(read([1, 2, 3, 4, 5].map((n) => inj(`P${n}`, "minor", 3, n))).length, 4, "a fifth");
  const good = inj("Head", "severe", 1, 1);
  for (const odd of [null, 7, "x", {}, { ...good, p: "" }, { ...good, p: 7 }, { ...good, s: "bad" }, { ...good, t: 0 }, { ...good, t: 4 }, { ...good, t: "1" }, { ...good, at: "x" }, { ...good, at: 5 }]) {
    assert.deepEqual(read([odd, good]), ["Head severe 1"], JSON.stringify(odd));
  }
  assert.deepEqual(read([{ ...good, p: "p".repeat(40) }]), [`${"p".repeat(24)} severe 1`]);
  for (const odd of ["x", 7, {}]) assert.deepEqual(read(odd), []);
});

test("the new fast keys: good values stay, anything else is absent", () => {
  const good = { xt: -42, air: false, atm: 0, g: 0.3, sf: [100, 40, 0, 7], cm: { d: 22, n: 0 }, sv: 28, ping: 180, al: { m: 1, s: 2 } };
  const read = (record) => Object.fromEntries(Object.keys(good).map((key) => [key, fastOf(record)[key]]));
  assert.deepEqual(read(good), good);
  assert.deepEqual(Object.values(read({})), Array(9).fill(undefined));
  const limits = { xt: [-300, 2000], atm: [0, 100], g: [0, 20], sv: [0, 500], ping: [0, 5000] };
  for (const [key, [low, high]] of Object.entries(limits)) {
    assert.deepEqual([low, high].map((value) => fastOf({ [key]: value })[key]), [low, high], key);
    for (const odd of [low - 1, high + 1, "5", NaN, null, {}, [5]]) assert.equal(fastOf({ [key]: odd })[key], undefined, `${key} ${JSON.stringify(odd)}`);
  }
  for (const odd of [true, 0, "false", null]) assert.equal(fastOf({ air: odd }).air, undefined);
  for (const faces of [[50], [50, 60], [1, 2, 3, 4]]) assert.deepEqual(fastOf({ sf: faces }).sf, faces);
  for (const odd of [[], [1, 2, 3], [1, 2, 3, 4, 5], [1, "2"], [101], [-1, 5], "50", { 0: 5, 2: 5 }]) assert.equal(fastOf({ sf: odd }).sf, undefined, JSON.stringify(odd));
  for (const odd of [{ d: 1 }, { d: 1, n: 1000 }, { d: "1", n: 1 }, 5, null]) assert.equal(fastOf({ cm: odd }).cm, undefined, JSON.stringify(odd));
  assert.deepEqual(fastOf({ al: { m: 1, h: 2, x: "1", p: 2, w: 3, z: 1, constructor: 1 } }).al, { m: 1, p: 2 }, "unknown keys and values go");
  for (const odd of [{}, { z: 1 }, 5, [1], null]) assert.equal(fastOf({ al: odd }).al, undefined, JSON.stringify(odd));
});

test("a member's view passes every new key on", () => {
  const view = viewOf({ op: "scan", seat: "Seat", arm: true, ld: true, mm: "nav" }, { ...BODY, xt: 5, air: false, atm: 1, g: 1, sf: [5], cm: { d: 1, n: 2 }, sv: 30, ping: 40, al: { x: 1 } });
  const { op, seat, arm, ld, mm, xt, air, atm, g, sf, cm, sv, ping, al } = view;
  assert.deepEqual({ op, seat, arm, ld, mm, xt, air, atm, g, sf, cm, sv, ping, al },
    { op: "scan", seat: "Seat", arm: true, ld: true, mm: "nav", xt: 5, air: false, atm: 1, g: 1, sf: [5], cm: { d: 1, n: 2 }, sv: 30, ping: 40, al: { x: 1 } });
});

// ---- the server and your connection ----

test("the server's rate belongs to the shard that is named: yours first when you are on it, else the newest there", () => {
  const rate = (people, shard = "s-1") => {
    const { everyone } = everyoneOf(people);
    return serverRate(everyone, everyone.find(({ uid }) => uid === "me") ?? null, shard);
  };
  const me = (fast, slow = {}) => [slow, { ...BODY, ...fast }];
  const mate = (sv, secs, slow = {}) => [slow, { ...BODY, sv, seen: NOW - secs * 1000 }];
  assert.equal(rate({ me: me({ sv: 20, seen: NOW - 3000 }), a: mate(30, 0) }), 20);
  assert.equal(rate({ me: me({}), a: mate(30, 9), b: mate(12, 2) }), 12, "the newest");
  assert.equal(rate({ me: me({ sv: 0 }) }), 0, "a server that stands still");
  assert.equal(rate({ a: mate(30, 0) }), 30, "for whoever only watches");
  // Two shards: the bar names s-1, you are on s-2.
  const away = me({ sv: 6 }, { shard: "s-2" });
  assert.equal(rate({ me: away, a: mate(30, 5) }), 30, "not yours, however new");
  assert.equal(rate({ me: away, a: me({}) }), null, "nobody there sends one");
  assert.equal(rate({ me: away, a: mate(30, 5) }, "s-2"), 6);
  for (const none of [null, ""]) assert.equal(rate({ me: me({ sv: 20 }, { shard: "" }) }, none), null, "no shard is named");
});

test("a rate and a ping go with the record they came in: after 25 s they are not shown", () => {
  const read = (secs, slowSecs = 0) => {
    const { everyone } = everyoneOf({ me: [{ seen: NOW - slowSecs * 1000 }, { ...BODY, sv: 20, ping: 90, seen: NOW - secs * 1000 }] });
    return [everyone[0].level, serverRate(everyone, everyone[0], "s-1"), ownPing(everyone[0])];
  };
  assert.deepEqual(read(25), ["up", 20, 90]);
  assert.deepEqual(read(26), ["up", null, null], "the slow record is fresh");
  assert.deepEqual(read(200, 200), ["offline", null, null]);
});

test("your ping is yours alone", () => {
  const { everyone: [a, me] } = everyoneOf({ a: [{}, { ...BODY, ping: 40 }], me: [{ shard: "s-2" }, { ...BODY, ping: 0 }] });
  assert.deepEqual([ownPing(me), ownPing(a), ownPing(null), ownPing(viewOf())], [0, 40, null, null]);
});

test("the limits of the server's rate and of the ping", () => {
  assert.deepEqual([15, 14, 8, 7, 0].map(serverTone), ["", "warn", "warn", "bad", "bad"]);
  assert.deepEqual([0, 250, 251, 260, 500, 501, 510].map(pingTone), ["", "", "warn", "warn", "warn", "bad", "bad"]);
});

test("the top bar shows both, and not even a label without them", async (t) => {
  let change = (raw) => raw;
  const { page } = await openBoard(t, "#demo=squad", { prepare(store) {
    const { watch } = store;
    store.watch = (code, onChange, onStatus) => watch(code, (raw) => onChange(change(structuredClone(raw))), onStatus);
  } });
  const bar = async (next) => {
    change = next;
    t.mock.timers.tick(1000);
    await settle();
    return ["server", "ping"].map((id) => (page(id).hidden ? null : [page(`${id}-value`).textContent, page(id).dataset.tone]));
  };
  const mine = (patch) => (raw) => {
    Object.assign(raw.vitals[DEMO_ME], patch);
    return raw;
  };
  const without = (raw) => {
    delete raw.vitals[DEMO_ME].sv;
    delete raw.vitals[DEMO_ME].ping;
    return raw;
  };
  assert.deepEqual(await bar(mine({ sv: 28, ping: 90 })), [["28 FPS", ""], ["90", ""]]);
  assert.equal(page("server").title, "From the game's Debug Info setting. Shown when someone on your shard has it on.");
  assert.deepEqual(await bar(mine({ sv: 7, ping: 260 })), [["7 FPS", "bad"], ["260", "warn"]]);
  assert.deepEqual(await bar(without), [null, null], "it goes when nobody sends it any more");
  assert.deepEqual(await bar(mine({ sv: 28, ping: 90 })), [["28 FPS", ""], ["90", ""]]);
  const elsewhere = (raw) => {
    raw.roster[DEMO_ME].shard = "demo-shard-c";
    return mine({ sv: 6, ping: 90 })(raw);
  };
  assert.deepEqual(await bar(elsewhere), [null, ["90", ""]], "the bar names the others' shard");
  assert.equal(page("shard").textContent, "demo-shard-a");
});

// ---- surroundings ----

test("surroundings: in order, each only when known, with their colours", () => {
  const read = (fast, slow) => surroundings(viewOf(slow, { ...BODY, ...fast })).map(({ text, tone }) => [text, tone]);
  assert.deepEqual(read({ xt: -42, air: false, g: 0.3, atm: 0.2 }), [["-42 °C", "warn"], ["NO AIR", "warn"], ["0.3 g", ""], ["0.2 atm", ""]]);
  assert.deepEqual(read({ xt: 21, g: 1, atm: 1 }), [["21 °C", ""], ["AIR OK", ""], ["1.0 g", ""], ["1.0 atm", ""]]);
  assert.deepEqual(read({}), [], "a program that says nothing about it does not say that there is air");
  assert.deepEqual(read({ g: 0, atm: 0, air: false }), [["NO AIR", "warn"], ["0.0 g", ""], ["0.0 atm", ""]]);
  assert.deepEqual([-21, -20, 40, 41].map((xt) => read({ xt })[0][1]), ["warn", "", "", "warn"]);
  assert.deepEqual(read({ xt: 5 }, { in_game: false }), []);
});

test("your panel has the line under the place, the rows do not", (t) => {
  fakePage(t);
  const on = { pickRole() {}, claim() {}, join() {}, card() {} };
  const view = viewOf({}, { ...BODY, xt: -42, air: false, g: 0.3, atm: 0.2 });
  const [own, row] = [createOwnPanel("a", on), createRow("a", on)];
  for (const item of [own, row]) updateMember(item, { view, trace: "" }, true);
  const [line] = own.root.all("surroundings");
  assert.deepEqual(line.children.map((part) => [part.textContent, part.dataset.tone]), [["-42 °C", "warn"], ["NO AIR", "warn"], ["0.3 g", ""], ["0.2 atm", ""]]);
  assert.equal(own.root.all("readout-cell").length, 5, "the body's cells stay five");
  assert.equal(row.root.all("surroundings").length, 0);
  updateMember(own, { view: viewOf(), trace: "" }, true);
  assert.equal(line.hidden, true);
});

// ---- what someone is doing ----

test("the words for what someone operates", () => {
  const words = { flight: "", combat: "COMBAT", turret: "TURRET", missile: "MISSILES", scan: "SCANNING", mining: "MINING", qnav: "QUANTUM NAV", refuel: "REFUEL", salvage: "SALVAGE" };
  for (const [op, text] of Object.entries(words)) assert.equal(activityText(viewOf({ op, loco: "seated" })), text, op);
  assert.equal(activityText(viewOf({ loco: "seated" })), "");
  assert.equal(activityText(viewOf({ op: "mining", loco: "seated", in_game: false })), "");
});

test("Where shows the named crew station while seated and clears it on exit or death", (t) => {
  fakePage(t);
  const row = createRow("a", {});
  const draw = (extra) => updateMember(row, {
    view: viewOf({ loco: "seated", crew: "gunner", seat: "Port turret", ship: "Liberator : A", ...extra }),
    trace: "", withYou: true,
  }, false);
  draw({});
  assert.deepEqual([row.duty.textContent, row.stationName.textContent], ["Gunner", "Port turret"]);
  assert.equal(row.whereKind.textContent, "WITH YOU");
  assert.equal(row.second.textContent, "SEATED · Liberator");
  draw({ crew: "pilot", seat: "Pilot" });
  assert.equal(row.stationName.textContent, "Pilot");
  assert.equal(row.duty.textContent, "Station");
  draw({ crew: "pilot", veh: "ground", seat: "Front left" });
  assert.equal(row.duty.textContent, "Driver");
  for (const extra of [{ loco: "on_foot" }, { lvl: "dead" }, { in_game: false }, { seat: "" }]) {
    draw(extra);
    assert.equal(row.station.hidden, true);
    assert.equal(row.stationName.textContent, "");
  }
});

test("the chip stands on every kind of row and in your panel, after the seat's text", (t) => {
  const page = fakePage(t);
  const on = { pickRole() {}, claim() {}, join() {}, card() {}, go() {} };
  const { op, everyone } = everyoneOf({ a: [{ op: "salvage", loco: "seated", ship: "Vulture : A", crew: "pilot" }, BODY, { unit: "s1" }] }, "platoon");
  const [view] = everyone;
  const items = [createRow("a", on), createOwnPanel("a", on), createVitalsRow("a", on)];
  updateMember(items[0], { view, trace: "" }, false);
  updateMember(items[1], { view, trace: "" }, false);
  updateVitalsRow(items[2], { view, trace: "" }, false);
  createPlatoon(page("platoon"), on)(platoonSummary(op, "p1", NOW, null), null, false);
  for (const root of [...items.map(({ root: each }) => each), page("platoon")]) {
    const [chip] = root.all("activity");
    assert.deepEqual([chip.textContent, chip.hidden], ["SALVAGE", false]);
    assert.ok(root.textContent.indexOf("SEATED · Vulture") < root.textContent.indexOf("SALVAGE"));
  }
});

test("at the menu or loading is not in game, and says so where nothing else does", () => {
  const read = (slow) => {
    const view = viewOf(slow);
    return [view.level, whyNotInGame(view), notInGameHelp(view)];
  };
  assert.deepEqual(read({ gs: "menu" }), ["notingame", "at the main menu", "The game is at its main menu."]);
  assert.deepEqual(read({ gs: "load" }), ["notingame", "loading", "The game is loading."]);
  assert.deepEqual(read({ gs: "load", in_game: false }), ["notingame", "loading", "The game is loading."]);
  assert.deepEqual(read({ gs: "menu", gl: "refused", ch: "PTU", in_game: false }).slice(0, 2), ["notingame", "PTU needs a restart"], "a reason that is there keeps its words");
  assert.equal(levelText(viewOf({ gs: "menu" })), "Not in game · at the main menu");
  assert.equal(shortWhere(viewOf({ gs: "load" })), "Not in game · loading");
});

// ---- injuries ----

test("the injury mark: its colour by the worst, its words, its place among the marks", () => {
  const marks = (list, fast = {}, slow = {}) => viewOf({ inj: list, ...slow }, { ...BODY, ...fast }).hazards;
  assert.deepEqual(marks([]), []);
  const [mark] = marks([inj("left arm", "severe", 1, 4), inj("Torso", "minor", 3, 65)]);
  assert.deepEqual([mark.mark, mark.tone, hazardText(mark)], ["INJ", "bad", "Left arm: severe, tier 1, 4 min ago\nTorso: minor, tier 3, 1 h ago"]);
  assert.equal(marks([inj("Torso", "moderate", 2, 1)])[0].tone, "warn");
  const names = (list) => list.map(({ mark: name }) => name);
  assert.deepEqual(names(marks([inj("Head", "severe", 1, 1)], { o2: 20, tox: 3, food: 5 })), ["INJ", "INTOX", "O2", "FOOD"]);
  assert.deepEqual(names(marks([inj("Head", "minor", 3, 1)], { o2: 5, food: 5 })), ["O2", "INJ", "FOOD"]);
  assert.deepEqual(names(marks([inj("Head", "minor", 3, 1)], {}, { lvl: "down" })), [], "only for someone standing, like the others");
  assert.deepEqual(viewOf({ inj: [inj("Head", "minor", 3, 1)] }, null).hazards.map(({ mark: name }) => name), ["INJ"], "it needs no fast record");
});

test("the VITALS column: the worst tier, and empty without one", (t) => {
  fakePage(t);
  const read = (slow, fast) => (({ text, tone, title }) => [text, tone, title])(injuryCell(viewOf(slow, fast)));
  const list = [inj("Torso", "minor", 3, 1), inj("Head", "severe", 1, 2)];
  assert.deepEqual(read({ inj: list }), ["T1", "bad", "Torso: minor, tier 3, 1 min ago\nHead: severe, tier 1, 2 min ago"]);
  assert.deepEqual(read({ inj: [inj("Head", "moderate", 2, 2)] }).slice(0, 2), ["T2", "warn"]);
  assert.deepEqual(read({}), ["", "", ""]);
  assert.deepEqual(read({ inj: list, lvl: "down" }).slice(0, 2), ["T1", "bad"], "a medic wants it most of whoever is down");
  assert.deepEqual(read({ inj: list, in_game: false }), ["", "", ""]);
  const row = createVitalsRow("a", { pickRole() {}, claim() {}, card() {} });
  updateVitalsRow(row, { view: viewOf({ inj: list }), trace: "" }, false);
  const [cell] = row.root.all("injury");
  assert.deepEqual([cell.textContent, cell.dataset.tone, cell.classList.contains("none")], ["INJ T1", "bad", false]);
  updateVitalsRow(row, { view: viewOf(), trace: "" }, false);
  assert.deepEqual([cell.all("vital-value")[0].textContent, cell.classList.contains("none"), cell.title], ["", true, ""]);
  assert.equal(vitalsSpoken(viewOf({ inj: list })), "A: up, injury tier 1, bad");
});

// ---- the card ----

test("the card's new parts, and where the rest is said", () => {
  const cardOf = (slow, fast) => {
    const { op, everyone } = everyoneOf({ a: [slow, { ...BODY, ...fast }] });
    return personCard({ op, everyone, row: { view: everyone[0], trace: "" }, meUid: null, now: NOW });
  };
  const bare = cardOf({}, {});
  assert.deepEqual([bare.surroundings, bare.injuries], [null, null]);
  assert.deepEqual(cardOf({ arm: true }, { xt: -60, air: false, g: 0.3, atm: 0 }).surroundings, {
    values: [{ text: "Outside -60 °C", tone: "warn" }, { text: "Air Not breathable", tone: "warn" }, { text: "Gravity 0.3 g", tone: "" }, { text: "Pressure 0.0 atm", tone: "" }], armistice: true,
  });
  assert.deepEqual(cardOf({ arm: true }, {}).surroundings, { values: [], armistice: true });
  assert.equal(cardOf({}, { xt: 20 }).surroundings.values[1].text, "Air Breathable");
  const hurt = cardOf({ inj: [inj("Torso", "minor", 3, 1), inj("Head", "severe", 1, 9)] }, { food: 5 });
  assert.deepEqual(hurt.injuries, [{ text: "Torso: minor, tier 3, 1 min ago", tone: "warn" }, { text: "Head: severe, tier 1, 9 min ago", tone: "bad" }]);
  assert.deepEqual(hurt.body.sentences.map(({ text }) => text), ["Food 5%"], "the injuries are not said twice");
  assert.equal(cardOf({ loco: "seated", crew: "gunner", seat: "Upper turret", op: "turret" }, {}).where.how, "SEATED · Gunner · Upper turret · TURRET");
  assert.deepEqual([bare.program.ping, bare.program.server], ["", ""]);
  const linked = cardOf({}, { ping: 180, sv: 28 }).program;
  assert.deepEqual([linked.ping, linked.server], ["ping 180 ms", "server 28 FPS"]);
});

// ---- nothing changed for whoever does not send them ----

test("a member without any new key looks as before", (t) => {
  const before = JSON.parse(fs.readFileSync(new URL("without-new-keys.json", import.meta.url), "utf8"));
  const now = looks(fakePage(t));
  assert.deepEqual(Object.keys(now), Object.keys(before));
  for (const [what, lines] of Object.entries(now)) {
    // The new column of the VITALS table is there for everybody, and empty.
    const rest = what.endsWith("vitals") ? lines.filter((line) => line !== "vital-label | INJ") : lines;
    assert.deepEqual(rest, before[what], what);
  }
});

// ---- the demo ----

test("every demo op shows each of them, and in each squad two send none", () => {
  const KEYS = ["op", "seat", "arm", "gs", "ld", "mm", "xt", "air", "atm", "g", "sf", "cm", "sv", "ping", "al"];
  for (const shape of ["squad", "platoon", "company"]) {
    const seen = new Set();
    const silent = new Map();
    for (let secs = 0; secs < DEMO_LOOP_SECS; secs += 1) {
      const now = NOW + secs * 1000;
      const op = cleanOp(demoOp(shape, now, NOW));
      const everyone = members(op, now);
      const me = everyone.find(({ uid }) => uid === DEMO_ME);
      seen.add(`server ${serverTone(serverRate(everyone, me, me.shard))}`);
      if (me.ping !== undefined) seen.add("ping");
      for (const view of everyone) {
        if (view.air === false && view.atm === 0) seen.add("vacuum");
        if (view.xt === -60) seen.add("cold");
        if (activityText(view)) seen.add(activityText(view));
        if (view.level === "notingame") seen.add(whyNotInGame(view));
        if (view.inj.length === 2 && view.inj.some(({ t }) => t === 1)) seen.add("injuries");
        if (view.arm) seen.add("armistice");
      }
      for (const { id } of opTree(op).squads) {
        const none = squadMembers(op, id, now).filter((view) => view.level !== "offline" && !view.inj.length && KEYS.every((key) => !view[key] && view[key] !== 0 && view[key] !== false)).map(({ uid }) => uid);
        silent.set(id, new Set(none.filter((uid) => !silent.has(id) || silent.get(id).has(uid))));
      }
    }
    const wanted = ["server ", "server warn", "server bad", "ping", "vacuum", "cold", "MINING", "TURRET", "at the main menu", "loading", "injuries", "armistice"];
    assert.deepEqual(wanted.filter((each) => !seen.has(each)), [], shape);
    for (const [id, uids] of silent) assert.ok(uids.size >= 2, `${shape} ${id}: ${[...uids]}`);
  }
});
