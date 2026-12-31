import { test } from "node:test";
import assert from "node:assert/strict";
import { SHAPES, casualties, cleanOp, companySummary, members, mission, opTree, readiness, ride, shards, squadMembers, unassigned } from "../op.js";
import { newDebrief, debriefStep, debriefSummary } from "../debrief.js";
import { ROLES, manned, sameArea, withYou } from "../logic.js";
import { DEMO_LOOP_SECS, DEMO_ME, demoOp } from "../demo.js";

const START = 1_800_000_000_000;
const SECONDS = [...Array(DEMO_LOOP_SECS).keys()];
const at = (shape, secs) => demoOp(shape, START + secs * 1000, START);
/** Every second of the loop as `{ secs, now, raw, op, views }`. */
const loop = (shape) => SECONDS.map((secs) => {
  const now = START + secs * 1000;
  const raw = at(shape, secs);
  const op = cleanOp(raw);
  return { secs, now, raw, op, views: members(op, now) };
});
const LOOPS = Object.fromEntries(SHAPES.map((shape) => [shape, loop(shape)]));
const everyMoment = (check) => {
  for (const shape of SHAPES) for (const moment of LOOPS[shape]) check(moment, shape, `${shape} at ${moment.secs} s`);
};
/** The keys of the contract: the rules of the database refuse any other. */
const SLOW = ["handle", "lvl", "hb", "st_at", "loco", "crew", "place", "ship", "veh", "shard", "ct", "qt", "jn", "jk", "in_game", "gl", "ch", "id", "seen", "ver", "op", "seat", "arm", "gs", "ld", "mm", "inj"];
const FAST = ["hp", "o2", "hr", "bt", "rad", "food", "water", "tox", "hull", "sh", "h2", "qf", "seen", "xt", "air", "atm", "g", "sf", "cm", "sv", "ping", "al"];

test("the demo writes only valid data: cleaning it changes nothing", () => {
  everyMoment(({ raw, op }, _shape, when) => {
    const { claims, slots, ...rest } = raw;
    assert.partialDeepStrictEqual(op, rest, when);
    // A claim counts as the page it names; the slots are the hub's own affair.
    assert.deepEqual(op.claims, Object.fromEntries(Object.entries(claims).map(([key, { by }]) => [key, by])), when);
    for (const [key, { by, slot }] of Object.entries(claims)) assert.equal(slots[by][slot], key, when);
    for (const key of ["units", "assign", "roster", "vitals"]) assert.deepEqual(Object.keys(op[key]).sort(), Object.keys(raw[key]).sort(), when);
    for (const record of Object.values(raw.roster)) assert.deepEqual(Object.keys(record).filter((key) => !SLOW.includes(key)), [], when);
    for (const record of Object.values(raw.vitals)) assert.deepEqual(Object.keys(record).filter((key) => !FAST.includes(key)), [], when);
    assert.equal(JSON.stringify(JSON.parse(JSON.stringify(raw))), JSON.stringify(raw), when);
  });
});

test("the largest ops of the demo: 8 squads, 6 platoons of 8, everyone somebody else, a leader for each", () => {
  for (const [script, platoons, squads] of [["full-platoon", 1, 8], ["full-company", 6, 48]]) {
    const raw = at(script, 28);
    const op = cleanOp(raw);
    const views = members(op, START + 28_000);
    const tree = opTree(op);
    assert.deepEqual([tree.platoons.length, tree.squads.length], [platoons, squads], script);
    for (const { id } of tree.squads) {
      const inside = views.filter(({ unit }) => unit === id);
      assert.ok(inside.length >= 7 && inside.length <= 9 && inside.filter(({ lead }) => lead === "squad").length === 1, `${script} ${id}`);
    }
    assert.equal(new Set(views.map(({ handle }) => handle)).size, views.length, script);
    assert.ok(companySummary(op, START + 28_000, null).platoons.every(({ leader }) => leader), script);
    for (const { jn } of Object.values(raw.roster)) if (jn) assert.match(jn, /^c-[A-Za-z0-9]{16}$/);
  }
});

test("the health step is the health in fifths, rounded up", () => {
  const seen = new Set();
  everyMoment(({ raw }, _shape, when) => {
    for (const [uid, { hb, lvl }] of Object.entries(raw.roster)) {
      if (hb === undefined) continue;
      assert.equal(hb, Math.ceil(raw.vitals[uid].hp / 20), `${when} ${uid}`);
      assert.equal(hb === 0, lvl === "down" || lvl === "dead", `${when} ${uid}`);
      seen.add(hb);
    }
  });
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3, 4, 5]);
});

test("values follow the wire contract: steps, levels, and vehicle values only from a pilot", () => {
  everyMoment(({ raw }, _shape, when) => {
    for (const [uid, record] of Object.entries(raw.roster)) {
      const fast = raw.vitals[uid];
      for (const key of ["food", "water", "sh", "h2", "qf"]) if (key in fast) assert.equal(fast[key] % 5, 0, `${when} ${uid} ${key}`);
      if ("bt" in fast) assert.equal((fast.bt * 2) % 1, 0, when);
      if ("rad" in fast) assert.ok(fast.rad > 0 && Number(fast.rad.toPrecision(2)) === fast.rad, when);
      const vehicle = [record.qt, fast.hull, fast.sh, fast.h2, fast.qf].some((value) => value !== undefined);
      assert.equal(vehicle, record.crew === "pilot", `${when} ${uid} vehicle values`);
      if (record.crew) assert.equal(record.loco, "seated", when);
      if (record.in_game === false) continue;
      const { hp } = fast;
      if (record.lvl !== "down" && record.lvl !== "dead") assert.equal(record.lvl, hp < 20 ? "crit" : hp < 40 ? "low" : "up", `${when} ${uid}`);
      if (record.st_at !== undefined) assert.ok(record.st_at <= raw.vitals[DEMO_ME].seen, when);
    }
  });
});

test("the same moment always looks the same, and does not change within a second", () => {
  for (const shape of SHAPES) {
    assert.deepEqual(at(shape, 77), at(shape, 77));
    assert.deepEqual(demoOp(shape, START + 77_900, START), at(shape, 77));
    assert.deepEqual(cleanOp(at(shape, -30)).exists, true);
  }
});

test("sizes, squads, leaders and the viewer", () => {
  const sizes = { squad: [9], platoon: null, company: null };
  const squads = { squad: 1, platoon: 3, company: 6 };
  const platoons = { squad: 0, platoon: 1, company: 2 };
  const notConnected = { squad: 1, platoon: 2, company: 4 };
  everyMoment(({ raw, op, views, now }, shape, when) => {
    const tree = opTree(op);
    assert.deepEqual([tree.squads.length, tree.platoons.length], [squads[shape], platoons[shape]], when);
    const counts = tree.squads.map(({ id }) => squadMembers(op, id, now).length);
    if (sizes[shape]) assert.deepEqual(counts, sizes[shape], when);
    assert.ok(counts.every((n) => n >= 7 && n <= 9), when);
    for (const [uid, { unit }] of Object.entries(raw.assign)) assert.ok(raw.units[unit] && raw.roster[uid], when);
    assert.equal(unassigned(op, now).length, shape === "squad" ? 0 : 1, when);
    for (const { id, title } of tree.squads) {
      assert.ok(title, when);
      assert.equal(squadMembers(op, id, now).filter(({ lead }) => lead === "squad").length, 1, when);
    }
    assert.equal(views.filter(({ lead }) => lead === "platoon").length, platoons[shape], when);
    assert.equal(views.filter(({ lead }) => lead === "company").length, shape === "company" ? 1 : 0, when);
    assert.equal(views.find(({ uid }) => uid === DEMO_ME).unit, "s1", when);
    assert.equal(views.filter(({ level }) => level === "offline").length, 1, when);
    assert.equal(views.filter(({ level }) => level === "notingame").length, notConnected[shape], when);
    assert.equal(Object.keys(raw.roster).length, views.length + 1, `${when}: one earlier identity, not shown`);
    assert.equal(shards(views).count, 2, when);
    const names = views.map(({ handle }) => handle);
    assert.equal(new Set(names).size, names.length, when);
    assert.ok(names.every((name) => /^[A-Z]+$/.test(name)), when);
  });
  const summary = companySummary(LOOPS.company[0].op, START, DEMO_ME);
  assert.ok(summary.leader && summary.platoons.every(({ leader }) => leader));
});

test("roles: one medic in each squad, a leader with a job, a mix in every op, and all eleven in the company", () => {
  const rolesIn = (views) => new Set(views.map(({ role }) => role));
  for (const shape of SHAPES) {
    const { op, views, now } = LOOPS[shape][0];
    for (const { id } of opTree(op).squads) {
      const roles = squadMembers(op, id, now).map(({ role }) => role);
      assert.equal(roles.filter((role) => role === "medic").length, 1, `${shape} ${id}`);
      assert.notEqual(squadMembers(op, id, now).find(({ lead }) => lead === "squad").role, "member", `${shape} ${id}`);
    }
    for (const role of ["pilot", "gunner", "marine", "engineer"]) assert.ok(rolesIn(views).has(role), `${shape} ${role}`);
  }
  for (const { role } of Object.values(LOOPS.company[0].raw.assign)) assert.ok(ROLES.includes(role), role);
  assert.deepEqual([...rolesIn(LOOPS.company[0].views)].sort(), [...ROLES].sort());
});

test("the company always has someone down", () => {
  for (const { views, op, secs } of LOOPS.company) {
    const { down } = casualties(views, op);
    assert.ok(down.length > 0, `${secs} s`);
    assert.ok(down.every(({ downSecs, squad, place }) => downSecs !== null && squad && place), `${secs} s`);
  }
});

test("everything the pages show happens within a loop, in every shape", () => {
  for (const shape of SHAPES) {
    const seen = { levels: new Set(), hazards: new Set(), kinds: new Set(), objectives: new Set(), heart: [] };
    for (const { op, views, now } of LOOPS[shape]) {
      for (const view of views) {
        seen.levels.add(view.level);
        for (const { mark } of view.hazards) seen.hazards.add(mark);
        if (["up", "low", "critical"].includes(view.level)) seen.heart.push(view.hr);
      }
      const first = views.filter(({ unit }) => unit === "s1");
      seen.kinds.add(readiness(first, views, now).kind);
      seen.objectives.add(mission(first, { meUid: DEMO_ME })?.objective);
      const contract = mission(first, { meUid: DEMO_ME });
      assert.ok(contract.endsAt > now && contract.total > 0 && contract.done <= contract.total);
      const bar = ride(first, views, DEMO_ME, now);
      if (bar.ship && bar.aboard > 3) assert.ok(bar.pilot && bar.gunners.length === 1 && bar.hull && bar.quantum, op.meta.shape);
    }
    assert.deepEqual(["up", "low", "critical", "down", "dead"].filter((level) => !seen.levels.has(level)), [], shape);
    assert.deepEqual(["O2", "RAD", "COLD", "WATER"].filter((mark) => !seen.hazards.has(mark)), [], shape);
    assert.deepEqual(["ON FOOT", "AT SHIP", "ABOARD", "SPOOLING", "QUANTUM"].filter((kind) => !seen.kinds.has(kind)), [], shape);
    assert.ok(seen.objectives.size >= 5, shape);
    assert.ok(Math.min(...seen.heart) >= 50 && Math.min(...seen.heart) <= 65, `${shape}: at rest ${Math.min(...seen.heart)}`);
    assert.ok(Math.max(...seen.heart) >= 140 && Math.max(...seen.heart) <= 165, `${shape}: under fire ${Math.max(...seen.heart)}`);
  }
});

test("each way of being with a ship, and near you, happens in every shape", () => {
  for (const shape of SHAPES) {
    const seen = new Set();
    for (const { views, secs, now } of LOOPS[shape]) {
      const me = views.find(({ uid }) => uid === DEMO_ME);
      for (const view of views.filter(({ unit, live, uid }) => unit === "s1" && live && uid !== DEMO_ME)) {
        seen.add(view.where.text.split(" ")[0]);
        const flown = manned(view.ship, views);
        if (view.where.text.startsWith("ABOARD") && !["SPOOLING", "QUANTUM"].includes(readiness([view], views, now).kind)) seen.add("aboard without quantum");
        if (view.where.text.startsWith("AT ")) assert.equal(flown, false, `${shape} at ${secs} s: ${view.handle}`);
        if (sameArea(me, view) && !view.ship) seen.add("same area");
        if (!withYou(me, view)) continue;
        seen.add("with you");
        assert.ok(me.ship && me.ship === view.ship, `${shape} at ${secs} s: ${view.handle}`);
      }
    }
    assert.deepEqual(["SEATED", "ABOARD", "aboard without quantum", "AT", "same area", "with you"].filter((each) => !seen.has(each)), [], shape);
  }
});

test("RAD shows at some moments and not at most", () => {
  for (const shape of SHAPES) {
    const share = LOOPS[shape].filter(({ views }) => views.some(({ unit, hazards }) => unit === "s1" && hazards.some(({ mark }) => mark === "RAD"))).length / SECONDS.length;
    assert.ok(share > 0.05 && share < 0.35, `${shape}: ${share}`);
  }
});

test("a contract title carries a tag in square brackets", () => {
  const titles = new Set(LOOPS.squad.flatMap(({ raw }) => Object.values(raw.roster).map(({ ct }) => ct?.t)));
  assert.ok([...titles].some((title) => /\[\d+ REP\]$/.test(title)));
});

test("the ETA counts down to the arrival", () => {
  const etas = LOOPS.squad.map(({ views, now }) => readiness(views, views, now)).filter(({ kind }) => kind === "QUANTUM");
  assert.ok(etas.length > 20);
  etas.slice(1).forEach(({ etaSecs }, i) => assert.ok(etaSecs === etas[i].etaSecs - 1 || etas[i].etaSecs <= 1));
  assert.ok(etas.every(({ dest }) => dest));
});

test("one squad of a platoon is split the whole time", () => {
  for (const shape of ["platoon", "company"]) {
    for (const { op, views, now, secs } of LOOPS[shape]) {
      assert.equal(readiness(squadMembers(op, "s2", now), views, now).kind, "SPLIT", `${shape} ${secs} s`);
    }
  }
});

test("the loop closes: a loop later everything is as it was", () => {
  const seen = (shape, secs) => members(cleanOp(at(shape, secs)), START + secs * 1000).map(({ ct, qt, inj, hazards, ...view }) =>
    ({ ...view, inj: inj.map(({ at: _, ...injury }) => injury), hazards: hazards.map(({ mark, tone }) => [mark, tone]), ct: { ...ct, id: undefined, end: undefined }, qt: { ...qt, eta: undefined } }));
  for (const shape of SHAPES) for (const secs of [0, 33, 87]) assert.deepEqual(seen(shape, secs), seen(shape, secs + DEMO_LOOP_SECS), `${shape} ${secs}`);
});

test("nobody's health or place jumps from one turn to the next", () => {
  for (const secs of [DEMO_LOOP_SECS / 2, DEMO_LOOP_SECS]) {
    const [before, after] = [at("squad", secs - 1), at("squad", secs)];
    for (const uid of Object.keys(before.roster)) {
      assert.ok(Math.abs((before.vitals[uid].hp ?? 0) - (after.vitals[uid].hp ?? 0)) <= 12, uid);
      assert.deepEqual(before.roster[uid].place, after.roster[uid].place, uid);
    }
  }
});

test("the debrief of a demo loop has downs, a death and objectives", () => {
  let state = newDebrief(START);
  for (const { op, now } of LOOPS.squad) state = debriefStep(state, op, now);
  const { rows, events } = debriefSummary(state, START + DEMO_LOOP_SECS * 1000);
  const kinds = new Set(events.map(({ kind }) => kind));
  assert.deepEqual([...kinds].sort(), ["complete", "dead", "down", "objective", "up"]);
  assert.ok(rows.length >= 3 && events.length < 40, `${rows.length} rows, ${events.length} events`);
});

test("every reason for not being in game is in the company", () => {
  const { views } = LOOPS.company[0];
  assert.deepEqual(views.map(({ gl }) => gl).filter(Boolean).sort(), ["nogame", "notel", "refused", "wait"]);
});
