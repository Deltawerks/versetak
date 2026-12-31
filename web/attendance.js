// Who showed up in an op, for how long, and in which unit and role: what a board counts, and what it says in a player's own line and in
// an org's record of the op. Pure rules: no DOM, no network, no clock (time is passed in, Unix ms).
// Nothing that the game says of a player is counted here: not how they are, nor where, nor in what. An org's record also has the numbers of
// the board's debrief, see debrief.js, which are merged here with those it holds.
import { matching } from "./account.js";
import { ROLES, clamp, cleanText, isRecord, oneOf } from "./logic.js";
import { SHAPES, own, unitOf } from "./op.js";
import { UID, cleanCounts } from "./orgs.js";

const MIN = 60_000;
/** The longest gap between two looks that counts as it is: a page in the background looks once a minute, one on a sleeping PC not at all. */
export const GAP_MS = 2 * MIN;
/** The most that the hub takes. */
const MOST_MINUTES = 100_000;
const MOST_PEOPLE = 1000;
const MOST_TASKS = 60;

const wholeMinutes = (ms) => Math.min(Math.floor(ms / MIN), MOST_MINUTES);
/** Without the entries that say nothing. */
const said = (fields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value));

/**
 * A count that begins now. Plain data that survives `JSON.stringify` and `readAttendance`.
 * @returns {{ at: number, people: Object<string, { n: string, ms: number, here: boolean, u?: string, r?: string, l?: string, a?: string }> }}
 * `at`: the last look. `people`: everybody ever seen, by record: the callsign, how long they were
 * there, whether they were at the last look, their unit's name, role and lead, and the account of the player, once it is known
 */
export const newAttendance = (now) => ({ at: now, people: {} });

function cleanPerson(raw) {
  const n = cleanText(raw?.n, 40);
  if (!isRecord(raw) || !n || !(raw.ms >= 0 && Number.isFinite(raw.ms))) return null;
  return { n, ms: raw.ms, here: raw.here === true, ...said({ u: cleanText(raw.u, 24), r: oneOf(ROLES, raw.r), l: oneOf(SHAPES, raw.l), a: matching(UID, raw.a) }) };
}

/** A count as it was kept in the browser; null when there is none or it is not one. @returns {ReturnType<typeof newAttendance>|null} */
export function readAttendance(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || !Number.isFinite(raw.at) || !isRecord(raw.people)) return null;
  const people = Object.entries(raw.people).filter(([rec]) => UID.test(rec)).map(([rec, person]) => [rec, cleanPerson(person)]);
  return { at: raw.at, people: Object.fromEntries(people.filter(([, person]) => person)) };
}

/** What the board shows of somebody in the op: named one by one, so that nothing else of their record can come along. */
function shownOf(op, rec) {
  const unit = unitOf(op, rec);
  const { role, lead } = own(op.assign, rec) ?? {};
  return { u: own(op.units, unit)?.name, r: role, l: lead === "squad" && unit === null ? null : lead };
}

/**
 * The count after looking at a clean op once more; the given one is not changed. The time since the last look goes to everybody who was
 * there then and still is.
 */
export function attend(state, op, now) {
  const passed = clamp(now - state.at, 0, GAP_MS);
  const people = Object.fromEntries(Object.entries(state.people).map(([rec, person]) => [rec, { ...person, here: false }]));
  for (const [rec, { handle }] of Object.entries(op.roster)) {
    // The hub takes no other id in an org's record, and would refuse all of it.
    if (!UID.test(rec)) continue;
    const before = own(state.people, rec);
    people[rec] = {
      n: handle === "?" && before ? before.n : handle, ms: (before?.ms ?? 0) + (before?.here ? passed : 0), here: true, ...said({ ...shownOf(op, rec), a: before?.a }),
    };
  }
  return { at: now, people };
}

/** The player with this record is that account. The first one that is known stays. */
export function tie(state, rec, account) {
  const person = own(state.people, rec);
  return !person || person.a ? state : { ...state, people: { ...state.people, [rec]: { ...person, a: account } } };
}

/**
 * The count going on from what the org's record holds: another board may have written it meanwhile, or this one before. Whoever is not in
 * the count is taken over as recorded; of whom both know, the larger number of minutes and the recorded account stay.
 * @param {Object<string, { n: string, t: number, u?: string, r?: string, l?: string, a?: string }>} recorded `people` as `cleanPeople` in orgs.js gives it
 */
export function goOnFrom(state, recorded) {
  const people = Object.entries(recorded).map(([rec, { n, t, u, r, l, a }]) => {
    const mine = own(state.people, rec);
    return [rec, mine ? { ...mine, ms: Math.max(mine.ms, t * MIN), ...said({ a: a ?? mine.a }) } : { n, ms: t * MIN, here: false, ...said({ u, r, l, a }) }];
  });
  return { ...state, people: { ...state.people, ...Object.fromEntries(people) } };
}

/**
 * The debrief's counts by record, of each the larger one: another board may have seen more, or this one before a reload.
 * @param {Object<string, object>} recorded the people of the org's record, or their counts alone
 * @param {Object<string, object>} mine as `debriefCounts` in debrief.js gives them
 * @returns {Object<string, { d?: number, k?: number, b?: number, s?: number }>} only those with any, and no more than the hub takes
 */
export function mergeCounts(recorded, mine) {
  const larger = (rec) => {
    const [theirs, ours] = [recorded, mine].map((counts) => cleanCounts(own(counts, rec)));
    return Object.fromEntries(Object.keys({ ...theirs, ...ours }).map((key) => [key, Math.max(theirs[key] ?? 0, ours[key] ?? 0)]));
  };
  const everyone = [...new Set([...Object.keys(recorded), ...Object.keys(mine)])].map((rec) => [rec, larger(rec)]);
  return Object.fromEntries(everyone.filter(([, counts]) => Object.keys(counts).length));
}

/**
 * The contracts of the record, going on with the board's own. Of one that both have, the larger number of objectives stays, and it is finished
 * once either says so. How one ended that was not finished: not at all while somebody has it, else as the board saw it, else as the record
 * says. The record's come first, so that none of them is dropped for a new one when there are too many.
 * Both are lists as `cleanTasks` in orgs.js gives them; the board's may be marked `live`, see `debriefTasks` in debrief.js, which is not kept.
 */
export function mergeTasks(recorded, mine) {
  const merged = new Map();
  const keyOf = ({ u, t }) => `${u}\n${t}`;
  // The board has each squad's contracts latest first: of two with one title the later one counts.
  const [told, seen] = [recorded, mine.toReversed()].map((tasks) => new Map(tasks.map((task) => [keyOf(task), task.e])));
  const live = new Set(mine.filter((task) => task.live).map(keyOf));
  for (const task of [...recorded, ...mine]) {
    const [key, { u, t, n, c }] = [keyOf(task), task];
    const before = merged.get(key);
    const isDone = c || before?.c;
    const e = isDone || live.has(key) ? null : seen.get(key) ?? told.get(key);
    merged.set(key, { u, t, n: Math.max(n, before?.n ?? 0), ...(isDone && { c: true }), ...(e && { e }) });
  }
  return [...merged.values()].slice(0, MOST_TASKS);
}

/**
 * The line of an op for the account of the player whose record this is, without its two times, which are the hub's; null while the page
 * does not know its player. @returns {{ s: string, n?: string, o?: string, ot?: string, u?: string, r?: string, l?: string }|null}
 */
export function ownLine(state, op, rec) {
  const person = own(state.people, rec);
  if (!person) return null;
  const { shape, name, org, ot } = op.meta;
  return { s: shape, ...said({ n: name, o: org, ot, u: person.u, r: person.r, l: person.l }) };
}

/**
 * The org's record of the op, without the summary's two times, which are the hub's; null while there was nobody in it.
 * @param {object|null} members of the org now, by account: the hub refuses a record that names any other account. Null for all
 * @param {number} span how long the record is, from its first time to now, 0 for one that begins with this write: nobody was there for
 * longer, though somebody can have had two records at once. The op is at least as old as the longest time that is counted
 * @param {Object<string, object>} counts what the debrief counts, by record, as `mergeCounts` gives it
 * @returns {{ summary: { s: string, by: string, c: number, n?: string }, people: Object<string, object>, turnout: Object<string, number> }|null}
 * `people`: by record `{ n, t, u?, r?, l?, a?, d?, k?, b?, s? }`; `turnout`: whole minutes by account
 */
export function orgRecord(state, op, members = null, span = Infinity, counts = {}) {
  const everyone = Object.entries(state.people);
  if (!everyone.length) return null;
  const accountOf = ({ a }) => (a && (!members || Object.hasOwn(members, a)) ? a : null);
  const people = Object.fromEntries(everyone.map(([rec, person]) => [rec, { n: person.n, t: wholeMinutes(person.ms), ...said({ u: person.u, r: person.r, l: person.l, a: accountOf(person) }), ...own(counts, rec) }]));
  const longest = Math.max(span, ...everyone.map(([, { ms }]) => ms));
  const spent = {};
  for (const [, person] of everyone) {
    const account = accountOf(person);
    if (account) spent[account] = (spent[account] ?? 0) + person.ms;
  }
  const turnout = Object.fromEntries(Object.entries(spent).map(([account, ms]) => [account, wholeMinutes(Math.min(ms, longest))]));
  const { shape, by, name } = op.meta;
  return { summary: { s: shape, by, c: Math.min(everyone.length, MOST_PEOPLE), ...said({ n: name }) }, people, turnout };
}
