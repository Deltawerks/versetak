import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aboardText, downText, droppedParts, hazardText, hullTone, levelText, nameList, notInGameHelp, notUpText, onItText, ownerText, plainTitle, progress, quantumText,
  readyText, readyTip, seatText, timeLeft, whyNotInGame, widthKey,
} from "../readout.js";

const NOW = 1_800_000_000_000;

test("plainTitle drops the tags at the end, and only those", () => {
  assert.equal(plainTitle("Recover Stolen Cargo [300 REP]"), "Recover Stolen Cargo");
  assert.equal(plainTitle("Recover Stolen Cargo [300 REP] [SOLO] "), "Recover Stolen Cargo");
  assert.equal(plainTitle("Bounty [HRT] on Daymar"), "Bounty [HRT] on Daymar");
  assert.equal(plainTitle("Plain"), "Plain");
  assert.equal(plainTitle("[300 REP]"), "[300 REP]");
});

test("nameList shows three names, then how many more", () => {
  assert.equal(nameList([]), "");
  assert.equal(nameList(["A", "B", "C"]), "A, B, C");
  assert.equal(nameList(["A", "B", "C", "D", "E"]), "A, B, C +2");
  assert.equal(nameList(["A", "B"], 1), "A +1");
});

test("timeLeft: minutes, hours, late, no deadline", () => {
  const at = (secs) => timeLeft(NOW + secs * 1000, NOW);
  assert.deepEqual(at(760), { text: "12:40", words: "12 minutes 40 seconds left", late: false });
  assert.deepEqual(at(0.4), { text: "0:01", words: "1 second left", late: false });
  assert.equal(at(3599).text, "59:59");
  assert.equal(at(3600).text, "1:00:00");
  assert.equal(at(3 * 3600 + 65).text, "3:01:05");
  assert.equal(at(3 * 3600 + 65).words, "3 hours 1 minute 5 seconds left");
  assert.equal(at(3600).words, "1 hour left");
  for (const secs of [0, -500]) assert.deepEqual(at(secs), { text: "Late", words: "Late: the time is up", late: true });
  assert.equal(at(86_400).text, "24:00:00");
  assert.equal(at(86_401), null);
  assert.equal(timeLeft(null, NOW), null);
});

test("onItText names who is not on it, or nobody", () => {
  assert.deepEqual(onItText({ onIt: 3, of: 7, notOn: ["A", "B", "C", "D"] }), { count: "On it 3/7", off: "Not on it: A, B, C +1", everyone: "Not on it: A, B, C, D" });
  assert.deepEqual(onItText({ onIt: 2, of: 2, notOn: [] }), { count: "On it 2/2", off: "", everyone: "" });
});

test("aboardText names who could board and counts who is away", () => {
  const say = (notAboard, away, atShip = []) => aboardText({ aboard: 4, total: 8, atShip, notAboard, away });
  assert.deepEqual(say(["KESTREL", "MOROZ"], ["A", "B"]), {
    count: "Aboard 4/8", at: "", names: "Not aboard: KESTREL, MOROZ", away: "· 2 away", everyone: "Not aboard: KESTREL, MOROZ · Away: A, B", complete: false,
  });
  assert.deepEqual([say([], ["A"]).names, say([], ["A"]).away, say([], ["A"]).complete], ["", "1 away", false]);
  assert.deepEqual([say([], []).names, say([], []).away, say([], []).everyone, say([], []).complete], ["All aboard", "", "", true]);
  assert.deepEqual(say(["KESTREL"], ["A"], ["ROVER", "MOROZ"]), {
    count: "Aboard 4/8", at: "At the ship 2", names: "Not aboard: KESTREL", away: "· 1 away",
    everyone: "At the ship: ROVER, MOROZ · Not aboard: KESTREL · Away: A", complete: false,
  });
  assert.deepEqual([say([], [], ["ROVER"]).names, say([], [], ["ROVER"]).complete], ["", false], "not all aboard while one is only at it");
});

test("the small texts of the header, the chip and the bar", () => {
  assert.equal(notUpText(["up", "down", "low", "offline", "low"].map((level) => ({ level }))), "2 Low · 1 Offline");
  assert.equal(notUpText([{ level: "up" }]), "");
  assert.equal(readyTip({ model: "Carrack", dest: "Hurston" }), "Carrack → Hurston");
  assert.equal(readyTip({ model: "Carrack", dest: "" }), "Carrack");
  assert.deepEqual([ownerText("KESTREL"), ownerText("")], ["Owner KESTREL", ""]);
});

test("widthKey: the same while a countdown runs, another when it loses a digit", () => {
  assert.equal(widthKey(["QUANTUM 0:42", "a"]), widthKey(["QUANTUM 0:17", "a"]));
  assert.notEqual(widthKey(["10:00"]), widthKey(["9:59"]));
});

test("progress: pips up to ten, text beyond, nothing without a total", () => {
  assert.deepEqual(progress(3, 5), { cells: 5, lit: 3, text: "3/5" });
  assert.equal(progress(1, 10).cells, 10);
  assert.deepEqual(progress(4, 11), { cells: 0, lit: 4, text: "4/11" });
  assert.equal(progress(7, 5).lit, 5);
  assert.deepEqual(progress(2, 0), { cells: 0, lit: 0, text: "" });
});

test("readyText", () => {
  assert.equal(readyText({ kind: "NONE", etaSecs: null }), "");
  assert.equal(readyText({ kind: "ON FOOT", etaSecs: null }), "ON FOOT");
  assert.equal(readyText({ kind: "QUANTUM", etaSecs: 42 }), "QUANTUM 0:42");
  assert.equal(readyText({ kind: "QUANTUM", etaSecs: null }), "QUANTUM");
});

test("quantumText is silent when the drive is off, idle or unknown", () => {
  for (const quiet of [null, { state: "off" }, { state: "idle" }]) assert.equal(quantumText(quiet), null);
  assert.equal(quantumText({ state: "aligning", dest: "X", etaSecs: null }).label, "Spooling");
  assert.equal(quantumText({ state: "cooldown", dest: "", etaSecs: null }).label, "Cooldown");
  assert.deepEqual(quantumText({ state: "traveling", dest: "Ruin Station", etaSecs: 42 }), { label: "Quantum", dest: "Ruin Station", time: "0:42" });
  assert.equal(quantumText({ state: "traveling", dest: "", etaSecs: null }).time, "");
});

test("hullTone: amber under 50, red under 25", () => {
  assert.deepEqual([undefined, 100, 50, 49, 25, 24, 0].map(hullTone), ["", "", "", "warn", "warn", "bad", "bad"]);
});

test("seatText: only for someone who is seated and there", () => {
  assert.equal(seatText({ level: "up", loco: "seated", crew: "gunner" }), "Gunner");
  assert.equal(seatText({ level: "up", loco: "seated", crew: undefined }), "");
  assert.equal(seatText({ level: "up", loco: "on_foot", crew: "pilot" }), "");
  assert.equal(seatText({ level: "offline", loco: "seated", crew: "pilot" }), "");
});

test("downText: the longest down first, names only when asked", () => {
  const views = [{ handle: "A", level: "down", downSecs: 5 }, { handle: "B", level: "up" }, { handle: "C", level: "down", downSecs: 60 }, { handle: "D", level: "down", downSecs: null }];
  assert.equal(downText(views, true), "3 down: C, A, D");
  assert.equal(downText(views, false), "3 down");
  assert.equal(downText([{ handle: "B", level: "up" }], true), "");
});

test("hazardText carries the number", () => {
  assert.equal(hazardText({ mark: "O2", value: 7.6 }), "Oxygen 7%");
  assert.equal(hazardText({ mark: "INTOX", value: 2 }), "Intoxication 2 of 3");
});

test("droppedParts: in order, only as many as needed, never one with nothing to say", () => {
  const order = ["fuel", "gunners", "pilot"];
  const widths = { ship: 50, fuel: 20, gunners: 15, pilot: 10 };
  assert.deepEqual(droppedParts(widths, 95, order), []);
  assert.deepEqual(droppedParts(widths, 94, order), ["fuel"]);
  assert.deepEqual(droppedParts(widths, 74, order), ["fuel", "gunners"]);
  assert.deepEqual(droppedParts(widths, 10, order), ["fuel", "gunners", "pilot"]);
  assert.deepEqual(droppedParts({ ...widths, fuel: 0 }, 70, order), ["gunners"]);
});

test("whyNotInGame: the reason, with the install in the sentence when it is known", () => {
  const why = (gl, ch, level = "notingame") => whyNotInGame({ level, gl, ch });
  assert.equal(why("wait", "HOTFIX"), "waiting for the game");
  assert.equal(why("notel", "PTU"), "Game Telemetry is off in PTU");
  assert.equal(why("refused", "PTU"), "PTU needs a restart");
  assert.equal(why("nogame", "LIVE"), "game not found");
  for (const none of ["", undefined]) {
    assert.equal(why("wait", none), "waiting for the game");
    assert.equal(why("notel", none), "Game Telemetry is off");
    assert.equal(why("refused", none), "the game needs a restart");
    assert.equal(why("nogame", none), "game not found");
  }
  assert.equal(why(undefined, "LIVE"), "", "without a reason there is nothing more to say");
  for (const level of ["up", "offline"]) assert.equal(why("wait", "LIVE", level), "");
});

test("notInGameHelp: what to do, only while not in game and only for a known reason", () => {
  const help = (gl, ch, level = "notingame") => notInGameHelp({ level, gl, ch });
  assert.equal(help("wait", "HOTFIX"), "", "waiting for the game needs no advice");
  assert.equal(help("notel", "PTU"), "Game Telemetry is off in PTU. Turn it on in that game (Options › Comms, FOIP, VR & Head Tracking), then restart the game. LIVE, PTU and HOTFIX each have their own setting.");
  for (const none of ["", undefined]) {
    assert.equal(help("wait", none), "");
    assert.equal(help("notel", none), "Game Telemetry is off in the game you are running. Turn it on (Options › Comms, FOIP, VR & Head Tracking), then restart the game. LIVE, PTU and HOTFIX each have their own setting.");
  }
  for (const ch of ["LIVE", "", undefined]) {
    assert.equal(help("refused", ch), "The game refused VerseTAK. Restart the game once; that renews the link.");
    assert.equal(help("nogame", ch), "VerseTAK could not find Star Citizen on this PC. Right-click its icon by the clock › Find the game folder…");
  }
  assert.deepEqual([help(undefined, "LIVE"), help("wait", "LIVE", "up"), help("wait", "LIVE", "offline")], ["", "", ""]);
});

test("levelText", () => {
  assert.equal(levelText({ level: "up", ch: "LIVE" }), "Up");
  assert.equal(levelText({ level: "notingame", ch: "LIVE" }), "Not in game");
  assert.equal(levelText({ level: "notingame", gl: "wait", ch: "HOTFIX" }), "Not in game · waiting for the game");
  for (const gl of ["wait", "notel", "refused", "nogame"]) {
    assert.ok(!levelText({ level: "notingame", gl, ch: "HOTFIX" }).endsWith(" · HOTFIX"), `${gl}: no bare install name at the end`);
  }
});
