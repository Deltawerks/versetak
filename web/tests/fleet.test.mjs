// The fleet view: who is in which ship, what a ship's tile says, and which records it asks for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO_ME } from "../demo.js";
import { FLEETS, fleetOp } from "../demo-fleet.js";
import { SHIPS_SHOWN, byShip, faultMarks, fleetLayout, fleetSummary, footLayout, moreShips, shipState } from "../fleet.js";
import { cleanOp, fleetInterest, members, newOpPlan, opHash, ownQuantum, packView, parseOpHash, parseView, trail, upView, validView } from "../op.js";
import { alarmChips } from "../readout.js";
import { createFleet } from "../views/fleet.js";
import { openBoard } from "./board-page.mjs";
import { fakePage } from "./fake-dom.mjs";

const NOW = 1_800_000_000_000;
const SHIP = "Anvil Carrack : OWNER";
const FLEET = { kind: "fleet" };
const seat = (crew, more = {}) => ({ ship: SHIP, loco: "seated", crew, veh: "spaceship", ...more });

/** `people`: uid → [slow, fast]; a fast record only for those who have one here. */
function opOf(people, shape = "squad") {
  const each = (index, make) => Object.fromEntries(Object.entries(people).filter(([, person]) => person[index]).map(([uid, person]) => [uid, make(person[index], uid)]));
  return cleanOp({
    ...newOpPlan(shape),
    roster: each(0, (slow, uid) => ({ handle: uid.toUpperCase(), lvl: "up", hb: 5, in_game: true, seen: NOW, loco: "on_foot", ver: "0.2.5", ...slow })),
    vitals: each(1, (fast) => ({ seen: NOW, ...fast })),
  });
}
const fleetOf = (people) => byShip(members(opOf(people), NOW), NOW);
const shipOf = (slow, fast, others = {}) => fleetOf({ pilot: [seat("pilot", slow), fast], ...others }).ships[0];
const names = (views) => views.map(({ handle }) => handle);

/** The view drawn on a page that knows only what it uses. */
function draw(t, fleet, me = null) {
  const page = fakePage(t);
  createFleet(page("fleet"), { card() {} })(fleet, me);
  return page("fleet");
}
const texts = (root, name) => root.all(name).map(({ textContent }) => textContent);

test("a ship that two people say they fly: nobody does, and nothing is claimed of it, also with its owner among them", () => {
  const qt = { n: "y", state: "idle" };
  const evil = [seat("pilot", { qt: { n: "x", state: "traveling", dest: "PYRO", eta: NOW + 90_000 }, handle: "AAA" }), { hull: 1, sh: 0, al: { m: 1, p: 2 } }];
  const look = ({ state, piloted, hull, shields, alarms, faults, tone, crew }) => [state.text, piloted, hull, shields, alarms, faults, tone, crew.filter(({ seatMark }) => seatMark === "pilot").map(({ handle }) => handle)];
  const fast = { hull: 92, sh: 60 };
  for (const handle of ["OWNER", "PILOT"]) assert.deepEqual(look(shipOf({ handle, qt, mm: "scm" }, fast, { evil })), ["NOT CLEAR WHO IS FLYING IT", false, undefined, undefined, alarmChips({ m: 1, unsure: ["m"] }), [], "down", []]);
  assert.deepEqual(look(shipOf({ mm: "scm" }, fast, { evil: [{ ...evil[0], loco: "on_foot", crew: undefined }, evil[1]] })), look(shipOf({ mm: "scm" }, fast)), "the other one got up");
});

test("an alarm of a ship that two people say they fly has a question mark, on its tile and on the one for the rest", () => {
  const qt = { n: "x", state: "idle" };
  const liar = [seat("pilot", { handle: "AAA", qt })];
  const texts = (al, others) => shipOf({ qt }, { al }, others).alarms.map(({ text, tone, urgent }) => [text, tone, urgent]);
  assert.deepEqual(texts({ m: 1, h: 1, p: 2 }, { liar }), [["MISSILE?", "bad", true], ["TAKING HITS?", "bad", true]]);
  assert.deepEqual(texts({ m: 1 }), [["MISSILE", "bad", true]]);
  assert.deepEqual(texts({ p: 2 }, { liar }), []);
  const ships = (count, sure) => Array.from({ length: SHIPS_SHOWN + 1 }, (_, i) => ({ alarms: i >= SHIPS_SHOWN + 1 - count ? [{}] : [], isUnsure: !sure || i % 2 === 0 }));
  assert.equal(moreShips(ships(1, false)).alarm, "1 REPORTS A MISSILE OR HITS?");
  assert.equal(moreShips(ships(2, true)).alarm, "2 REPORT A MISSILE OR HITS");
});

// ---- who is where ----

test("a ship's people are everyone whose record names it: seated, walking about inside, or just stepped out", () => {
  const other = "Aegis Gladius : B";
  const people = { pilot: [seat("pilot")], gunner: [seat("gunner")], walker: [{ ship: SHIP }], outside: [{ ship: SHIP, loco: "eva" }], solo: [seat("pilot", { ship: other })], ground: [{}] };
  for (const pilot of [{}, { ld: true }]) {
    const { ships, foot } = fleetOf({ ...people, pilot: [seat("pilot", pilot)] });
    assert.deepEqual(ships.map(({ id, crew }) => [id, names(crew)]), [[other, ["SOLO"]], [SHIP, ["GUNNER", "OUTSIDE", "PILOT", "WALKER"]]]);
    assert.deepEqual([names(foot), ships[1].model, ships[1].owner], [["GROUND"], "Anvil Carrack", "OWNER"]);
  }
});

test("a pilot who gets up keeps the tile, its place and its people, and has no mark any more", () => {
  const others = { solo: [seat("pilot", { ship: "RSI Zeus : B" })], walker: [{ ship: SHIP }], ground: [{}] };
  const look = (pilot) => {
    const { ships, foot } = fleetOf({ ...others, pilot: [pilot, { hull: 80, sh: 60, al: { m: 1 } }] });
    return { tiles: ships.map(({ id, crew }) => [id, names(crew)]), foot: names(foot), first: ships[0] };
  };
  const [sits, stands] = [look(seat("pilot")), look({ ship: SHIP })];
  assert.deepEqual([stands.tiles, stands.foot], [sits.tiles, sits.foot]);
  assert.deepEqual(sits.first.crew.map(({ seatMark }) => seatMark), ["pilot", ""]);
  const { state, piloted, hull, alarms, crew } = stands.first;
  assert.deepEqual([state.text, piloted, hull, alarms, crew.map(({ seatMark }) => seatMark)], ["NOBODY IN THE OP IS FLYING IT", false, undefined, [], ["", ""]]);
  // What a record still says of a seat counts only for someone who sits.
  assert.deepEqual(look({ ship: SHIP, crew: "pilot" }).first.state.text, "NOBODY IN THE OP IS FLYING IT");
  assert.equal(fleetOf({ a: [{ ship: SHIP, crew: "gunner" }] }).ships[0].crew[0].seatMark, "");
});

test("the tile is there as long as one person is with the ship and not away", () => {
  assert.deepEqual(names(fleetOf({ a: [{ ship: SHIP }] }).ships[0].crew), ["A"]);
  assert.deepEqual(names(fleetOf({ a: [{ ship: SHIP, lvl: "dead" }] }).ships[0].crew), ["A"], "the dead are not away");
  for (const away of [{ seen: NOW - 200_000 }, { in_game: false }]) assert.deepEqual(fleetOf({ a: [seat("pilot", away)] }), { ships: [], vehicles: [], foot: [] });
});

test("on foot: whoever's record names no ship, without those who are away", () => {
  const { ships, foot } = fleetOf({
    up: [{}], down: [{ lvl: "down" }], dead: [{ lvl: "dead" }], floating: [{ loco: "eva" }], offline: [{ seen: NOW - 200_000 }], menu: [{ in_game: false }],
    pilot: [seat("pilot")], stepped: [{ ship: SHIP }], outside: [{ ship: SHIP, loco: "eva" }],
  });
  assert.deepEqual([names(foot), names(ships[0].crew)], [["DEAD", "DOWN", "FLOATING", "UP"], ["OUTSIDE", "PILOT", "STEPPED"]]);
});
test("the tiles are in the order of the ships' names, whatever happens to them", () => {
  const ships = ["RSI Zeus : A", "aegis Gladius : C", "Aegis Gladius : B", "Drake Cutlass Black : D"];
  const people = (al) => Object.fromEntries(ships.map((ship, i) => [`u${i}`, [seat("pilot", { ship }), { ...(i === 0 && { al }) }]]));
  const order = (al) => fleetOf(people(al)).ships.map(({ id }) => id);
  assert.deepEqual(order(undefined), ["Aegis Gladius : B", "aegis Gladius : C", "Drake Cutlass Black : D", "RSI Zeus : A"]);
  assert.deepEqual(order({ m: 1 }), order(undefined));
});

// ---- what a ship says ----

test("each state", () => {
  const state = (slow) => (({ text, dest, time }) => [text, dest, time].filter(Boolean))(shipOf(slow, {}).state);
  const drive = (state, more = {}) => ({ n: "Carrack", state, ...more });
  assert.deepEqual(state({ ld: true, mm: "scm" }), ["LANDED"]);
  assert.deepEqual([state({ mm: "nav" }), state({ mm: "scm", qt: drive("idle") }), state({ mm: "stealth" })], [["NAV"], ["SCM"], ["STEALTH"]]);
  assert.deepEqual(state({ mm: "nav", qt: drive("aligning", { dest: "Hurston" }) }), ["SPOOLING"]);
  assert.deepEqual(state({ mm: "nav", qt: drive("traveling", { dest: "Hurston", eta: NOW + 42_000 }) }), ["QUANTUM", "Hurston", "0:42"]);
  assert.deepEqual(state({ qt: drive("traveling") }), ["QUANTUM"], "without a destination or a time");
  assert.deepEqual([state({ mm: "nav", qt: drive("cooldown") }), state({ ld: true, qt: drive("cooldown") })], [["COOLDOWN"], ["LANDED"]]);
  assert.deepEqual(state({}), [], "a pilot whose program says nothing about it");
  assert.equal(shipState(undefined, NOW).text, "NOBODY IN THE OP IS FLYING IT");
});

test("nobody in the op flies it: said so, without bars, alarms or faults; an away pilot is none", (t) => {
  const people = { gunner: [seat("gunner"), { hull: 50, sh: 50, al: { m: 1 } }] };
  for (const more of [{}, { pilot: [seat("pilot", { seen: NOW - 200_000 }), null] }]) {
    const [ship] = fleetOf({ ...people, ...more }).ships;
    assert.deepEqual([ship.state.text, ship.piloted, ship.hull, ship.shields, ship.alarms, ship.faults, ship.tone], ["NOBODY IN THE OP IS FLYING IT", false, undefined, undefined, [], [], ""]);
  }
  const root = draw(t, fleetOf(people));
  assert.deepEqual([texts(root, "ship-word"), root.all("ship-gauges")[0].classList.contains("unknown")], [["NOBODY IN THE OP IS FLYING IT"], true]);
});

test("the alarms stand in the place of the state while they last, and the tile's edge is that of down", async (t) => {
  const look = (sub, al) => {
    const root = draw(sub, fleetOf({ pilot: [seat("pilot", { mm: "scm" }), { al }] }));
    const [state] = root.all("ship-doing");
    const lights = root.all("ship-alarms")[0];
    return [state.hidden ? "" : root.all("ship-word")[0].textContent, lights.hidden ? [] : lights.children.map(({ textContent }) => textContent), root.all("ship")[0].dataset.tone ?? ""];
  };
  for (const [al, wanted] of [
    [undefined, ["SCM", [], ""]], [{ m: 1 }, ["", ["MISSILE"], "down"]], [{ h: 1 }, ["", ["TAKING HITS"], "down"]],
    [{ m: 1, h: 1 }, ["", ["MISSILE", "TAKING HITS"], "down"]], [{ p: 2, x: 1 }, ["SCM", [], ""]],
  ]) await t.test(JSON.stringify(al ?? null), (sub) => assert.deepEqual(look(sub, al), wanted));
});

test("faults: small marks, red when severe and then first; that something is close is no fault", () => {
  const { faults } = shipOf({}, { al: { m: 1, x: 1, p: 1, w: 1, t: 2, s: 1, c: 1, q: 2, r: 1 } });
  const { shown, more, hidden } = faultMarks(faults);
  assert.deepEqual(shown.map(({ text, tone }) => [text, tone]), [["THRUSTERS", "bad"], ["QDRIVE", "bad"], ["POWER", "warn"], ["WEAPONS", "warn"]]);
  assert.deepEqual([more, hidden], ["+3", "Minor fault: SHIELDS · Minor fault: COOLING · Minor fault: RADAR"]);
  assert.deepEqual(faultMarks([]), { shown: [], more: "", hidden: "" });
});

test("hull and shields: a bar and its percent each, from the pilot's record; the hull has its colour from the squad view", (t) => {
  const root = draw(t, fleetOf({ pilot: [seat("pilot"), { hull: 44, sh: 15 }], gunner: [seat("gunner"), { hull: 1, sh: 1 }] }));
  const gauges = root.all("ship-gauge");
  assert.deepEqual(gauges.map((gauge) => [gauge.textContent.replace(/\d.*$/, ""), gauge.all("ship-percent")[0].textContent, gauge.all("lit").length, gauge.dataset.tone ?? ""]),
    [["Hull", "44%", 8, "warn"], ["Shields", "15%", 3, ""]]);
  assert.equal(root.all("ship-gauges")[0].classList.contains("unknown"), false);
});

test("a box per person aboard: their health, the pilot and the gunners marked, you outlined, who is down named with the time", (t) => {
  const down = { lvl: "down", hb: 0, st_at: NOW - 42_000 };
  const root = draw(t, fleetOf({ gunner: [seat("gunner", { hb: 3 })], pilot: [seat("pilot")], rider: [{ ship: SHIP, ...down }], zoe: [seat("crew", { lvl: "crit", hb: 1 })] }), "zoe");
  const pips = root.all("people")[0].all("pip");
  assert.deepEqual(pips.map((pip) => [pip.title, pip.dataset.level, String(pip.dataset.fill), pip.children.length, pip.classList.contains("you")]), [
    ["GUNNER: Up · Gunner", "up", "3", 1, false], ["PILOT: Up · Pilot", "up", "5", 1, false], ["RIDER: Down", "down", "undefined", 0, false], ["ZOE: Critical", "critical", "1", 0, true],
  ]);
  const lines = root.all("exception").filter(({ hidden }) => !hidden).map(({ textContent }) => textContent);
  assert.deepEqual([lines, root.all("ship")[0].dataset.tone], [["Down RIDER 0:42"], "down"], "whoever is critical is not named");
});

test("the band says how many are on foot, with a box each", (t) => {
  const root = draw(t, fleetOf({ a: [{}], b: [{}], away: [{ seen: NOW - 200_000 }] }));
  const [band, ...more] = root.all("foot").filter(({ hidden }) => !hidden);
  assert.deepEqual([texts(band, "foot-head"), band.all("pip").length, more], [["ON FOOT 2"], 2, []]);
  assert.equal(root.all("ship-none")[0].hidden, false);
});

test("whoever is seated in no ship's tile stands in a band of their own, before those on foot, and an empty band is left out", async (t) => {
  const tank = seat("pilot", { veh: "ground", shard: "a" });
  const people = { pilot: [seat("pilot", { shard: "a" })], t1: [tank], t2: [{ ...tank, crew: "gunner" }], t3: [{ ...tank, ship: "" }] };
  const { ships, vehicles, foot } = fleetOf({ ...people, walker: [{}] });
  assert.deepEqual([names(ships[0].crew), names(vehicles), names(foot)], [["PILOT"], ["T1", "T2", "T3"], ["WALKER"]]);
  for (const [who, wanted] of [[{ ...people, walker: [{}] }, ["IN VEHICLES 3", "ON FOOT 1"]], [people, ["IN VEHICLES 3"]], [{ pilot: people.pilot, walker: [{}] }, ["ON FOOT 1"]], [{ pilot: people.pilot }, []]]) {
    await t.test(wanted.join(", ") || "neither", (sub) => {
      const bands = draw(sub, fleetOf(who)).all("foot").filter(({ hidden }) => !hidden);
      assert.deepEqual(bands.map((band) => band.all("foot-head")[0].textContent), wanted);
    });
  }
});

// ---- the screen ----

test("up to twelve tiles have a place, and they are larger when there are fewer", () => {
  assert.deepEqual([1, 2, 3, 4, 6, 8, 9, 12, 14].map((n) => Object.values(fleetLayout(n)).slice(0, 2)), [[2, 1], [2, 1], [3, 1], [2, 2], [3, 2], [4, 2], [3, 3], [4, 3], [4, 3]]);
  for (let n = 1; n <= 12; n += 1) assert.ok(fleetLayout(n).columns * fleetLayout(n).rows >= n && fleetLayout(n).scale >= 1, String(n));
  assert.ok(fleetLayout(4).scale > fleetLayout(12).scale);
  for (const n of [0, 1, 36, 37, 90, 91, 384]) assert.ok(footLayout(n).rows <= 3 && footLayout(n).rows * footLayout(n).columns >= n, String(n));
});

test("more ships than fit: the last tile says how many, and how many of those report a missile or hits", (t) => {
  const ships = (n, hit = []) => Array.from({ length: n }, (_, i) => ({ alarms: hit.includes(i) ? [{}] : [] }));
  assert.deepEqual(moreShips(ships(12, [11])), { hidden: 0, count: "", alarm: "" });
  assert.deepEqual(moreShips(ships(13)), { hidden: 2, count: "+2 MORE", alarm: "" });
  assert.deepEqual(moreShips(ships(14, [0, 11])), { hidden: 3, count: "+3 MORE", alarm: "1 REPORTS A MISSILE OR HITS" });
  assert.equal(moreShips(ships(14, [11, 13])).alarm, "2 REPORT A MISSILE OR HITS");
  const root = draw(t, fleetSummary(cleanOp(fleetOp("fleet-14", NOW, NOW)), NOW));
  const tiles = root.all("ship");
  assert.deepEqual([tiles.filter(({ className }) => /beyond/.test(className)).length, tiles.length, tiles.at(-1).textContent], [3, 15, "+3 MORE1 REPORTS A MISSILE OR HITS"]);
});

test("the main panel counts down my ship's arrival for both pilot and passenger", () => {
  const qt = { n: "Anvil Carrack", state: "traveling", eta: NOW + 32500, dest: "Area18" };
  const everyone = members(opOf({
    pilot: [seat("pilot", { qt, shard: "a" })],
    passenger: [{ ship: SHIP, shard: "a" }],
    outside: [{ ship: SHIP, loco: "eva" }],
    elsewhere: [seat("gunner", { shard: "b" })],
    other: [seat("pilot", { ship: "Zeus : B", qt: { ...qt, eta: NOW + 90000 } })],
  }), NOW);
  const me = (uid) => everyone.find((v) => v.uid === uid);
  assert.equal(ownQuantum(me("pilot"), everyone, NOW).etaSecs, 33);
  assert.deepEqual(ownQuantum(me("passenger"), everyone, NOW + 1000), { state: "traveling", dest: "Area18", etaSecs: 32 });
  for (const uid of ["outside", "elsewhere", "missing"]) assert.equal(ownQuantum(me(uid), everyone, NOW), null);
  assert.equal(ownQuantum(me("passenger"), everyone, qt.eta), null);
  assert.equal(ownQuantum(me("passenger"), [], NOW), null);
  for (const drive of [{ ...qt, state: "aligning" }, { ...qt, eta: null }, { ...qt, eta: NOW + 90_000_000 }]) {
    assert.equal(ownQuantum({ ...me("pilot"), qt: drive }, everyone, NOW), null);
  }
});

// ---- the address and the view switch ----

test("the fleet has an address, in an op of any shape, and the way back leads to the whole op", () => {
  assert.deepEqual([parseView("fl"), packView(FLEET), opHash({ demo: "squad", view: FLEET })], [FLEET, "fl", "#demo=squad&v=fl"]);
  assert.deepEqual(parseOpHash("#demo=fleet-12&v=fl"), { ...parseOpHash("#demo=fleet-12"), view: FLEET });
  for (const [shape, label, view] of [["squad", "ALPHA", { kind: "squad", id: "s1" }], ["platoon", "1ST PLATOON", { kind: "platoon", id: "p1" }], ["company", "BIG OP", { kind: "company" }]]) {
    const op = cleanOp(newOpPlan(shape, { name: "big op" }));
    assert.deepEqual([validView(op, FLEET), trail(op, FLEET), upView(op, FLEET)], [FLEET, [], { label, view }], shape);
  }
});

test("the shared views keep the selected squad and highlight the active view", async (t) => {
  const { page, board, store, location } = await openBoard(t, "#demo=platoon&v=s2");
  const active = () => ["board", "vitals", "fleet"].filter((name) => page(name + "-open").getAttribute("aria-pressed") === "true");
  assert.deepEqual(active(), ["board"]);
  page("vitals-open").click();
  assert.equal(page("squad-panel").dataset.layout, "vitals");
  assert.deepEqual(active(), ["vitals"]);
  page("fleet-open").click();
  board.open(store, parseOpHash(location.hash));
  assert.deepEqual(active(), ["fleet"]);
  assert.deepEqual([page("strip").hidden, page("op-summary").hidden], [true, false]);
  page("board-open").click();
  assert.equal(location.hash, "#demo=platoon&v=s2");
  board.open(store, parseOpHash(location.hash));
  assert.deepEqual(active(), ["board"]);
  assert.equal(page("squad-panel").dataset.layout, "board");
  assert.deepEqual([page("strip").hidden, page("op-summary").hidden], [false, true]);
});

test("FLEET opens from any view, and Esc goes back", async (t) => {
  for (const demo of ["squad", "platoon", "company"]) {
    await t.test(demo, async (sub) => {
      const { page, location, board, press, store } = await openBoard(sub, `#demo=${demo}`);
      assert.equal(page("fleet-open").getAttribute("aria-pressed"), "false");
      page("fleet-open").click();
      assert.equal(location.hash, `#demo=${demo}&v=fl`);
      board.open(store, parseOpHash(location.hash));
      const shown = ["view-squad", "view-echelon", "company", "platoon", "fleet"].filter((id) => !page(id).hidden);
      assert.deepEqual([shown, page("fleet-open").getAttribute("aria-pressed")], [["view-echelon", "fleet"], "true"]);
      press("Escape");
      assert.equal(location.hash, `#demo=${demo}&v=${{ squad: "s1", platoon: "p1", company: "co" }[demo]}`);
    });
  }
});

// ---- what it loads ----

test("the view asks for the pilots' fast records and for nobody else's of the crews", async (t) => {
  const op = opOf({ pilot: [seat("pilot")], gunner: [seat("gunner")], rider: [{ ship: SHIP }], walker: [{}], solo: [seat("pilot", { ship: "Sabre : B" })] });
  assert.deepEqual(fleetInterest(op, NOW).sort(), ["pilot", "solo"]);
  const stale = { ...op, vitals: { pilot: { seen: NOW - 60_000 } } };
  assert.deepEqual(fleetInterest(stale, NOW), fleetInterest(op, NOW), "loading a record does not change the answer");

  const { asked, board } = await openBoard(t, "#demo=fleet-12&v=fl");
  board.render();
  const { roster } = fleetOp("fleet-12", Date.now(), Date.now());
  const pilots = Object.keys(roster).filter((uid) => roster[uid].crew === "pilot");
  assert.equal(pilots.length, 11);
  assert.deepEqual(asked.at(-1), [...pilots, DEMO_ME].sort(), "and yours, which the top bar shows");
});

// ---- the demo ----

test("the demo fleets are valid data and show what there is to show", () => {
  for (const [script, { ships, shape }] of Object.entries(FLEETS)) {
    for (let secs = 0; secs < 120; secs += 1) {
      const now = NOW + secs * 1000;
      const raw = fleetOp(script, now, NOW);
      const op = cleanOp(raw);
      const { claims, slots, ...rest } = JSON.parse(JSON.stringify(raw));
      assert.partialDeepStrictEqual(op, rest, `${script} at ${secs} s`);
      const fleet = fleetSummary(op, now);
      assert.deepEqual([fleet.ships.length, op.meta.shape, fleet.leader], [ships, shape, "VANGUARD"], script);
      assert.ok(fleet.foot.length > 4 && fleet.strength.away === 1);
      if (secs > 5) continue;
      const states = fleet.ships.map(({ state }) => state.text);
      assert.ok(states.includes("QUANTUM") && states.includes("NOBODY IN THE OP IS FLYING IT"), script);
      assert.ok(fleet.ships.some(({ alarms }) => alarms.some(({ text }) => text === "MISSILE")), script);
    }
  }
});
