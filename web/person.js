// What a person's card says: one part each for who they are, their state, their body, where they are, their mission, their
// ship and their program. A part with nothing to say is null. Pure rules: no DOM, no network, no clock (time is passed in).
import { duration, parseShip, percentText, showsHealth } from "./logic.js";
import { driveOf, isLoaded, isSquadMission, mission, own } from "./op.js";
import { activityText, bodyCells, hazardText, hullTone, injuryText, injuryTone, locoOf, notInGameHelp, ownerText, plainTitle, progress, quantumText, seatText, surroundings, timeLeft, whyNotInGame } from "./readout.js";

const STILL = { idle: "Idle", off: "Off" };
const agoText = (secs) => (secs < 60 ? `${secs} s ago` : `${duration(secs)} ago`);

function whoOf({ handle, unit, role, lead, leadText }, op, you) {
  const squad = own(op.units, unit);
  // In a platoon op there is one platoon, and its name is over everything already.
  const platoon = op.meta.shape === "company" ? own(op.units, squad?.parent) : undefined;
  return { handle, you, role, lead, leadText, unit, squad: squad ? [platoon?.name, squad.name].filter(Boolean).join(" · ") : "No squad" };
}

function stateOf(view, you) {
  const { level, hp, downSecs, seenSecs } = view;
  const shown = showsHealth(view);
  return {
    level, hp: shown ? hp : undefined, health: shown ? percentText(hp) : "", clock: downSecs === null ? "" : duration(downSecs),
    note: level === "offline" ? `last heard ${agoText(seenSecs)}` : whyNotInGame(view), help: you ? notInGameHelp(view) : "",
  };
}

function bodyOf(view, trace) {
  const cells = bodyCells(view);
  return cells.length ? { cells, trace, sentences: view.hazards.filter(({ mark }) => mark !== "INJ").map((hazard) => ({ text: hazardText(hazard), tone: hazard.tone })) } : null;
}

function surroundingsOf(view) {
  const values = surroundings(view).map(({ label, text, long = text, tone }) => ({ text: `${label} ${long}`, tone }));
  const armistice = view.live && Boolean(view.arm);
  return values.length || armistice ? { values, armistice } : null;
}

const injuriesOf = ({ live, inj }) => (live && inj.length ? inj.map((each) => ({ text: injuryText(each), tone: injuryTone(each.t) })) : null);

function whereOf({ view, withYou, sameArea, otherShard }) {
  const path = view.place.join(" › ");
  if (view.level === "offline") return path ? { title: "Last known place", how: "", ship: "", owner: "", path, shard: "", elsewhere: false, near: "" } : null;
  if (!view.live) return null;
  const aboard = Boolean(view.ship || view.seatModel) && view.loco !== "eva";
  const role = seatText(view);
  const how = [locoOf(view).text, role, view.seat === role ? "" : view.seat, activityText(view)].filter(Boolean).join(" · ");
  if (!how && !aboard && !path && !view.shard) return null;
  return {
    title: "Where", how, ship: aboard ? view.where.text : "", owner: aboard ? ownerText(view.where.owner) : "", path, shard: view.shard,
    elsewhere: Boolean(otherShard), near: withYou ? "WITH YOU" : sameArea ? "SAME AREA" : "",
  };
}

function programOf({ ver, ch, seenSecs, level, sv, ping }) {
  const sends = (value) => level !== "offline" && value !== undefined;
  return {
    version: ver, install: ch, heard: agoText(seenSecs),
    ping: sends(ping) ? `ping ${ping} ms` : "", server: sends(sv) ? `server ${sv} FPS` : "",
  };
}

function missionOf({ live, ct, unit }, everyone, meUid, now) {
  if (!live || !ct) return null;
  const mates = unit === null ? [] : everyone.filter((each) => each.unit === unit);
  const squads = mission(mates, { meUid });
  return {
    title: plainTitle(ct.t), giver: ct.g, objective: ct.o, progress: progress(ct.n, ct.m), left: timeLeft(ct.end ?? null, now),
    whose: isSquadMission(ct, squads) ? "the squad's mission" : isLoaded(mates) ? "own contract" : "",
  };
}

function shipOf({ live, loco, crew, ship, veh, qt, hull, sh, h2, qf }, now) {
  if (!live || loco !== "seated" || crew !== "pilot" || !(ship || qt)) return null;
  const flies = veh === "spaceship";
  const values = [["Hull", hull, hullTone(hull)], ["Shields", sh, ""], ["H2", flies ? h2 : undefined, ""], ["QF", flies ? qf : undefined, ""]];
  // A vehicle without one says "off" too; a drive that is there has its fuel.
  const hasDrive = flies && !(qt?.state === "off" && qf === undefined);
  const drive = hasDrive ? driveOf(qt, now) : null;
  return {
    name: qt?.n ?? parseShip(ship).model,
    values: values.filter(([, value]) => value !== undefined).map(([label, value, tone]) => ({ label, text: percentText(value), tone })),
    quantum: drive && (quantumText(drive) ?? { label: STILL[drive.state], dest: "", time: "" }),
  };
}

/**
 * The card of the person in `row` (as the board's rows are: `{ view, trace, you, withYou, sameArea, otherShard }`).
 * `everyone` is `members(op, now)`.
 */
export function personCard({ op, everyone, row, meUid, now }) {
  const { view } = row;
  const you = view.uid === meUid;
  return {
    who: whoOf(view, op, you),
    state: stateOf(view, you),
    body: bodyOf(view, row.trace),
    injuries: injuriesOf(view),
    surroundings: surroundingsOf(view),
    where: whereOf(row),
    mission: missionOf(view, everyone, meUid, now),
    ship: shipOf(view, now),
    program: programOf(view),
  };
}
