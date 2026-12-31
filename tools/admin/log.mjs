// The usage log: reads the hub's /log for the span the page shows, and works out who used how much.
// An op's code and a player's id stay in here; the page gets callsigns and the names of live ops.
import { cleanText } from "../../web/logic.js";
import { Trouble } from "./trouble.mjs";
import { hourOf } from "./usage.mjs";

const KINDS = { p: "program", b: "board", o: "overlay" };
const SESSIONS_SHOWN = 200;
/** Each look downloads the records it asks for, and anybody can fill the log: the newest are read page by page, and no more than this. */
export const PAGE_OF_RECORDS = 5000;
export const RECORDS_AT_MOST = 20_000;
/** So many of one writer are counted and listed, the newest: one alone cannot push the others out. */
export const OF_ONE_WRITER = 200;
/** What a program writes as callsign while the game has not named the player yet. */
const UNNAMED = "?";

/**
 * Whether the hub can have sent what the log claims. Google measures in another place and its figures
 * come minutes late, so a claim has some room.
 */
const canBe = (claimed, sent) => claimed <= sent * 1.5 + 5 * 1024 ** 2;

const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
/** Players write these: without the signs that turn or hide a text, as on the board. */
const text = (value) => cleanText(value, 40);
const lasted = (record) => count(record.t1 - record.t0);

/**
 * Returns `read(from)`: `{ records, cutAt }`, or null on a hub without a log. `records`: the newest that were last written at `from` or later;
 * `cutAt`: from that time back some may be missing, -Infinity when none is.
 */
export function createLog({ ask, baseUrl }) {
  async function page(from, to) {
    const query = new URLSearchParams({ orderBy: '"t1"', startAt: String(from), ...(to !== null && { endAt: String(to) }), limitToLast: String(PAGE_OF_RECORDS) });
    return Object.entries((await ask(`${baseUrl}/log.json?${query}`)) ?? {}).sort(([, a], [, b]) => b.t1 - a.t1);
  }
  return async function read(from) {
    if (!baseUrl) throw new Trouble("no-address");
    const found = new Map();
    const result = (cutAt) => ({ records: [...found.values()].slice(0, RECORDS_AT_MOST), cutAt });
    let to = null;
    let cutAt = -Infinity;
    try {
      while (found.size < RECORDS_AT_MOST) {
        const entries = await page(from, to);
        for (const [id, record] of entries) found.set(id, record);
        if (entries.length < PAGE_OF_RECORDS) return result(cutAt);
        // The next page begins with the last moment of this one, which may hold more records than fitted.
        const oldest = entries.at(-1)[1].t1;
        if (oldest !== (to ?? entries[0][1].t1)) to = oldest;
        else {
          // A whole page of one moment, as one write makes it: what more there is of that moment cannot be asked for.
          cutAt = Math.max(cutAt, oldest);
          to = oldest - 1;
        }
        if (to < from) return result(cutAt);
      }
      return result(Math.max(cutAt, [...found.values()][RECORDS_AT_MOST - 1].t1));
    } catch (error) {
      // The hub turns this query away while its rules have no index for /log.
      if (error.kind === "not-taken") return null;
      throw error;
    }
  };
}

/** False for a record that claims more than the hub sent, by Google's hours, while it ran. */
function isBelievable(record, bytesByHour) {
  const [first, last] = [hourOf(record.t0), hourOf(record.t1)];
  let sent = 0;
  for (const [hour, bytes] of bytesByHour) if (hour >= first && hour <= last) sent += bytes;
  return canBe(count(record.rx), sent);
}

/**
 * The records from `from` on, added up by player and listed one by one. `google` is what Google
 * reports, { bytes, usd } of the span and `hours`, all the bytes it has by hour, or null when that is
 * not known. The shares are shares of the span's bytes, and `rest` is what they hold beyond the log.
 * A record is its writer's own claim: one that cannot be true is listed and not counted, and of one writer only the newest are either.
 * Which player a board belongs to is a claim too: `claimedBytes` is what boards say that they downloaded for that player. `opNames` holds the live ops' names by code.
 */
export function whoUsed(records, { from, google, opNames }) {
  const all = records.filter((record) => Object.hasOwn(KINDS, record?.k ?? "")
    && Number.isFinite(record.t0) && Number.isFinite(record.t1) && record.t1 >= from);
  const ofWriter = new Map();
  const inSpan = all.sort((a, b) => b.t1 - a.t1).filter(({ u }) => {
    ofWriter.set(u, (ofWriter.get(u) ?? 0) + 1);
    return ofWriter.get(u) <= OF_ONE_WRITER;
  });
  const busy = [...ofWriter.values()].filter((records) => records > OF_ONE_WRITER);

  // Every player with a program record, by id, with the last callsign that is a name.
  const callsigns = new Map();
  for (const { u, n } of inSpan.filter((record) => record.k === "p").sort((a, b) => a.t1 - b.t1)) {
    const name = text(n);
    const named = name && name !== UNNAMED;
    if (named || !callsigns.has(u)) callsigns.set(u, named ? name : UNNAMED);
  }
  // A program's record holds its player's id in `u`, a board's in `m`. Null is a watcher.
  const playerOf = ({ k, u, m }) => (k === "p" ? u : callsigns.has(m) ? m : null);
  const callsignOf = (record) => callsigns.get(playerOf(record)) ?? null;

  const believed = new Set(inSpan.filter((record) => !google || isBelievable(record, google.hours)));
  const inLog = [...believed].reduce((sum, record) => sum + count(record.rx), 0);
  // While the log is ahead of Google's figures the shares are of the log. Too far ahead is not late
  // figures but records that claim too much together: then `tooMuch` says so.
  const whole = google && Math.max(google.bytes, inLog);
  const withShare = (line) => {
    const share = whole === null ? null : whole > 0 ? line.bytes / whole : 0;
    return { ...line, share, usd: google && share * google.usd };
  };
  const people = new Map();
  for (const record of believed) {
    const player = playerOf(record);
    const person = people.get(player) ?? { callsign: callsignOf(record), sharingMs: 0, boardMs: 0, bytes: 0, claimedBytes: 0 };
    person[record.k === "p" ? "sharingMs" : "boardMs"] += lasted(record);
    person.bytes += count(record.rx);
    if (record.k !== "p" && player !== null) person.claimedBytes += count(record.rx);
    people.set(player, person);
  }

  return {
    people: [...people.values()].map(withShare).sort((a, b) => (a.callsign === null) - (b.callsign === null)
      || b.bytes - a.bytes || a.callsign.localeCompare(b.callsign)),
    rest: google && withShare({ bytes: whole - inLog }),
    count: inSpan.length,
    tooMuch: google !== null && !canBe(inLog, google.bytes),
    leftOut: inSpan.length - believed.size,
    crowd: { records: all.length - inSpan.length, writers: busy.length },
    sessions: inSpan.sort((a, b) => b.t0 - a.t0).slice(0, SESSIONS_SHOWN).map((record) => ({
      start: record.t0,
      ms: lasted(record),
      kind: KINDS[record.k],
      callsign: callsignOf(record),
      claimed: record.k !== "p" && playerOf(record) !== null,
      op: opNames.get(record.op) ?? "",
      version: text(record.v),
      bytes: count(record.rx),
      counted: believed.has(record),
    })),
  };
}
