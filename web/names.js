// Which callsigns are plain and one player's alone, for handing an op over. The page remembers who carried which name in the op, as
// a name is free again once its player has left. Pure rules: no DOM, no network, no clock, no storage.
import { isRecord } from "./logic.js";

/** How many record ids, and how many names in all, the page keeps for one op. */
const MOST_PLAYERS = 1000;
const MOST_NAMES = 3000;
const PLAIN = /^[A-Za-z0-9 _-]+$/;
const ALIKE = [[/[l1]/g, "i"], [/0/g, "o"], [/5/g, "s"], [/8/g, "b"], [/2/g, "z"], [/rn/g, "m"], [/vv/g, "w"]];
/** What the program uploads until the game has told it the callsign. It is no name. */
const NO_NAME = "?";
/** What a name is remembered by when no likeness is left of it. A likeness is made of a to z and digits, so none can be this. */
const UNLIKE = "*";

/**
 * What is left of a name when everything goes that a quick look takes for something else: two names with the same are alike.
 * Nothing is left of signs or of another alphabet: such a name is alike to none, and nobody's alone.
 */
export function likeness(name) {
  const bare = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return ALIKE.reduce((text, [from, to]) => text.replace(from, to), bare);
}

/** Whether a callsign, as it was uploaded, has nothing in it that could be mistaken for something else. */
export const isPlain = (name) => typeof name === "string" && PLAIN.test(name) && likeness(name) !== "";

/**
 * What a callsign is remembered by: its likeness, or `UNLIKE` when none is left of it, so that whoever takes another name after
 * it has changed their name all the same. Null for "?", which is not remembered.
 */
const keyOf = (handle) => (handle.trim() === NO_NAME ? null : likeness(handle) || UNLIKE);

/**
 * What the page remembers of an op's players.
 * @typedef {{ players: Object<string, { at: number, first: boolean, names: string[], brief?: true }>, full: boolean }} Names
 * `at`: when it first saw the record under a name (Unix ms); `first`: it was there already when the page was opened. `names`: what
 * each name it carried is remembered by, see `keyOf`.
 * `brief`: they have been seen by a brief record alone, which proves no member.
 * `full`: there were too many to remember, so nothing here says any more that a name is somebody's alone.
 */

/** From what was stored; whatever is odd in it is left out. @returns {Names|null} null when nothing was */
export function readNames(text) {
  try {
    const { players, full } = JSON.parse(text);
    if (!isRecord(players)) return null;
    const usable = Object.entries(players).filter(([, player]) => isRecord(player) && Number.isFinite(player.at) && Array.isArray(player.names));
    return {
      players: Object.fromEntries(usable.map(([uid, { at, first, names, brief }]) => [uid, { at, first: first === true, names: names.filter((name) => typeof name === "string"), ...(brief === true && { brief }) }])),
      full: full === true,
    };
  } catch {
    return null;
  }
}

/**
 * With everyone added who is in the roster under a name, hidden or not. Whoever shows only "?" is not remembered: they are first
 * seen, and their time counts, when their name comes. The same object when nothing is new. `opening`: the page looks for the first time.
 */
export function stepNames(names, roster, now, opening = false) {
  const before = names ?? { players: {}, full: false };
  if (before.full) return before;
  const has = (uid) => Object.hasOwn(before.players, uid);
  const news = Object.entries(roster).map(([uid, { handle, brief }]) => [uid, keyOf(handle), brief === true])
    .filter(([uid, name, brief]) => name && (!has(uid) || !before.players[uid].names.includes(name) || (before.players[uid].brief && !brief)));
  if (!news.length) return names ?? before;
  const players = { ...before.players };
  for (const [uid, name, brief] of news) {
    const { brief: before, ...known } = has(uid) ? players[uid] : { at: now, first: opening, names: [], brief: true };
    players[uid] = { ...known, names: [...new Set([...known.names, name])], ...(before && brief && { brief }) };
  }
  const all = Object.values(players);
  return { players, full: all.length >= MOST_PLAYERS || all.reduce((sum, player) => sum + player.names.length, 0) >= MOST_NAMES };
}

/** Two memories of the same op as one: another tab may have seen more. */
export function mergeNames(a, b) {
  if (!a || !b) return a ?? b;
  const players = { ...a.players };
  for (const [uid, player] of Object.entries(b.players)) {
    const known = Object.hasOwn(players, uid) ? players[uid] : player;
    players[uid] = { at: Math.min(known.at, player.at), first: known.first || player.first, names: [...new Set([...known.names, ...player.names])], ...(known.brief && player.brief && { brief: true }) };
  }
  return { players, full: a.full || b.full };
}

/** Without these players, as far as they were never seen by a slow record: the hub has none of them, so they were no members. */
export function forgetNames(names, uids) {
  const never = uids.filter((uid) => names && Object.hasOwn(names.players, uid) && names.players[uid].brief);
  return never.length ? { ...names, players: Object.fromEntries(Object.entries(names.players).filter(([uid]) => !never.includes(uid))) } : names;
}

/**
 * Whose name is plain and theirs alone, now and as far as the page remembers.
 * @returns {{ full: boolean, isAlone: (uid: string) => boolean, shared: string[] }} `shared`: the callsigns in the roster that more
 * than one player has carried, one way of writing each
 */
export function aloneNames(roster, names) {
  // Asked for by likeness only. So a name without one is alike to none and has no line, also for two who carried `UNLIKE`.
  const carriers = new Map();
  const note = (uid, name) => {
    if (name) carriers.set(name, (carriers.get(name) ?? new Set()).add(uid));
  };
  const remembered = names?.players ?? {};
  for (const [uid, player] of Object.entries(remembered)) for (const name of player.names) note(uid, name);
  for (const [uid, { handle }] of Object.entries(roster)) note(uid, likeness(handle));
  const shared = new Map();
  for (const { handle } of Object.values(roster)) {
    const name = likeness(handle);
    if (carriers.get(name)?.size > 1 && !shared.has(name)) shared.set(name, handle);
  }
  return {
    full: Boolean(names?.full),
    shared: [...shared.values()],
    isAlone(uid) {
      if (names?.full || !Object.hasOwn(roster, uid) || !roster[uid].plain) return false;
      const name = likeness(roster[uid].handle);
      const carried = Object.hasOwn(remembered, uid) ? remembered[uid].names : [];
      return carriers.get(name)?.size === 1 && carried.every((each) => each === name);
    },
  };
}
