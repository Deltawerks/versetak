// What a board hears of an op: everyone's brief record, and the slow and the fast records of those it asks for, each on its own
// path. Someone on an older program writes no brief record, so theirs is the slow one, whoever asks; the hub is asked now and then
// who has one. An op that is one squad is simpler: everyone in it is shown one by one, so all slow records are listened to at once.
// No network here: `listen` and `ids` come from the store.
import { isRecord } from "./logic.js";
import { cleanOp, isUid } from "./op.js";
import { records } from "./squad-op.js";
import { wholeOp } from "./store-rules.js";

/** What is small and seldom changes. */
const PLACES = ["meta", "units", "assign", "pages", "claims"];
/** How often the hub is asked who has a slow record, and after a failure: at first soon, and then twice as long each time. */
const TURN_MS = 60_000;
const RETRY_MS = 5000;
/** Whatever wants to know it: the hub is not asked more often than this. */
const GAP_MS = 5000;
/** How long the hub may take to answer that, and how long the first `read` waits for it. */
const LIMIT_MS = 10_000;
const WAIT_MS = 3000;
/** How long a record that is not wanted any more is still listened to: whatever changes its mind, none is begun more often. */
const LINGER_MS = 5000;

/**
 * An op as a board needs it.
 * @param {{ listen: (path: string, told: (value: *) => void) => () => void, ids: (signal: AbortSignal) => Promise<string[]>, isEnded: () => Promise<boolean>, changed: () => void }} hub
 * as for `squadOp`. `ids`: asks who has a slow record; it may fail, which nobody is told
 * `setInterest`: whose fast records to load. `setDetail`: whose slow records. `setWhole`, `confirm`: as in store.js. `look`: asks `ids`
 * now, or as soon as that may be done again. `read`: as `wholeOp` has it, with `roster` and `vitals` as far as they are loaded, `whole`, and
 * `ghosts`: those who have a brief record and, as the hub has said, no slow one. They are no members, so their brief record is left
 * out. Null until `ids` has been answered and every slow record that is known to be needed by then has been heard, so that people on
 * older programs do not come in one by one.
 */
export function boardOp({ listen, ids: askIds, isEnded, changed }) {
  const waiting = new Set(); // what wants to look at every change
  const slow = records((uid, told) => listen(`roster/${uid}`, told), news, { isEnded, lingerMs: LINGER_MS });
  const fast = records((uid, told) => listen(`vitals/${uid}`, told), changed, { lingerMs: LINGER_MS });
  const places = wholeOp(PLACES, isEnded, follow);
  const offs = [];
  let people = null; // everyone's records in one part, `roster` in an op that is one squad and else `brief`, once it is known which
  let isSquad = false;
  let detail = [];
  let ids = []; // who has a slow record, as the hub said last
  let unlisted = []; // who had a brief record then and was not in the list
  let asks = 0;
  let answered = 0; // the newest question that has been answered
  let isAsking = false;
  let resting = null; // the timer until the hub may be asked again
  let next = null; // the question that waits for that, `{ promise, answer }`
  let failures = 0;
  let turn = null;
  let whole = null; // why everyone is wanted, or null
  let wholeFrom = 0; // the first question that was asked for that reason
  let confirming = 0;
  let hasAsked = false;
  let isReady = false;
  let stopped = false; // news that was under way when the board closed must not start listening again
  const patience = setTimeout(goOn, WAIT_MS);

  function news() {
    for (const look of waiting) look();
    changed();
  }

  const hear = (parts, op) => offs.push(...parts.map((part) => listen(part, (value) => op.hear(part, value))));

  /** The op with `roster` or `brief`, as `wholeOp` has it. */
  function readParts() {
    const op = places.read();
    if (!op?.meta) return op;
    const others = people?.read() ?? null;
    return !others || others.ended ? others : { ...op, ...others };
  }

  const briefsOf = ({ brief }) => (isRecord(brief) ? Object.keys(brief) : []);

  /**
   * Who may be here without a brief record. The list of ids is some time old, so whoever has been given a place in the op since, or
   * whom a page acts for, counts as well: nobody has either without a slow record. Of those who have left there is nothing to hear.
   */
  function older(raw) {
    const known = [...ids, ...Object.keys(raw.assign ?? {}), ...Object.values(raw.pages ?? {})];
    return known.filter((uid) => isUid(uid) && !(isRecord(raw.brief) && Object.hasOwn(raw.brief, uid)));
  }

  function keepSlow() {
    const raw = stopped || isSquad ? null : readParts();
    if (!raw) return;
    if (!raw.meta) {
      slow.stop();
      return;
    }
    const briefs = briefsOf(raw);
    // Whoever has no slow record is still listened to: it may come yet, and until then they are nobody.
    const doubtful = briefs.filter((uid) => slow.isThere(uid) === false || (unlisted.includes(uid) && !slow.isThere(uid)));
    const everyone = whole || confirming ? [...ids.filter(isUid), ...briefs] : [];
    slow.keep([...detail, ...older(raw), ...doubtful, ...everyone]);
  }

  function follow() {
    if (stopped) return;
    const op = places.read();
    if (op?.meta && !people) {
      isSquad = cleanOp({ meta: op.meta }).meta.shape === "squad";
      const part = isSquad ? "roster" : "brief";
      people = wholeOp([part], isEnded, follow);
      hear([part], people);
      if (!isSquad) look();
    }
    keepSlow();
    news();
  }

  /** The board goes on with what it has. */
  function goOn() {
    if (stopped) return;
    hasAsked = true;
    follow();
  }

  /** @returns {Promise<boolean>} whether the hub said who has a slow record */
  async function request() {
    const mine = (asks += 1);
    isAsking = true;
    resting = setTimeout(() => {
      resting = null;
      askNext();
    }, GAP_MS);
    clearTimeout(turn);
    const limit = new AbortController();
    let timer = null;
    // Not only the request can hang, but also the sign-in before it.
    const late = new Promise((resolve) => { timer = setTimeout(() => { limit.abort(); resolve(null); }, LIMIT_MS); });
    const list = await Promise.race([askIds(limit.signal).catch(() => null), late]);
    clearTimeout(timer);
    isAsking = false;
    if (stopped) return false;
    if (list && mine > answered) {
      answered = mine;
      ids = list;
      unlisted = briefsOf(readParts() ?? {}).filter((uid) => !ids.includes(uid));
    }
    failures = list ? 0 : failures + 1;
    clearTimeout(turn);
    turn = setTimeout(look, list ? TURN_MS : Math.min(TURN_MS, RETRY_MS * 2 ** (failures - 1)));
    askNext();
    goOn();
    return Boolean(list);
  }

  /** One question at a time, and a rest after each has begun. It goes by timers alone, as a clock can be set. */
  const canAsk = () => !isAsking && resting === null;

  function askNext() {
    if (!next || !canAsk()) return;
    const { answer } = next;
    next = null;
    answer(request());
  }

  /** Asks who has a slow record, as soon as that may be asked again. All who want to know it meanwhile share the question. */
  function ask() {
    if (stopped) return Promise.resolve(false);
    if (!next && canAsk()) return request();
    if (!next) {
      next = {};
      next.promise = new Promise((resolve) => { next.answer = resolve; });
    }
    return next.promise;
  }

  /** The turn. Every question sets the next one when it has its answer. */
  function look() {
    const op = places.read();
    if (!isSquad && (!op || op.meta)) ask();
  }

  const isWhole = () => isSquad || (Boolean(whole) && answered >= wholeFrom && slow.isWhole());

  function read() {
    const raw = readParts();
    if (!raw?.meta) return raw;
    if (isSquad) return { ...raw, vitals: fast.read(), whole: true };
    isReady ||= hasAsked && slow.isWhole();
    if (!isReady) return null;
    const ghosts = briefsOf(raw).filter((uid) => slow.isThere(uid) === false);
    const brief = ghosts.length ? Object.fromEntries(Object.entries(raw.brief).filter(([uid]) => !ghosts.includes(uid))) : raw.brief;
    return { ...raw, brief, roster: slow.read(), vitals: fast.read(), whole: isWhole(), ghosts };
  }

  /** Resolves when every slow record that is wanted has been heard, or there is no op any more: true; or after a while: false. */
  const allHeard = () => new Promise((resolve) => {
    const done = (isHeard) => {
      clearTimeout(timer);
      waiting.delete(see);
      resolve(isHeard);
    };
    const see = () => { if (stopped || (readParts() && slow.isWhole())) done(!stopped); };
    const timer = setTimeout(() => done(false), LIMIT_MS);
    waiting.add(see);
    see();
  });

  async function confirm() {
    if (isSquad) return read();
    confirming += 1;
    keepSlow();
    try {
      const raw = (await ask()) && (await allHeard()) ? read() : null;
      return raw?.meta ? { ...raw, whole: true } : null;
    } finally {
      confirming -= 1;
      keepSlow();
    }
  }

  hear(PLACES, places);
  return {
    setInterest(uids) {
      if (!stopped) fast.keep(uids);
    },
    // Neither of the two is news by itself: a board asks anew whenever it has been told something.
    setDetail(uids) {
      detail = uids;
      keepSlow();
    },
    setWhole(reason) {
      if (reason !== whole) {
        whole = reason;
        wholeFrom = asks + 1;
        keepSlow();
        if (reason && !isSquad) ask();
      }
      return isWhole();
    },
    look,
    confirm,
    read,
    stop() {
      stopped = true;
      clearTimeout(patience);
      clearTimeout(turn);
      clearTimeout(resting);
      next?.answer(false);
      for (const off of offs) off();
      for (const see of waiting) see();
      slow.stop();
      fast.stop();
    },
  };
}
