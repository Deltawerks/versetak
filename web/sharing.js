// Pure rules about sharing: whether the program on your PC shares your status, seen from this page. All the page has to go
// by is your record in the roster and what was pressed here. No DOM, no network, no clock (time is passed in, Unix ms).
import { earlierSelves } from "./op.js";

/** How long the program may take to leave before the page says that it did not answer. */
export const ANSWER_MS = 10_000;
/** How long after SHARE MY STATUS the page says that it is waiting for the program. */
export const JOIN_MS = 30_000;

/** What is told once, when it happens. */
export const NEWS = {
  "no answer": "VerseTAK did not answer. Right-click its icon by the clock › Leave op.",
  "no connection": "No connection. Your leave is not confirmed yet.",
};

/** What stands in your panel for as long as it is so. */
export const NOTICES = {
  waiting: "Waiting for VerseTAK on your PC to report in.",
  stopped: "VerseTAK on your PC has stopped answering.",
  left: "You left this op. Press SHARE MY STATUS to come back.",
};

/**
 * What the op says about this uid; `everyone` is what `members` gives.
 * @returns {"none"|"live"|"stale"|"replaced"|"gone"} "none" without a uid; "stale": it is no longer refreshed;
 * "replaced": your program is here under a newer identity; "gone": there is no record, so the program has left
 */
export function recordOf(op, everyone, uid) {
  if (!uid) return "none";
  if (!Object.hasOwn(op.roster, uid)) return "gone";
  if (earlierSelves(op).has(uid)) return "replaced";
  const view = everyone.find((member) => member.uid === uid);
  return view && view.level !== "offline" ? "live" : "stale";
}

/**
 * `phase`: "watching", "waiting" (SHARE MY STATUS was pressed), "sharing", "leaving" (the program was asked to), "left" or
 * "stopped" (the record is there, but nobody refreshes it).
 */
export const newSharing = () => ({ uid: null, there: false, shareAt: null, leaveAt: null, phase: "watching" });

/** SHARE MY STATUS was pressed. */
export const askToShare = (state, now) => ({ ...state, shareAt: now });

/** STOP SHARING was pressed. */
export const askToLeave = (state, now) => ({ ...state, leaveAt: now, phase: "leaving" });

function phaseOf({ shareAt, leaveAt }, record) {
  if (leaveAt !== null) return "leaving";
  if (record === "live") return "sharing";
  if (shareAt !== null) return "waiting";
  return { stale: "stopped", gone: "left" }[record] ?? "watching";
}

/**
 * The state after looking at the op once more. `record` is what `recordOf` says, or "ended" when the op is over;
 * `connected`: the hub answers now.
 * @returns {{ state: ReturnType<typeof newSharing>, news: "left"|"no answer"|"no connection"|null }} `news`: what has just happened
 */
export function stepSharing(state, { uid, record, connected, now }) {
  if (record === "ended") return { state: newSharing(), news: null };
  const same = state.uid === uid;
  const there = record === "live" || record === "stale";
  let { shareAt, leaveAt } = state;
  let news = null;
  // Whoever asked for it, here or at the program's icon: a record that was there and is gone means that you left.
  if (same && state.there && record === "gone") news = "left";
  if (!same || !there) leaveAt = null;
  if (leaveAt !== null && now - leaveAt >= ANSWER_MS) {
    leaveAt = null;
    news = connected ? "no answer" : "no connection";
  }
  if (record === "live" || (shareAt !== null && now - shareAt >= JOIN_MS)) shareAt = null;
  const next = { uid, there, shareAt, leaveAt };
  return { state: { ...next, phase: phaseOf(next, record) }, news };
}
