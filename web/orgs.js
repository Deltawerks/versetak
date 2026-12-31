// What an org is on the hub, who may do what in it, and what each step writes. Pure rules: no DOM, no network, no clock.
// Writes are `{ path: value }` from the database's root (null removes), and each step is one write: the hub takes all of it or
// nothing. An org's places in an account and its member lines name each other, so they always change together.
import { CALLSIGN, CODE, matching, typedName } from "./account.js";
import { ROLES, clamp, cleanText, isRecord, oneOf } from "./logic.js";
import { ORG, SHAPES, TAG, own, plainText } from "./op.js";

/** Who comes first in the roster, too. */
const RANKS = ["owner", "officer", "member"];
const NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{1,39}$/;
const NAME_KEY = /^[a-z0-9]{2,40}$/;
const INVITE_KEY = /^[A-Za-z0-9]{24}$/;
/** An account, a page or a record of a player: the hub gives them all their ids, and takes no other in an org. */
export const UID = /^[A-Za-z0-9]{1,128}$/;
const PLACE = /^[0-9]$/;

// ---- what is typed, and what is made up ----

/** What is left of a name for telling two orgs apart. */
export const nameKey = (name) => name.toLowerCase().replace(/[ _-]/g, "");

/** An org's name as it was typed, "" when it is none the hub would take. */
export function typedOrgName(text) {
  const name = matching(NAME, typeof text === "string" ? text.trim() : null);
  return name && NAME_KEY.test(nameKey(name)) ? name : "";
}

/** The same for its tag, in capitals. */
export function typedTag(text) {
  const typed = typeof text === "string" ? text.trim() : "";
  return /^[A-Za-z0-9]+$/.test(typed) ? matching(TAG, typed.toUpperCase()) ?? "" : "";
}

/** `random(count)`: that many random whole numbers. */
export const newOrgId = (random) => plainText(random(16));
export const newKey = (random) => plainText(random(24));

// ---- addresses ----

/** An org's address; with `key` it is an invite link's. */
export const orgHash = (org, key = null) => `#org=${org}${key ? `&k=${key}` : ""}`;
/** The account's address, for somebody who goes on to that invite once they have an account. */
export const accountHash = (org, key) => `#account&${orgHash(org, key).slice(1)}`;

/**
 * The org that an address names. A key that is none stays, unless it is not even plain letters and digits: a link that was cut off
 * is an invite link that does not work.
 */
export const parseOrg = (params) => ({ org: matching(ORG, params.get("org")), key: matching(/^[A-Za-z0-9]{1,64}$/, params.get("k")) });
export const isInviteKey = (key) => matching(INVITE_KEY, key) !== null;

// ---- an org as the hub has it ----

/** How many records of ops an org keeps before its owner is offered to drop the oldest. */
export const KEPT_OPS = 200;
/** An op whose record was written to this lately may still be running. */
export const RUNNING_MS = 15 * 60_000;

/** The entries of a record whose key has this form, each as `clean` gives it; what is null then is left out. */
function cleanEntries(raw, pattern, clean) {
  const entries = Object.entries(isRecord(raw) ? raw : {}).filter(([key]) => pattern.test(key));
  return Object.fromEntries(entries.map(([key, value]) => [key, clean(value)]).filter(([, value]) => value !== null));
}

/** @returns {{ n: string, tag: string, key: string, by: string, at: number }|null} */
export function cleanProfile(raw) {
  if (!isRecord(raw)) return null;
  const profile = { n: matching(NAME, raw.n), tag: matching(TAG, raw.tag), key: matching(NAME_KEY, raw.key), by: matching(UID, raw.by), at: Number.isFinite(raw.at) ? raw.at : null };
  return Object.values(profile).includes(null) ? null : profile;
}

/** A callsign on a roster; "?" for one of nothing but spaces, which the hub takes: nobody is left out for it. */
const cleanCallsign = (raw) => (matching(CALLSIGN, raw) === null ? null : typedName(raw) || "?");

/** @returns {{ r: "owner"|"officer"|"member", n: string, at: number, p: string }|null} `p`: which place of their account names this org */
export function cleanMember(raw) {
  const n = cleanCallsign(raw?.n);
  if (!isRecord(raw) || !oneOf(RANKS, raw.r) || n === null || !Number.isFinite(raw.at) || !matching(PLACE, raw.p)) return null;
  return { r: raw.r, n, at: raw.at, p: raw.p };
}

export const cleanMembers = (raw) => cleanEntries(raw, UID, cleanMember);
/** Whether somebody with this role leads the org: only they run ops for it, and only their board keeps its record of one. */
export const leads = (role) => role === "owner" || role === "officer";

function cleanSummary(raw) {
  if (!isRecord(raw) || !oneOf(SHAPES, raw.s) || !matching(UID, raw.by) || ![raw.t0, raw.t1, raw.c].every(Number.isFinite)) return null;
  const n = cleanText(raw.n, 40);
  return { s: raw.s, by: raw.by, t0: raw.t0, t1: raw.t1, c: raw.c, ...(n && { n }) };
}

const minutes = (value) => (Number.isFinite(value) ? value : null);
/** The minutes of each account in each op, by account and then by op. */
export const cleanTurnout = (raw) => cleanEntries(raw, UID, (codes) => (isRecord(codes) ? cleanEntries(codes, CODE, minutes) : null));

/** What the debrief counts of somebody, and the most of each that the hub takes: times down, deaths, times back up, seconds down. */
const COUNTS = { d: 9999, k: 9999, b: 9999, s: 360_000 };
/** These counts of a record in whole numbers that the hub takes; what is not above 0 is left out. @returns {{ d?: number, k?: number, b?: number, s?: number }} */
export function cleanCounts(raw) {
  const counts = Object.entries(COUNTS).map(([key, most]) => [key, typeof raw?.[key] === "number" ? clamp(Math.floor(raw[key]), 0, most) : 0]);
  return Object.fromEntries(counts.filter(([, count]) => count > 0));
}

/** A text of at most this length, without half a character at its end, which the hub would not keep as it is. */
const cutText = (value, limit) => cleanText(value, limit).replace(/[\uD800-\uDBFF]$/, "").trimEnd();

/** How a contract ended that was not finished: the squad quit it, or failed it. */
const ENDS = ["q", "f"];
function cleanTask(raw) {
  const [u, t] = [cutText(raw?.u, 24), cutText(raw?.t, 80)];
  return u && t && Number.isFinite(raw.n) ? { u, t, n: clamp(Math.floor(raw.n), 0, 99), ...(raw.c === true && { c: true }), ...(ENDS.includes(raw.e) && { e: raw.e }) } : null;
}
/**
 * The contracts that an op's squads worked, in the order they have: `u` the squad's name, `t` the title, `n` how many objectives were done, `c`
 * that it was finished, `e` that the squad quit it ("q") or failed it ("f"). The hub gives a list or, with gaps in it, a record.
 * @returns {{ u: string, t: string, n: number, c?: true, e?: "q"|"f" }[]}
 */
export const cleanTasks = (raw) => Object.values(raw !== null && typeof raw === "object" ? raw : {}).map(cleanTask).filter(Boolean);

/** Who was in an op of the org, by record: `{ n, t, u?, r?, l?, a? }`, see attendance.js, and what `cleanCounts` gives. */
export const cleanPeople = (raw) => cleanEntries(raw, UID, (person) => {
  const n = cleanText(person?.n, 40);
  if (!isRecord(person) || !n || !Number.isFinite(person.t)) return null;
  const more = { u: cleanText(person.u, 24), r: oneOf(ROLES, person.r), l: oneOf(SHAPES, person.l), a: matching(UID, person.a) };
  return { n, t: person.t, ...Object.fromEntries(Object.entries(more).filter(([, value]) => value)), ...cleanCounts(person) };
});

/** An org from the parts of it that were heard (`out`: the callsigns of those who were removed, by id), whatever is odd in it left out; null when there is none. */
export function cleanOrg(raw) {
  const profile = cleanProfile(raw?.profile);
  if (!profile) return null;
  return {
    profile,
    members: cleanMembers(raw.members),
    out: cleanEntries(raw.out, UID, cleanCallsign),
    ops: cleanEntries(raw.ops, CODE, cleanSummary),
    turnout: cleanTurnout(raw.turnout),
    key: matching(INVITE_KEY, raw.key),
  };
}

/** `[{ uid, n }]` by callsign, in an order that does not move by itself. */
export function byName(people) {
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...people].sort((a, b) => order(a.n.toLowerCase(), b.n.toLowerCase()) || order(a.uid, b.uid));
}

/** Everyone in it, `[{ uid, r, n, at, p }]`: the owner, the officers, the members, each by name. */
export function roster(members) {
  return byName(Object.entries(members).map(([uid, line]) => ({ uid, ...line }))).sort((a, b) => RANKS.indexOf(a.r) - RANKS.indexOf(b.r));
}

/** By role: whom each step can be done to, or true for a step that is done to nobody. What is not here, they may not do. */
const MAY = {
  owner: { invite: true, allow: true, delete: true, history: true, remove: ["officer", "member"], role: ["officer", "member"], hand: ["officer", "member"] },
  officer: { invite: true, allow: true, remove: ["member"] },
};
/** @param {"invite"|"remove"|"role"|"hand"|"delete"|"allow"|"history"} action `theirRole`: of the one it is done to */
export function may(myRole, action, theirRole) {
  const whom = own(own(MAY, myRole) ?? {}, action);
  return whom === true || Boolean(whom?.includes(theirRole));
}

// ---- what each step writes ----

/**
 * A new org. `key`: its first invite key; `made` and `into`: the free places in the owner's account.
 * `stamp`: what stands for the hub's time, as everywhere here.
 */
export function createOrgWrites(uid, { org, name, tag, key, made, into, callsign }, stamp) {
  return {
    [`orgs/${org}/profile`]: { n: name, tag, key: nameKey(name), by: uid, at: stamp },
    [`orgs/${org}/members/${uid}`]: { r: "owner", n: callsign, at: stamp, p: String(into) },
    [`orgnames/${nameKey(name)}`]: org,
    [`orgkeys/${org}`]: key,
    [`accounts/${uid}/made/${made}`]: org,
    [`accounts/${uid}/in/${into}`]: org,
  };
}

/** `key`: the one of the invite link; the hub compares it with the org's own. */
export function joinWrites(uid, { org, key, into, callsign }, stamp) {
  return {
    [`orgjoins/${org}/${uid}`]: key,
    [`orgs/${org}/members/${uid}`]: { r: "member", n: callsign, at: stamp, p: String(into) },
    [`accounts/${uid}/in/${into}`]: org,
  };
}

/** The key they joined with goes too. */
export const leaveWrites = (uid, org, into) => ({ [`orgs/${org}/members/${uid}`]: null, [`accounts/${uid}/in/${into}`]: null, [`orgjoins/${org}/${uid}`]: null });

/** Their own new callsign on the rosters of these orgs. */
export const memberNameWrites = (uid, orgs, name) => Object.fromEntries(orgs.map((org) => [`orgs/${org}/members/${uid}/n`, name]));

/**
 * `key`: a new invite key. `out` stops that one account only, and with the old link they could come back with another.
 * `callsign`: what the roster calls them; those who can let them back know them by it.
 * Their account is theirs: the place in it goes when they come by the next time.
 */
export const removeWrites = (org, uid, key, callsign) => ({ [`orgs/${org}/members/${uid}`]: null, ...shutOutWrites(org, uid, key, callsign) });

/** The same for somebody who has left meanwhile: only that they do not come back. */
export const shutOutWrites = (org, uid, key, callsign) => ({ [`orgs/${org}/out/${uid}`]: callsign, ...keyWrites(org, key) });

export const roleWrites = (org, uid, role) => ({ [`orgs/${org}/members/${uid}/r`]: role });

/** An officer becomes a member again. `key`: a new invite key, as they know the old one and a member may not. */
export const lowerWrites = (org, uid, key) => ({ ...roleWrites(org, uid, "member"), ...keyWrites(org, key) });

export const handWrites = (org, from, to) => ({ [`orgs/${org}/profile/by`]: to, ...roleWrites(org, to, "owner"), ...roleWrites(org, from, "officer") });

export const keyWrites = (org, key) => ({ [`orgkeys/${org}`]: key });

export const allowWrites = (org, uid) => ({ [`orgs/${org}/out/${uid}`]: null });

/** All of an org but the owner's own places, see `placeWrites`. Its id is marked, so that it never is an org again. */
export function deleteOrgWrites(org, profile) {
  return { [`orgs/${org}`]: null, [`orgnames/${profile.key}`]: null, [`orgkeys/${org}`]: null, [`orgjoins/${org}`]: null, [`orggone/${org}`]: true };
}

/**
 * An op's record, as `orgRecord` in attendance.js gives it: its summary, who was in it, and the minutes of each member. It is written anew
 * each time, but for the time it began: `summary.t0` is the one the hub has, if it has one. A new record begins with the op, at `begin`,
 * or now when that is not known: the hub takes no other time. `tasks`: the contracts of its squads; without any, those on the hub stay.
 */
export function orgOpWrites(org, code, { summary, people, turnout, begin, tasks = [] }, stamp) {
  return {
    [`orgs/${org}/ops/${code}`]: { ...summary, t0: summary.t0 ?? begin ?? stamp, t1: stamp },
    [`orgs/${org}/people/${code}`]: people,
    ...(tasks.length && { [`orgs/${org}/tasks/${code}`]: { ...tasks } }),
    ...Object.fromEntries(Object.entries(turnout).map(([uid, spent]) => [`orgs/${org}/turnout/${uid}/${code}`, spent])),
  };
}

/** Takes the records of these ops out of an org, with everything that hangs on them. `turnout`: the org's, by account. */
export function dropOpsWrites(org, codes, turnout) {
  const paths = codes.flatMap((code) => [`ops/${code}`, `people/${code}`, `tasks/${code}`, ...Object.keys(turnout).filter((uid) => own(turnout[uid], code) !== undefined).map((uid) => `turnout/${uid}/${code}`)]);
  return Object.fromEntries(paths.map((path) => [`orgs/${org}/${path}`, null]));
}

/** Clears the places of an account that name an org which `isGone(org, "made"|"in", which place)`. */
export function placeWrites(uid, account, isGone) {
  const gone = ["made", "in"].flatMap((kind) => account[kind].flatMap((org, i) => (org && isGone(org, kind, i) ? [`accounts/${uid}/${kind}/${i}`] : [])));
  return Object.fromEntries(gone.map((path) => [path, null]));
}
