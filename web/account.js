// What an account is on the hub, and what each change of it writes. Pure rules: no DOM, no network, no clock.
// Writes are `{ path: value }` from the database's root (null removes). The hub takes an account only part by part: the callsign, the
// time it was made, each place of an org and each op's line has a path of its own, and none of them is ever written as a whole.
import { ROLES, cleanText, isRecord, oneOf } from "./logic.js";
import { ORG, SHAPES, TAG, own } from "./op.js";

/** How many orgs somebody can have made, and how many they can be in. */
export const MADE_PLACES = 3;
export const IN_PLACES = 10;
/** The keys of an op's line that this page fills in; its two times are the hub's. */
const LINE = ["s", "n", "o", "ot", "u", "r", "l"];
export const CALLSIGN = /^[A-Za-z0-9 _-]{1,40}$/;
export const CODE = /^[0-9A-HJKMNP-TV-Z]{12}$/;

export const matching = (pattern, value) => (typeof value === "string" && pattern.test(value) ? value : null);

/** A callsign as it was typed, "" when it is none the hub would take. */
export const typedName = (text) => matching(CALLSIGN, typeof text === "string" ? text.trim() : null) ?? "";

/** An op's line with nothing in it that does not belong there; null when it is none. */
function cleanLine(raw) {
  if (!isRecord(raw) || !SHAPES.includes(raw.s) || !Number.isFinite(raw.t0) || !Number.isFinite(raw.t1)) return null;
  const more = {
    n: cleanText(raw.n, 40), o: matching(ORG, raw.o), ot: matching(TAG, raw.ot), u: cleanText(raw.u, 24), r: oneOf(ROLES, raw.r), l: oneOf(SHAPES, raw.l),
  };
  return { s: raw.s, t0: raw.t0, t1: raw.t1, ...Object.fromEntries(Object.entries(more).filter(([, value]) => value)) };
}

/** The places as a list; the database tells them as a list or as a record, whichever is shorter. */
const cleanPlaces = (raw, length) => Array.from({ length }, (_, i) => matching(ORG, isRecord(raw) ? own(raw, String(i)) : null));

/**
 * An account as the hub has it, whatever is odd in it left out.
 * @returns {{ n: string, at: number|null, made: (string|null)[], in: (string|null)[], ops: Object<string, object> }} `n`: "" while it has no callsign
 */
export function cleanAccount(raw) {
  const { n, at, made, in: joined, ops } = isRecord(raw) ? raw : {};
  const lines = Object.entries(isRecord(ops) ? ops : {}).map(([code, line]) => [code, cleanLine(line)]);
  return {
    n: typedName(n), at: Number.isFinite(at) ? at : null, made: cleanPlaces(made, MADE_PLACES), in: cleanPlaces(joined, IN_PLACES),
    ops: Object.fromEntries(lines.filter(([code, line]) => CODE.test(code) && line)),
  };
}

/** A new account. `stamp`: what stands for the hub's time, which it takes this once. */
export const accountWrites = (uid, name, stamp) => ({ ...nameWrites(uid, name), [`accounts/${uid}/at`]: stamp });

export const nameWrites = (uid, name) => ({ [`accounts/${uid}/n`]: name });

/** The line of an op they were in. `line.t0` is the one the hub has, if it has one: that stays. */
export function ownLineWrites(uid, code, line, stamp) {
  const said = Object.fromEntries(LINE.filter((key) => line[key]).map((key) => [key, line[key]]));
  return { [`accounts/${uid}/ops/${code}`]: { ...said, t0: line.t0 ?? stamp, t1: stamp } };
}

/** Takes an account that is in no org any more off the hub. `raw`: as the hub had it, so that nothing of it is left. */
export function deleteWrites(uid, raw) {
  const under = (part) => Object.entries(isRecord(raw?.[part]) ? raw[part] : {}).filter(([, value]) => value !== null).map(([key]) => `${part}/${key}`);
  const parts = ["n", "at", ...["made", "in", "ops"].flatMap(under)];
  return Object.fromEntries(parts.map((part) => [`accounts/${uid}/${part}`, null]));
}

/** The first free one of these places, -1 when there is none. */
export const freePlace = (places) => places.indexOf(null);

/**
 * Whether the hub said no, as against no answer. The library tells it as a code or only in words, and writes it differently for a
 * listener, a write and a read.
 */
export const isRefusal = (error) => [error, error?.code, error?.message].some((said) => typeof said === "string" && /permission[\s_-]*denied/i.test(said));
