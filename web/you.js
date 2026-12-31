// Pure rules about "you": which member of the op this page takes you for, how it learned that, and what it may do with it.
//
// A page makes the nonce of its join links and claims it on the hub before a link has it, so whoever carries that nonce joined by
// this page's link, or copied it from the record of someone who did, once that was there to be read. The page says on the hub which
// one it acts for: the first it sees. `you` is `{ uid, by }` or null. `by` is "pin" for that one, the certain you. "link" (the
// address said so) and "row" (THIS IS ME was pressed) are only markings for display: on their own they never lead to a write, and
// the page does nothing by itself for them.
import { isAtLeast } from "./logic.js";
import { opTree, own, pageOfNonce, unitOf } from "./op.js";

export { pageOfNonce };

const REMEMBERED = /^(pin|link|row):([\w-]{1,128})$/;

/** `you` as it is remembered; null forgets it. */
export const packYou = (you) => (you ? `${you.by}:${you.uid}` : null);

/** `you` from what was remembered; anything else is nobody. */
export function unpackYou(text) {
  const [, by, uid] = REMEMBERED.exec(text ?? "") ?? [];
  return uid ? { uid, by } : null;
}

/** Whether this uid has a record in the op. Uids come from addresses and storage, so "constructor" must not count. */
export const isMember = (op, uid) => typeof uid === "string" && Object.hasOwn(op.roster, uid);

/**
 * The player a page certainly acts for: the page says so, and the player joined by its link, as their slow record says. A brief record
 * is for showing and proves nothing. @returns {string|null} uid
 */
export function pinned(op, page) {
  const uid = own(op.pages, page);
  return uid && !own(op.roster, uid)?.brief && pageOfNonce(op, own(op.roster, uid)?.jn) === page ? uid : null;
}

/** The player a page is tied to for good: beside the page's own word, their program has sent the claim of the link it joined by. Null for nobody. */
function tiedPlayer(op, page) {
  const actor = pinned(op, page);
  const key = own(op.roster, actor)?.jk;
  return actor && key && own(op.claims, key) === page ? actor : null;
}

/** Match the rules at assign/$uid. The tray attests the join claim on its own roster record.
 * A page pin, a callsign or the selected YOU row alone never grants edit rights. */
export function assignmentAccess(op, page, uid) {
  const actor = tiedPlayer(op, page);
  const linked = actor !== null;
  const self = linked && actor === uid;
  const unit = unitOf(op, uid);
  const leader = linked && own(op.assign, actor)?.lead === "squad" && unit !== null && unitOf(op, actor) === unit;
  const owner = Boolean(page && op.meta.by === page);
  return { role: self || leader, lead: owner, unit: owner || self };
}

/** Which names this page may change, as the rules at meta/name and units/$id have it: `op` the op's own, `units` those of its squads and platoons and their titles. */
export function renameAccess(op, page) {
  const owner = Boolean(page && op.meta.by === page);
  return { op: owner, units: owner || tiedPlayer(op, page) !== null };
}

/** The callsign of the player a page acts for; null when it acts for nobody here. */
export const pageName = (op, page) => own(op.roster, pinned(op, page))?.handle ?? null;

/** From this version on a program asks before another page's link replaces the one it joined by. */
const KEEPS_PAGE = "0.2.2";
/**
 * The page the owner's page can hand the op to so that this member has it, or null: the one that made their link and says that it
 * acts for them. Only for a plain callsign that nobody else has carried (`names` as `aloneNames` gives it).
 */
export function takerOf(op, { uid, ver, jn }, names) {
  const page = pageOfNonce(op, jn);
  return page && page !== op.meta.by && pinned(op, page) === uid && isAtLeast(ver, KEEPS_PAGE) && names.isAlone(uid) ? page : null;
}

/** What to do with a uid the address names: "wait" until that member is in the op, "same", "mark" them as you, or "ask" first. */
export function linkSays(op, you, uid) {
  if (!isMember(op, uid)) return "wait";
  if (!you) return "mark";
  return you.uid === uid ? "same" : "ask";
}

/**
 * What to do about your squad. `unit` is the squad the link names; `placed`: this page has already put you in one or
 * asked; `asked`: this tab has.
 * @returns {{ act: "none"|"assign"|"ask"|"offer", unit: string|null }}
 * "assign": write it now. "ask": open PICK YOUR SQUAD. "offer": show the ways in, JOIN the unit or, when it is null, PICK YOUR SQUAD.
 * By itself the page acts only for the certain you; everybody else gets the button.
 */
export function placement(op, you, unit, { placed, asked }) {
  const none = { act: "none", unit: null };
  if (!you || !isMember(op, you.uid)) return none;
  const { squads } = opTree(op);
  const assigned = Object.hasOwn(op.assign, you.uid) ? op.assign[you.uid].unit : null;
  if (op.meta.shape === "squad" || squads.length < 2 || assigned) return none;
  const named = squads.some(({ id }) => id === unit) ? unit : null;
  if (you.by !== "pin") return { act: "offer", unit: named };
  if (named && !placed) return { act: "assign", unit: named };
  return { act: placed || asked ? "offer" : "ask", unit: named };
}
