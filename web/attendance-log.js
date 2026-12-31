// When a board writes down who showed up: its own player's line in their account, and for an op that it holds for an org, that org's
// record of the op. The rhythm is the usage log's: when it starts, every five minutes, and when the board is left or the op ends.
// Nothing of it shows on the board, and whatever goes wrong with it is dropped without a word until the next turn. A browser without
// an account does nothing here.
import { GAP_MS, attend, goOnFrom, mergeCounts, mergeTasks, newAttendance, orgRecord, ownLine, readAttendance, tie } from "./attendance.js";
import { debriefCounts, debriefTasks } from "./debrief.js";
import { cleanOp, own } from "./op.js";
import { ANSWER_LIMIT_MS, turns } from "./timing.js";
import { TURN_MS } from "./usage.js";
import { pinned } from "./you.js";

/** The end of an op, and a step that ends the account or its place in the org, wait no longer than this for the last record. */
export const LAST_MS = 2000;

/**
 * The attendance of one op on one board.
 * @param {object} board
 * @param {object} board.store the online store
 * @param {string} board.code
 * @param {string|null} board.kept what `text()` gave before a reload
 * @param {() => string|null} board.player the record that the board shows as you, however it came to
 * @param {() => Promise<object|null>} board.confirm the raw op with everybody's full record, as the hub has it now
 * @param {() => boolean} board.isLive whether the hub answers
 * @param {() => number} board.now the hub's time
 * @param {() => object|null} board.debrief the debrief that the board keeps, see debrief.js: asked at each write of the org's record
 * @param {() => number} board.since when the board began to watch the op, the hub's time
 * @returns `look(op)`: to be called with the clean op whenever the board draws.
 * `last()`: a promise of what goes into the write that ends the op, `{ org, record }` or null. `ending(done)`:
 * that write has gone out, and `done` fails when the hub did not end the op. `leave()`: the page may be going; the promise it gives
 * settles once its writes have been answered or dropped, and never fails. `stop(isOver)`: the
 * board closes, `isOver` when the op has ended. `text()`: the count, to be kept for a reload; null when there is none
 */
export function attendanceLog({ store, code, kept, player, confirm, isLive, now, debrief = () => null, since = () => 0 }) {
  let state = readAttendance(kept);
  let op = null; // as the board has it
  let timer = null;
  let over = false;
  let doubt = null; // since a gap: the newest record at that time

  const newest = () => Math.max(0, ...Object.values(op.roster).map(({ seen }) => seen ?? 0));
  const isGap = () => now() - state.at > GAP_MS;
  /**
   * After a gap, as when the PC slept, the op may be long gone, and whatever is written gets the time it is now. So nothing is until
   * somebody's program is heard again, which each is once a minute.
   */
  const isSure = () => isLive() && doubt === null && !isGap();

  // ---- my own line ----

  let isBegun = false; // the first tie has been written
  let telling = null; // the write that is under way
  let isKept = false; // the hub has taken the line
  let tied = null; // the player's record at the last look, while the board is tied to it

  /** Only the proven tie counts, see you.js: a row that was picked or a link that names somebody never leads to a write. */
  const isTied = () => Boolean(player()) && pinned(op, store.uid) === player();

  function write(line) {
    const mine = store.keepOwnLine(code, line).then(() => { isKept = true; }, () => {}).then(() => { if (telling === mine) telling = null; });
    telling = mine;
  }

  /** The last time of the line of somebody who has left, or whose op has ended. A line that the hub never took has none. */
  async function tellLast(rec) {
    const line = ownLine(state, op, rec);
    await telling;
    if (line && isKept) write(line);
  }

  function tellOwn() {
    if (!op || !isSure() || !isTied()) return;
    const line = ownLine(state, op, player());
    if (!line || telling) return;
    isBegun = true;
    write(line);
  }

  /** A player who leaves takes the tie along with their record: their line gets its last time then, if there is one. */
  function followPlayer() {
    if (isTied()) {
      tied = player();
      if (!isBegun) tellOwn();
      return;
    }
    if (!tied) return;
    const record = own(op.roster, tied);
    // Let go, or somebody else is you now: that is no leaving. Of a brief record nobody can say yet.
    const isLetGo = player() !== tied || (record && !record.brief);
    if (!record && !isLetGo && doubt === null) {
      // As soon as the hub answers.
      if (!isLive()) return;
      tellLast(tied);
    }
    if (!record || isLetGo) tied = null;
  }

  // ---- the org's record ----

  /**
   * While this board holds the op for an org: `{ org, members }`, `members` null unless this player is known to lead it. A new one each time
   * the op comes to this board, so that no answer to an earlier question is taken for one to a later.
   */
  let held = null;
  let closing = null; // what was held when the board closed: its last write is still to come
  let unlisten = () => {};
  let isEnding = false; // this board's write that ends the op is out: the last of the org's record went with it
  let hasAsked = false; // whether they lead it: asked again at every turn for as long as they do not
  let isTurning = false;
  const nextTurn = turns();

  function followOwner() {
    const org = op.meta.by === store.uid ? op.meta.org ?? null : null;
    if (org === (held?.org ?? null)) return;
    letGo();
    if (!org) return;
    held = { org, members: null };
    follow();
  }

  function letGo() {
    unlisten();
    unlisten = () => {};
    held = null;
    hasAsked = false;
  }

  function follow() {
    const mine = held;
    hasAsked = true;
    unlisten = store.leadMembers(mine.org, (told) => {
      const isFirst = !mine.members;
      mine.members = told;
      // The last there is to hear. They may be made an officer while the board stays open.
      if (!told) hasAsked = false;
      else if (isFirst) turnOrg();
    }, () => { hasAsked = false; });
  }

  /** Whoever's own board is tied to their record, and is a member: that is the account of the player. */
  function tieAll(whole, members) {
    for (const page of Object.keys(whole.pages)) {
      const rec = Object.hasOwn(members, page) ? pinned(whole, page) : null;
      if (rec) state = tie(state, rec, page);
    }
  }

  /**
   * The debrief's part of the org's record: what the hub holds, going on with what this board saw. Nothing that goes wrong with it stops the
   * record: then the lines keep the counts that were read, and without `tasks` the contracts are not written. When only the hub's contracts
   * are not known, the counts go on all the same: a turn may have written newer ones since they were read.
   */
  function debriefFrom(there) {
    try {
      const mine = debrief();
      if (mine) {
        const [counts, tasks] = [debriefCounts(mine), debriefTasks(mine, op, since())];
        return { counts: mergeCounts(there.people, counts), tasks: there.tasks ? mergeTasks(there.tasks, tasks) : [] };
      }
    } catch {
      // As without one.
    }
    return { counts: mergeCounts(there.people, {}), tasks: [] };
  }

  const mayWrite = (mine) => !isEnding && Boolean(mine?.members) && (mine === held || mine === closing) && isSure();

  /**
   * What to write into the org's record now, null for nothing. The list of people is written whole, and other boards may have written it: one
   * that held the op before, or this player's on another device. So what is there is read before every write, and the count goes on from it.
   * Without an answer nothing is written, nor when `isLatest` says by then that a newer turn has begun.
   * `isAwaited`: the op or the board is waiting to close, so the contracts are not waited for as long as at a turn.
   */
  async function recordNow(mine, isAwaited, isLatest = () => true) {
    if (!mayWrite(mine)) return null;
    const there = await store.orgOpSoFar(mine.org, code, isAwaited).catch(() => null);
    if (!there || !isLatest() || !mayWrite(mine)) return null;
    tieAll(op, mine.members);
    state = goOnFrom(state, there.people);
    const { created } = op.meta;
    const begin = there.t0 ?? created;
    const { counts, tasks } = debriefFrom(there);
    const record = orgRecord(state, op, mine.members, begin === undefined ? 0 : now() - begin, counts);
    return record && { org: mine.org, record: { ...record, begin: created, tasks } };
  }

  async function tellOrg(mine, isAwaited, isLatest = () => true) {
    const news = await recordNow(mine, isAwaited, isLatest);
    if (news && !isEnding) await store.keepOrgOp(news.org, code, news.record, () => isLatest() && !isEnding).catch(() => {});
  }

  /** The board loads the full records only of those it shows, and only a full record proves a tie: so everybody's are asked for once each turn. */
  async function recordTurn(mine, isLatest) {
    const raw = await confirm().catch(() => null);
    if (!isLatest() || mine !== held || !mine.members) return;
    if (raw?.whole) tieAll(cleanOp(raw), mine.members);
    await tellOrg(mine, false, isLatest);
  }

  /** A turn that fails, or that has not ended in time, is over: the record goes on with the next one. A slow one may still write until then. */
  async function turnOrg() {
    if (isTurning || !held?.members) return;
    isTurning = true;
    let limit;
    const late = new Promise((resolve) => { limit = setTimeout(resolve, ANSWER_LIMIT_MS); });
    try {
      await Promise.race([recordTurn(held, nextTurn()), late]);
    } catch {
      // Dropped, as whatever else goes wrong here.
    } finally {
      clearTimeout(limit);
      isTurning = false;
    }
  }

  function last() {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, LAST_MS, null); });
    return Promise.race([recordNow(held, true), late]).finally(() => clearTimeout(timer));
  }

  /** The hub takes nothing more about an op that has ended. One that it did not end goes on, and its record too. */
  function ending(done) {
    isEnding = true;
    done.catch(() => { isEnding = false; });
  }

  function turn() {
    tellOwn();
    if (held && !hasAsked) follow();
    turnOrg();
  }

  function leave() {
    if (over || !op) return Promise.resolve();
    tellOwn();
    // A turn that still waits for the hub has read older numbers than this one will, and must not write them after it.
    nextTurn();
    return Promise.all([telling, tellOrg(held, true).catch(() => {})]).then(() => {});
  }

  return {
    look(shown) {
      if (over || !store.me()?.signedUp) return;
      op = shown;
      state ??= newAttendance(now());
      if (timer !== null && isGap()) doubt = newest();
      else if (doubt !== null && newest() > doubt) doubt = null;
      state = attend(state, op, now());
      timer ??= setInterval(turn, TURN_MS);
      followPlayer();
      followOwner();
    },
    last,
    ending,
    leave,
    stop(isOver = false) {
      // The org's record cannot be written any more once the op has ended: it went into the write that ended it.
      if (!isOver) {
        closing ??= held;
        leave();
      } else if (!over && tied && isSure()) tellLast(tied);
      over = true;
      clearInterval(timer);
      letGo();
    },
    text: () => state && op && JSON.stringify(state),
  };
}
