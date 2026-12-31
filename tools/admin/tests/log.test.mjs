import { test } from "node:test";
import assert from "node:assert/strict";
import { OF_ONE_WRITER, PAGE_OF_RECORDS, RECORDS_AT_MOST, createLog, whoUsed } from "../log.mjs";
import { createState } from "../state.mjs";
import { Trouble } from "../trouble.mjs";
import { GB, SPANS, daysSince } from "../usage.mjs";
import { SETTINGS } from "./stand-in.mjs";

const MB = 1024 ** 2;
const MINUTE = 60 * 1000;
const NOW = Date.parse("2026-12-24T20:00:00Z");
const PACIFIC = "America/Los_Angeles";
const [A, B] = ["AAAAAAAAAAA1", "BBBBBBBBBBB2"];
const at = (text) => Date.parse(text);

/** A record of a session that ended `ago` minutes before now and lasted `long` minutes. */
const record = (k, ago, long, mb, more) => ({
  u: "writer", k, op: A, v: k === "p" ? "0.2.6" : "web",
  t0: NOW - (ago + long) * MINUTE, t1: NOW - ago * MINUTE, rx: mb * MB, ...more,
});
/** Google's bytes by hour: the same in each of the last twelve hours. */
const hourly = (mb) => new Map(Array.from({ length: 12 }, (_, i) => [NOW - i * 60 * MINUTE, mb * MB]));
const used = (records, more) => whoUsed(records, { from: NOW - 600 * MINUTE, google: { bytes: 200 * MB, usd: 4, hours: hourly(100) }, opNames: new Map([[A, "Sim Op"]]), ...more });

test("the spans begin at midnight in the billing time zone", () => {
  const spans = (now) => Object.values(SPANS).map((from) => new Date(from(at(now), PACIFIC)).toISOString());
  assert.deepEqual(spans("2026-12-24T07:59:59Z"), ["2026-12-23T08:00:00.000Z", "2026-12-17T08:00:00.000Z", "2026-12-01T08:00:00.000Z"]);
  assert.deepEqual(spans("2026-12-24T08:00:00Z").slice(0, 2), ["2026-12-24T08:00:00.000Z", "2026-12-18T08:00:00.000Z"]);
  assert.deepEqual(spans("2027-01-02T20:00:00Z").slice(1), ["2026-12-27T08:00:00.000Z", "2027-01-01T08:00:00.000Z"],
    "seven days reach into the month before");
  assert.equal(spans("2026-11-03T20:00:00Z")[1], "2026-10-28T07:00:00.000Z", "summer time ended on 1 November");
});

test("a span's cost is that of its own days, each with its free amount", () => {
  const over = SETTINGS.freeDownloadBytesPerDay + GB;
  const bytes = new Map([[at("2026-12-26T20:00:00Z"), over], [at("2026-12-27T20:00:00Z"), over], [at("2027-01-02T19:00:00Z"), MB]]);
  const now = at("2027-01-02T20:00:00Z");
  const days = daysSince(SPANS.week(now, PACIFIC), bytes, now, SETTINGS);
  assert.deepEqual([days.length, days[0].day, days.reduce((sum, day) => sum + day.usd, 0)], [7, "2026-12-27", 1]);
});

test("time, downloads and shares are added up by player, boards by the player they name", () => {
  const { people, rest, count } = used([
    record("p", 0, 60, 10, { u: "u1", n: "SIM ALPHA" }),
    record("p", 120, 30, 10, { u: "u1", n: "SIM ALPHA" }),
    record("b", 0, 45, 30, { m: "u1" }),
    record("o", 0, 15, 10, { m: "u1" }),
    record("p", 0, 20, 20, { u: "u2", n: "SIM BRAVO" }),
    record("b", 0, 10, 12, {}),
    record("b", 0, 5, 8, { m: "nobody-known" }),
  ]);
  assert.equal(count, 7);
  assert.deepEqual(people, [
    { callsign: "SIM ALPHA", sharingMs: 90 * MINUTE, boardMs: 60 * MINUTE, bytes: 60 * MB, claimedBytes: 40 * MB, share: 0.3, usd: 1.2 },
    { callsign: "SIM BRAVO", sharingMs: 20 * MINUTE, boardMs: 0, bytes: 20 * MB, claimedBytes: 0, share: 0.1, usd: 0.4 },
    { callsign: null, sharingMs: 0, boardMs: 15 * MINUTE, bytes: 20 * MB, claimedBytes: 0, share: 0.1, usd: 0.4 },
  ]);
  assert.deepEqual(rest, { bytes: 100 * MB, share: 0.5, usd: 2 }, "what Google counted beyond the log");
});

test("while Google's figures are behind the log nothing is left over and no share passes the whole", () => {
  for (const [mb, bytes] of [[1, 0], [10, 20 * MB]]) {
    const records = [record("p", 0, 5, 3 * mb, { u: "u1", n: "SIM ALPHA" }), record("b", 0, 5, mb, {})];
    const { people, rest } = used(records, { google: { bytes, usd: 4, hours: new Map([[NOW, bytes]]) } });
    assert.deepEqual(people.map((p) => [p.share, p.usd]), [[0.75, 3], [0.25, 1]]);
    assert.deepEqual(rest, { bytes: 0, share: 0, usd: 0 });
  }
});

test("a player who changed callsign is one line under the last one", () => {
  const { people, sessions } = used([
    record("p", 0, 10, 1, { u: "u1", n: "SIM NEW" }),
    record("p", 60, 10, 1, { u: "u1", n: "SIM OLD" }),
    record("b", 60, 10, 5, { m: "u1" }),
  ]);
  assert.deepEqual(people.map((p) => [p.callsign, p.bytes / MB]), [["SIM NEW", 7]]);
  assert.ok(sessions.every((session) => session.callsign === "SIM NEW"));
});

test("two players the game had not named yet are two lines, and so are two with the same callsign", () => {
  const { people } = used([
    record("p", 0, 10, 2, { u: "u1", n: "?" }),
    record("p", 0, 20, 1, { u: "u2", n: "?" }),
    record("p", 0, 30, 4, { u: "u3", n: "SIM ALPHA" }),
    record("p", 0, 40, 3, { u: "u4", n: "SIM ALPHA" }),
  ]);
  assert.deepEqual(people.map((p) => [p.callsign, p.sharingMs / MINUTE, p.bytes / MB]),
    [["SIM ALPHA", 30, 4], ["SIM ALPHA", 40, 3], ["?", 10, 2], ["?", 20, 1]]);
});

test("a player who was ? in one session has their name in all of them, whichever came first", () => {
  for (const [first, last] of [["?", "SIM ALPHA"], ["SIM ALPHA", "?"]]) {
    const { people, sessions } = used([
      record("p", 60, 10, 1, { u: "u1", n: first }),
      record("p", 0, 20, 1, { u: "u1", n: last }),
      record("b", 0, 30, 5, { m: "u1" }),
    ]);
    assert.deepEqual(people.map((p) => [p.callsign, p.sharingMs / MINUTE, p.boardMs / MINUTE, p.bytes / MB]), [["SIM ALPHA", 30, 30, 7]]);
    assert.deepEqual(sessions.map((session) => session.callsign), ["SIM ALPHA", "SIM ALPHA", "SIM ALPHA"]);
  }
});

test("a board of a player who is only ? is theirs, not a watcher's", () => {
  const { people, sessions } = used([
    record("p", 0, 10, 1, { u: "u1", n: "?" }),
    record("b", 0, 20, 5, { m: "u1" }),
    record("b", 0, 30, 2, {}),
  ]);
  assert.deepEqual(people.map((p) => [p.callsign, p.boardMs / MINUTE, p.bytes / MB]), [["?", 20, 6], [null, 30, 2]]);
  assert.deepEqual(sessions.map((session) => session.callsign), ["?", "?", null]);
  assert.doesNotMatch(JSON.stringify({ people, sessions }), /u1|writer/, "no id leaves");
});

test("a record counts when its last update is in the span, whenever it began", () => {
  const from = NOW - 60 * MINUTE;
  const { count, people } = used([
    record("p", 60, 300, 1, { u: "u1", n: "SIM ALPHA" }),
    record("p", 61, 10, 1, { u: "u2", n: "SIM BRAVO" }),
    record("b", 0, 10, 3, { m: "u2" }),
  ], { from });
  assert.equal(count, 2);
  assert.deepEqual(people.map((p) => [p.callsign, p.sharingMs / MINUTE]), [["SIM ALPHA", 300], [null, 0]],
    "a player with no program record in the span is not known");
});

test("nothing downloaded, no known cost and odd records do no harm", () => {
  const nothing = [record("p", 0, 5, 0, { u: "u1", n: "SIM ALPHA" })];
  const shares = ({ people: [{ share, usd }], rest }) => [share, usd, rest];
  assert.deepEqual(shares(used(nothing, { google: null })), [null, null, null]);
  assert.deepEqual(shares(used(nothing, { google: { bytes: 0, usd: 0, hours: new Map() } })), [0, 0, { bytes: 0, share: 0, usd: 0 }]);
  assert.deepEqual(used([null, 7, {}, { k: "x", t0: 1, t1: NOW }, { k: "p", t0: NOW, t1: "z" }]), {
    people: [], rest: { bytes: 200 * MB, share: 1, usd: 4 }, count: 0, tooMuch: false, leftOut: 0, crowd: { records: 0, writers: 0 }, sessions: [],
  });
});

test("a record that claims more than the hub sent is listed and adds nothing anywhere", () => {
  const real = [record("p", 0, 60, 20, { u: "u1", n: "SIM ALPHA" }), record("b", 0, 30, 30, { m: "u1" })];
  const junk = [
    record("p", 10, 5, 0, { u: "u2", n: "SIM JUNK", rx: 1e12 }),
    record("b", 10, 5, 0, { m: "u1", rx: 1e12 }),
  ];
  const { people, rest, count, leftOut, sessions } = used([...real, ...junk]);
  const clean = used(real);
  assert.deepEqual({ people, rest }, { people: clean.people, rest: clean.rest }, "sums, shares, cost and times are as without them");
  assert.deepEqual([people[0].share, rest.bytes], [0.25, 150 * MB], "the shares stay shares of Google's figure");
  assert.deepEqual([count, leftOut, clean.leftOut], [4, 2, 0]);
  assert.deepEqual(sessions.map((s) => [s.callsign, s.counted]),
    [["SIM JUNK", false], ["SIM ALPHA", false], ["SIM ALPHA", true], ["SIM ALPHA", true]]);
});

test("the bound is one and a half times the hours a record touches, plus 5 MB", () => {
  // 18:30 to 19:30 touches the hours that begin at 18:00 and 19:00: 40 MB, so up to 65 MB.
  const hours = new Map([[17, 500], [18, 10], [19, 30], [20, 500]].map(([hour, mb]) => [at(`2026-12-24T${hour}:00:00Z`), mb * MB]));
  const google = { bytes: 1040 * MB, usd: 0, hours };
  const leftOut = (rx, k = "p") => used([record(k, 30, 60, 0, { rx })], { google }).leftOut;
  assert.deepEqual([leftOut(65 * MB), leftOut(65 * MB + 1), leftOut(65 * MB + 1, "b")], [0, 1, 1]);
});

test("a record from before the hourly figures counts from where they begin", () => {
  const google = { bytes: 20 * MB, usd: 0, hours: new Map([[NOW - 60 * MINUTE, 10 * MB], [NOW, 10 * MB]]) };
  const leftOut = (mb) => used([record("p", 0, 100 * 24 * 60, mb, { u: "u1", n: "SIM ALPHA" })], { google }).leftOut;
  assert.deepEqual([leftOut(35), leftOut(36)], [0, 1]);
});

test("records that pass one by one but claim too much together are marked, and the shares are of the log", () => {
  const google = { bytes: 100 * MB, usd: 4, hours: new Map([[NOW, 100 * MB]]) };
  const junk = Array.from({ length: 40 }, (_, i) => record("p", 0, 5, 100, { u: `u${i}`, n: `SIM ${i}` }));
  const { people, rest, leftOut, tooMuch } = used(junk, { google });
  const total = (key) => people.reduce((sum, person) => sum + person[key], 0);
  assert.deepEqual([leftOut, tooMuch, rest], [0, true, { bytes: 0, share: 0, usd: 0 }]);
  assert.ok(Math.abs(total("share") - 1) < 1e-9 && Math.abs(total("usd") - 4) < 1e-9);
});

test("a log a little ahead of Google's late figures, or well below them, is not marked", () => {
  const marked = (...mbs) => used(mbs.map((mb) => record("b", 0, 5, mb, {})),
    { google: { bytes: 100 * MB, usd: 4, hours: new Map([[NOW, 100 * MB]]) } }).tooMuch;
  assert.deepEqual([marked(20), marked(60, 50), marked(100, 55), marked(100, 55, 1)], [false, false, false, true]);
});

test("without Google's figures nothing is left out or marked", () => {
  const { people, leftOut, tooMuch, sessions } = used([record("p", 0, 5, 0, { u: "u1", n: "SIM ALPHA", rx: 1e12 })], { google: null });
  assert.deepEqual([people[0].bytes, leftOut, tooMuch, sessions[0].counted], [1e12, 0, false, true]);
});

test("the sessions are the newest 200, with an op's name only while it is live and never its code", () => {
  const records = Array.from({ length: 205 }, (_, i) => record("b", i, 1, 1, { op: i % 2 ? A : B, u: `writer${i % 3}` }));
  const { sessions, count } = used([...records].reverse());
  assert.deepEqual([sessions.length, count], [200, 205]);
  assert.deepEqual(sessions[0], { start: NOW - MINUTE, ms: MINUTE, kind: "board", callsign: null, claimed: false, op: "", version: "web", bytes: MB, counted: true });
  assert.equal(sessions[1].op, "Sim Op");
  assert.ok(sessions.every((session, i) => i === 0 || session.start < sessions[i - 1].start));
  assert.doesNotMatch(JSON.stringify(sessions), new RegExp(`${A}|${B}|writer`));
});

/** A hub that holds these records, `{ t1, u }`, and answers a query as Firebase does. */
function logOf(records) {
  const asked = [];
  const read = createLog({ baseUrl: "http://127.0.0.1", ask: async (url) => {
    const query = new URL(url).searchParams;
    asked.push(url);
    const [from, to, most] = [Number(query.get("startAt")), Number(query.get("endAt") ?? Infinity), Number(query.get("limitToLast"))];
    return Object.fromEntries(Object.entries(records).filter(([, { t1 }]) => t1 >= from && t1 <= to).sort(([, a], [, b]) => a.t1 - b.t1).slice(-most));
  } });
  return { asked, read };
}
const many = (count, at = (i) => NOW - i, more = {}) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${more.u ?? "r"}${i}`, { t1: at(i), ...more }]));

test("the log is read backwards page by page, each record once, and says from where on some are missing", async () => {
  const small = logOf(many(10));
  assert.deepEqual([(await small.read(0)).cutAt, small.asked.length], [-Infinity, 1]);
  const two = logOf(many(PAGE_OF_RECORDS + 10, (i) => NOW - Math.floor(i / 3)));
  const both = await two.read(0);
  assert.deepEqual([both.records.length, new Set(both.records).size, both.cutAt, two.asked.length], [PAGE_OF_RECORDS + 10, PAGE_OF_RECORDS + 10, -Infinity, 2]);
  const flood = await logOf(many(RECORDS_AT_MOST + 10_000)).read(0);
  assert.deepEqual([flood.records.length, flood.cutAt], [RECORDS_AT_MOST, NOW - RECORDS_AT_MOST + 1]);
});

test("a flood written in one moment does not hide what came before it", async () => {
  const { records, cutAt } = await logOf({ ...many(12_000, () => NOW, { u: "eve" }), ...many(5, (i) => NOW - 1000 - i, { u: "w" }) }).read(0);
  assert.deepEqual([records.filter(({ u }) => u === "w").length, cutAt], [5, NOW]);
});

test("one writer who fills the log leaves everybody else in it, and what is left out is counted", () => {
  const flood = Array.from({ length: 1500 }, () => record("p", 0, 5, 0, { u: "eve", n: "SIM EVE" }));
  const { people, count, crowd, sessions } = used([...flood, record("p", 30, 60, 10, { u: "u1", n: "SIM ALPHA" })]);
  assert.deepEqual([crowd, count], [{ records: 1500 - OF_ONE_WRITER, writers: 1 }, OF_ONE_WRITER + 1]);
  assert.deepEqual(people.map(({ callsign, sharingMs }) => [callsign, sharingMs / MINUTE]), [["SIM ALPHA", 60], ["SIM EVE", 5 * OF_ONE_WRITER]]);
  assert.ok(sessions.length);
});

test("what a board says of its player is a claim, and a program's record is its writer's own", () => {
  const { people, sessions } = used([record("p", 0, 60, 10, { u: "u1", n: "\u202ESIM ALPHA\u200B" }), record("b", 0, 45, 30, { u: "eve", m: "u1" }), record("b", 0, 1, 5, { u: "eve" })]);
  assert.deepEqual(people.map(({ callsign, claimedBytes }) => [callsign, claimedBytes / MB]), [["SIM ALPHA", 30], [null, 0]]);
  assert.deepEqual(sessions.map(({ kind, claimed }) => [kind, claimed]).sort(), [["board", false], ["board", true], ["program", false]]);
});

test("the log is asked for by its last update; no records and no log are told apart", async () => {
  const asked = [];
  const reader = (answer) => createLog({ baseUrl: "http://127.0.0.1", ask: async (url) => { asked.push(url); return answer(); } });
  assert.deepEqual(await reader(() => null)(NOW), { records: [], cutAt: -Infinity });
  assert.deepEqual(asked, [`http://127.0.0.1/log.json?orderBy=%22t1%22&startAt=${NOW}&limitToLast=5000`]);
  assert.equal(await reader(() => { throw new Trouble("not-taken", "The hub"); })(NOW), null);
  await assert.rejects(reader(() => { throw new Trouble("refused", "The hub"); })(NOW), { kind: "refused" });
});

test("how often the log is downloaded: a short one every half minute, a long one every ten, one at its limit every hour or when the owner asks", async () => {
  const read = async (length, looks) => {
    let at = NOW;
    let reads = 0;
    const { who } = createState({
      now: () => at, settings: SETTINGS, hub: async () => ({ live: [] }), google: { downloads: async () => new Map(), boards: async () => ({ now: 0, peaks: new Map(), minutes: new Map() }), stored: async () => 0 },
      readLog: async () => { reads += 1; return { records: Array.from({ length }, () => record("b", 0, 1, 0)), cutAt: length === RECORDS_AT_MOST ? NOW : -Infinity }; },
    });
    const seen = [];
    for (const [minutes, span = "today", isAsked = false] of looks) {
      at = NOW + minutes * MINUTE;
      const { readAt } = await who(span, isAsked);
      seen.push([reads, readAt === undefined ? null : (readAt - NOW) / MINUTE]);
    }
    return seen;
  };
  assert.deepEqual((await read(10, [[0], [5], [11]])).map(([reads]) => reads), [1, 2, 3]);
  assert.deepEqual(await read(PAGE_OF_RECORDS, [[0], [5], [11]]), [[1, null], [1, null], [2, null]]);
  assert.deepEqual(await read(RECORDS_AT_MOST, [[0], [30], [31, "month"], [59], [60], [61, "today", true], [61.2, "today", true]]),
    [[1, 0], [1, 0], [1, 0], [1, 0], [2, 60], [3, 61], [3, 61]], "another span is no reason, and two presses are one");
});
