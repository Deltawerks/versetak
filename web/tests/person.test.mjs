import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO_LOOP_SECS, DEMO_ME, demoOp } from "../demo.js";
import { cleanOp, members, newOpPlan } from "../op.js";
import { personCard } from "../person.js";
import { openBoard, settle } from "./board-page.mjs";

const NOW = 1_800_000_000_000;
const SHIP = "Anvil Carrack : HALYARD";
const BODY = { hp: 77, o2: 98, hr: 72, bt: 37, food: 80, water: 60 };

/** The card of `a` in a platoon op; `others` are more people as `[slow, vitals, assign]`. */
function cardOf(slow = {}, vitals = BODY, { assign = { unit: "s1" }, others = {}, me = null, shape = "platoon", near = {} } = {}) {
  const people = { a: [{ handle: "KESTREL", ...slow }, vitals, assign], ...others };
  const pick = (index) => Object.fromEntries(Object.entries(people).filter(([, person]) => person[index]).map(([uid, person]) => [uid, person[index]]));
  const records = Object.fromEntries(Object.entries(pick(0)).map(([uid, record]) => [uid, { lvl: "up", in_game: true, seen: NOW - 3000, ch: "LIVE", ver: "0.2.1", loco: "on_foot", place: ["Stanton", "microTech", "New Babbage"], shard: "shard-1", ...record }]));
  const fast = Object.fromEntries(Object.entries(pick(1)).map(([uid, record]) => [uid, { seen: NOW - 3000, ...record }]));
  const op = cleanOp({ ...newOpPlan(shape), roster: records, vitals: fast, assign: pick(2) });
  const everyone = members(op, NOW);
  const view = everyone.find(({ uid }) => uid === "a");
  return personCard({ op, everyone, row: { view, trace: "", you: me === "a", ...near }, meUid: me, now: NOW });
}
const PARTS = ["who", "state", "body", "where", "mission", "ship", "program"];
const partsOf = (card) => PARTS.filter((part) => card[part]);
const contract = (id, t, extra = {}) => ({ ct: { id, t, g: "Northline", o: "Fly", n: 2, m: 5, end: NOW + 60_000, ...extra } });

test("which parts a card has", () => {
  assert.deepEqual(partsOf(cardOf()), ["who", "state", "body", "where", "program"]);
  assert.deepEqual(partsOf(cardOf({ lvl: "down", st_at: NOW - 5000 }, { ...BODY, hp: 0 })), ["who", "state", "body", "where", "program"]);
  assert.deepEqual(partsOf(cardOf({ lvl: "dead" }, { ...BODY, hp: 0 })), ["who", "state", "body", "where", "program"]);
  assert.deepEqual(partsOf(cardOf({ in_game: false, gl: "wait" }, {})), ["who", "state", "program"]);
  assert.deepEqual(partsOf(cardOf({ seen: NOW - 200_000 }, { ...BODY, seen: NOW - 200_000 })), ["who", "state", "where", "program"]);
  assert.deepEqual(partsOf(cardOf({}, null)), ["who", "state", "where", "program"], "the fast record is on its way");
  assert.deepEqual(partsOf(cardOf({ ...contract("1", "ESCORT"), ship: SHIP, veh: "spaceship", crew: "pilot", loco: "seated", qt: { n: "Carrack", state: "idle" } })), PARTS);
  assert.equal(cardOf({ ship: SHIP, crew: "gunner", loco: "seated" }).ship, null, "only for whoever flies");
});

test("who: squad and platoon, the lead, the way to their squad", () => {
  const read = (options) => (({ handle, you, role, leadText, squad, unit }) => [handle, you, role, leadText, squad, unit])(cardOf({}, BODY, options).who);
  assert.deepEqual(read({ assign: { unit: "s2", role: "medic", lead: "squad" } }), ["KESTREL", false, "medic", "Squad leader", "BRAVO", "s2"]);
  assert.deepEqual(read({ shape: "company", assign: { unit: "s4" }, me: "a" }), ["KESTREL", true, "member", "", "2ND PLATOON · DELTA", "s4"]);
  assert.deepEqual(read({ assign: {} }).slice(4), ["No squad", null]);
  assert.deepEqual(read({ shape: "squad", assign: {} }).slice(4), ["ALPHA", "s1"]);
});

test("state: the level, and why or since when", () => {
  const read = (slow, vitals, options) => (({ level, health, clock, note, help }) => [level, health, clock, note, help])(cardOf(slow, vitals, options).state);
  assert.deepEqual(read(), ["up", "77%", "", "", ""]);
  assert.deepEqual(read({ lvl: "down", st_at: NOW - 65_000 }, { ...BODY, hp: 100 }), ["down", "", "1:05", "", ""], "no old number beside it");
  assert.deepEqual(read({ lvl: "dead" }, { ...BODY, hp: 100 }), ["dead", "", "", "", ""]);
  assert.deepEqual(read({ seen: NOW - 200_000 }, { ...BODY, seen: NOW - 200_000 }), ["offline", "", "", "last heard 3:20 ago", ""]);
  const reasons = { wait: "waiting for the game", notel: "Game Telemetry is off in HOTFIX", refused: "HOTFIX needs a restart", nogame: "game not found" };
  for (const [gl, why] of Object.entries(reasons)) {
    const [level, health, , note, help] = read({ in_game: false, gl, ch: "HOTFIX" }, {});
    assert.deepEqual([level, health, note, help], ["notingame", "", why, ""], gl);
    const todo = read({ in_game: false, gl, ch: "HOTFIX" }, {}, { me: "a" })[4];
    if (gl === "wait") assert.equal(todo, "", "waiting for the game needs no advice, on your own card either");
    else assert.notEqual(todo, "", `${gl}: on your own card, what to do`);
  }
});

test("body: every reading that is known, in the tone of its mark, and a sentence for each mark", () => {
  const { cells, sentences } = cardOf({ lvl: "low" }, { ...BODY, o2: 7, bt: 34, tox: 3 }).body;
  assert.deepEqual(cells.map(({ label, text, unit, tone, value }) => [label, text, unit, tone, value]), [
    ["O2", "7", "%", "bad", 7], ["PULSE", "72", "bpm", "", undefined], ["TEMP", "34.0", "°C", "warn", undefined], ["RAD", "0.00", "", "", undefined],
    ["TOX", "3", "of 3", "bad", undefined], ["FOOD", "80", "%", "", 80], ["WATER", "60", "%", "", 60],
  ]);
  assert.deepEqual(sentences, [{ text: "Oxygen 7%", tone: "bad" }, { text: "Intoxication 3 of 3", tone: "bad" }, { text: "Cold: body at 34 °C", tone: "warn" }]);
  assert.deepEqual(cardOf({}, { hp: 50, hr: 80 }).body.cells.map(({ label }) => label), ["PULSE", "RAD", "TOX"]);
});

test("where: how they move, the ship, the whole path, the shard and who is near", () => {
  const read = (slow, options, vitals = BODY) => (({ title, how, ship, owner, path, shard, elsewhere, near }) => [title, how, ship, owner, path, shard, elsewhere, near])(cardOf(slow, vitals, options).where);
  const path = "Stanton › microTech › New Babbage";
  assert.deepEqual(read({}), ["Where", "ON FOOT", "", "", path, "shard-1", false, ""]);
  assert.deepEqual(read({ ship: SHIP, loco: "seated", crew: "gunner", veh: "spaceship" }, { near: { withYou: true } }),
    ["Where", "SEATED · SHIP · Gunner", "SEATED · Anvil Carrack", "Owner HALYARD", path, "shard-1", false, "WITH YOU"]);
  assert.deepEqual(read({ ship: SHIP }, { near: { sameArea: true } }).slice(1, 4), ["ON FOOT", "AT Anvil Carrack", "Owner HALYARD"]);
  assert.deepEqual(read({ ship: SHIP }, { others: { p: [{ handle: "HALYARD", ship: SHIP, loco: "seated", crew: "pilot" }] } })[2], "ABOARD Anvil Carrack");
  assert.deepEqual(read({ loco: "eva" }, { near: { sameArea: true } }).slice(1, 8), ["EVA", "", "", path, "shard-1", false, "SAME AREA"]);
  assert.deepEqual(read({}, { near: { otherShard: true } }).slice(5), ["shard-1", true, ""]);
  assert.deepEqual(read({ seen: NOW - 200_000, ship: SHIP }, {}, null).slice(0, 5), ["Last known place", "", "", "", path]);
});

test("mission: the squad's, or their own", () => {
  const read = (slow, others) => cardOf(slow, BODY, { others }).mission;
  const mate = (ct, extra = {}) => ({ b: [{ handle: "B", ...ct }, null, { unit: "s1", ...extra }] });
  assert.deepEqual(read(contract("1", "ESCORT [300 REP]")), {
    title: "ESCORT", giver: "Northline", objective: "Fly", progress: { cells: 5, lit: 2, text: "2/5" }, left: { text: "1:00", words: "1 minute left", late: false }, whose: "the squad's mission",
  });
  assert.equal(read(contract("1", "ESCORT"), mate(contract("1", "ESCORT"))).whose, "the squad's mission");
  assert.equal(read(contract("1", "ESCORT"), mate(contract("2", "MINE"), { lead: "squad" })).whose, "own contract");
  assert.equal(cardOf(contract("1", "ESCORT"), BODY, { assign: {} }).mission.whose, "own contract", "without a squad there is none");
  assert.equal(read(contract("1", "ESCORT", { end: undefined })).left, null);
});

test("ship: what the pilot's own program says", () => {
  const flying = { ship: SHIP, veh: "spaceship", crew: "pilot", loco: "seated" };
  const card = cardOf({ ...flying, qt: { n: "Carrack Expedition", state: "traveling", dest: "Hurston", eta: NOW + 42_000 } }, { ...BODY, hull: 92, sh: 40, h2: 80, qf: 65 });
  assert.deepEqual(card.ship, {
    name: "Carrack Expedition", quantum: { label: "Quantum", dest: "Hurston", time: "0:42" },
    values: [{ label: "Hull", text: "92%", tone: "" }, { label: "Shields", text: "40%", tone: "" }, { label: "H2", text: "80%", tone: "" }, { label: "QF", text: "65%", tone: "" }],
  });
  const bare = cardOf({ ...flying, qt: { n: "Carrack", state: "idle" } }, { ...BODY, hull: 20 }).ship;
  assert.deepEqual([bare.quantum, bare.values], [{ label: "Idle", dest: "", time: "" }, [{ label: "Hull", text: "20%", tone: "bad" }]]);
  assert.equal(cardOf(flying).ship.name, "Anvil Carrack", "without a drive, the ship's model");
});

test("ship: nothing about a quantum drive in a vehicle without one", () => {
  const driving = (veh, state, vitals = {}) => cardOf({ ship: "Tumbril Cyclone : A", veh, crew: "pilot", loco: "seated", qt: { n: "Cyclone", state } }, { ...BODY, ...vitals }).ship.quantum;
  for (const veh of ["ground", "gravlev", "boat"]) assert.equal(driving(veh, "off", { qf: 0 }), null, veh);
  assert.equal(driving("spaceship", "off"), null, "a ship that reports no quantum fuel either");
  assert.deepEqual(driving("spaceship", "off", { qf: 60 }), { label: "Off", dest: "", time: "" }, "it is there, and off");
});

test("program: its version, the install and how old the record is", () => {
  assert.deepEqual(cardOf().program, { version: "0.2.1", install: "LIVE", heard: "3 s ago", ping: "", server: "" });
  assert.equal(cardOf({ seen: NOW - 200_000 }, null).program.heard, "3:20 ago");
});

test("every person of the demo has a card at every moment", () => {
  for (const shape of ["squad", "platoon", "company"]) for (let secs = 0; secs < DEMO_LOOP_SECS; secs += 7) {
    const now = NOW + secs * 1000;
    const op = cleanOp(demoOp(shape, now, NOW));
    const everyone = members(op, now);
    for (const view of everyone) {
      const card = personCard({ op, everyone, row: { view, trace: "" }, meUid: DEMO_ME, now });
      assert.ok(card.who.handle && card.state.level && card.program, `${shape} ${secs} ${view.handle}`);
    }
  }
});

// ---- on the board ----

const handles = (root, name) => root.all(name).filter((button) => button.getAttribute("aria-label")?.endsWith("details"));

test("a press on a callsign opens that person's card and loads their fast record; closing drops it", async (t) => {
  const { page, asked } = await openBoard(t, "#demo=company&v=co");
  const [first] = page("company").all("pip").filter((pip) => pip.getAttribute("aria-label").startsWith("GANNET:"));
  assert.ok(!asked.at(-1).includes("demo-gannet"), "a company asks for the pilots only");
  first.click();
  await settle();
  assert.equal(page("person").open, true);
  assert.equal(page("person-name").textContent, "GANNET");
  assert.ok(asked.at(-1).includes("demo-gannet"));
  assert.equal(page("person-body-part").hidden, false, "and it has arrived");
  page("person").close();
  await settle();
  assert.ok(!asked.at(-1).includes("demo-gannet"));
});

test("callsigns open the card wherever they stand, and nothing under them", async (t) => {
  for (const [hash, place, name] of [["#demo=squad", "squads", "handle"], ["#demo=squad", "own", "handle"], ["#demo=platoon&v=p1", "platoon", "member-handle"]]) {
    await t.test(`${hash} ${place}`, async (sub) => {
      const { page, location } = await openBoard(sub, hash);
      const [button] = handles(page(place), name);
      const label = button.textContent;
      button.click();
      assert.deepEqual([page("person").open, page("person-name").textContent, location.hash], [true, label, hash]);
      assert.equal(button.getAttribute("aria-label"), `${label}: details`);
    });
  }
});

test("a callsign inside something that can be pressed opens only the card", async (t) => {
  // A pip and the name of someone down stand in a tile that opens its squad.
  for (const name of ["pip", "exception-handle"]) {
    await t.test(name, async (sub) => {
      const { page, location } = await openBoard(sub, "#demo=company&v=co");
      const callsign = page("company").all("tile").flatMap((tile) => tile.all(name)).find(({ parentElement }) => !parentElement.hidden);
      callsign.click();
      assert.deepEqual([page("person").open, location.hash], [true, "#demo=company&v=co"]);
      page("person").close();
      // The same press beside it does open the squad, so the tile was listening.
      callsign.parentElement.click();
      assert.match(location.hash, /^#demo=company&v=s\d$/);
    });
  }
});

test("a press on the role still opens the role menu, on the row and on the card", async (t) => {
  const { page } = await openBoard(t, "#demo=squad");
  page("squads").all("role")[0].click();
  assert.deepEqual([page("role").open, page("person").open], [true, false]);
  page("role").close();
  handles(page("squads"), "handle")[0].click();
  page("person-role").fire("click", { detail: 0 });
  assert.equal(page("role").open, true);
  assert.equal(page("role-who").textContent, page("person-name").textContent);
});

test("the second click of a double-click does nothing on the card; SHOW SQUAD closes it and goes there", async (t) => {
  const { page, location } = await openBoard(t, "#demo=platoon&v=p1");
  handles(page("platoon"), "member-handle")[0].click();
  page("person").fire("pointerdown");
  page("person").fire("click", { detail: 2 });
  page("person-show").fire("click", { detail: 2 });
  page("person-role").fire("click", { detail: 2 });
  assert.deepEqual([page("person").open, page("role").open, location.hash], [true, false, "#demo=platoon&v=p1"]);
  page("person-show").fire("click", { detail: 0 });
  assert.deepEqual([page("person").open, location.hash], [false, "#demo=platoon&v=s1"]);
});

test("whoever leaves the op while their card is open: it says so and stays", async (t) => {
  const { page, store, board } = await openBoard(t, "#demo=squad");
  handles(page("own"), "handle")[0].click();
  const leaving = store.simulateLeave(store.code);
  t.mock.timers.tick(5000);
  await leaving;
  await settle();
  board.render();
  assert.deepEqual([page("person").open, page("person-gone").textContent], [true, "VANGUARD has left the op."]);
  assert.equal(page("person-state").hidden, true);
});
