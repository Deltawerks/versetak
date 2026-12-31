// Pure rules every view shares: no DOM, no network, no clock (time is passed in).

/** The product's name: the page writes it into the title and every `data-app-name` element. */
export const APP_NAME = "VerseTAK";

/** Health under this is low: the debrief lists whoever got there. */
export const LOW_HP = 40;
/** What someone does, in the order of every list. Who leads is apart from it: see `lead` in op.js. */
export const ROLES = [
  "member", "medic",
  "marine", "heavy", "sniper",
  "pilot", "copilot", "gunner",
  "engineer", "miner", "salvager",
];
/** The role menu's columns, row by row: Teammate is two wide, so that each row of three is a group. */
export const ROLE_CELLS = ["member", ...ROLES];
export const ROLE_LABELS = {
  member: "Teammate", medic: "Medic",
  marine: "Marine", heavy: "Heavy", sniper: "Sniper",
  pilot: "Pilot", copilot: "Co-Pilot", gunner: "Gunner",
  engineer: "Engineer", miner: "Miner", salvager: "Salvager",
};
/** How a squad is shown: with its health bars and marks, or with everyone's numbers. */
export const LAYOUTS = ["board", "vitals"];
/** The layout a remembered text stands for. */
export const cleanLayout = (text) => (LAYOUTS.includes(text) ? text : LAYOUTS[0]);
export const THEMES = ["signal", "ice", "night", "nova", "ember"];
export const cleanTheme = (name) => THEMES.includes(name) ? name : THEMES[0];

const TRACE_SECS = 60;
const TRACE_LOW = 40;
const TRACE_HIGH = 200;
const TEXT_LIMIT = 120;
export const LOCOS = ["unknown", "on_foot", "eva", "seated"];
export const VEHICLES = ["spaceship", "ground", "gravlev", "boat"];
const URGENCY = ["down", "critical", "low", "up", "dead", "notingame", "offline"];

// ---- reading the database: other people's programs wrote it, so trust no type or length ----

export function cleanText(value, limit = TEXT_LIMIT) {
  if (typeof value !== "string") return "";
  // Control and invisible formatting characters (right-to-left overrides among them) can scramble a line, and a name made
  // only of characters that show nothing (Hangul fillers, the blank Braille pattern) would look empty.
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu, "").trim().slice(0, limit);
}

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
export const cleanPercent = (value) => (Number.isFinite(value) ? clamp(value, 0, 100) : undefined);
export const oneOf = (list, value) => (list.includes(value) ? value : undefined);
export const isRecord = (value) => typeof value === "object" && value !== null;

// ---- one member ----

export function sortSquad(rows) {
  const rank = ({ view }) => URGENCY.indexOf(view.level === "unknown" ? "up" : view.level);
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

const sameShard = (me, other) => Boolean(me?.shard && me.shard === other.shard);

/** With the same ship as you: the only thing the game reports that is certain to be one and the same. */
export function withYou(me, other) {
  return sameShard(me, other) && !me.inferredShip && !other.inferredShip && Boolean(me.ship) && me.ship === other.ship;
}

/**
 * At the same named place, but not `withYou`. Names end at what the star map shows: everyone in a hangar of their own at one
 * landing zone has the same.
 */
export function sameArea(me, other) {
  const here = me?.place?.at(-1);
  return sameShard(me, other) && Boolean(here) && here === other.place?.at(-1) && !withYou(me, other);
}

export function otherShard(me, other) {
  return Boolean(me?.shard && other.shard && me.shard !== other.shard);
}

/** A ship channel is named "model : owner". */
export function parseShip(channel) {
  if (!channel) return null;
  const cut = channel.lastIndexOf(" : ");
  return cut < 0 ? { model: channel, owner: "" } : { model: channel.slice(0, cut), owner: channel.slice(cut + 3) };
}

/** Whether a program's version ("0.2.10") is this one or newer. What is no version is not. */
export function isAtLeast(version, wanted) {
  const parts = (text) => /^(\d+)\.(\d+)\.(\d+)/.exec(text ?? "")?.slice(1).map(Number);
  const [have, need] = [parts(version), parts(wanted)];
  if (!have) return false;
  const i = have.findIndex((part, place) => part !== need[place]);
  return i < 0 || have[i] > need[i];
}

/** The first version whose program says that a ship has landed. */
const SAYS_LANDED = "0.2.2";

/**
 * Whether someone who is there sits in the pilot's seat of a ship (its channel). `views` is everyone in the op. A ship that has
 * landed is not manned, where the pilot's program can say so. Grounded passengers are handled separately.
 */
export function manned(ship, views) {
  const isFlown = ({ ver, ld }) => !(ld && isAtLeast(ver, SAYS_LANDED));
  return Boolean(ship) && views.some((view) => view.live && !isAbsent(view) && view.ship === ship && view.loco === "seated"
    && view.crew === "pilot" && isFlown(view));
}

/**
 * Where someone is, as shown: with a ship, outside, or at a place. The owner is told apart from the ship. The game counts
 * people with a ship after they get out, so passengers on a landed ship are marked as estimates.
 */
export function whereabouts(member, flown = false) {
  const place = (member.place ?? []).slice(-2).join(" › ") || "unknown";
  if (member.loco === "eva") return { text: place === "unknown" ? "EVA" : `EVA · ${place}`, owner: "" };
  const ship = parseShip(member.ship);
  if (!ship && member.loco === "seated" && member.seatModel) return { text: `SEATED · ${member.seatModel}`, owner: "" };
  if (!ship) return { text: place, owner: "" };
  if (member.estimate) {
    const how = member.loco === "seated" ? "SEATED · LIKELY" : "LIKELY ABOARD";
    return { text: `${how} ${ship.model}`, owner: ship.owner };
  }
  const how = member.loco === "seated" ? "SEATED ·" : flown ? "ABOARD" : "AT";
  return { text: `${how} ${ship.model}`, owner: ship.owner };
}

// ---- the whole squad ----

/** All values tied for the highest count, in stable alphabetical order. */
export function mostSharedValues(values) {
  const counts = new Map();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  const top = Math.max(...counts.values());
  return [...counts.keys()].filter((value) => counts.get(value) === top).sort();
}

/** The value most entries share; `preferred` wins a tie, then alphabetical order so it never flickers. */
export function mostShared(values, preferred) {
  const tied = mostSharedValues(values);
  return tied.includes(preferred) ? preferred : (tied[0] ?? null);
}

/** Members whose own record no longer says where they are. */
export const isAbsent = (view) => ["offline", "notingame", "dead"].includes(view.level);

/** Whether someone's health may be shown as a number: beside any other level an old one can still stand in the fast record. */
export const showsHealth = ({ level }) => ["up", "low", "critical"].includes(level);

/** How many members are in each level other than up, most urgent first: `[[level, count], ...]`. */
export function notUp(rows) {
  return ["down", "critical", "low", "dead", "unknown", "notingame", "offline"]
    .map((level) => [level, rows.filter((row) => row.view.level === level).length])
    .filter(([, count]) => count > 0);
}

/** A fixed order: it does not move when someone's level changes. */
export function byHandle(rows) {
  const key = ({ member }) => member.handle.toLowerCase();
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...rows].sort((a, b) => compare(key(a), key(b)) || compare(a.uid, b.uid));
}

/** What to store when `picked` is chosen for someone who is `current`: null when that changes nothing. */
export const rolePatch = (current, picked) => (picked === current ? null : { role: picked });

/**
 * Where an arrow key leads from `cell` in a grid filled row by row, where `cells` names what is in each column: something
 * wide is there twice. The same cell at an edge, null for any other key. A cell, not a name, so that whoever comes up into
 * something wide goes back down where they came from; from the side it is its first column.
 */
export function moveInGrid(cell, key, columns, cells) {
  const row = Math.floor(cell / columns) * columns;
  const inRow = cells.slice(row, row + columns);
  const at = cell - row;
  const go = (next) => (next >= 0 && next < cells.length ? next : cell);
  switch (key) {
    case "ArrowLeft": {
      const next = inRow.slice(0, at).findLast((name) => name !== cells[cell]);
      return next === undefined ? cell : row + inRow.indexOf(next);
    }
    case "ArrowRight": {
      const next = inRow.findIndex((name, i) => i > at && name !== cells[cell]);
      return next < 0 ? cell : row + next;
    }
    case "ArrowUp": return go(cell - columns);
    case "ArrowDown": return go(cell + columns);
    default: return null;
  }
}

/**
 * Who just became low and who just went down, given the last live level of each member.
 * A first sighting is silent, and going offline keeps the last level so a reconnect does not repeat an alert.
 */
export function alerts(previous, rows) {
  const levels = { ...previous };
  const low = [];
  const down = [];
  const isLow = (level) => level === "low" || level === "critical";
  for (const { uid, view } of rows) {
    if (view.level === "offline" || view.level === "notingame") continue;
    const before = previous[uid];
    levels[uid] = view.level;
    if (!before) continue;
    if (view.level === "down" && before !== "down") down.push(uid);
    if (isLow(view.level) && !isLow(before)) low.push(uid);
  }
  return { levels, low, down };
}

/** Your own alert: true only at the moment your health passes below the number you chose. */
export function lowHealthAlert(previousHp, hp, threshold) {
  return Number.isFinite(previousHp) && Number.isFinite(hp) && previousHp >= threshold && hp < threshold;
}

/** The alert's number as typed by a person: a whole number within its limits, or `fallback` if it is no number. */
export function cleanThreshold(text, fallback) {
  const value = String(text ?? "").trim() === "" ? NaN : Number(text);
  return Number.isFinite(value) ? clamp(Math.round(value), 5, 95) : fallback;
}

// ---- pulse ----

const second = (ms) => Math.floor(ms / 1000);

/** The last minute of a value, one sample a second. A sample from later than `now` (the clock was set back) goes too. */
export function pushSample(history, value, now) {
  const kept = history.filter(({ at }) => now - at <= TRACE_SECS * 1000);
  if (value === undefined) return kept;
  return [...kept.filter(({ at }) => second(at) < second(now)), { at: now, value }].slice(-TRACE_SECS);
}

/** The `points` of the trace: x is the second (0 to 59, now at the right), y runs from 200 bpm at 0 to 40 bpm at 160. */
export function tracePoints(history, now) {
  const points = history.map(({ at, value }) => [
    clamp(TRACE_SECS - 1 - (second(now) - second(at)), 0, TRACE_SECS - 1),
    TRACE_HIGH - clamp(value, TRACE_LOW, TRACE_HIGH),
  ]);
  const floor = TRACE_HIGH - TRACE_LOW;
  if (!points.length) points.push([0, floor], [TRACE_SECS - 1, floor]);
  // A line needs two ends.
  if (points.length === 1) points.unshift([points[0][0] - 1, points[0][1]]);
  return points.map((point) => point.join(",")).join(" ");
}

// ---- small text helpers ----

export function duration(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** How long ago something was, from a span in ms: "5 min ago". */
export function agoText(ms) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** The same with hours once there is one: "52:10", "1:32:10". */
export function longDuration(seconds) {
  return seconds < 3600 ? duration(seconds) : `${Math.floor(seconds / 3600)}:${duration(seconds % 3600).padStart(5, "0")}`;
}

export function percentText(value) {
  if (value === undefined) return "--";
  // Rounded down so the number never contradicts the colour, but a living sliver is not "0%".
  return `${value > 0 && value < 1 ? 1 : Math.floor(value)}%`;
}

/** How many of a bar's cells are lit. Rounded down like the percentage, but a living sliver keeps one. */
export function pipCount(value, cells) {
  return value > 0 ? Math.max(1, Math.floor((value * cells) / 100)) : 0;
}
