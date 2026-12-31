// The ops this browser has opened, for the home page. They are kept in this browser only; those of the demo, which live no
// longer than the visit, are kept apart and for this tab.
import { CODE, typedName } from "./account.js";
import { isRecent, oldCopies, readDebrief } from "./debrief.js";
import { cleanText, isRecord, oneOf } from "./logic.js";
import { keysFrom, keysInTab, recallFresh, recallInTab, remember, rememberInTab } from "./memory.js";
import { DEMOS, SHAPES, own, packView, parseCode, parseView } from "./op.js";
import { unpackYou } from "./you.js";

const KEY = "vt.ops";
const DEMO_KEY = "vt.ops.demo";
const LIMIT = 5;
const NAME_LIMIT = 40;
/** 2100: a time after that was never written by this page, and would stand first for ever. */
const TIME_LIMIT = 4_102_444_800_000;

/** Stored data may be anything, and an object can fail when it is turned into a text. */
const textOf = (value) => (typeof value === "string" ? value : "");

/**
 * @typedef {object} KeptOp
 * @property {string} code
 * @property {string} name "" when it has none
 * @property {"squad"|"platoon"|"company"} shape
 * @property {boolean} mine this browser holds it: it made the op, or took it over
 * @property {number} at when it was last opened, Unix ms
 * @property {string|null} view the view it had, as in an address: "co", "fl", "p1", "s3"
 * @property {string} [demo] for an op of the demo, what its address says
 */

/** The list as it was stored, latest first; whatever is odd in it is left out, and nothing in it can throw. @returns {KeptOp[]} */
export function readOps(text) {
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const clean = list.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const code = parseCode(textOf(entry.code));
    const shape = oneOf(SHAPES, entry.shape);
    if (!code || !shape || !(Number.isFinite(entry.at) && entry.at > 0 && entry.at < TIME_LIMIT)) return [];
    const demo = oneOf(DEMOS, entry.demo);
    return [{
      code, name: cleanText(entry.name, NAME_LIMIT), shape, mine: entry.mine === true, at: entry.at,
      view: packView(parseView(textOf(entry.view))), ...(demo && { demo }),
    }];
  });
  const seen = new Set();
  const once = ({ code }) => !seen.has(code) && seen.add(code);
  return clean.sort((a, b) => b.at - a.at).filter(once).slice(0, LIMIT);
}

/**
 * The list with this op in it, once. When there are too many, one that this browser does not hold goes first, the one opened longest ago:
 * without its place here whoever holds an op would not find back to it. The one opened last always stays.
 */
export function withOp(list, op) {
  const all = [op, ...withoutOp(list, op.code)].sort((a, b) => b.at - a.at);
  while (all.length > LIMIT) {
    const at = all.findLastIndex(({ mine }) => !mine);
    all.splice(at > 0 ? at : all.length - 1, 1);
  }
  return all;
}

export const withoutOp = (list, code) => list.filter((op) => op.code !== code);

function store(list, offline) {
  if (offline) rememberInTab(DEMO_KEY, JSON.stringify(list));
  else remember(KEY, JSON.stringify(list));
}

/**
 * The list as it is now: another tab may have changed it. `offline`: that of the demo. What had to be left out is gone from
 * the browser too. @returns {KeptOp[]}
 */
export function keptOps(offline = false) {
  const text = offline ? recallInTab(DEMO_KEY) : recallFresh(KEY);
  const list = readOps(text);
  if (text !== null && text !== JSON.stringify(list)) store(list, offline);
  return list;
}

/** What this op pushes off the list goes from the browser with all that is kept of it. */
export function keepOp(op, offline = false) {
  const before = keptOps(offline);
  const list = withOp(before, op);
  store(list, offline);
  const stays = new Set([op, ...list].map(({ code }) => code));
  for (const { code } of before) if (!stays.has(code)) dropAllOf(code);
}

/** Beside the one that each tab keeps for itself, the browser has the debrief of an op, for a tab that is opened later. */
const COPY = "vt.debrief-copy.";

/** Takes out those that are too old, but not that of the op with this code. */
export function sweepDebriefCopies(now, code = null) {
  const copies = keysFrom(COPY).map((key) => [key, recallFresh(key)]);
  for (const key of oldCopies(copies, COPY + code, now)) remember(key, null);
}

/** Takes out that of one op. Not a part of `forgetOp`: of an op that has ended it is all that is left, for a day. */
export const dropDebriefCopy = (code) => remember(COPY + code, null);

export function dropDebriefCopies() {
  for (const key of keysFrom(COPY)) remember(key, null);
}

/** The browser's copy of an op's debrief; null when there is none, or when it is too old, and then it goes. `now`: the hub's time. */
export function debriefCopy(code, now) {
  const text = recallFresh(COPY + code);
  const state = readDebrief(text);
  if (state && isRecent(state, now)) return state;
  if (text !== null) dropDebriefCopy(code);
  return null;
}

/** `now`: the hub's time, null while it is not known: then no other copy is judged by it. */
export function keepDebriefCopy(code, text, now) {
  if (now !== null) sweepDebriefCopies(now, code);
  remember(COPY + code, text);
}

/**
 * The callsign of the player this browser was last tied to, "" when it knows none. A board keeps for each op who that is, and the debrief,
 * which has everyone's callsign: this tab's, else the browser's while that is less than a day old. A row that an address named, or that was picked by hand, is anybody's.
 */
export function shownAsYou(now = Date.now()) {
  for (const { code } of keptOps()) {
    const you = unpackYou(recallFresh(`vt.me.${code}`));
    if (you?.by !== "pin") continue;
    const { uid } = you;
    // Only read here: the clock of this PC may be wrong, and then it must not take the copy away.
    const copy = readDebrief(recallFresh(COPY + code));
    const debrief = readDebrief(recallInTab(`vt.debrief.${code}`)) ?? (copy && isRecent(copy, now) ? copy : null);
    const name = typedName(own(debrief?.members ?? {}, uid)?.handle);
    if (name) return name;
  }
  return "";
}

/** What a board keeps of one op in this browser: who you are, its nonce, who carried which name. Beside these it has a key for each squad that was folded or opened. */
const ABOUT_AN_OP = ["me", "nonce", "names"];
/** The op that a key is about, undefined for one that is about none: the code is a part of its own in it. */
const codeIn = (key) => key.split(".").slice(1).find((part) => CODE.test(part));

function dropEntries(code) {
  for (const what of ABOUT_AN_OP) remember(`vt.${what}.${code}`, null);
  for (const key of keysFrom("vt.")) if (codeIn(key) === code && !key.startsWith(COPY)) remember(key, null);
}

/** Takes the op off the list, and what the browser keeps of it, but for the copy of its debrief. What this tab has stays too: the op may have ended on an open board. */
export function forgetOp(code, offline = false) {
  dropEntries(code);
  return store(withoutOp(keptOps(offline), code), offline);
}

/** Everything of an op, the copy of its debrief and what this tab has included. Not for one that is open in this tab. */
export function dropAllOf(code) {
  dropEntries(code);
  dropDebriefCopy(code);
  for (const key of keysInTab("vt.")) if (codeIn(key) === code) rememberInTab(key, null);
}

/** The same for every op, and the list itself. `open`: the code of the op that is open in this tab, null for none: what the tab has of that stays. */
export function dropEveryOp(open = null) {
  for (const { code } of keptOps()) dropEntries(code);
  for (const key of keysFrom("vt.")) if (codeIn(key)) remember(key, null);
  dropDebriefCopies();
  remember(KEY, null);
  for (const key of keysInTab("vt.")) if (![undefined, open].includes(codeIn(key))) rememberInTab(key, null);
}
