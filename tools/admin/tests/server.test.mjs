import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdmin, readDatabaseUrl, readProject, readSettings } from "../server.mjs";
import { SETTINGS, TOKEN, startStandIn } from "./stand-in.mjs";

const MB = 1024 ** 2;
const MINUTE = 60 * 1000;
const NOW = Date.parse("2026-12-24T20:30:20Z");
const CODE = "AAAAAAAAAAA1";

const world = () => ({
  // 1 MB a minute while two boards were open, 19:00 to 20:30, and one day over the free amount before.
  bytesAt: (minute) => {
    if (minute > Date.parse("2026-12-24T19:00:00Z") && minute <= NOW) return MB;
    return minute === Date.parse("2026-12-10T20:00:00Z") ? 360 * MB + 1024 * MB : 0;
  },
  boardsAt: (minute) => (minute > Date.parse("2026-12-24T19:00:00Z") && minute <= NOW ? 2 : 0),
  storedBytes: 5000,
  ops: { [CODE]: {
    meta: { name: "Sim Op", shape: "squad", created: NOW - 60 * MINUTE },
    roster: { u1: { handle: "SIM ALPHA", ver: "0.2.5", seen: NOW - MINUTE } },
  } },
});

async function start(t, { given = world(), ...options } = {}) {
  const other = await startStandIn(given);
  const said = [];
  const clock = { now: NOW };
  const server = createAdmin({
    settings: SETTINGS, project: "example", databaseUrl: other.address, monitoringUrl: other.address,
    getToken: async () => TOKEN, now: () => clock.now, log: (line) => said.push(line), ...options,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await other.stop();
  });
  const get = (path, { method = "GET", host = `127.0.0.1:${port}` } = {}) => new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path, method, headers: { Host: host } }, (response) => {
      let body = "";
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body }));
    }).on("error", reject).end();
  });
  const state = async () => JSON.parse((await get("/state.json")).body);
  const log = async (span) => JSON.parse((await get(`/log.json?span=${span}`)).body);
  const logReads = () => other.asked.filter((asked) => asked.path === "/log.json").map((asked) => new URLSearchParams(asked.query).get("startAt"));
  return { clock, get, log, logReads, other, port, said, state };
}

test("the page's figures come out of what Google and the hub say", async (t) => {
  const { state, other, said } = await start(t);
  const page = await state();
  assert.equal(page.downloads.today, 90 * MB);
  assert.equal(page.downloads.month, (90 + 360 + 1024) * MB);
  assert.equal(page.downloads.usd, 1);
  assert.equal(page.downloads.days.length, 24);
  assert.deepEqual(page.downloads.hours.slice(-3).map((hour) => hour.value), [0, 60 * MB, 30 * MB]);
  assert.equal(page.downloads.hours.length, 48);
  assert.deepEqual([page.boards.now, page.boards.peak], [2, 2]);
  assert.deepEqual(page.boards.hours.slice(-3).map((hour) => hour.value), [0, 2, 2]);
  assert.equal(page.perBoard.day.boardHours, 3);
  assert.equal(page.perBoard.day.bytes, 30 * MB);
  assert.equal(page.stored.bytes, 5000);
  assert.equal(page.hub.live[0].players[0].callsign, "SIM ALPHA");
  assert.ok(other.asked.every((asked) => asked.token === `Bearer ${TOKEN}` && asked.method === "GET"));
  assert.deepEqual(said, [], "nothing about players or ops is printed");
});

const logged = () => ({
  s1: { u: "u1", k: "p", op: CODE, n: "SIM ALPHA", v: "0.2.6", t0: NOW - 60 * MINUTE, t1: NOW, rx: 15 * MB, tx: MB },
  s2: { u: "w1", k: "b", op: CODE, m: "u1", v: "web", t0: NOW - 30 * MINUTE, t1: NOW, rx: 30 * MB },
  s3: { u: "w2", k: "o", op: "BBBBBBBBBBB2", v: "web", t0: Date.parse("2026-12-10T19:30:00Z"), t1: Date.parse("2026-12-10T21:00:00Z"), rx: 346 * MB },
});

test("who used how much: the span's records, the callsigns and the share of the cost", async (t) => {
  const { log, get, other, said } = await start(t, { given: { ...world(), log: logged() } });
  const today = await log("today");
  assert.deepEqual([today.span, today.from], ["today", Date.parse("2026-12-24T08:00:00Z")]);
  assert.deepEqual(today.people, [
    { callsign: "SIM ALPHA", sharingMs: 60 * MINUTE, boardMs: 30 * MINUTE, bytes: 45 * MB, claimedBytes: 30 * MB, share: 0.5, usd: 0 },
  ]);
  assert.deepEqual(today.rest, { bytes: 45 * MB, share: 0.5, usd: 0 });
  assert.deepEqual(today.sessions.map((s) => [s.kind, s.callsign, s.op]), [["board", "SIM ALPHA", "Sim Op"], ["program", "SIM ALPHA", "Sim Op"]]);
  const month = await log("month");
  // 1474 MB in the month, which cost $1.
  assert.deepEqual(month.people.map((p) => [p.callsign, p.share, p.usd]),
    [["SIM ALPHA", 45 / 1474, 45 / 1474], [null, 346 / 1474, 346 / 1474]]);
  assert.deepEqual(month.rest, { bytes: 1083 * MB, share: 1083 / 1474, usd: 1083 / 1474 });
  assert.equal(month.sessions[2].op, "");
  assert.doesNotMatch((await get("/log.json?span=month")).body, /AAAAAAAAAAA1|BBBBBBBBBBB2|"u1"|"w1"|stand-in-token/);
  assert.ok(other.asked.every((asked) => asked.token === `Bearer ${TOKEN}` && asked.method === "GET"));
  assert.deepEqual(said, [], "nothing about players or ops is printed");
});

test("a junk record is listed as not counted, and without Google's figures nothing is judged", async (t) => {
  const junk = { u: "u9", k: "p", op: CODE, n: "SIM JUNK", v: "0.2.6", t0: NOW - MINUTE, t1: NOW, rx: 1e12, tx: 0 };
  const given = { ...world(), log: { ...logged(), junk } };
  const { log, clock } = await start(t, { given });
  let today = await log("today");
  assert.deepEqual([today.leftOut, today.count, today.people.length, today.people[0].share], [1, 3, 1, 0.5]);
  assert.deepEqual(today.sessions.map((s) => [s.callsign, s.counted]), [["SIM JUNK", false], ["SIM ALPHA", true], ["SIM ALPHA", true]]);
  given.refuse = (path) => (path.startsWith("/v3/") ? 403 : 0);
  clock.now += MINUTE;
  today = await log("today");
  assert.deepEqual([today.leftOut, today.people.length, today.people[0].share], [0, 2, null]);
});

test("the log is read only when asked for, for the span shown, and not again within 30 seconds", async (t) => {
  const { log, logReads, state, clock } = await start(t, { given: { ...world(), log: logged() } });
  await state();
  assert.deepEqual(logReads(), []);
  await Promise.all([log("today"), log("today")]);
  assert.deepEqual(logReads(), [String(Date.parse("2026-12-24T08:00:00Z"))]);
  await log("month");
  await log("week");
  await log("today");
  assert.equal(logReads().length, 2, "the month holds the shorter spans");
  clock.now += 30 * 1000;
  await log("week");
  assert.deepEqual(logReads().slice(2), [String(Date.parse("2026-12-18T08:00:00Z"))]);
});

test("a hub without the log, an empty log and a hub that refuses each have their line or none", async (t) => {
  const given = world();
  const { log, state, clock, said } = await start(t, { given });
  assert.deepEqual(await log("today"), { span: "today", absent: "The usage log is not on this hub yet." });
  assert.equal((await state()).hub.sharing, 1, "the rest is untouched");
  assert.deepEqual(said, []);
  clock.now += MINUTE;
  given.log = null;
  assert.deepEqual((await log("today")).count, 0);
  clock.now += MINUTE;
  given.refuse = (path) => (path === "/log.json" ? 403 : 0);
  assert.match((await log("today")).trouble, /^The hub refused the request/);
});

test("without Google's figures the log is still there, only its shares are not", async (t) => {
  const given = { ...world(), log: logged(), refuse: (path) => (path.startsWith("/v3/") ? 403 : 0) };
  const { log } = await start(t, { given });
  const { people, rest } = await log("today");
  assert.deepEqual(people.map((p) => [p.callsign, p.bytes, p.share, p.usd]), [["SIM ALPHA", 45 * MB, null, null]]);
  assert.equal(rest, null);
});

test("only the three spans are answered", async (t) => {
  const { get, logReads } = await start(t);
  for (const query of ["", "?span=", "?span=year", "?span=toString"]) assert.equal((await get(`/log.json${query}`)).status, 400, query);
  assert.equal((await get("/log.json?span=today", { method: "POST" })).status, 405);
  assert.equal((await get("/log.json?span=today", { host: "evil.example" })).status, 403);
  assert.deepEqual(logReads(), []);
});

test("Google's figures come late: the last reading is still now, an old one is not", async (t) => {
  const given = world();
  const until = NOW - 5 * MINUTE;
  given.boardsAt = (minute) => (minute <= until && minute > until - 60 * MINUTE ? 3 : 0);
  const { state, clock } = await start(t, { given });
  assert.equal((await state()).boards.now, 3);
  clock.now = NOW + 10 * MINUTE;
  const later = await state();
  assert.deepEqual([later.boards.now, later.boards.peak], [0, 3]);
});

test("the first minute of an hour and of a month has figures too", async (t) => {
  const { state, clock } = await start(t);
  clock.now = Date.parse("2027-01-01T08:00:10Z");
  const page = await state();
  assert.deepEqual(page.downloads.days, [{ day: "2027-01-01", bytes: 0, usd: 0 }]);
  assert.equal(page.downloads.hours.length, 48);
});

test("nothing is read again within 30 seconds, however often the page asks", async (t) => {
  const { state, other, clock } = await start(t);
  await Promise.all([state(), state()]);
  const count = other.asked.length;
  clock.now += 29 * 1000;
  await state();
  assert.equal(other.asked.length, count);
  clock.now += 1000;
  await state();
  assert.ok(other.asked.length > count);
});

test("what cannot be read is one line, and the rest is shown", async (t) => {
  let refused = /\/ops/;
  const given = { ...world(), refuse: (path) => (refused.test(path) ? 403 : 0) };
  const { state, clock, said } = await start(t, { given });
  let page = await state();
  assert.deepEqual(Object.keys(page.hub), ["trouble"]);
  assert.equal(page.boards.now, 2);
  refused = /\/v3\//;
  clock.now += MINUTE;
  page = await state();
  assert.equal(page.hub.sharing, 1);
  for (const part of ["downloads", "boards", "stored", "perBoard"]) {
    assert.match(page[part].trouble, /^Google refused the request/);
  }
  assert.ok(said.length > 0);
  assert.ok(said.every((line) => !line.includes(CODE) && !line.includes(TOKEN)));
});

test("without a sign-in every part has its line, and nothing of the error is told", async (t) => {
  const { state, get } = await start(t, {
    getToken: async () => { throw new Error(`stack and ${TOKEN}`); },
  });
  const page = await state();
  for (const part of ["downloads", "boards", "stored", "hub"]) assert.ok(page[part].trouble);
  assert.doesNotMatch((await get("/state.json")).body, /stack|stand-in-token/);
});

test("nobody there and a missing address are both a line", async (t) => {
  const { state } = await start(t, { databaseUrl: null, monitoringUrl: "http://127.0.0.1:1" });
  const page = await state();
  assert.match(page.hub.trouble, /address was not found/);
  assert.equal(page.downloads.trouble, "Google did not answer.");
});

test("only GET, only this PC's names, and no other site", async (t) => {
  const { get, port } = await start(t);
  assert.equal((await get("/", { host: `localhost:${port}` })).status, 200);
  for (const host of ["evil.example", `evil.example:${port}`, "127.0.0.1", "127.0.0.1:1"]) {
    assert.equal((await get("/state.json", { host })).status, 403, host);
  }
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS", "HEAD"]) {
    assert.equal((await get("/state.json", { method })).status, 405, method);
  }
  const page = await get("/state.json");
  assert.equal(Object.keys(page.headers).find((name) => name.startsWith("access-control")), undefined);
  assert.match((await get("/")).headers["content-security-policy"], /default-src 'none'/);
});

test("the page's files are served and no others", async (t) => {
  const { get } = await start(t);
  for (const path of ["/", "/admin.js", "/admin.css", "/charts.js"]) assert.equal((await get(path)).status, 200);
  for (const path of ["/server.mjs", "/../server.mjs", "/admin.config.json", "/..%2f..%2f.firebaserc", "/toString"]) {
    assert.equal((await get(path)).status, 404, path);
  }
});

test("the files: the hub's address alone, the project and the settings", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "vt-admin-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const file = (text) => {
    const path = join(folder, "file.json");
    writeFileSync(path, text);
    return path;
  };
  const hub = (address) => readDatabaseUrl(file(JSON.stringify({ api_key: "not-a-key", database_url: address })));
  assert.equal(hub("https://example-default-rtdb.firebaseio.com/"), "https://example-default-rtdb.firebaseio.com");
  for (const address of ["http://example.firebaseio.com", "https://firebaseio.com.evil.example", "nonsense", 7]) {
    assert.equal(hub(address), null);
  }
  assert.equal(readDatabaseUrl(file("{ not json")), null);
  assert.equal(readDatabaseUrl(join(folder, "missing.json")), null);
  assert.equal(readProject(file('\uFEFF{"projects":{"default":"example"}}')), "example");
  assert.deepEqual(readSettings(new URL("../admin.config.json", import.meta.url)), { ...SETTINGS, port: 7750 });
  assert.throws(() => readSettings(file(JSON.stringify({ ...SETTINGS, budgetUsd: "20" }))), /budgetUsd/);
  assert.throws(() => readSettings(file(JSON.stringify({ ...SETTINGS, billingTimeZone: "Mars" }))), /billingTimeZone/);
});
