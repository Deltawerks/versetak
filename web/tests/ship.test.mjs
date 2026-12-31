// What the pilot's program says about the ship: the bar's alarms, faces, countermeasures and chips, the squad's alert, landed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO_LOOP_SECS, DEMO_ME, demoOp } from "../demo.js";
import { isAtLeast, manned } from "../logic.js";
import { readSeats, trackSeats, RECENT_SEAT_MS } from "../boarding.js";
import { ownQuantum, readiness } from "../op.js";
import { aboardText, readyText } from "../readout.js";
import { cleanOp, companySummary, members, newOpPlan, opTree, platoonSummary, ride, rideInterest, vitalsInterest } from "../op.js";
import { alarmChips, countermeasures, droppedFromBar, facesText } from "../readout.js";
import { openBoard } from "./board-page.mjs";
import { createRow, updateMember, whereOf } from "../views/member.js";
import { fakePage } from "./fake-dom.mjs";

const NOW = 1_800_000_000_000;
const SHIP = "Anvil Carrack : PILOT";
const seated = { ship: SHIP, loco: "seated", crew: "pilot", veh: "spaceship", ver: "0.2.2" };

/** `people`: uid → [slow, fast, unit]. */
function opOf(people, shape = "squad") {
  const pick = (index, make) => Object.fromEntries(Object.entries(people).filter(([, person]) => person[index]).map(([uid, person]) => [uid, make(person[index], uid)]));
  return cleanOp({
    ...newOpPlan(shape),
    roster: pick(0, (record, uid) => ({ handle: uid.toUpperCase(), lvl: "up", in_game: true, seen: NOW, loco: "on_foot", ...record })),
    vitals: pick(1, (record) => ({ seen: NOW, hp: 100, ...record })), assign: pick(2, (unit) => ({ unit })),
  });
}
const rideOf = (slow, fast, others = {}) => {
  const everyone = members(opOf({ pilot: [{ ...seated, ...slow }, fast], ...others }), NOW);
  return ride(everyone, everyone, null, NOW);
};
const read = (al) => alarmChips(al).map(({ text, tone, urgent }) => [text, tone, urgent]);

test("alarms: which show, in which order, in which colour", () => {
  assert.deepEqual(read(undefined), []);
  assert.deepEqual(read({ m: 1 }), [["MISSILE", "bad", true]]);
  assert.deepEqual(read({ r: 2, q: 1, c: 2, s: 1, t: 2, w: 1, p: 2, x: 1, h: 1, m: 1 }), [
    ["MISSILE", "bad", true], ["TAKING HITS", "bad", true], ["PROXIMITY", "warn", false], ["POWER", "bad", false], ["WEAPONS", "warn", false],
    ["THRUSTERS", "bad", false], ["SHIELDS", "warn", false], ["COOLING", "bad", false], ["QDRIVE", "warn", false], ["RADAR", "bad", false],
  ]);
});

test("shield faces: four, two, and nothing more than the number for one or for a wrong count", () => {
  assert.equal(facesText([80, 40, 100, 7]), "Front 80 %, back 40 %, left 100 %, right 7 %");
  assert.equal(facesText([80, 0]), "Front 80 %, back 0 %");
  for (const none of [[80], undefined]) assert.equal(facesText(none), "");
  assert.equal(rideOf({}, { sh: 50, sf: [1, 2, 3] }).faces, undefined);
});

test("countermeasures, and their colour when one kind is used up", () => {
  assert.equal(countermeasures(undefined), null);
  assert.deepEqual(countermeasures({ d: 12, n: 8 }), { text: "12 / 8", tone: "", title: "Decoys 12, noise 8" });
  assert.deepEqual([countermeasures({ d: 0, n: 8 }).tone, countermeasures({ d: 1, n: 0 }).tone, countermeasures({ d: 1, n: 1 }).tone], ["warn", "warn", ""]);
});

test("ride: all of it comes from the live pilot only", () => {
  const fast = { sh: 50, sf: [1, 2], cm: { d: 1, n: 2 }, al: { m: 1 } };
  const parts = ({ alarms, faces, cm, mode, landed }) => ({ alarms, faces, cm, mode, landed });
  assert.deepEqual(parts(rideOf({ mm: "scm", ld: true }, fast)), { alarms: { m: 1 }, faces: [1, 2], cm: { d: 1, n: 2 }, mode: "scm", landed: true });
  const none = { alarms: undefined, faces: undefined, cm: undefined, mode: undefined, landed: false };
  assert.deepEqual(parts(rideOf({}, {})), none, "a pilot who sends none of them");
  assert.deepEqual(parts(rideOf({ mm: "scm", ld: true, crew: "gunner" }, fast)), none, "no pilot in the op");
});

test("with little room the bar drops the mode first, then countermeasures, fuel and the faces, and never an alarm", () => {
  const widths = { fixed: 100, mode: 10, cm: 10, fuel: 10, faces: 10 };
  const dropped = (room) => droppedFromBar(widths, room);
  assert.deepEqual([140, 139, 129, 119, 109, 5].map(dropped), [[], ["mode"], ["mode", "cm"], ["mode", "cm", "fuel"], ["mode", "cm", "fuel", "faces"], ["mode", "cm", "fuel", "faces"]]);
  assert.deepEqual(droppedFromBar({ ...widths, mode: 0 }, 125), ["cm"], "what is not there makes no room");
});

test("drop readings stay with the live ship pilot and clear on stale data, seat change or quantum", () => {
  const drop = { landed: false, alt: 125, speed: 27, vsi: -5, gear: "lowering", open: false };
  assert.deepEqual(rideOf({}, { drop }).drop, drop);
  assert.equal(rideOf({ ld: true }, { drop }).landed, false);
  for (const slow of [{ crew: "gunner" }, { loco: "on_foot" }, { veh: "ground" }, { lvl: "dead" }, { lvl: "down" },
    { in_game: false }, { qt: { n: "Carrack", state: "traveling" } }]) {
    assert.equal(rideOf(slow, { drop }).drop, undefined);
  }
  assert.equal(rideOf({}, { drop, seen: NOW - 16_000 }).drop, undefined);
  assert.equal(rideOf({}, { drop: { landed: false, alt: 0, gear: "broken" } }).drop, undefined);
  assert.equal(rideOf({}, { drop: { open: true } }).drop, undefined);
  const partial = rideOf({}, { drop: { ...drop, gear: "bad", vsi: Infinity, speed: -1, open: "yes" } }).drop;
  assert.deepEqual([partial.gear, partial.vsi, partial.speed, partial.open], Array(4).fill(undefined));
  const landed = rideOf({}, { drop: { ...drop, landed: true, open: true } });
  assert.deepEqual([landed.landed, landed.drop.alt, landed.drop.speed, landed.drop.vsi], [true, undefined, undefined, undefined]);
});

test("the drop line follows approach, touchdown and older pilots without inventing a door state", async (t) => {
  const page = fakePage(t);
  const { updateVehicleBar } = await import("../views/vehicle.js");
  const show = (drop) => updateVehicleBar(rideOf({}, { drop }));
  show({ landed: false, alt: 125, speed: 40, vsi: -8, gear: "down", open: false });
  const values = () => ["alt", "speed", "vsi", "gear", "doors"].map((id) => page("drop-" + id).textContent);
  assert.equal(page("ride-drop").hidden, false);
  assert.deepEqual(values(), ["Alt 125 m", "Speed 40 m/s", "Descending 8 m/s", "Gear down", "Doors closed"]);
  show({ landed: false, alt: 75, speed: 0, vsi: 0 });
  assert.deepEqual(values(), ["Alt 75 m", "Speed 0 m/s", "Level", "", ""]);
  show({ landed: true, open: true, gear: "down" });
  assert.deepEqual(values(), ["", "", "", "Gear down", "Doors open"]);
  assert.equal(page("drop-landed").hidden, false);
  assert.equal(page("ride-landed").hidden, true);
  updateVehicleBar(rideOf({ ld: true }, {}));
  assert.equal(page("ride-drop").hidden, true);
  assert.equal(page("ride-landed").hidden, false);
});

test("the bar shows it, and nothing of it without the keys", async (t) => {
  fakePage(t);
  const { updateVehicleBar } = await import("../views/vehicle.js");
  const page = globalThis.document.getElementById;
  updateVehicleBar(rideOf({ mm: "stealth", ld: true }, { hull: 90, sh: 50, sf: [80, 40, 100, 7], cm: { d: 0, n: 8 }, al: { h: 1, s: 1 } }));
  const chips = page("ride-alarms").children;
  assert.deepEqual(chips.map(({ textContent, dataset, classList }) => [textContent, dataset.tone, classList.contains("urgent")]), [["TAKING HITS", "bad", true], ["SHIELDS", "warn", false]]);
  assert.deepEqual([page("ride-faces").hidden, page("ride-faces").children.length, page("ride-faces").title], [false, 4, "Front 80 %, back 40 %, left 100 %, right 7 %"]);
  assert.deepEqual([page("ride-cm-value").textContent, page("ride-cm").dataset.tone, page("ride-mode").textContent, page("ride-landed").hidden], ["0 / 8", "warn", "STEALTH", false]);
  updateVehicleBar(rideOf({ ver: "0.2.1" }, { hull: 90, sh: 50 }));
  for (const id of ["ride-alarms", "ride-faces", "ride-cm", "ride-chips"]) assert.equal(page(id).hidden, true, id);
});

// ---- the squad's alert ----

test("a squad whose ship is under fire says so in the platoon and the company", () => {
  const alert = (al, slow = {}) => {
    // The pilot sits in another squad.
    const people = { pilot: [{ ...seated, ...slow }, { al }, "s2"], a: [{ ship: SHIP }, null, "s1"] };
    const inPlatoon = platoonSummary(opOf(people, "platoon"), "p1", NOW, null).squads[0].alert;
    assert.equal(companySummary(opOf(people, "company"), NOW, null).platoons[0].squads[0].alert, inPlatoon);
    return inPlatoon;
  };
  assert.deepEqual([alert({ h: 1 }), alert({ m: 1 }), alert({ m: 1, h: 1 })], ["UNDER FIRE", "MISSILE", "MISSILE"]);
  assert.deepEqual([alert({ x: 1, p: 2 }), alert(undefined), alert({ m: 1 }, { ship: "Sabre : B" })], ["", "", ""]);
});

test("the upper views ask for the pilots' fast records, and for nobody else's", () => {
  const op = opOf({ pilot: [seated, null, "s2"], a: [{ ship: SHIP }, null, "s1"], b: [{}, null, "s3"] }, "company");
  assert.deepEqual(rideInterest(op, ["s1", "s2", "s3"], null, NOW), ["pilot"]);
  assert.deepEqual(rideInterest(op, ["s3"], null, NOW), []);
  // Loading the record must not change the answer, or it would be loaded and dropped in turns.
  const stale = { ...op, vitals: { pilot: { ...op.vitals.pilot, seen: NOW - 60_000 } } };
  assert.deepEqual(rideInterest(stale, ["s2"], null, NOW), ["pilot"]);
});

test("the board asks for them", async (t) => {
  // The demo's first platoon has two pilots, one of them in the split squad beside yours, and its second platoon two more.
  const first = ["demo-palisade", "demo-cinder"];
  const second = ["demo-anvil", "demo-tinder"];
  for (const [view, pilots, others] of [["platoon", first, []], ["company&v=co", [...first, ...second], []], ["company&v=p2", second, first]]) {
    await t.test(view, async (sub) => {
      const { asked, board } = await openBoard(sub, `#demo=${view}`);
      board.render();
      const last = asked.at(-1);
      assert.deepEqual([pilots.filter((uid) => !last.includes(uid)), others.filter((uid) => last.includes(uid))], [[], []], "the pilots of the squads in view, and not those of the others");
      if (view.endsWith("co")) assert.ok(last.length < 12, "pilots and you, not the company");
    });
  }
});

// ---- landed ----

test("versions compare as numbers", () => {
  assert.deepEqual(["0.2.10", "0.2.9", "0.3.0", "1.0.0", "0.2.9-beta", "0.2.8", "0.1.99", "", "x", undefined].map((version) => isAtLeast(version, "0.2.9")),
    [true, true, true, true, true, false, false, false, false, false]);
});

test("manned: a pilot on 0.2.2 or newer mans a ship only off the ground", () => {
  const views = (change) => [{ level: "up", live: true, ...seated, ...change }];
  assert.equal(manned(SHIP, views({})), true);
  assert.equal(manned(SHIP, views({ ld: true })), false);
  assert.equal(manned(SHIP, views({ ld: true, ver: "0.2.10" })), false);
  assert.equal(manned(SHIP, views({ ld: true, ver: "0.2.1" })), true, "as before");
  assert.equal(manned(SHIP, views({ ver: "0.2.1" })), true);
});

test("on foot with a landed ship: at it, and aboard once it flies", () => {
  const where = (slow) => {
    const everyone = members(opOf({ pilot: [{ ...seated, ...slow }], a: [{ ship: SHIP }] }), NOW);
    const bar = ride(everyone, everyone, null, NOW);
    return [everyone.find(({ uid }) => uid === "a").where.text, bar.atShip, bar.aboard];
  };
  assert.deepEqual(where({ ld: true }), ["AT Anvil Carrack", ["A"], 1]);
  assert.deepEqual(where({}), ["ABOARD Anvil Carrack", [], 2]);
});

// One crew, two different ships in the same area. The panel must not invent
// evidence that the two people on foot in a station are inside the ship.
const area = { place: ["Nyx", "Levski"], shard: "east" };
const driver = { ...area, ...seated, op: "combat" };
const turret = { ...area, veh: "spaceship", loco: "seated", op: "combat", crew: "gunner" };
const miner = { ...driver, ship: "Anvil HM6 Auxilia : OTHER", op: "mining" };
const counts = (all) => ride(all, all, "pilot", NOW);

test("two matching combat seats, another pilot mining, then crew standing after landing and refresh", () => {
  const all = members(opOf({ pilot: [driver], one: [turret], two: [turret], other: [miner] }), NOW);
  const bar = counts(all);
  assert.deepEqual([bar.aboard, bar.likely, bar.otherSeats], [3, ["ONE", "TWO"], [{ handle: "OTHER", model: "Anvil HM6 Auxilia" }]]);
  assert.equal(aboardText(bar).count, "Aboard 3/4 (2 likely) · Seated 3");
  assert.equal(readyText(readiness(all, all, NOW)), "LIKELY ABOARD");
  const recent = readSeats(JSON.stringify([...trackSeats(new Map(), all, NOW)]));
  const landed = (person = area, at = NOW + 1000, history = recent) => members(opOf({
    pilot: [{ ...area, ship: SHIP }], one: [person], two: [area], other: [miner],
  }), at, at, history);
  const walking = landed();
  assert.equal(aboardText(counts(walking)).count, "Aboard 3/4 (3 likely) · Seated 0");
  assert.equal(counts(walking).status.other, "other vehicle");
  const expired = counts(landed(area, NOW + RECENT_SEAT_MS, trackSeats(recent, walking, NOW + 1000)));
  assert.deepEqual([expired.aboard, expired.unknown, expired.atShip], [0, ["ONE", "TWO"], ["PILOT"]]);
  assert.equal(aboardText(expired).count, "Aboard ?/4 · Seated 0");
  for (const change of [{ loco: "eva" }, { ship: miner.ship }, { place: ["Elsewhere"] }, { shard: "west" }, { lvl: "dead" }, { in_game: false }]) {
    const left = landed({ ...area, ...change });
    assert.equal(counts(left).aboard, 2);
    assert.equal(trackSeats(recent, left, NOW + 1000).has("one"), false);
  }
});

test("unconfirmed seats never reuse a pilot, drive or another shard just by place", () => {
  const split = members(opOf({ p: [driver], q: [{ ...miner, op: "combat" }], one: [turret] }), NOW);
  assert.deepEqual(counts(split).unknown, ["ONE"]);
  const pilot = { ...driver, qt: { state: "traveling", eta: NOW + 2000, n: "Carrack" } };
  const all = members(opOf({ p: [pilot], one: [turret], two: [{ ...turret, shard: "west" }], foot: [area], solo: [{ ...turret, crew: "pilot" }] }), NOW);
  assert.equal(counts(all).aboard, 2);
  assert.deepEqual(counts(all).likely, ["ONE"]);
  assert.equal(ownQuantum(all.find((v) => v.uid === "one"), all, NOW), null);
  assert.equal(readSeats("broken").size, 0);
});

test("landed carrier separates walking passengers, ship seats and tank drivers, even with a stale channel", () => {
  const pilot = { ...driver, ld: true };
  const gun = { ...turret, ship: SHIP };
  const foot = { ...area, ship: SHIP };
  const crew = (a, b) => members(opOf({ pilot: [pilot], gun: [gun], a: [a], b: [b] }), NOW);
  const aboard = counts(crew(foot, foot));
  assert.equal(aboardText(aboard).count, "Aboard 4/4 (2 likely) · Seated 2");
  assert.deepEqual(aboard.walking, ["A", "B"]);
  assert.equal(aboardText(aboard).complete, false);
  const tank = { ...driver, veh: "ground" };
  const changing = crew({ ...area, ship: "Tumbril Nova : A" }, area);
  assert.deepEqual(counts(changing).unknown, ["A", "B"]);
  assert.equal(readyText(readiness(changing, changing, NOW)), "MIXED VEHICLES");
  for (const ship of [SHIP, "", "Tumbril Nova : A"]) {
    const bar = counts(crew({ ...tank, ship }, { ...tank, ship: "Tumbril Nova : B" }));
    assert.deepEqual([bar.pilot, bar.gunners, bar.seated], ["PILOT", ["GUN"], ["GUN", "PILOT"]]);
    assert.deepEqual([bar.otherSeats.map((v) => v.handle), bar.notAboard], [["A", "B"], []]);
    assert.equal(aboardText(bar).count, "Aboard 2/4 confirmed · Seated 2");
    assert.match(aboardText(bar).everyone, /In other vehicles: A — /);
  }
});

test("two Novas aboard a flying carrier keep their vehicle identity even without a ground icon", () => {
  const all = members(opOf({
    pilot: [driver], gun: [{ ...turret, ship: SHIP }],
    a: [{ ...driver, ship: "Tumbril Nova : A", veh: undefined }], b: [{ ...driver, ship: "Tumbril Nova : B" }],
  }), NOW);
  const bar = counts(all);
  assert.deepEqual([bar.notAboard, bar.seated, bar.likely], [[], ["GUN", "PILOT"], []]);
  assert.equal(aboardText(bar).at, "2 in Tumbril Nova");
  assert.equal(readyText(readiness(all, all, NOW)), "MIXED VEHICLES");
});

test("a ship wins a 2–2 tie for both Nova drivers, including the pilot's drop readings", () => {
  const carrier = "Anvil Liberator : PILOT";
  const tank = { ...driver, ship: "Tumbril Nova : OWNER", veh: "ground" };
  const drop = { landed: false, alt: 125, gear: "lowering", open: false };
  const op = opOf({
    pilot: [{ ...driver, ship: carrier }, { drop }],
    gun: [{ ...turret, ship: carrier }],
    a: [tank], b: [tank],
  });
  const all = members(op, NOW);
  for (const uid of ["a", "b", "gun", "pilot", null]) {
    const bar = ride(all, all, uid, NOW);
    assert.equal(bar.ship, carrier);
    assert.equal(bar.drop.alt, 125);
    assert.equal(bar.aboard, 2);
    assert.equal(aboardText(bar).at, "2 in Tumbril Nova");
    assert.deepEqual(rideInterest(op, ["s1"], uid, NOW), ["pilot"]);
  }
  const majority = all.filter(({ uid }) => uid !== "gun");
  const bar = ride(majority, majority, "pilot", NOW);
  assert.equal(bar.ship, tank.ship);
  assert.equal(bar.drop, undefined);
});

test("a tie between two ships or two ground vehicles still follows your own seat", () => {
  for (const veh of ["spaceship", "ground"]) {
    const all = members(opOf({ a: [{ ...driver, veh, ship: "Alpha" }], b: [{ ...driver, veh, ship: "Beta" }] }), NOW);
    assert.equal(ride(all, all, "b", NOW).ship, "Beta");
    assert.equal(ride(all, all, null, NOW).ship, "Alpha");
  }
});

const liberator = "Anvil Liberator : OWNER";
const libSeat = { ...driver, ship: "", seat: "ANVL_Liberator_Seat_Pilot_103091" };
const novaSeat = { ...driver, ship: "", seat: "TMBL_Nova_SCItem_Seat_Driver_102", veh: undefined };
const approach = { drop: { landed: false, alt: 125, gear: "down" } };

test("dashboard seats identify the Galaxy pilot and the Greycat family without guessing a variant or carrier", (t) => {
  fakePage(t);
  const row = createRow("a", {});
  const galaxy = "RSI Galaxy : OWNER";
  const rover = "Greycat MFC : A";
  const pilotId = "RSI_Galaxy_Pilot_SeatDashboard_9";
  const roverId = "GRIN_MXC_SCItem_SeatDashboard_Pi";
  for (const linked of [false, true, false]) {
    const all = members(opOf({
      gun: [{ ...turret, ship: galaxy }],
      owner: [{ ...driver, ship: linked ? galaxy : "", seat: pilotId }, approach],
      a: [{ ...driver, veh: linked ? "spaceship" : undefined, ship: linked ? rover : "", seat: roverId }],
      walker: [{ ...area, ship: rover }],
    }), NOW);
    const get = (uid) => all.find((v) => v.uid === uid);
    const ground = get("a");
    assert.equal(ground.ship, linked ? rover : "");
    assert.equal(ground.veh, "ground");
    updateMember(row, { view: ground, sameArea: true, trace: "" }, false);
    assert.equal(row.second.textContent, linked ? "SEATED · Greycat MFC" : "SEATED · Greycat MXC series");
    assert.deepEqual([row.duty.textContent, row.stationName.textContent, row.station.title], ["Station", "Driver", roverId]);
    const pilot = get("owner");
    assert.equal(pilot.ship, galaxy);
    assert.equal(pilot.inferredShip, linked ? undefined : true);
    updateMember(row, { view: pilot, withYou: linked, trace: "" }, false);
    assert.match(row.second.textContent, /RSI Galaxy/);
    assert.deepEqual([row.duty.textContent, row.stationName.textContent, row.station.title], ["Station", "Pilot", pilotId]);
    const bar = ride(all, all, "a", NOW);
    assert.equal(bar.ship, galaxy);
    assert.equal(bar.pilot, "OWNER");
    assert.equal(bar.drop?.alt, 125);
    assert.equal(bar.aboard, 2);
  }
});

test("an unfamiliar station ID falls back to live crew duty, never the squad role or the raw ID", (t) => {
  fakePage(t);
  const row = createRow("a", {});
  const id = "ANVL_Unknown_SCItem_SeatDashboa";
  for (const crew of ["gunner", undefined]) {
    const [view] = members(opOf({ a: [{ ...turret, seat: id, crew }] }), NOW);
    assert.equal(view.seatModel, undefined);
    updateMember(row, { view, sameArea: true, trace: "" }, false);
    assert.equal(row.stationName.textContent, crew ? "Gunner" : "");
    assert.equal(row.station.hidden, !crew);
  }
});

test("live seat names survive a missing, restored and lost channel without merging two identical Novas", () => {
  for (const linked of [false, true, false]) {
    const all = members(opOf({
      gun: [{ ...turret, ship: liberator }],
      owner: [{ ...libSeat, ship: linked ? liberator : "" }, approach],
      a: [{ ...novaSeat, ship: linked ? "Tumbril Nova : A" : "" }],
      b: [{ ...novaSeat, veh: "spaceship", ship: "Tumbril Nova : B" }],
    }), NOW);
    const get = (uid) => all.find((v) => v.uid === uid);
    const line = (uid) => whereOf({ view: get(uid), sameArea: true }).second;
    assert.match(line("owner"), /Anvil Liberator/);
    assert.equal(get("owner").seat, "Pilot");
    assert.equal(get("owner").inferredShip, linked ? undefined : true);
    assert.equal(get("a").ship, linked ? "Tumbril Nova : A" : "");
    for (const uid of ["a", "b"]) {
      assert.equal(line(uid), "SEATED · Tumbril Nova");
      assert.equal(get(uid).seat, "Driver");
      assert.equal(get(uid).veh, "ground");
      assert.equal(get(uid).seatId, novaSeat.seat);
      const bar = ride(all, all, uid, NOW);
      assert.equal(bar.ship, liberator);
      assert.equal(bar.drop?.alt, 125);
      assert.equal(bar.aboard, 2);
      assert.deepEqual(bar.likely, linked ? [] : ["OWNER"]);
      assert.equal(aboardText(bar).at, "2 in Tumbril Nova");
    }
  }
});

test("a seat can name the model without proving the hull or borrowing a pilot's readings", () => {
  const gun = { ...turret, ship: liberator };
  for (const [change, extra] of [
    [{ ship: "Anvil Liberator : OTHER" }], [{ ship: "Anvil Carrack : OWNER" }],
    [{ shard: "west" }], [{ place: ["Elsewhere"] }], [{ loco: "on_foot" }],
    [{}, { second: [libSeat] }], [{}, { second: [{ ...libSeat, ship: liberator }] }],
  ]) {
    const all = members(opOf({ owner: [libSeat, approach], gun: [{ ...gun, ...change }], ...extra }), NOW);
    const pilot = all.find((v) => v.uid === "owner");
    assert.equal(pilot.ship, "");
    assert.equal(pilot.where.text, "SEATED · Anvil Liberator");
    assert.equal(ride(all, all, "gun", NOW).drop, undefined);
  }
  for (const change of [{ loco: "on_foot" }, { loco: "eva" }, { in_game: false }, { lvl: "dead" }, { seen: NOW - 200_000 }]) {
    const [row] = members(opOf({ owner: [{ ...libSeat, ...change }] }), NOW);
    assert.equal(row.seatModel, undefined);
    assert.doesNotMatch(row.where.text, /Liberator/);
  }
});

test("a recent seat counts only at the place where they sat", () => {
  const carrack = { ...driver, ship: SHIP };
  const memory = readSeats(JSON.stringify([...trackSeats(new Map(), members(opOf({ a: [carrack] }), NOW), NOW)]));
  const standing = (place, recent = memory) => members(opOf({ a: [{ ...area, ship: SHIP, ...place }] }), NOW + 60_000, NOW + 60_000, recent)[0];
  assert.deepEqual([standing({}).estimate, standing({}).where.text], ["recent", "LIKELY ABOARD Anvil Carrack"]);
  const away = standing({ place: ["Stanton", "New Babbage"] });
  assert.deepEqual([away.estimate, away.where.text], [undefined, "AT Anvil Carrack"]);
  const [[uid, { place, ...rest }]] = memory;
  assert.deepEqual(place, area.place);
  assert.equal(standing({}, new Map([[uid, rest]])).estimate, undefined, "an entry that does not say where");
});

test("somebody seated without a ship channel is not aboard only when they are certainly elsewhere, else unconfirmed", () => {
  const status = (change, ship = {}) => {
    const all = members(opOf({ p: [{ ...driver, ...ship }], q: [{ ...turret, ship: SHIP, ...ship }], z: [{ ...turret, crew: "pilot", ...change }] }), NOW);
    const bar = counts(all);
    return [bar.status.z, bar.unknown, bar.notAboard];
  };
  assert.deepEqual(status({}), ["unknown", ["Z"], []]);
  for (const elsewhere of [{ shard: "west" }, { place: ["Pyro"] }, { shard: "west", place: [] }, { shard: "", place: ["Pyro"] }]) assert.deepEqual(status(elsewhere), ["not aboard", [], ["Z"]]);
  for (const untold of [{ place: [] }, { shard: "" }, { shard: "", place: [] }, { veh: "ground", place: [] }]) assert.deepEqual(status(untold), ["unknown", ["Z"], []], JSON.stringify(untold));
  assert.deepEqual(status({ place: ["Pyro"] }, { place: [] }), ["unknown", ["Z"], []], "nobody says where the ship is");
  assert.deepEqual(status({ shard: "west" }, { place: [] }), ["not aboard", [], ["Z"]]);
});

test("a pilot who is only a likely match makes nobody else certain", () => {
  const people = { owner: [libSeat], gun: [{ ...turret, ship: liberator }], walker: [{ ...area, place: ["Pyro", "Ruin"], ship: liberator }] };
  const look = (pilot) => {
    const all = members(opOf({ ...people, owner: [{ ...libSeat, ...pilot }] }), NOW);
    const walker = all.find(({ uid }) => uid === "walker");
    return [walker.where.text, aboardText(counts(all)).count, counts(all).likely];
  };
  assert.deepEqual(look({}), ["LIKELY ABOARD Anvil Liberator", "Aboard 3/3 (2 likely) · Seated 2", ["OWNER", "WALKER"]]);
  assert.deepEqual(look({ ship: liberator }), ["ABOARD Anvil Liberator", "Aboard 3/3 · Seated 2", []], "a pilot whose own record names the ship");
  assert.equal(look({ ld: true })[0], "AT Anvil Liberator", "on the ground they are at it");
  const [walker] = members(opOf(people), NOW).filter(({ uid }) => uid === "walker");
  assert.match(whereOf({ view: walker }).tip, /only guessing who flies this ship/);
});

test("whoever is seated is never called on foot: a squad in vehicles of its own says so", () => {
  const tank = { ...driver, veh: "ground" };
  const chip = (people) => {
    const all = members(opOf({ carrier: [driver, null, "s2"], ...people }, "platoon"), NOW);
    return readyText(readiness(all.filter(({ unit }) => unit === "s1"), all, NOW));
  };
  // The tanks' records still name the carrier's channel, or none.
  for (const ship of [SHIP, ""]) {
    const crew = { a: [{ ...tank, ship }, null, "s1"], b: [{ ...tank, ship, crew: "gunner" }, null, "s1"] };
    assert.equal(chip(crew), "IN VEHICLES");
    assert.equal(chip({ ...crew, c: [area, null, "s1"] }), "IN VEHICLES");
    assert.equal(chip({ ...crew, c: [area, null, "s1"], d: [area, null, "s1"] }), "SPLIT");
    assert.equal(chip({ a: crew.a, c: [area, null, "s1"], d: [area, null, "s1"] }), "ON FOOT");
  }
});

// ---- the demo ----

test("the demo ride goes through all of it", () => {
  const seen = { squad: [], platoon: new Set(), company: new Set() };
  const note = (what) => { if (seen.squad.at(-1) !== what) seen.squad.push(what); };
  const modes = new Set();
  const flares = new Set();
  let uneven = false;
  const where = new Set();
  for (let secs = 0; secs < DEMO_LOOP_SECS / 2; secs += 1) {
    const now = NOW + secs * 1000;
    const everyone = members(cleanOp(demoOp("squad", now, NOW)), now);
    const bar = ride(everyone, everyone, DEMO_ME, now);
    if (bar.model !== "Anvil Carrack") continue;
    note([bar.landed ? "landed" : "airborne", ...alarmChips(bar.alarms).map(({ text, tone }) => `${text} ${tone}`)].join(", "));
    if (bar.mode) modes.add(bar.mode);
    if (bar.cm) flares.add(bar.cm.d);
    uneven ||= bar.faces?.length === 4 && new Set(bar.faces).size > 2;
    where.add(everyone.find(({ uid }) => uid === DEMO_ME).where.text);
  }
  const at = (text) => seen.squad.findIndex((each) => each.includes(text));
  const order = [at("landed"), at("SHIELDS warn"), at("SHIELDS bad"), at("TAKING HITS"), at("MISSILE"), seen.squad.lastIndexOf("airborne")];
  assert.ok(order.every((place, i) => place >= 0 && (!i || place > order[i - 1])), seen.squad.join(" | "));
  assert.deepEqual([[...modes], flares.has(0), flares.size > 3, uneven], [["scm", "nav"], true, true, true]);
  assert.ok(where.has("LIKELY ABOARD Anvil Carrack") && where.has("ABOARD Anvil Carrack"));
  for (const [shape, summary] of [["platoon", (op, now) => platoonSummary(op, "p1", now, null).squads], ["company", (op, now) => companySummary(op, now, null).platoons.flatMap(({ squads }) => squads)]]) {
    const alerts = Array.from({ length: DEMO_LOOP_SECS }, (_, secs) => summary(cleanOp(demoOp(shape, NOW + secs * 1000, NOW)), NOW + secs * 1000).map(({ alert }) => alert));
    assert.ok(alerts.some((each) => each.includes("UNDER FIRE")) && alerts.some((each) => !each.some(Boolean)), shape);
  }
});
