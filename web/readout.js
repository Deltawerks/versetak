// The words of the mission strip, the ride bar and the squad headers: what they say and what they leave out when there is
// no room. No DOM, no network, no clock (time is passed in).
import { agoText, duration, isAbsent, longDuration, notUp, percentText, showsHealth } from "./logic.js";
import { worstTier } from "./op.js";

/** A total up to this is drawn as pips; beyond it, as text. */
const PIPS_LIMIT = 10;
const NAMES_SHOWN = 3;
const HULL_LOW = 50;
const HULL_BAD = 25;
const HOUR = 3600;
const DAY = 24 * HOUR;

/** Instead of a pilot when several say that they fly one ship. */
export const UNCLEAR_PILOT = "NOT CLEAR WHO IS FLYING IT";
/** What the question mark behind an alarm means. */
export const UNSURE = "Not certain: more than one player says they fly this ship.";

/** The word for each level. */
export const LEVEL_TAGS = {
  up: "Up", unknown: "No data", low: "Low", critical: "Critical", down: "Down", dead: "Dead",
  offline: "Offline", notingame: "Not in game",
};
/**
 * Why someone's game is not connected: for the others to read, and for themself what to do. `ch` is the install their
 * program reads ("HOTFIX"), "" or undefined when unknown. It stands inside the sentence: alone it reads like something to set.
 * Waiting for the game has nothing to do: the reason says it all.
 */
const LINK_TEXTS = {
  // The install is only the one played last: the program follows whichever is started next.
  wait: { why: () => "waiting for the game" },
  notel: {
    why: (ch) => `Game Telemetry is off${ch ? ` in ${ch}` : ""}`,
    todo: (ch) => `${ch
      ? `Game Telemetry is off in ${ch}. Turn it on in that game`
      : "Game Telemetry is off in the game you are running. Turn it on"} (Options › Comms, FOIP, VR & Head Tracking), then restart the game. LIVE, PTU and HOTFIX each have their own setting.`,
  },
  refused: {
    why: (ch) => `${ch || "the game"} needs a restart`,
    todo: () => "The game refused VerseTAK. Restart the game once; that renews the link.",
  },
  nogame: {
    why: () => "game not found",
    todo: () => "VerseTAK could not find Star Citizen on this PC. Right-click its icon by the clock › Find the game folder…",
  },
  menu: { why: () => "at the main menu", todo: () => "The game is at its main menu." },
  load: { why: () => "loading", todo: () => "The game is loading." },
};
const SEATS = { pilot: "Pilot", gunner: "Gunner", crew: "Crew" };

/** A connection that is missing says more than what the game was doing. */
const linkText = ({ level, gl, gs }) => (level === "notingame" ? LINK_TEXTS[gl ?? gs] : undefined);

/** Why someone is not in game: "HOTFIX needs a restart"; "" when there is nothing to say. */
export const whyNotInGame = (view) => linkText(view)?.why(view.ch) ?? "";

/** What you can do about it when that someone is you; "" when there is nothing to say. */
export const notInGameHelp = (view) => linkText(view)?.todo?.(view.ch) ?? "";

/** Someone's level in words, with the reason when they are not in game. */
export const levelText = (view) => [LEVEL_TAGS[view.level], whyNotInGame(view)].filter(Boolean).join(" · ");

/** A contract's title without the tags the game puts at its end: "Recover Stolen Cargo [300 REP]" loses the brackets. */
export function plainTitle(title) {
  return title.replace(/(\s*\[[^[\]]*\])+\s*$/, "") || title;
}

/** Up to three names, then how many more: "KESTREL, MOROZ, ROVER +2". */
export function nameList(names, limit = NAMES_SHOWN) {
  const more = names.length - limit;
  return names.slice(0, limit).join(", ") + (more > 0 ? ` +${more}` : "");
}

/** A span in words: "12 minutes 40 seconds". */
function spanWords(secs) {
  const parts = [[Math.floor(secs / HOUR), "hour"], [Math.floor((secs % HOUR) / 60), "minute"], [secs % 60, "second"]];
  return parts.filter(([n]) => n).map(([n, unit]) => `${n} ${unit}${n === 1 ? "" : "s"}`).join(" ");
}

/**
 * The time left until `endsAt` (Unix ms), as shown and as read aloud.
 * @returns {{ text: string, words: string, late: boolean }|null} null without a deadline, or with one more than a day away
 */
export function timeLeft(endsAt, now) {
  if (endsAt === null) return null;
  const secs = Math.ceil((endsAt - now) / 1000);
  if (secs > DAY) return null;
  if (secs <= 0) return { text: "Late", words: "Late: the time is up", late: true };
  return { text: longDuration(secs), words: `${spanWords(secs)} left`, late: false };
}

/** Who tracks the mission, from `mission()` in op.js. `off` is short, `everyone` has all the names; both "" when nobody is missing. */
export function onItText({ onIt, of, notOn }) {
  const say = (names) => (names ? `Not on it: ${names}` : "");
  return { count: `On it ${onIt}/${of}`, off: say(nameList(notOn)), everyone: say(notOn.join(", ")) };
}

/**
 * Who is aboard, from `ride()` in op.js: whoever is only at the ship is counted, whoever is somewhere else is named, and
 * whoever is away is counted.
 * @returns {{ count: string, at: string, names: string, away: string, everyone: string, complete: boolean }} `everyone` has all the names
 */
export function aboardText({ aboard, total, atShip, notAboard, away, seated, walking = [], likely = [], unknown = [], otherSeats = [] }) {
  const complete = ![atShip, notAboard, away, likely, unknown, otherSeats].some((group) => group.length);
  const count = away.length ? `${away.length} away` : "";
  const missing = [notAboard.length && `Not aboard: ${nameList(notAboard)}`, unknown.length && `Unconfirmed: ${nameList(unknown)}`].filter(Boolean);
  const tally = !aboard && (unknown.length || atShip.length || otherSeats.length) ? "?" : aboard;
  const models = new Set(otherSeats.map((v) => v.model));
  const [model] = models;
  const others = models.size === 1 && model.length <= 24 && model !== "ground vehicle"
    ? `${otherSeats.length} in ${model}` : `In other vehicles ${otherSeats.length}`;
  const qualifier = likely.length ? ` (${likely.length} likely)` : aboard && otherSeats.length ? " confirmed" : "";
  const seats = seated ? ` · Seated ${seated.length}` : "";
  return {
    count: `Aboard ${tally}/${total}${qualifier}${seats}`,
    at: [otherSeats.length && others, atShip.length && `At the ship ${atShip.length}`].filter(Boolean).join(" · "),
    names: complete ? "All aboard" : missing.join(" · "),
    away: count && missing.length ? `· ${count}` : count,
    everyone: [seated?.length && `Seated: ${seated.join(", ")}`, walking.length && `On foot: ${walking.join(", ")}`,
      likely.length && `Likely aboard: ${likely.join(", ")}`, unknown.length && `Unconfirmed: ${unknown.join(", ")}`,
      otherSeats.length && `In other vehicles: ${otherSeats.map((v) => v.handle + " — " + v.model).join(", ")}`,
      atShip.length && `At the ship: ${atShip.join(", ")}`, notAboard.length && `Not aboard: ${notAboard.join(", ")}`, away.length && `Away: ${away.join(", ")}`].filter(Boolean).join(" · "),
    complete,
  };
}

export const ownerText = (owner) => (owner ? `Owner ${owner}` : "");

/** How many are in each state other than up, for a squad's header; whoever is down is told by `downText`. */
export function notUpText(views) {
  return notUp(views.map((view) => ({ view }))).filter(([level]) => level !== "down").map(([level, n]) => `${n} ${LEVEL_TAGS[level]}`).join(" · ");
}

/** A contract's progress. @returns {{ cells: number, lit: number, text: string }} `cells` is 0 when the text is to be shown instead */
export function progress(done, total) {
  if (!total) return { cells: 0, lit: 0, text: "" };
  return { cells: total <= PIPS_LIMIT ? total : 0, lit: Math.min(done, total), text: `${done}/${total}` };
}

/** What a readiness chip says, from `readiness()` in op.js; "" for no chip. */
export function readyText({ kind, etaSecs, estimated, mixed }) {
  if (kind === "NONE") return "";
  if (mixed) return "MIXED VEHICLES";
  if (kind === "ABOARD" && estimated) return "LIKELY ABOARD";
  return kind === "QUANTUM" && etaSecs !== null ? `QUANTUM ${duration(etaSecs)}` : kind;
}

/** The chip's tooltip: which ship, and where to. */
export function readyTip({ model, dest, mixed }) {
  if (mixed) return "Different vehicle channels in the same area. The game cannot tell if one is inside another.";
  return [model, dest].filter(Boolean).join(" → ");
}

/** The same for texts of the same width: digits are all equally wide, so a running countdown needs no new measuring. */
export function widthKey(texts) {
  return texts.join("|").replace(/\d/g, "0");
}

/** The quantum drive in the ride bar, from `ride().quantum`; null when there is nothing to say. @returns {{ label: string, dest: string, time: string }|null} */
export function quantumText(quantum) {
  if (quantum?.state === "aligning") return { label: "Spooling", dest: "", time: "" };
  if (quantum?.state === "cooldown") return { label: "Cooldown", dest: "", time: "" };
  if (quantum?.state !== "traveling") return null;
  return { label: "Quantum", dest: quantum.dest, time: quantum.etaSecs === null ? "" : duration(quantum.etaSecs) };
}

/** @returns {"bad"|"warn"|""} */
export function hullTone(hull) {
  return hull < HULL_BAD ? "bad" : hull < HULL_LOW ? "warn" : "";
}

const VEHICLE_LABELS = { spaceship: "SHIP", ground: "GROUND VEHICLE", gravlev: "GRAV-LEV", boat: "BOAT" };

/** How someone is moving: an icon and the words for it. Nothing when it is not known. */
export function locoOf(view) {
  if (!view.live) return { text: "" };
  if (view.loco === "on_foot") return { icon: "on_foot", text: "ON FOOT" };
  if (view.loco === "eva") return { icon: "eva", text: "EVA" };
  if (view.loco === "seated") return { icon: view.veh, text: view.veh ? `SEATED · ${VEHICLE_LABELS[view.veh]}` : "SEATED" };
  return { text: "" };
}

/** Where someone sits, for people who are there; "" when not seated or not known. */
export function seatText(view) {
  if (isAbsent(view) || view.loco !== "seated") return "";
  return view.veh === "ground" && view.crew === "pilot" ? "Driver" : SEATS[view.crew] ?? "";
}

/** Who is down, for a squad's header: "2 down", with their names (longest down first) when `named`. */
export function downText(views, named) {
  const down = views.filter(({ level }) => level === "down").sort((a, b) => (b.downSecs ?? -1) - (a.downSecs ?? -1));
  if (!down.length) return "";
  return `${down.length} down${named ? `: ${nameList(down.map(({ handle }) => handle))}` : ""}`;
}

/** "Left arm: severe, tier 1, 4 min ago". */
export const injuryText = ({ p, s, t, ago }) => `${p[0].toUpperCase()}${p.slice(1)}: ${s}, tier ${t}, ${agoText(ago)}`;
export const injuryTone = (tier) => (tier === 1 ? "bad" : "warn");

/** The worst injury for the VITALS layout: "T1", and all of them for the tooltip; an empty text when there is none. */
export function injuryCell({ live, inj }) {
  const tier = live ? worstTier(inj) : undefined;
  return tier === undefined ? { text: "", tone: "", title: "" } : { text: `T${tier}`, tone: injuryTone(tier), title: inj.map(injuryText).join("\n") };
}

const ACTIVITIES = {
  combat: "COMBAT", turret: "TURRET", missile: "MISSILES", scan: "SCANNING", mining: "MINING", qnav: "QUANTUM NAV", refuel: "REFUEL", salvage: "SALVAGE",
};
/** What someone operates, "" for plain flying and for nothing. */
export const activityText = ({ live, op }) => (live ? ACTIVITIES[op] ?? "" : "");

const COLD_OUTSIDE_C = -20;
const HOT_OUTSIDE_C = 40;
/**
 * What is around someone, only what is known: `text` for one line ("NO AIR"), `label` and `long` for the card.
 * That there is air is only said by a program that says something else about the surroundings.
 */
export function surroundings({ live, xt, air, g, atm }) {
  if (!live || [xt, air, g, atm].every((value) => value === undefined)) return [];
  const breathes = air !== false;
  const all = [
    xt !== undefined && { label: "Outside", text: `${xt} °C`, tone: xt < COLD_OUTSIDE_C || xt > HOT_OUTSIDE_C ? "warn" : "" },
    { label: "Air", text: breathes ? "AIR OK" : "NO AIR", long: breathes ? "Breathable" : "Not breathable", tone: breathes ? "" : "warn" },
    g !== undefined && { label: "Gravity", text: `${g.toFixed(1)} g`, tone: "" },
    atm !== undefined && { label: "Pressure", text: `${atm.toFixed(1)} atm`, tone: "" },
  ];
  return all.filter(Boolean);
}

/** The colour of the server's frames per second. */
export const serverTone = (rate) => (rate < 8 ? "bad" : rate < 15 ? "warn" : "");
/** The colour of a round trip in milliseconds. */
export const pingTone = (ms) => (ms > 500 ? "bad" : ms > 250 ? "warn" : "");

/** How long someone has been in the op, as far as this page saw. `before`: they were there when it was opened. */
export function hereText(ms, before) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return before ? "here since before this page was opened" : "here for less than a minute";
  const hours = Math.floor(minutes / 60);
  return `here for ${hours ? `${hours} h ` : ""}${minutes % 60} min${before ? " or longer" : ""}`;
}

/** A hazard mark with its number, for the tooltip. `hazard` is one of `hazards()` in op.js. */
export function hazardText({ mark, value }) {
  const texts = {
    O2: `Oxygen ${Math.floor(value)}%`, RAD: `Radiation ${value}`, COLD: `Cold: body at ${value} °C`, HOT: `Hot: body at ${value} °C`,
    INJ: mark === "INJ" ? value.map(injuryText).join("\n") : "", INTOX: `Intoxication ${value} of 3`, WATER: `Water ${value}%`, FOOD: `Food ${value}%`,
  };
  return texts[mark] ?? mark;
}

const wholePercent = (value) => percentText(value).replace("%", "");

/** Two decimals while there is room for them: a rate can be anything up to a million. */
function rateText(rate) {
  if (rate < 100) return rate.toFixed(2);
  return rate < 10_000 ? String(Math.round(rate)) : `${Math.floor(rate / 1000)}k`;
}

/**
 * The readings of the VITALS layout, left to right. `marks`: the hazard marks that are about it. `say`: the reading in words,
 * from its text. `absent`: what it is when a program that knows the rest leaves it out.
 */
export const VITALS = [
  { key: "hp", label: "HP", marks: [], write: wholePercent, say: (text) => `health ${text} percent` },
  { key: "o2", label: "O2", marks: ["O2"], write: wholePercent, say: (text) => `oxygen ${text} percent` },
  { key: "hr", label: "PULSE", marks: [], write: String, say: (text) => `pulse ${text}` },
  { key: "bt", label: "TEMP", marks: ["COLD", "HOT"], write: (value) => value.toFixed(1), say: (text) => `body temperature ${text} degrees` },
  { key: "rad", label: "RAD", marks: ["RAD"], write: rateText, say: (text) => `radiation ${text}`, absent: 0 },
  { key: "tox", label: "TOX", marks: ["INTOX"], write: String, say: (text) => `intoxication ${text} of 3`, absent: 0 },
  { key: "food", label: "FOOD", marks: ["FOOD"], write: wholePercent, say: (text) => `food ${text} percent` },
  { key: "water", label: "WATER", marks: ["WATER"], write: wholePercent, say: (text) => `water ${text} percent` },
];
const UNITS = { o2: "%", hr: "bpm", bt: "°C", tox: "of 3", food: "%", water: "%" };
const reading = (wanted) => VITALS.find(({ key }) => key === wanted);
/** The readings of your own panel's readout, in order: a line for each. It has room for ten. */
const OWN_READINGS = [
  { ...reading("bt"), label: "TEMP °C" },
  { ...reading("rad") },
  { ...reading("tox") },
  { ...reading("food"), label: "FOOD %" },
  { ...reading("water"), label: "WATER %" },
];
const LEVEL_TONES = { low: "warn", critical: "bad" };

/**
 * What one reading says of someone: every cell with a number on the board comes from here. The colour
 * is that of their mark for it, so all of them always say the same; health has the level's, and is known only as `showsHealth` says. Whoever is away has none: their last numbers are not theirs any more.
 * @returns {{ key: string, text: string, tone: "warn"|"bad"|"", value: number|undefined }} `text` is "--" when it is not known
 */
function cellOf({ key, marks, write, absent }, view) {
  // Left out means 0 only from a program that sees the body at all.
  const value = view.live && (key !== "hp" || showsHealth(view)) ? view[key] ?? (view.hp === undefined ? undefined : absent) : undefined;
  if (value === undefined) return { key, text: "--", tone: "", value };
  const tone = key === "hp" ? LEVEL_TONES[view.level] : view.hazards.find(({ mark }) => marks.includes(mark))?.tone;
  return { key, text: write(value), tone: tone ?? "", value };
}

/** Someone's numbers for the VITALS layout, one for each of VITALS. */
export const vitalCells = (view) => VITALS.map((each) => cellOf(each, view));

/** The oxygen line of a row. */
export const airCell = (view) => cellOf(reading("o2"), view);

/** The body on a person's card: every reading there is but health, with its label and unit. `value` only for a percent. */
export function bodyCells(view) {
  return VITALS.filter(({ key }) => key !== "hp").map((each) => ({ ...cellOf(each, view), label: each.label, unit: UNITS[each.key] ?? "" }))
    .filter(({ value }) => value !== undefined).map((cell) => (cell.unit === "%" ? cell : { ...cell, value: undefined }));
}

/** Your own readout: only the readings there are, each with its `label`. */
export const ownCells = (view) => OWN_READINGS.map((each) => ({ ...cellOf(each, view), label: each.label })).filter(({ value }) => value !== undefined);

/** What a screen reader says for a row of numbers: "KESTREL: low, health 34 percent, oxygen 8 percent, bad". */
export function vitalsSpoken(view) {
  const wrong = vitalCells(view).flatMap(({ text, tone }, i) => (tone ? [VITALS[i].say(text) + (tone === "bad" ? ", bad" : "")] : []));
  const { text, tone } = injuryCell(view);
  if (text) wrong.push(`injury tier ${text.slice(1)}${tone === "bad" ? ", bad" : ""}`);
  return `${view.handle}: ${[LEVEL_TAGS[view.level].toLowerCase(), ...wrong].join(", ")}`;
}

const ALARMS = [
  ["m", "MISSILE", "Incoming missile"], ["h", "TAKING HITS", "The ship is being hit"], ["x", "PROXIMITY", "Something is close"], ["p", "POWER"], ["w", "WEAPONS"],
  ["t", "THRUSTERS"], ["s", "SHIELDS"], ["c", "COOLING"], ["q", "QDRIVE"], ["r", "RADAR"],
];
/** Those that cannot wait. */
const URGENT = ["m", "h"];

/** The lights that are on in the pilot's ship, as `alarmsOf` in op.js gives them, as chips. @returns {{ text: string, tone: "warn"|"bad", urgent: boolean, title: string }[]} */
export function alarmChips(alarms = {}) {
  return ALARMS.filter(([key]) => alarms[key]).map(([key, text, title]) => {
    const urgent = URGENT.includes(key);
    const words = title ?? `${alarms[key] === 2 ? "Major" : "Minor"} fault: ${text}`;
    const isUnsure = alarms.unsure?.includes(key);
    return { text: isUnsure ? `${text}?` : text, urgent, tone: urgent || alarms[key] === 2 ? "bad" : "warn", title: isUnsure ? `${words}. ${UNSURE}` : words };
  });
}

const FACES = ["front", "back", "left", "right"];
/** The shield's faces in numbers, "" for a shield without any: one face is the whole shield. */
export function facesText(faces) {
  if (!faces || faces.length < 2) return "";
  const text = faces.map((value, i) => `${FACES[i]} ${value} %`).join(", ");
  return text[0].toUpperCase() + text.slice(1);
}

/** Decoys, then noise; null when unknown. */
export function countermeasures(cm) {
  return cm ? { text: `${cm.d} / ${cm.n}`, tone: cm.d && cm.n ? "" : "warn", title: `Decoys ${cm.d}, noise ${cm.n}` } : null;
}

/** What goes first when the ride bar is too narrow. Alarms, hull and shields are not in it. */
const BAR_ORDER = ["mode", "cm", "fuel", "faces"];
/** `widths`: `fixed` for all that stays, and one for each part of BAR_ORDER, 0 for one that is not there. */
export const droppedFromBar = (widths, room) => droppedParts(widths, room, BAR_ORDER);

/**
 * The parts to leave out so that the rest fits on one line.
 * @param {Object<string, number>} widths what each part takes, 0 for one with nothing to say
 * @param {string[]} order the parts that may go, the first to go first
 * @returns {string[]}
 */
export function droppedParts(widths, room, order) {
  let need = Object.values(widths).reduce((sum, width) => sum + width, 0);
  const dropped = [];
  for (const part of order) {
    if (need <= room) break;
    if (!widths[part]) continue;
    need -= widths[part];
    dropped.push(part);
  }
  return dropped;
}
