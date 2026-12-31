// What the board reads from the game's own identifier of a seat: the vehicle's model and the station.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { cleanOp, members, newOpPlan, ride } from "../op.js";

const NOW = 1_800_000_000_000;
const LOGGED = "D:/DELTAWERKS/projects/_Tools/VerseTAK/.superpowers/sdd/2026-12-27-codex-takeover/seat-ids-from-game-log.txt";
const seated = { loco: "seated", crew: "gunner", veh: "spaceship" };

function everyoneOf(people) {
  return members(cleanOp({
    ...newOpPlan("squad"),
    roster: Object.fromEntries(Object.entries(people).map(([uid, slow]) => [uid, { handle: uid.toUpperCase(), lvl: "up", in_game: true, seen: NOW, ver: "0.2.13", shard: "east", place: ["Stanton", "Area18"], ...slow }])),
  }), NOW);
}
const sit = (seat, more = {}) => everyoneOf({ a: { ...seated, seat, ...more } })[0];
/** The game puts a long number after it, and the program cuts the whole at 32 characters. */
const sent = (id) => `${id}_103091221`.slice(0, 32);

test("a seat's identifier: the model before the first word about the seat, and a station only when it is a known one", () => {
  for (const [id, model, station] of [
    ["AEGS_Redeemer_SCItem_SeatAccess", "Aegis Redeemer", ""],
    ["AEGS_Redeemer_SCItem_Seat_Bed_Lower_Left", "Aegis Redeemer", ""],
    ["AEGS_Redeemer_SCItem_Support_Seat_Front", "", ""],
    ["AEGS_Sabre_SCItem_Seat_Pilot", "Aegis Sabre", "Pilot"],
    ["AEGS_Tiburon_SeatDashboard_Copilot", "Aegis Tiburon", ""],
    ["ANVL_Hornet_F7C_Mk2_Seat_Pilot", "Anvil Hornet F7C Mk2", "Pilot"],
    ["ANVL_Paladin_Pilot_Seat", "Anvil Paladin", "Pilot"],
    ["ANVL_Paladin_co_pilot_seat", "Anvil Paladin", "Co-Pilot"],
    ["CNOU_Mustang_Seat_Pilot", "Mustang", "Pilot"],
    ["CRUS_Intrepid_Seat_Access_Pilot", "Crusader Intrepid", "Pilot"],
    ["CRUS_Star_Runner_Seat_CoPilot", "Crusader Star Runner", "Co-Pilot"],
    ["CRUS_Star_Runner_Seat_Scanning", "Crusader Star Runner", ""],
    ["DRAK_Cutlass_Blue_Seat_Pilot", "Drake Cutlass Blue", "Pilot"],
    ["GAMA_Hyun_Pilot_Seat", "Hyun", "Pilot"],
    ["GAMA_Railen_SeatDash_CoPilot", "Railen", "Co-Pilot"],
    ["GAMA_Railen_Seat_TractorLeft", "Railen", ""],
    ["KRIG_P72_Archimedes_Seat_Pilot", "P72 Archimedes", "Pilot"],
    ["MISC_Prospector_SCItem_Seat", "Prospector", ""],
    ["ORIG_890J_Seat_BattleBridge_Middle", "Origin 890J", ""],
    ["ORIG_m60_SeatAccess", "Origin m60", ""],
    ["RSI_Aurora_Mk2_Components_SeatAccess", "", ""],
    ["RSI_Constellation_GS_Copilot_Left_SCItem_SeatDashboard", "RSI Constellation GS", "Co-Pilot"],
    ["RSI_Constellation_GS_Phoenix_Copilot_Left_SCItem_SeatDashboard", "", ""],
    ["RSI_Constellation_Mk5_Gunner_Right_SeatDashboard", "RSI Constellation Mk5", "Gunner"],
    ["RSI_Galaxy_Captain_SeatDashboard", "RSI Galaxy", "Captain"],
    ["RSI_Galaxy_Gunner_Front_SeatDashboard_Right", "RSI Galaxy", "Gunner"],
    ["RSI_Polaris_Dashboard_TurretSeat_Left", "RSI Polaris", ""],
    ["RSI_Ursa_Rover_SCItem_Seat_CoPilot", "RSI Ursa Rover", ""],
    ["VNCL_Blade_SeatAccess", "Blade", ""],
  ]) {
    const view = sit(sent(id));
    assert.deepEqual([view.seatModel ?? "", view.seat, view.seatId], [model, station, sent(id)], id);
  }
});

test("words about the seat never become part of the vehicle's name, and half a word is no station", () => {
  for (const [id, model, station] of [
    ["RSI_Galaxy_Turret_SeatDashboard", "RSI Galaxy", ""], ["ANVL_Paladin_Support_Seat", "Anvil Paladin", ""], ["ANVL_Carrack_Engineer_Seat_2", "Anvil Carrack", "Engineer"],
    ["CRUS_Starlifter_SCItem_Seat_CoPilot", "Crusader Starlifter", ""], ["AEGS_Hammerhead_Turret_Left_Seat_1", "Aegis Hammerhead", ""],
    ["ANVL_Seat_Pilot", "", ""], ["ANVL_constructor_Foo", "", ""], ["SeatDashboard", "", ""], ["hardpoint-seat-pilot", "", ""], ["____", "", ""],
  ]) {
    const view = sit(id);
    assert.deepEqual([view.seatModel ?? "", view.seat, view.seatId], [model, station, id.slice(0, 32)], id);
  }
  for (const name of ["Port turret", "Pilot seat"]) assert.deepEqual([sit(name).seat, sit(name).seatId], [name, undefined], "a name stays as the game sent it");
});

test("no identifier in the game's own logs shows a piece of itself", { skip: !existsSync(LOGGED) }, () => {
  const ids = readFileSync(LOGGED, "utf8").split(/\r?\n/).filter(Boolean);
  assert.equal(ids.length, 154);
  const codes = new RegExp(`\\b(${[...new Set(ids.map((id) => id.split("_")[0]))].filter((code) => code !== "RSI").join("|")})\\b`);
  for (const id of ids) for (const seat of [id, sent(id)]) for (const crew of ["pilot", "gunner", undefined]) {
    const view = sit(seat, { crew });
    for (const shown of [view.seatModel ?? "", view.seat, view.where.text]) {
      assert.doesNotMatch(shown, /Seat|SCItem|Dash|_/, seat);
      assert.doesNotMatch(shown, codes, seat);
    }
  }
});

test("knowing the seat never loses a crew its ship, whoever made it", () => {
  for (const [ship, id] of [["Aegis Hammerhead", "AEGS_Hammerhead"], ["Drake Corsair", "DRAK_Corsair"], ["Crusader Spirit", "CRUS_Spirit"], ["Origin 890J", "ORIG_890J"],
    ["Argo RAFT", "ARGO_RAFT"], ["Esperia Talon", "ESPR_Talon"], ["Mirai Guardian", "MRAI_Guardian"], ["Aopoa Nox", "XIAN_Nox"], ["MISC Starlancer", "MISC_Starlancer"]]) {
    const channel = `${ship} : P`;
    const crew = everyoneOf({ p: { ...seated, crew: "pilot", ship: channel }, g: { ...seated, op: "combat", seat: `${id}_Seat_Gunner_1` } });
    const bar = ride(crew, crew, "p", NOW);
    assert.deepEqual([bar.aboard, bar.likely], [2, ["G"]], ship);
    const alone = sit(`${id}_Seat_Gunner_1`).where.text;
    assert.equal(alone, `SEATED · ${id.startsWith("MISC") ? "Starlancer" : ship}`);
  }
  // The other way round: a pilot who lost the channel, where the maker is known.
  const lost = everyoneOf({ p: { ...seated, crew: "pilot", seat: "AEGS_Hammerhead_Seat_Pilot_1" }, g: { ...seated, ship: "Aegis Hammerhead : P" } });
  assert.equal(lost.find(({ uid }) => uid === "p").ship, "Aegis Hammerhead : P");
});

test("a seat names a ship by the first words of its model, whole words only", () => {
  const pilot = { ...seated, crew: "pilot" };
  const gun = { ...seated, op: "combat" };
  const guesses = (people) => everyoneOf(people).filter((v) => v.estimate).map(({ uid, ship }) => [uid, ship]);
  const [black, red] = ["Drake Cutlass Black : P", "Drake Cutlass Red : Q"];
  const [plain, blue] = ["DRAK_Cutlass_Seat_Gunner_1", "DRAK_Cutlass_Blue_Seat_Gunner_1"];
  // A crew seat, on the ship of the one pilot it can belong to.
  assert.deepEqual(guesses({ p: { ...pilot, ship: black }, g: { ...gun, seat: plain } }), [["g", black]]);
  assert.deepEqual(guesses({ p: { ...pilot, ship: black }, g: { ...gun, seat: blue } }), []);
  assert.deepEqual(guesses({ p: { ...pilot, ship: "Drake Cutter : P" }, g: { ...gun, seat: plain } }), []);
  assert.deepEqual(guesses({ p: { ...pilot, ship: "Drake Cutlassx : P" }, g: { ...gun, seat: plain } }), []);
  assert.deepEqual(guesses({ p: { ...pilot, ship: "Drake Cutlass : P" }, g: { ...gun, seat: blue } }), [], "never the other way round");
  assert.deepEqual(guesses({ p: { ...pilot, ship: black }, q: { ...pilot, ship: red }, g: { ...gun, seat: plain } }), []);
  // A pilot who lost the channel, on the ship that carries their name.
  const lost = { ...pilot, seat: "DRAK_Cutlass_Seat_Pilot_1" };
  const crew = { ...seated, ship: black };
  assert.deepEqual(guesses({ p: lost, g: crew }), [["p", black]]);
  assert.deepEqual(guesses({ p: lost, q: lost, g: crew }), [], "a second pilot whose seat fits it as well");
  assert.deepEqual(guesses({ p: lost, q: { ...pilot, seat: "DRAK_Cutlass_Black_Seat_Pilot_1" }, g: crew }), [], "and one whose seat says more");
  assert.deepEqual(guesses({ p: lost, q: { ...pilot, seat: "DRAK_Cutlass_Blue_Seat_Pilot_1" }, g: crew }), [["p", black]]);
});
