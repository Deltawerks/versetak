// Reads from the hub who is sharing. Every read is a download that counts, so it reads the list of
// ops, the roster where there is one, and the name of an op only when somebody is sharing in it.
import { cleanText } from "../../web/logic.js";
import { Trouble } from "./trouble.mjs";

export const SHARING_WITHIN_MS = 6 * 60 * 1000;
const CODE = /^[0-9A-HJKMNP-TV-Z]{12}$/;
const SHAPES = ["squad", "platoon", "company"];
const AT_ONCE = 6;
/** The hub cannot say which ops are in use, so each one costs a question. No more than this are asked about in one look. */
export const OPS_AT_MOST = 300;
/** How many of those one source of them can have. */
const SHARE = OPS_AT_MOST / 3;
/** With more ops than that, so many of the newest usage records say which ones to look at first, and one writer can name so many of them. */
const RECORDS_ASKED = 1000;
const OPS_OF_A_WRITER = 5;
const NAME_LIMIT = 40;

export const isSharing = (record, now) =>
  typeof record?.seen === "number" && now - record.seen < SHARING_WITHIN_MS;

async function inTurns(items, work) {
  const results = [];
  const queue = items.entries();
  const worker = async () => {
    for (const [index, item] of queue) results[index] = await work(item);
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return results;
}

/** Players write these: without the signs that turn or hide a text, as on the board. */
const text = (value) => cleanText(value, NAME_LIMIT);
const isTable = (value) => value !== null && typeof value === "object";

export function createHub({ ask, baseUrl }) {
  // The hub does not say when a player began to share. This remembers when the tool first saw them.
  let firstSeen = new Map();
  let lastLook = -Infinity;
  let lastLive = []; // the ops that had somebody sharing at the last look
  let lastCodes = new Set(); // all that were looked at then
  let lastAll = new Set(); // all that there were
  let turn = ""; // the last of the others that has had its turn

  async function readOp(code, now) {
    const roster = `${baseUrl}/ops/${code}/roster.json`;
    if (!isTable(await ask(`${roster}?shallow=true`))) return null;
    const records = await ask(roster);
    const sharing = Object.entries(isTable(records) ? records : {})
      .filter(([, record]) => isSharing(record, now));
    if (sharing.length === 0) return null;
    const meta = await ask(`${baseUrl}/ops/${code}/meta.json`);
    return { code, meta: isTable(meta) ? meta : {}, sharing };
  }

  /** The ops that the newest usage records name, the newest first; none on a hub without a log. */
  async function opsInUse() {
    const query = new URLSearchParams({ orderBy: '"t1"', limitToLast: String(RECORDS_ASKED) });
    const answer = await ask(`${baseUrl}/log.json?${query}`).catch(() => null);
    const byWriter = new Map();
    for (const record of Object.values(isTable(answer) ? answer : {}).filter(isTable).sort((a, b) => b.t1 - a.t1)) {
      const ops = byWriter.get(record.u) ?? new Set();
      if (ops.size < OPS_OF_A_WRITER) byWriter.set(record.u, ops.add(record.op));
    }
    // The first of every writer, then the second of every writer, and so on.
    const lists = [...byWriter.values()].map((ops) => [...ops]);
    return Array.from({ length: OPS_OF_A_WRITER }, (_, i) => lists.flatMap((ops) => ops.slice(i, i + 1))).flat();
  }

  /**
   * Whoever floods the hub must not choose what is seen, and can keep ops live as well as name them in the log: so the ops that were
   * live have a third of the places, those in use another, and the rest goes to all the others in turn, from look to look.
   */
  async function choose(all) {
    if (all.length <= OPS_AT_MOST) return all;
    const there = new Set(all);
    const chosen = new Set();
    const take = (codes, places) => {
      for (const code of codes) {
        if (places <= 0) return;
        if (!there.has(code) || chosen.has(code)) continue;
        chosen.add(code);
        places -= 1;
      }
    };
    take(lastLive, SHARE);
    take(await opsInUse(), SHARE);
    const others = all.filter((code) => !chosen.has(code)).sort();
    const next = others.findIndex((code) => code > turn);
    const inTurn = next < 0 ? others : [...others.slice(next), ...others.slice(0, next)];
    const sample = inTurn.slice(0, OPS_AT_MOST - chosen.size);
    turn = sample.at(-1) ?? turn;
    return [...chosen, ...sample];
  }

  return async function look(now) {
    if (!baseUrl) throw new Trouble("no-address");
    const listed = await ask(`${baseUrl}/ops.json?shallow=true`);
    const all = Object.keys(isTable(listed) ? listed : {}).filter((code) => CODE.test(code));
    const codes = await choose(all);
    const found = (await inTurns(codes, (code) => readOp(code, now))).filter(Boolean);

    const watched = now - lastLook < SHARING_WITHIN_MS;
    const seen = new Map();
    const players = new Set();
    const live = found.map(({ code, meta, sharing }) => ({
      code,
      name: text(meta.name),
      shape: SHAPES.includes(meta.shape) ? meta.shape : "",
      created: typeof meta.created === "number" ? meta.created : null,
      players: sharing.map(([id, record]) => {
        players.add(id);
        // An op that was not looked at last time says nothing of when they came. A new one does.
        const wasLookedAt = lastCodes.has(code) || !lastAll.has(code);
        const key = `${code}/${id}`;
        // Someone who was there at the first look may have been sharing for longer.
        const since = (watched && firstSeen.get(key)) || { at: now, exact: watched && wasLookedAt };
        seen.set(key, since);
        return {
          callsign: text(record.handle) || "?",
          version: text(record.ver),
          since: since.at,
          exact: since.exact,
        };
      }).sort((a, b) => a.callsign.localeCompare(b.callsign)),
    }));
    firstSeen = seen;
    lastLook = now;
    lastLive = live.map(({ code }) => code);
    lastCodes = new Set(codes);
    lastAll = new Set(all);
    live.sort((a, b) => b.players.length - a.players.length || a.name.localeCompare(b.name));
    return { live, sharing: players.size, idle: codes.length - live.length, notRead: all.length - codes.length };
  };
}
