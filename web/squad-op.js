// What the overlay hears of an op: in a platoon or a company the slow and the fast records of the player's own squad and of
// nobody else, each on its own path, and which page made whose link and acts for whom. No network here: `listen` comes from the store.
import { PARTS, interestChange, squadOf, successorsOf, wholeOp } from "./store-rules.js";
import { soon, turns } from "./timing.js";

/** What says who is in which squad, and who came back as whom. It is small and seldom changes. */
const PLACES = ["meta", "units", "assign", "pages", "claims"];
/** The rest of what the board hears, for an op that is one squad: there everyone is in the squad. */
const REST = PARTS.filter((part) => !PLACES.includes(part));

/**
 * One record of each of some players, each on a path of its own. `hear(uid, told)` listens to one and returns what ends that.
 * With `isEnded`, a record that was there and is gone is taken over only once the hub has said that the op has not ended, as in `wholeOp`.
 * With `lingerMs`, a record that is not wanted any more is listened to for that much longer, so that none is begun more often than that.
 */
export function records(hear, changed, { isEnded = null, lingerMs = 0 } = {}) {
  const open = new Map();
  function close(uid) {
    const { off, closing } = open.get(uid);
    clearTimeout(closing);
    off();
    open.delete(uid);
  }
  function linger(uid) {
    open.get(uid).closing ??= setTimeout(() => {
      close(uid);
      changed();
    }, lingerMs);
  }
  async function take(record, value) {
    const isLatest = record.turn();
    if (isEnded && value === null && record.value !== null && (await isEnded() || !isLatest())) return;
    Object.assign(record, { heard: true, value });
    changed();
  }
  return {
    /** Listens to these players and to nobody else. */
    keep(uids) {
      const { add, remove } = interestChange(open.keys(), uids);
      for (const uid of remove) (lingerMs ? linger : close)(uid);
      for (const uid of uids) {
        const record = open.get(uid);
        if (!record?.closing) continue;
        clearTimeout(record.closing);
        record.closing = null;
      }
      for (const uid of add) {
        const record = { heard: false, value: null, off: null, closing: null, turn: turns() };
        open.set(uid, record);
        record.off = hear(uid, (value) => take(record, value));
      }
      if (remove.length && !lingerMs) changed();
    },
    /** Listens to nobody, from now on. */
    stop() {
      for (const uid of [...open.keys()]) close(uid);
    },
    /** Whether the hub has told something of each, be it that there is no record. */
    isWhole: () => [...open.values()].every(({ heard }) => heard),
    /** Whether there is a record of this one, as the hub said; undefined while it has not. */
    isThere: (uid) => (open.get(uid)?.heard ? open.get(uid).value !== null : undefined),
    read: () => Object.fromEntries([...open].filter(([, { value }]) => value !== null).map(([uid, { value }]) => [uid, value])),
  };
}

/**
 * An op as the overlay needs it.
 * @param {string|null} meUid the player
 * @param {{ listen: (path: string, told: (value: *) => void) => () => void, isEnded: () => Promise<boolean>, changed: () => void }} hub
 * `listen`: hears a path inside the op, null when there is nothing, and returns what ends that. `isEnded` and `changed`: as for `wholeOp`
 * @returns {{ setInterest: (uids: string[]) => void, read: () => object|null, stop: () => void }}
 * `setInterest`: whose fast records to load; those outside the squad are not. `read`: as `wholeOp` has it, with `vitals`, and in a
 * platoon or a company only the squad's people in `roster`, and whom one of them came back as. Null until every slow record that it needs has been heard, so nobody
 * comes in one by one.
 */
export function squadOp(meUid, { listen, isEnded, changed }) {
  const offs = [];
  const slow = records((uid, told) => listen(`roster/${uid}`, told), () => {
    keepSlow();
    changed();
  });
  const fast = records((uid, told) => listen(`vitals/${uid}`, told), changed);
  const places = wholeOp(PLACES, isEnded, follow);
  const rest = wholeOp(REST, isEnded, changed);
  let squad = []; // uids, or null for everyone in the op
  let hearsRest = false;
  let interest = [];
  let stopped = false; // news that was under way when the view closed must not start listening again

  const hearParts = (parts, op) => offs.push(...parts.map((part) => listen(part, (value) => op.hear(part, value))));
  const keepFast = () => fast.keep(squad ? interest.filter((uid) => squad.includes(uid)) : interest);

  /** Whom somebody came back as is in the records themselves. Not at once: the news may come while they are being begun. */
  const keepSlow = soon(() => {
    if (stopped || !squad?.length) return;
    slow.keep([...squad, ...successorsOf({ ...places.read(), roster: slow.read() }, squad)]);
  });

  /** After news of who is where: listens to whoever is in the squad now. */
  function follow() {
    if (stopped) return;
    const op = places.read();
    if (!op) return;
    squad = op.meta ? squadOf(op, meUid) : [];
    if (squad === null && !hearsRest) {
      hearsRest = true;
      hearParts(REST, rest);
    }
    slow.keep(squad?.length ? [...squad, ...successorsOf({ ...op, roster: slow.read() }, squad)] : []);
    keepFast();
    changed();
  }

  hearParts(PLACES, places);
  return {
    setInterest(uids) {
      if (stopped) return;
      interest = uids;
      keepFast();
    },
    read() {
      const op = places.read();
      if (!op?.meta) return op;
      if (squad) return slow.isWhole() ? { ...op, roster: slow.read(), vitals: fast.read() } : null;
      const others = rest.read();
      return !others || others.ended ? others : { ...op, ...others, vitals: fast.read() };
    },
    stop() {
      stopped = true;
      for (const off of offs) off();
      slow.keep([]);
      fast.keep([]);
    },
  };
}
