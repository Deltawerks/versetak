// Pure rules of the store: what each action writes, which listeners a change of interest adds and removes, and what a page reads
// of an op that the hub tells part by part.
// Writes are `{ path: value }` relative to the op (null removes), the form a multi-location update takes. The demo store
// applies the same writes to its own copy, so an action does the same thing online and offline.
import { isRecord } from "./logic.js";
import { BRIEF, claimKey, cleanOp, own, pageOfNonce, parseOpHash, typedOpName, typedTitle, typedUnitName } from "./op.js";
import { parseOrg } from "./orgs.js";
import { turns } from "./timing.js";

/** The slow parts of an op. The fast records are never listened to as a whole: that is what a company could not afford. */
export const PARTS = ["meta", "units", "assign", "roster", "pages", "claims"];
/** A status that its player's program has not renewed for this long can be removed by anybody in the op: the hub's rules have the same span. */
export const OLD_STATUS_MS = 24 * 60 * 60_000;
/** How long a page looks out for the player it expects after SHARE MY STATUS. */
export const EXPECT_FOR_MS = 2 * 60_000;

/**
 * An op put together from its parts, which the hub tells one by one, so that a page only ever reads a whole one. An op that ends
 * is told gone part by part, and so a part that was there and is gone may be the first of that: it is taken over only once the
 * hub has said that the op has not ended. Until then the page reads the op as it was, and after a yes that there is none.
 * @param {string[]} parts their names
 * @param {() => Promise<boolean>} isEnded asks the hub whether the op was ended; it never fails
 * @param {() => void} changed called when there is something new to read
 */
export function wholeOp(parts, isEnded, changed) {
  const raw = {};
  const heard = new Set();
  const turn = Object.fromEntries(parts.map((part) => [part, turns()]));
  let ended = false;
  return {
    /** What the hub says a part is now; null when there is nothing in it. */
    async hear(part, value) {
      if (ended) return;
      const isLatest = turn[part]();
      // Without `meta` there is no op, and the page is told why. Any other part may be empty from the start, and stay so.
      if (value === null && (part === "meta" || raw[part])) {
        if (await isEnded()) {
          ended = true;
          changed();
          return;
        }
        // Told anew meanwhile, as when the hub refuses to end the op and the parts are put back: this is history.
        if (!isLatest()) return;
      }
      raw[part] = value;
      heard.add(part);
      changed();
    },
    /** The raw op, or `{ ended }` without `meta` when there is none. Null until every part has been heard. */
    read() {
      if (ended || (heard.has("meta") && !raw.meta)) return { ended };
      return parts.every((part) => heard.has(part)) ? { ...raw, ended: false } : null;
    },
  };
}

/**
 * A new op: `meta` and each unit at its own path, which is how the database accepts them.
 * @param plan what `newOpPlan` returns
 * @param {{ by: string, created: * }} stamp the creator's uid and the server's time
 */
export function createWrites({ meta, units }, { by, created }) {
  return {
    meta: { ...meta, by, created },
    ...Object.fromEntries(Object.entries(units).map(([id, unit]) => [`units/${id}`, unit])),
  };
}

/** A unit's name and title line. A name cannot be removed, so an empty one changes nothing; an empty title goes. */
export function unitWrites(id, { name, title }) {
  const writes = {};
  if (typedUnitName(name)) writes[`units/${id}/name`] = typedUnitName(name);
  if (title !== undefined) writes[`units/${id}/title`] = typedTitle(title) || null;
  return writes;
}

export function opNameWrites(name) {
  return { "meta/name": typedOpName(name) || null };
}

export function assignWrites(uid, patch) {
  return Object.fromEntries(Object.entries(patch).map(([key, value]) => [`assign/${uid}/${key}`, value]));
}

/** Whose status is older than a day. `op`: a clean one; `now`: the hub's time, as the records carry that. @returns {string[]} uids */
export const oldStatuses = (op, now) => Object.keys(op.roster).filter((uid) => now - op.roster[uid].seen > OLD_STATUS_MS);

/** Removes all of a player's status. The hub takes it from the player, and from anybody once it is older than a day. */
export const clearStatusWrites = (uid) => ({ [`roster/${uid}`]: null, [`brief/${uid}`]: null, [`vitals/${uid}`]: null });

/** Gives someone a lead (null for none) and takes it from its earlier holders in the same write: the hub accepts all of it or nothing. */
export function leadWrites(uid, lead, holders) {
  return Object.assign({}, ...holders.map((holder) => assignWrites(holder, { lead: null })), assignWrites(uid, { lead }));
}

/** Offers the op to the page with this id; null withdraws it. The hub takes it from the owner only. */
export const offerWrites = (pageUid) => ({ "meta/offer": pageUid });

/** Takes the op that is offered to this page. Both in one write: the hub refuses either alone. */
export const takeWrites = (pageUid) => ({ "meta/by": pageUid, "meta/offer": null });

/** This page made that nonce, and uses this slot for saying so. The hub takes both together, once and for good. */
export function claimWrites(pageUid, nonce, slot) {
  const key = claimKey(nonce);
  return { [`claims/${key}`]: { by: pageUid, slot }, [`slots/${pageUid}/${slot}`]: key };
}

/** This page acts for that player, or for nobody (null). The hub takes it from the page itself only. */
export const pageWrites = (pageUid, uid) => ({ [`pages/${pageUid}`]: uid });

/** Ending an op, relative to the database root: the op goes, and its code is marked so that it is never used again. */
export function endWrites(code) {
  return { [`ops/${code}`]: null, [`partyInvites/${code}`]: null, [`ended/${code}`]: true };
}

/** The listeners to add and to remove. @returns {{ add: string[], remove: string[] }} */
export function interestChange(current, wanted) {
  const have = new Set(current);
  const want = new Set(wanted);
  return { add: [...want].filter((uid) => !have.has(uid)), remove: [...have].filter((uid) => !want.has(uid)) };
}

/** The op after some writes, as a new object. Like the database, it keeps no empty records. */
export function withWrites(op, writes) {
  const put = (node, [key, ...rest], value) => {
    const next = { ...(isRecord(node) ? node : {}) };
    const child = rest.length ? put(next[key], rest, value) : value;
    if (child === null || (isRecord(child) && !Object.keys(child).length)) delete next[key];
    else next[key] = child;
    return next;
  };
  return Object.entries(writes).reduce((result, [path, value]) => put(result, path.split("/"), value), op);
}

/** The op with the fast records of these members only, as a page online has it. */
export function onlyVitals(op, uids) {
  return { ...op, vitals: Object.fromEntries(Object.entries(op.vitals ?? {}).filter(([uid]) => uids.includes(uid))) };
}

/** The brief record of someone with this slow record. */
function briefOf(slow) {
  const pl = Object.values(slow.place ?? {}).at(-1);
  return { ...Object.fromEntries(BRIEF.filter((key) => key in slow).map((key) => [key, slow[key]])), ...(pl && { pl }) };
}

/**
 * The op as a board online has it: everyone's brief record, and the slow records of these members only. `whole`: of everyone. In an op
 * that is one squad there are only slow records, and all of them.
 */
export function onlyDetail(op, uids, whole = false) {
  if (!op.meta) return op;
  if (op.meta.shape === "squad") return { ...op, whole: true };
  const everyone = Object.entries(op.roster ?? {});
  return {
    ...op, brief: Object.fromEntries(everyone.map(([uid, slow]) => [uid, briefOf(slow)])),
    roster: Object.fromEntries(everyone.filter(([uid]) => whole || uids.includes(uid))),
    whole: whole || everyone.every(([uid]) => uids.includes(uid)),
  };
}

/**
 * Whose records the overlay needs: the player's own, which tells whether they are in the op at all, and those of everyone who is
 * assigned to their squad. That can name people who have left: they have no record, and one that comes back is there again.
 * @returns {string[]|null} uids; null for everyone, in an op that is one squad
 */
export function squadOf(raw, meUid) {
  const { meta, assign } = cleanOp({ meta: raw.meta, units: raw.units, assign: raw.assign });
  if (meta.shape === "squad") return null;
  const unit = own(assign, meUid)?.unit ?? null;
  const mates = unit === null ? [] : Object.keys(assign).filter((uid) => uid !== meUid && assign[uid].unit === unit);
  return meUid ? [meUid, ...mates] : mates;
}

/**
 * Who some of these came back as, as far as their pages say so, and is not among them: the program of somebody who has a new identity
 * has no squad at first. Without that record nobody could tell that the old one is an earlier self, see `earlierSelves` in op.js.
 * @returns {string[]} uids
 */
export function successorsOf({ meta, pages, claims, roster }, uids) {
  const op = cleanOp({ meta, pages, claims, roster });
  const next = uids.map((uid) => own(op.pages, pageOfNonce(op, own(op.roster, uid)?.jn)));
  return [...new Set(next)].filter((uid) => uid && !uids.includes(uid));
}

/** The op as the overlay online has it: in a platoon or a company with the slow records of the player's squad only, and of whom somebody in it came back as. */
export function onlySquad(op, meUid) {
  const squad = op.meta ? squadOf(op, meUid) : null;
  if (!squad) return op;
  const heard = [...squad, ...successorsOf(op, squad)];
  return { ...op, roster: Object.fromEntries(Object.entries(op.roster ?? {}).filter(([uid]) => heard.includes(uid))) };
}

/**
 * What the address asks for.
 * @returns {{ page: "landing"|"board"|"account"|"org", offline: boolean, link: ReturnType<typeof parseOpHash>, org: string|null, key: string|null }}
 * `offline`: use the demo store. `link.demo` is the scripted op's shape, null on the demo's other pages. `org`, `key`: of the org's page,
 * null for an id that is none; on the account's page, of the invite that they go on to.
 */
export function routeOf(hash) {
  const link = parseOpHash(hash);
  const params = new URLSearchParams(String(hash ?? "").replace(/^#/, ""));
  const demoLanding = params.get("demo") === "landing";
  const page = params.get("account") === "" ? "account" : params.get("org") ? "org" : "landing";
  return { page: !demoLanding && (link.demo || link.given) ? "board" : page, offline: demoLanding || Boolean(link.demo), link, ...parseOrg(params) };
}
