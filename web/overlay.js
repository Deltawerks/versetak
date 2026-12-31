// What the overlay view says: the lines of the small window that VerseTAK's program shows on top of the game. Pure rules: no
// DOM, no network, no clock (time is passed in).
import { moreLine } from "./echelon.js";
import { duration, sortSquad } from "./logic.js";
import { members, ownPing, ownQuantum, serverRate, vitalsInterest } from "./op.js";

/** As many lines as the window has room for. */
export const OVERLAY_LINES = 12;
const PICK = "PICK YOUR SQUAD ON THE BOARD";
const LOST = "NO CONNECTION";
/** The levels that have a health bar. */
const WITH_BAR = ["up", "low", "critical"];
/** What one step of the health in the slow record stands for, in percent. */
const STEP = 20;

const stateOf = ({ level, downSecs }) => {
  if (level === "down") return downSecs === null ? "DOWN" : `DOWN ${duration(downSecs)}`;
  return level === "dead" ? "DEAD" : "";
};
/** The exact health, until it is there the step of the slow record, and null when neither is known. */
const barOf = ({ level, hp, hb }) => (WITH_BAR.includes(level) ? hp ?? (hb === undefined ? null : hb * STEP) : null);
const personLine = (view) => ({
  id: view.uid, level: view.level, text: view.handle, state: stateOf(view), bar: barOf(view),
  // The slow record rounds up to a fifth. It can light pips but cannot give an exact percentage.
  hp: WITH_BAR.includes(view.level) ? view.hp : undefined,
  // Who leads carries the board's star. Your own line needs no other mark: it is first and it has your name.
  lead: view.lead, leadText: view.leadText,
});
/** A line that is about nobody in particular. No uid has a plus sign. */
const wordsLine = (id, text, level = "") => ({ id: `+${id}`, level, text, state: "", bar: null });

/**
 * The squad in board order, with the player's own line pinned first, under their plain name, if requested. Nothing for someone outside the op.
 * @param op a clean op, or null while the page has none
 * @param {{ lost?: boolean, heardAt?: number, showSelf?: boolean }} [connection] `lost`: there is no connection, which the first line says. `heardAt`: when the
 * page last heard from the hub: nobody goes away for being unheard after that, while those who are down stay down until `now`
 * @returns {{ lines: { id: string, level: string, text: string, state: string, bar: number|null, hp?: number, lead?: string|null, leadText?: string, self?: boolean }[], interest: string[], network?: { server: number|null, ping: number|null }, location?: { place: string, qt: string } }}
 * `level`: a member's; "warning" for the line about the connection, "alarm" for the last line while someone it counts is down,
 * else "". `bar`: the health to draw, in percent.
 * `interest`: the squad's fast records, including the player's own for the network bar.
 */
export function overlay(op, meUid, now, { lost = false, heardAt = now, showSelf = false } = {}) {
  const first = lost ? [wordsLine("lost", LOST, "warning")] : [];
  const everyone = op ? members(op, now, heardAt) : [];
  const me = everyone.find(({ uid }) => uid === meUid);
  if (!me) return { lines: first, interest: [] };
  const live = me.live && !lost;
  const jump = live && ownQuantum(me, everyone, now);
  const place = live ? me.place.slice(-2).join(" › ") : "";
  const location = place || jump ? { place: place || "In transit", qt: jump ? `QT ${duration(jump.etaSecs)}` : "" } : undefined;
  if (showSelf) first.push({ ...personLine(me), self: true });
  if (me.unit === null) return { lines: [...first, wordsLine("pick", PICK)], interest: showSelf ? [meUid] : [], location };
  const others = sortSquad(everyone.filter((view) => view.unit === me.unit && view !== me).map((view) => ({ view }))).map(({ view }) => view);
  const room = OVERLAY_LINES - first.length;
  const shown = others.length > room ? room - 1 : others.length;
  const { text, alarm } = moreLine(others, shown);
  // The HUD has no shard label. Never borrow FPS from a different shard or ping from a teammate.
  const network = live ? { server: serverRate(everyone, me, me.shard), ping: ownPing(me) } : undefined;
  return {
    lines: [...first, ...others.slice(0, shown).map(personLine), ...(text ? [wordsLine("more", text.toUpperCase(), alarm ? "alarm" : "")] : [])],
    interest: vitalsInterest(op, { kind: "squad", id: me.unit }, meUid),
    network,
    location,
  };
}
