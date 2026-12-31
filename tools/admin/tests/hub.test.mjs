import { test } from "node:test";
import assert from "node:assert/strict";
import { OPS_AT_MOST, createHub } from "../hub.mjs";

const MINUTE = 60 * 1000;
const NOW = Date.parse("2026-12-24T20:00:00Z");
const [A, B, C] = ["AAAAAAAAAAA1", "BBBBBBBBBBB2", "CCCCCCCCCCC3"];

function hubOf(ops, log = null) {
  const asked = [];
  const ask = async (address) => {
    const url = new URL(address);
    asked.push(url.pathname + url.search);
    let value = { ops, log };
    for (const key of url.pathname.replace(".json", "").split("/").filter(Boolean)) value = value?.[key] ?? null;
    return value;
  };
  return { asked, look: createHub({ ask, baseUrl: "http://127.0.0.1" }) };
}
const player = (handle, age, ver = "0.2.5") => ({ handle, ver, seen: NOW - age, place: ["secret place"] });

test("an op is live while somebody's record is younger than six minutes", async () => {
  const { look } = hubOf({
    [A]: { meta: { name: "Sim One", shape: "platoon", created: NOW - 90 * MINUTE }, roster: {
      u1: player("SIM BRAVO", 6 * MINUTE - 1), u2: player("SIM ALPHA", 0), u3: player("SIM GONE", 6 * MINUTE),
    } },
    [B]: { meta: { name: "Sim Two" }, roster: { u4: player("SIM OLD", 60 * MINUTE) } },
    [C]: { meta: { name: "Sim Three" } },
    "not-a-code": { roster: { u1: player("SIM X", 0) } },
  });
  const { live, sharing, idle } = await look(NOW);
  assert.equal(sharing, 2);
  assert.equal(idle, 2);
  assert.equal(live.length, 1);
  assert.deepEqual([live[0].name, live[0].shape, live[0].created], ["Sim One", "platoon", NOW - 90 * MINUTE]);
  assert.deepEqual(live[0].players.map((p) => [p.callsign, p.version]), [["SIM ALPHA", "0.2.5"], ["SIM BRAVO", "0.2.5"]]);
  assert.ok(!JSON.stringify(live).includes("secret"), "only what the page shows leaves the reader");
});

test("a player in two ops counts once", async () => {
  const { look } = hubOf({ [A]: { roster: { u1: player("SIM ALPHA", 0) } }, [B]: { roster: { u1: player("SIM ALPHA", 0) } } });
  const { live, sharing } = await look(NOW);
  assert.deepEqual([live.length, sharing], [2, 1]);
});

test("little is read: no roster of an empty op, no name of an idle one, never anything else", async () => {
  const { asked, look } = hubOf({
    [A]: { roster: { u1: player("SIM ALPHA", 0) }, vitals: { u1: {} } },
    [B]: { roster: { u1: player("SIM OLD", 60 * MINUTE) } },
    [C]: { meta: {} },
  });
  await look(NOW);
  assert.deepEqual(asked.sort(), [
    "/ops.json?shallow=true",
    `/ops/${A}/meta.json`, `/ops/${A}/roster.json`, `/ops/${A}/roster.json?shallow=true`,
    `/ops/${B}/roster.json`, `/ops/${B}/roster.json?shallow=true`,
    `/ops/${C}/roster.json?shallow=true`,
  ].sort());
});

test("how long somebody shares is exact only when the tool saw them come", async () => {
  const roster = { u1: player("SIM ALPHA", 0) };
  const { look } = hubOf({ [A]: { roster } });
  const times = async (now) => {
    for (const record of Object.values(roster)) record.seen = now;
    return (await look(now)).live[0].players.map((p) => [p.callsign, now - p.since, p.exact]);
  };
  assert.deepEqual(await times(NOW), [["SIM ALPHA", 0, false]]);
  roster.u2 = player("SIM BRAVO", 0);
  await times(NOW + MINUTE);
  assert.deepEqual(await times(NOW + 5 * MINUTE), [["SIM ALPHA", 5 * MINUTE, false], ["SIM BRAVO", 4 * MINUTE, true]]);
  assert.deepEqual(await times(NOW + 60 * MINUTE), [["SIM ALPHA", 0, false], ["SIM BRAVO", 0, false]],
    "nobody looked for an hour, so they may have left and come back");
});

test("an empty hub is no trouble", async () => {
  assert.deepEqual(await hubOf(undefined).look(NOW), { live: [], sharing: 0, idle: 0, notRead: 0 });
});

test("whoever floods the hub with ops does not choose what is seen: the ops in use by the log come first, and those that were live stay", async () => {
  const junk = (i) => `000000${String(i).padStart(6, "0")}`;
  const flood = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [junk(i), { meta: {} }]));
  const busy = (name) => ({ meta: { name }, roster: { u1: player(`SIM ${name}`, 0) } });
  // One writer's records are the newest, and name an op of their own each.
  const log = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`j${i}`, { u: "flooder", op: junk(999 - i), t1: NOW + i }]));
  const ops = { ...flood, [A]: busy("ALPHA"), [B]: busy("BRAVO") };
  const { look, asked } = hubOf(ops, { ...log, a: { u: "w1", op: A, t1: NOW - 9000 } });
  assert.deepEqual((await look(NOW)).live.map(({ code }) => code), [A], "nobody's record names the other one");
  ops[B].roster.u1.seen = NOW;
  const later = hubOf(ops, { ...log, a: { u: "w1", op: A, t1: NOW - 9000 }, b: { u: "w2", op: B, t1: NOW - 8000 } });
  assert.deepEqual((await later.look(NOW)).live.length, 2);
  assert.ok(asked.length <= 1 + 1 + OPS_AT_MOST + 2);
  // The log says nothing any more, and they are still looked at.
  const answers = { ops, log: { a: { u: "w1", op: A, t1: NOW } } };
  const look2 = createHub({ baseUrl: "http://127.0.0.1", ask: async (address) => new URL(address).pathname.replace(".json", "").split("/").filter(Boolean).reduce((value, key) => value?.[key] ?? null, answers) });
  assert.equal((await look2(NOW)).live.length, 1);
  answers.log = log;
  assert.equal((await look2(NOW + 1000)).live.length, 1);
});

test("a thousand ops that are all kept live, by a thousand writers, do not keep a real one off the page", async () => {
  const code = (i) => `0000000${String(i).padStart(5, "0")}`;
  const ops = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [code(i), { meta: {}, roster: { u: player("SIM FLOOD", 0) } }]));
  ops[B] = { meta: { name: "Real" }, roster: { u1: player("SIM ALPHA", 0) } };
  const { look, asked } = hubOf(ops, { real: { u: "w1", op: B, t1: NOW } });
  for (let i = 0; i < 4; i += 1) {
    const { live, notRead } = await look(NOW + i * MINUTE);
    assert.ok(live.some(({ name }) => name === "Real"), `look ${i}`);
    assert.deepEqual([live.length, notRead], [OPS_AT_MOST, 1001 - OPS_AT_MOST]);
  }
  assert.ok(asked.length < 4 * (2 + 3 * OPS_AT_MOST) + 1);
});

test("without a word from the log every op has its turn, and when somebody came is not known of one that was passed over", async () => {
  const code = (i) => `0000000${String(i).padStart(5, "0")}`;
  const ops = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [code(i), { meta: {}, roster: { u: player("SIM FLOOD", -10 * MINUTE) } }]));
  const { look } = hubOf(ops);
  const seen = new Set();
  let players = [];
  for (let i = 0; i < 5; i += 1) {
    const { live } = await look(NOW + i * MINUTE);
    for (const op of live) seen.add(op.code);
    players = live.flatMap((op) => op.players);
  }
  assert.equal(seen.size, 1000);
  assert.ok(players.every(({ exact }) => !exact));
});

test("a hub without a log is looked at all the same, and names lose the signs that turn or hide them", async () => {
  const ops = Object.fromEntries(Array.from({ length: OPS_AT_MOST + 5 }, (_, i) => [`AAAAAAAA${String(i).padStart(4, "0")}`, { meta: { name: "\u202EOP\u200B" }, roster: { u: player("\u202EEVE\n", 0) } }]));
  const { look } = hubOf(ops, null);
  const { live } = await look(NOW);
  assert.deepEqual([live.length, live[0].name, live[0].players[0].callsign], [OPS_AT_MOST, "OP", "EVE"]);
});

test("a hub flooded with ops is asked about a fixed number of them, and how many were left out is said", async () => {
  const code = (i) => `AAAAAAAA${String(i).padStart(4, "0")}`;
  const flood = (extra) => hubOf(Object.fromEntries(Array.from({ length: OPS_AT_MOST + extra }, (_, i) => [code(i), { meta: {} }])));
  const { asked, look } = flood(1000);
  assert.deepEqual(await look(NOW), { live: [], sharing: 0, idle: OPS_AT_MOST, notRead: 1000 });
  assert.equal(asked.length, 1 + 1 + OPS_AT_MOST, "the list, the newest usage records, and each op");
  assert.equal((await flood(0).look(NOW)).notRead, 0);
});
