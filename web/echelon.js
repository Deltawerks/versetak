// What the platoon and company views say and how their parts are laid out. Pure rules: no DOM, no network, no clock (time is
// passed in). The numbers come from the summaries in op.js.
import { duration, showsHealth } from "./logic.js";
import { LEVEL_TAGS, levelText, progress } from "./readout.js";

/** Up to this many people stand in one row of pips; more stand in two. */
const PIPS_IN_ROW = 12;
/** A pip is never wider than a sixth of its tile, so that a squad of two is still two pips and not two bars. */
const FEWEST_COLUMNS = 6;
const EXCEPTIONS_SHOWN = 2;
const EXCEPTION_TAGS = { down: "Down", critical: "Crit" };

/** How a squad's pips are laid out. @returns {{ rows: number, columns: number }} */
export function pipLayout(count) {
  const rows = count > PIPS_IN_ROW ? 2 : 1;
  return { rows, columns: Math.max(FEWEST_COLUMNS, Math.ceil(count / rows)) };
}

/** So many squad cards, and so many platoon panels, stand in one row; more stand in two. */
const CARDS_IN_ROW = 4;
const PANELS_IN_ROW = 3;
/** So many tiles stand under each other in a panel that has the whole height; more stand in two columns. */
const TILES_IN_COLUMN = 4;
/** The same in a panel that has half the height. */
const TILES_IN_HALF = 3;

/** How a platoon's cards are laid out. @returns {{ columns: number, rows: number }} */
export function cardLayout(squads) {
  return { columns: Math.min(CARDS_IN_ROW, Math.max(1, squads)), rows: Math.ceil(Math.max(1, squads) / CARDS_IN_ROW) };
}

/**
 * How a company's panels are laid out, and the tiles in each; `squads`: how many the largest platoon has.
 * @returns {{ columns: number, rows: number, tileColumns: number, tileRows: number, tile: "wide"|"narrow"|"flat" }}
 * `tile`: how a tile holds its parts. "narrow" has no room for the readiness beside the name nor for more than one name of
 * whoever needs attention, and "flat" none for the pips under the name either.
 */
export function companyLayout(platoons, squads) {
  const columns = Math.min(PANELS_IN_ROW, Math.max(1, platoons));
  const rows = Math.ceil(Math.max(1, platoons) / PANELS_IN_ROW);
  const tileColumns = squads > (rows > 1 ? TILES_IN_HALF : TILES_IN_COLUMN) ? 2 : 1;
  const tileRows = Math.ceil(Math.max(1, squads) / tileColumns);
  const tile = rows > 1 && tileRows > 2 ? "flat" : tileColumns > 1 ? "narrow" : "wide";
  return { columns, rows, tileColumns, tileRows, tile };
}

/** How many fifths of a pip are filled: the health of someone up, low or critical. null: the look of their level alone. */
export function pipFill({ level, hb }) {
  return ["up", "low", "critical"].includes(level) ? hb ?? null : null;
}

/** What a pip tells on hover. */
export const pipText = (view) => `${view.handle}: ${levelText(view)}`;

/** What a pip shows by how full it is, in words, to follow its state: ", health 3 of 5", or "" when it shows no health. */
export function healthWords(view) {
  const fill = pipFill(view);
  return fill === null ? "" : `, health ${fill} of 5`;
}

/** The worst level that needs someone's attention; it colours the edge of a tile or card. @returns {"down"|"critical"|"low"|""} */
export function unitTone(views) {
  return ["down", "critical", "low"].find((level) => views.some((view) => view.level === level)) ?? "";
}

const clockText = (secs) => (secs === null ? "" : duration(secs));

/**
 * Who in a squad needs attention, from `squadSummary().exceptions` (already in order): "DOWN KESTREL 0:42 · CRIT MOROZ +2".
 * `room`: how many of them the line has room for.
 * @returns {{ parts: { uid: string, tag: string, handle: string, time: string }[], more: string }} no parts when all is well
 */
export function exceptionLine(exceptions, room = EXCEPTIONS_SHOWN) {
  const more = exceptions.length - room;
  return {
    parts: exceptions.slice(0, room).map(({ uid, level, handle, downSecs }) =>
      ({ uid, tag: EXCEPTION_TAGS[level], handle, time: level === "down" ? clockText(downSecs) : "" })),
    more: more > 0 ? `+${more}` : "",
  };
}

/** The same line while nobody needs attention: where most of the squad is, and what it is doing. */
export function calmLine({ place, mission }) {
  return [place, mission?.objective].filter(Boolean).join(" · ");
}

/** A card's mission: its objective (or its title, when it has none) and how far along it is. */
export function cardMission(mission) {
  return mission ? { text: mission.objective || mission.title, count: progress(mission.done, mission.total).text } : { text: "", count: "" };
}

/**
 * How many rows of a card can be seen whole in `height`, when a line of `line` follows them unless everyone fits. All the
 * sizes are in the same unit. A row without a height is not drawn yet, and then nobody counts as hidden.
 */
export function rowsShown(count, { height, row, line }) {
  // Sizes come in fractions of a pixel.
  if (!(row > 0) || count * row <= height + 1) return count;
  return Math.max(1, Math.floor((height - line + 1) / row));
}

/**
 * The last line of a card that cannot show everyone, `shown` of them from the one at `first` on: "+3 more · 1 down".
 * @returns {{ text: string, alarm: boolean }} "" when everyone is in sight; `alarm`: someone out of sight is down
 */
export function moreLine(views, shown, first = 0) {
  const hidden = views.filter((_, i) => i < first || i >= first + shown);
  const down = hidden.filter(({ level }) => level === "down").length;
  return { text: hidden.length ? `+${hidden.length} more${down ? ` · ${down} down` : ""}` : "", alarm: down > 0 };
}

/** How many entries of `slotWidth` the ticker has room for: at least one. */
export function tickerSlots(width, slotWidth) {
  return Math.max(1, Math.floor(width / slotWidth) || 0);
}

/**
 * The casualty ticker, from `casualties()` in op.js.
 * @returns {{ shown: { uid: string, handle: string, rest: string, time: string }[], more: string, hidden: string, dead: string }}
 * `more` is "+3", and `hidden` the callsigns behind it.
 */
export function tickerLine({ down, dead }, slots) {
  const hidden = down.slice(slots);
  return {
    shown: down.slice(0, slots).map(({ uid, handle, squad, place, downSecs }) =>
      ({ uid, handle, rest: [squad, place].filter(Boolean).join(" · "), time: clockText(downSecs) })),
    more: hidden.length ? `+${hidden.length}` : "",
    hidden: hidden.map(({ handle }) => handle).join(", "),
    dead: dead ? `Dead ${dead}` : "",
  };
}

/** The numbers of a platoon's or company's strip. `alarm` marks the ones to show in red. @returns {{ id: string, label: string, value: string, alarm: boolean }[]} */
export function stripNumbers({ text, down, dead, away }) {
  return [
    { id: "strength", label: "Strength", value: text, alarm: false },
    { id: "down", label: "Down", value: String(down), alarm: down > 0 },
    { id: "dead", label: "Dead", value: String(dead), alarm: false },
    { id: "away", label: "Away", value: String(away), alarm: false },
  ];
}

/** A warning only when people who should be together are on different server shards. */
export const shardsText = ({ count }) => (count > 1 ? `${count} shards` : "");

/** Where someone is, in a few words, for a compact row. */
export function shortWhere(view) {
  if (view.level === "offline") return `Offline · last seen ${duration(view.seenSecs)} ago`;
  if (view.level === "notingame") return levelText(view);
  const place = view.place.at(-1) ?? "";
  if (view.level === "dead") return [LEVEL_TAGS.dead, place].filter(Boolean).join(" · ");
  if (view.loco === "eva") return ["EVA", place].filter(Boolean).join(" · ");
  return view.ship ? view.where.text : place;
}

/** What your chip in the top bar shows beside your state: your health while it is known, or how long you have been down. */
export const chipNumber = ({ level, downSecs }, percent) => (level === "down" ? clockText(downSecs) : showsHealth({ level }) ? percent : "");
