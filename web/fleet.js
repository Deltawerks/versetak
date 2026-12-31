// What the fleet view says: everyone in the op by the ship they are in, one tile for each ship. Pure rules: no DOM, no network,
// no clock (time is passed in).
import { parseShip } from "./logic.js";
import { alarmsOf, driveOf, members, own, pilotOf, pilotsOfShip, shards, strength, topView } from "./op.js";
import { UNCLEAR_PILOT, alarmChips, quantumText } from "./readout.js";

/** So many ships have a tile of their own on one screen. With more, the last place says how many more there are. */
export const SHIPS_SHOWN = 12;
/** How many faults a tile has room for beside each other. */
export const FAULTS_SHOWN = 4;
const NOT_FLYING = "NOBODY IN THE OP IS FLYING IT";

/** The lights that take the place of the state, and the faults that stand beside it. That something is close is neither. */
const ALARMS = ["m", "h"];
const FAULTS = ["p", "w", "t", "s", "c", "q", "r"];
const only = (lights, keys) => Object.fromEntries(keys.filter((key) => lights?.[key]).map((key) => [key, lights[key]]));

/**
 * What a ship is doing, as its pilot's program says; `pilot`: whoever in the op sits at its controls, or undefined.
 * `isUnclear`: several say that they do.
 * @returns {{ kind: "quantum"|"none"|"", text: string, dest: string, time: string }} `text` is "" while nothing is known
 */
export function shipState(pilot, now, isUnclear = false) {
  const state = (text, kind = "", more = {}) => ({ kind, text, dest: "", time: "", ...more });
  if (!pilot) return state(isUnclear ? UNCLEAR_PILOT : NOT_FLYING, "none");
  const quantum = quantumText(driveOf(pilot.qt, now));
  // The drive cools down on the ground as well, and there that is no news.
  if (quantum && !(pilot.ld && pilot.qt.state === "cooldown")) {
    return state(quantum.label.toUpperCase(), "quantum", { dest: quantum.dest, time: quantum.time });
  }
  return state(pilot.ld ? "LANDED" : (pilot.mm ?? "").toUpperCase());
}

/** The marks of a ship's faults, the severe ones first. @returns {{ shown: { text: string, tone: string, title: string }[], more: string, hidden: string }} */
export function faultMarks(faults, room = FAULTS_SHOWN) {
  const all = [...faults].sort((a, b) => (b.tone === "bad") - (a.tone === "bad"));
  const hidden = all.slice(room);
  return { shown: all.slice(0, room), more: hidden.length ? `+${hidden.length}` : "", hidden: hidden.map(({ title }) => title).join(" · ") };
}

const longestDown = (a, b) => (b.downSecs ?? -1) - (a.downSecs ?? -1);

function shipOf(channel, crew, now) {
  const seated = crew.filter(({ loco }) => loco === "seated");
  const pilot = pilotOf(seated, channel);
  const down = crew.filter(({ level }) => level === "down").sort(longestDown);
  const lights = alarmsOf(seated, channel);
  const alarms = alarmChips({ ...only(lights, ALARMS), ...(lights?.unsure && { unsure: lights.unsure }) });
  return {
    id: channel, ...parseShip(channel),
    veh: pilot?.veh ?? crew.find(({ veh }) => veh)?.veh ?? "spaceship",
    isUnsure: Boolean(lights?.unsure) && ALARMS.every((light) => !lights[light] || lights.unsure.includes(light)), state: shipState(pilot, now, !pilot && pilotsOfShip(seated, channel).length > 0), alarms, faults: alarmChips(only(pilot?.al, FAULTS)),
    piloted: Boolean(pilot), hull: pilot?.hull, shields: pilot?.sh,
    crew: crew.map((view) => ({ ...view, seatMark: view === pilot ? "pilot" : seated.includes(view) && view.crew === "gunner" ? "gunner" : "" })),
    down: down.map(({ uid, handle, level, downSecs }) => ({ uid, handle, level, downSecs })),
    tone: alarms.length || down.length ? "down" : "",
  };
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The ships by name, each with everyone whose record names it, and everyone whose record names none: seated, or not. `everyone` is `members(op, now)`.
 * Whether someone sits, walks about or has just stepped out does not matter here, unlike in the squad view's vehicle bar: a pilot who
 * gets up must not empty the tile. Whoever is away is in no list.
 * @returns {{ ships: object[], vehicles: MemberView[], foot: MemberView[] }} `vehicles`: those who are seated, in what no tile stands for
 */
export function byShip(everyone, now) {
  const present = everyone.filter(({ live }) => live);
  const channels = [...new Set(present.map(({ ship }) => ship))].filter(Boolean)
    .sort((a, b) => compare(a.toLowerCase(), b.toLowerCase()) || compare(a, b));
  return {
    ships: channels.map((channel) => shipOf(channel, present.filter(({ ship }) => ship === channel), now)),
    vehicles: present.filter(({ ship, loco }) => !ship && loco === "seated"),
    foot: present.filter(({ ship, loco }) => !ship && loco !== "seated"),
  };
}

/**
 * The fleet view of the whole op. `name`, `leader`, `strength`, `shards` and `views` are as in the summaries in op.js; `leader` is
 * whoever leads an op of this shape. `ships`, `vehicles` and `foot` as `byShip` gives them.
 */
export function fleetSummary(op, now, everyone = members(op, now)) {
  return {
    name: op.meta.shape === "company" ? op.meta.name : own(op.units, topView(op).id).name,
    leader: everyone.find(({ lead }) => lead === op.meta.shape)?.handle ?? null,
    strength: strength(everyone), shards: shards(everyone), views: everyone,
    ...byShip(everyone, now),
  };
}

/** By how many tiles there are: the columns, and how much larger than among twelve everything in a tile is drawn. */
const LAYOUTS = [[2, 2, 1.7], [3, 3, 1.4], [4, 2, 1.5], [6, 3, 1.3], [8, 4, 1.05], [9, 3, 1.05], [SHIPS_SHOWN, 4, 1]];

/** How the tiles are laid out. @returns {{ columns: number, rows: number, scale: number }} */
export function fleetLayout(ships) {
  const tiles = Math.min(SHIPS_SHOWN, Math.max(1, ships));
  const [, columns, scale] = LAYOUTS.find(([most]) => tiles <= most);
  return { columns, rows: Math.ceil(tiles / columns), scale };
}

/**
 * The tile in the last place when there are more ships than places. `hidden`: how many of the last ships it stands for.
 * @returns {{ hidden: number, count: string, alarm: string }} `alarm` is "" when none of them reports a missile or hits
 */
export function moreShips(ships) {
  const rest = ships.length > SHIPS_SHOWN ? ships.slice(SHIPS_SHOWN - 1) : [];
  const hits = rest.filter(({ alarms }) => alarms.length);
  const hit = hits.length;
  const mark = hit && hits.every(({ isUnsure }) => isUnsure) ? "?" : "";
  return {
    hidden: rest.length, count: rest.length ? `+${rest.length} MORE` : "",
    alarm: hit ? `${hit} ${hit === 1 ? "REPORTS" : "REPORT"} A MISSILE OR HITS${mark}` : "",
  };
}

/** Up to so many people on foot stand in one row, and up to so many in two; more stand in three. */
const FOOT_ROWS = [36, 90];
/** How the boxes in the band of those on foot, or in vehicles, are laid out. @returns {{ rows: number, columns: number }} */
export function footLayout(count) {
  const rows = 1 + FOOT_ROWS.filter((most) => count > most).length;
  return { rows, columns: Math.max(1, Math.ceil(count / rows)) };
}
