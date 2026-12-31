import { test } from "node:test";
import assert from "node:assert/strict";
import {
  JOIN_STEPS, LEAVE_LINK, SHAPES, SQUAD_NAMES, PLATOON_NAMES, newOpPlan, newCode, formatCode, parseCode, newNonce, isOwnNonce, freeSlot, parseOpHash, opHash,
  claimKey, joinLink, ownQuantum, shipAlert, inviteLinks, inviteText, platoonInvites, MESSAGE_LIMIT, cleanOp, opTree, members, squadMembers, unassigned, membersWithNonce, hazards,
  strength, mission, readiness, ride, rideInterest, casualties, shards, squadSummary, platoonSummary, companySummary,
  validView, defaultView, trail, vitalsInterest, leadChoices, leadStars, leadText, leadsToClear, movePatch, squadLeadButton, typedTitle, typedUnitName,
} from "../op.js";

const NOW = 1_800_000_000_000;
const CODE = "K7QM2XPA9RTD";
const SITE = "https://example.test";
const SHIP = "Anvil Carrack : PILOT";
const slow = (extra = {}) => ({ handle: "TESTPILOT", lvl: "up", in_game: true, seen: NOW - 1000, ...extra });
const fast = (extra = {}) => ({ hp: 100, seen: NOW - 1000, ...extra });

/** A clean op of the given shape; `people` is `{ uid: [slow, assign, fast] }`. */
function op(shape, people = {}, options = {}) {
  const pick = (index) => Object.fromEntries(Object.entries(people).filter(([, p]) => p[index]).map(([uid, p]) => [uid, p[index]]));
  return cleanOp({ ...newOpPlan(shape, options), roster: pick(0), assign: pick(1), vitals: pick(2) });
}
const viewOf = (record, vitals, now = NOW) => members(op("squad", { a: [record, null, vitals] }), now)[0];
/** Views of one squad; handles are the uids in capitals. */
const squad = (people) => members(op("squad", Object.fromEntries(Object.entries(people).map(([uid, [record, assign, vitals]]) =>
  [uid, [slow({ handle: uid.toUpperCase(), ...record }), assign, vitals]]))), NOW);
const handles = (views) => views.map((v) => v.handle);

// ---- creating and linking ----

test("newOpPlan: a squad op is one squad without a platoon", () => {
  assert.deepEqual(SHAPES, ["squad", "platoon", "company"]);
  assert.deepEqual(PLATOON_NAMES, ["1ST PLATOON", "2ND PLATOON", "3RD PLATOON", "4TH PLATOON", "5TH PLATOON", "6TH PLATOON"]);
  assert.deepEqual(newOpPlan("squad"), { meta: { shape: "squad" }, units: { s1: { kind: "squad", name: "ALPHA", order: 0 } } });
  assert.equal(newOpPlan("armada", null).meta.shape, "squad");
});

test("newOpPlan: a platoon has three squads by default", () => {
  assert.deepEqual(newOpPlan("platoon", { name: "" }), {
    meta: { shape: "platoon" },
    units: {
      p1: { kind: "platoon", name: "1ST PLATOON", order: 0 },
      s1: { kind: "squad", name: "ALPHA", parent: "p1", order: 0 },
      s2: { kind: "squad", name: "BRAVO", parent: "p1", order: 1 },
      s3: { kind: "squad", name: "CHARLIE", parent: "p1", order: 2 },
    },
  });
});

test("newOpPlan: company squads are numbered across the company, ordered within their platoon", () => {
  const { units } = newOpPlan("company");
  assert.deepEqual(Object.keys(units), ["p1", "s1", "s2", "s3", "p2", "s4", "s5", "s6"]);
  assert.deepEqual(units.s4, { kind: "squad", name: "DELTA", parent: "p2", order: 0 });
  assert.deepEqual(units.p2, { kind: "platoon", name: "2ND PLATOON", order: 1 });
});

test("the default names are those of the program: 26 letters, then numbers", () => {
  assert.equal(SQUAD_NAMES.join(" "), "ALPHA BRAVO CHARLIE DELTA ECHO FOXTROT GOLF HOTEL INDIA JULIETT KILO LIMA MIKE NOVEMBER OSCAR PAPA QUEBEC ROMEO SIERRA TANGO UNIFORM VICTOR WHISKEY XRAY YANKEE ZULU");
  const { units } = newOpPlan("company", { platoons: 6, squadsPerPlatoon: 8 });
  assert.deepEqual(["s10", "s24", "s26", "s27", "s28", "s48"].map((id) => units[id].name), ["JULIETT", "XRAY", "ZULU", "SQUAD 27", "SQUAD 28", "SQUAD 48"]);
  assert.deepEqual([units.p6.name, units.s48.parent, units.s48.order], ["6TH PLATOON", "p6", 7]);
  assert.equal(cleanOp({ meta: { shape: "company" }, units: { p1: {}, s27: { parent: "p1" } } }).units.s27.name, "SQUAD 27", "a unit without a name");
});

test("the largest op comes through the hub whole: units, places, views and links", () => {
  const plan = newOpPlan("company", { platoons: 6, squadsPerPlatoon: 8 });
  const clean = cleanOp({ ...plan, roster: { a: slow() }, assign: { a: { unit: "s48" } } });
  assert.deepEqual(opTree(clean).platoons.map(({ id, squads }) => [id, squads.length]), ["p1", "p2", "p3", "p4", "p5", "p6"].map((id) => [id, 8]));
  assert.equal(clean.assign.a.unit, "s48");
  for (const view of [{ kind: "platoon", id: "p6" }, { kind: "squad", id: "s48" }]) assert.deepEqual(validView(clean, view), view);
  assert.equal(inviteLinks(SITE, CODE, clean).squads.at(-1).link, `${SITE}/#r=${CODE}&u=s48`);
});

test("newOpPlan: 2 to 6 platoons, 2 to 8 squads in each", () => {
  const count = (options, shape = "company") => {
    const ids = Object.keys(newOpPlan(shape, options).units);
    return [ids.filter((id) => id[0] === "p").length, ids.filter((id) => id[0] === "s").length];
  };
  assert.deepEqual(count({ platoons: 5, squadsPerPlatoon: 9 }), [5, 40]);
  assert.deepEqual(count({ platoons: 6, squadsPerPlatoon: 8 }), [6, 48]);
  assert.deepEqual(count({ platoons: 7, squadsPerPlatoon: 9 }), [6, 48]);
  assert.deepEqual(count({ platoons: 1, squadsPerPlatoon: 0 }), [2, 4]);
  assert.deepEqual(count({ platoons: "x", squadsPerPlatoon: NaN }), [2, 6]);
  assert.deepEqual(count({ platoons: "3", squadsPerPlatoon: "4" }), [3, 12]);
  assert.deepEqual(count({ platoons: 4, squadsPerPlatoon: 8 }, "platoon"), [1, 8]);
  assert.deepEqual(count({ squadsPerPlatoon: 9 }, "platoon"), [1, 8]);
});

test("newOpPlan: names are cleaned, upper-cased and cut, and an empty one falls back", () => {
  const { meta, units } = newOpPlan("platoon", {
    name: ` night\u202E run ${"x".repeat(60)}`,
    squads: [{ name: "wolf\u0007", title: "heavy weapons" }, { name: " \n", title: "" }, { name: "ß".repeat(24), title: "t".repeat(50) }],
  });
  assert.ok(meta.name.startsWith("NIGHT RUN XXX"));
  assert.equal(meta.name.length, 40);
  assert.deepEqual(units.s1, { kind: "squad", name: "WOLF", title: "HEAVY WEAPONS", parent: "p1", order: 0 });
  assert.deepEqual(units.s2, { kind: "squad", name: "BRAVO", parent: "p1", order: 1 });
  assert.equal(units.s3.name.length, 24);
  assert.equal(units.s3.title.length, 40);
  assert.equal(newOpPlan("squad", { squads: [null] }).units.s1.name, "ALPHA");
  assert.equal(newOpPlan("squad", { squads: "junk" }).units.s1.name, "ALPHA");
  assert.equal(newOpPlan("squad", { squads: [{ name: `${"A".repeat(23)}😀` }] }).units.s1.name, "A".repeat(23), "no half character");
});

test("codes and nonces", () => {
  assert.equal(newCode([0, 1, 9, 10, 17, 18, 20, 22, 27, 31, 32, 4294967295]), "019AHJMPVZ0Z");
  assert.equal(parseCode(newCode([...Array(12).keys()])), "0123456789AB");
  assert.equal(formatCode(CODE), "K7QM-2XPA-9RTD");
  assert.equal(parseCode("k7qm-2xpa 9rtd"), CODE);
  assert.equal(parseCode("OIL0-0000-0000"), "011000000000");
  for (const wrong of ["U7QM-2XPA-9RTD", "K7QM-2XPA-9RT", "K7QM-2XPA-9RTDD", "K7QM/2XPA9RTD", "", undefined]) assert.equal(parseCode(wrong), null);
  assert.equal(newNonce([0, 25, 26, 51, 52, 61, 62, 0, 0, 0, 0, 0, 0, 0, 0, 1]), "c-AZaz09AAAAAAAAAB");
  assert.match(newNonce([...Array(16).keys()].map((i) => i * 7919)), /^c-[A-Za-z0-9]{16}$/);
  assert.deepEqual(["c-AZaz09AAAAAAAAAB", "AZaz09AAAAAAAAAB", "c-short", "C-AZaz09AAAAAAAAAB", "c-AZaz09AAAAAAAA-B", "c-AZaz09AAAAAAAAABC", "", undefined, 5].map(isOwnNonce), [true, ...Array(8).fill(false)]);
  assert.deepEqual([freeSlot(new Set()), freeSlot(new Set(["0", "2"]), new Set(["1"])), freeSlot(new Set(Array.from({ length: 50 }, (_, i) => String(i))))], ["0", "3", null]);
});

test("parseOpHash reads each part and turns malformed ones into null", () => {
  const none = { demo: null, given: false, code: null, unit: null, me: null, view: null };
  assert.deepEqual(parseOpHash(""), none);
  assert.deepEqual(parseOpHash(undefined), none);
  assert.deepEqual(parseOpHash("#r=nope&u=s49&me=a/b&v=p7"), { ...none, given: true });
  assert.deepEqual(parseOpHash("#r=%E0%A4%A&u=p1&v=s0&demo=armada"), { ...none, given: true });
  assert.deepEqual(parseOpHash(`#r=${CODE}&u=s48&me=abc_-1&v=co`),
    { demo: null, given: true, code: CODE, unit: "s48", me: "abc_-1", view: { kind: "company" } });
  assert.equal(parseOpHash("#demo").demo, "squad");
  assert.equal(parseOpHash("#demo=company").demo, "company");
});

test("opHash is the inverse of parseOpHash", () => {
  for (const view of [null, { kind: "company" }, { kind: "platoon", id: "p6" }, { kind: "squad", id: "s39" }]) {
    for (const [unit, me] of [[null, null], ["s3", null], [null, "u-1"], ["s48", "u_2"]]) {
      const link = { code: CODE, unit, me, view };
      assert.deepEqual(parseOpHash(opHash(link)), { demo: null, given: true, ...link });
    }
  }
  const demo = { demo: "company", view: { kind: "platoon", id: "p2" } };
  assert.equal(opHash(demo), "#demo=company&v=p2");
  assert.equal(opHash({}), "");
});

test("joinLink", () => {
  assert.equal(joinLink(CODE, "AbCd1234"), `versetak://join/${CODE}?n=AbCd1234`);
  assert.equal(joinLink(CODE), `versetak://join/${CODE}`);
  assert.equal(LEAVE_LINK, "versetak://leave");
});

test("inviteLinks and inviteText for each shape", () => {
  const platoon = op("platoon", {}, { name: "Night run", squadsPerPlatoon: 2, squads: [{ title: "heavy weapons" }] });
  const s1 = `${SITE}/#r=${CODE}&u=s1`;
  const s2 = `${SITE}/#r=${CODE}&u=s2`;
  assert.deepEqual(inviteLinks(`${SITE}/`, CODE, platoon), {
    general: `${SITE}/#r=${CODE}`,
    squads: [{ id: "s1", name: "ALPHA", title: "HEAVY WEAPONS", link: s1 }, { id: "s2", name: "BRAVO", title: "", link: s2 }],
  });
  assert.equal(inviteText(SITE, CODE, platoon), `NIGHT RUN\nK7QM-2XPA-9RTD\nALPHA (HEAVY WEAPONS): ${s1}\nBRAVO: <${s2}>\n\n${JOIN_STEPS}`);
  assert.equal(inviteText(SITE, CODE, op("squad")), `VerseTAK op\nK7QM-2XPA-9RTD\n${SITE}/#r=${CODE}\n\n${JOIN_STEPS}`);
  const company = inviteText(SITE, CODE, op("company")).split("\n");
  assert.equal(company.length, 8 + 1 + JOIN_STEPS.split("\n").length);
  assert.equal(company[7], `FOXTROT: <${SITE}/#r=${CODE}&u=s6>`);
});

test("JOIN_STEPS: the address is in angle brackets, so that a chat draws no card for it", () => {
  assert.equal(JOIN_STEPS, `How to join:
1. In Star Citizen: Options > Comms, FOIP, VR & Head Tracking > Game Telemetry = Yes. Then restart the game.
2. Get VerseTAK: <https://github.com/Deltawerks/versetak/releases/latest> - unzip, start versetak.exe (if Windows asks: More info > Run anyway).
3. Open your link, press SHARE MY STATUS, then Join.`);
});

test("inviteText: only the first link is plain, and inviteLinks has no brackets", () => {
  for (const [shape, links] of [["squad", 1], ["platoon", 3], ["company", 6]]) {
    const text = inviteText(SITE, CODE, op(shape));
    const addresses = text.match(/<?https?:\/\/[^\s>]+>?/g);
    assert.equal(addresses.length, links + 1, shape);
    assert.match(addresses[0], /^https:[^<>]+$/, shape);
    for (const address of addresses.slice(1)) assert.match(address, /^<[^<>]+>$/, shape);
    assert.doesNotMatch(JSON.stringify(inviteLinks(SITE, CODE, op(shape))), /[<>]/, shape);
  }
});

test("names in the invite text call nobody, link nowhere and change nothing around them, and the invite's own links stay exact", () => {
  const nasty = "@everyone https://evil.example";
  const clean = "@\u200Beveryone httpsevil.\u200Bexample";
  const hostile = (shape, options) => {
    const made = op(shape, {}, options);
    made.meta.name = nasty;
    made.units.s1.name = "[RED](http://x.example)";
    made.units.s1.title = "`**@here** <||x||>";
    return made;
  };
  const platoon = hostile("platoon", { squadsPerPlatoon: 2 });
  const [s1, s2] = ["s1", "s2"].map((id) => `${SITE}/#r=${CODE}&u=${id}`);
  assert.equal(inviteText(SITE, CODE, platoon), `${clean}\nK7QM-2XPA-9RTD\nREDhttpx.\u200Bexample (@\u200Bhere x): ${s1}\nBRAVO: <${s2}>\n\n${JOIN_STEPS}`);
  const addresses = (text) => text.match(/https?:\/\/[^\s>]+/g);
  assert.deepEqual(addresses(inviteText(SITE, CODE, platoon)), [s1, s2, "https://github.com/Deltawerks/versetak/releases/latest"]);
  assert.deepEqual([inviteLinks(SITE, CODE, platoon).squads[0].name, platoon.meta.name], ["[RED](http://x.example)", nasty], "the board shows them as they are");
  // One that is taken out leaves another behind.
  for (const name of [":::////x", ":<//x", ": //x".replace(" ", "*"), "::////", "@@[here]", "(((", "\u200B"]) {
    platoon.meta.name = name;
    const [first] = inviteText(SITE, CODE, platoon).split("\n");
    assert.doesNotMatch(first, /:\/\/|[<>[\]()*`|_~#\\]|[@/](?!\u200B)/, name);
    assert.ok(first, name);
  }
  platoon.units.s1.name = "***";
  platoon.units.s1.title = "<>";
  assert.ok(inviteText(SITE, CODE, platoon).includes(`\nALPHA: ${s1}\n`), "a name of which nothing is left");
  const company = hostile("company", { platoons: 6, squadsPerPlatoon: 8, squads: Array(48).fill({ title: "HEAVY WEAPONS" }) });
  company.units.p1.name = "@here [x]";
  const [part] = platoonInvites(SITE, CODE, company);
  assert.deepEqual([part.name, part.text.split("\n").slice(0, 2)], ["@here [x]", [clean, "@\u200Bhere x"]]);
});

test("a company whose invite is longer than one message has one for each platoon, and none of them is", () => {
  const live = "https://versetak-app.web.app";
  const longest = { name: "N".repeat(24), title: "T".repeat(40) };
  const company = (platoons, squadsPerPlatoon, squad) => op("company", {}, { name: "O".repeat(40), platoons, squadsPerPlatoon, squads: Array(48).fill(squad) });
  assert.equal(MESSAGE_LIMIT, 2000);
  for (const [shape, options] of [["squad"], ["platoon"], ["platoon", { squadsPerPlatoon: 8, squads: Array(8).fill(longest), name: "O".repeat(40) }], ["company"]]) {
    const small = op(shape, {}, options);
    assert.ok(inviteText(live, CODE, small).length <= MESSAGE_LIMIT, shape);
    assert.deepEqual(platoonInvites(live, CODE, small), [], shape);
  }
  assert.ok(inviteText(live, CODE, company(4, 8, {})).length > MESSAGE_LIMIT);
  for (const largest of [company(6, 8, { title: "HEAVY WEAPONS" }), company(6, 8, longest)]) {
    largest.units.p2.name = "P".repeat(24);
    const parts = platoonInvites(live, CODE, largest);
    assert.deepEqual(parts.map(({ name }) => name), ["1ST PLATOON", "P".repeat(24), "3RD PLATOON", "4TH PLATOON", "5TH PLATOON", "6TH PLATOON"]);
    parts.forEach(({ name, text }, p) => {
      assert.ok(text.length < MESSAGE_LIMIT, `${name}: ${text.length}`);
      assert.deepEqual(text.split("\n").slice(0, 3), ["O".repeat(40), name, "K7QM-2XPA-9RTD"]);
      assert.deepEqual([...text.matchAll(/&u=(s\d+)/g)].map(([, id]) => id), Array.from({ length: 8 }, (_, s) => `s${p * 8 + s + 1}`));
      assert.ok(text.endsWith(JOIN_STEPS));
    });
  }
});

// ---- reading ----

test("cleanOp never throws and says when there is no op", () => {
  for (const raw of [null, undefined, 3, "x", [], {}, { meta: "x" }, { meta: null, units: 4, assign: "y", roster: [], vitals: true }]) {
    const clean = cleanOp(raw);
    assert.equal(clean.exists, false);
    assert.deepEqual([clean.assign, clean.roster, clean.vitals], [{}, {}, {}]);
    assert.deepEqual(members(clean, NOW), []);
    assert.equal(squadSummary(clean, "s1", NOW, null).strength.text, "0/0");
    companySummary(clean, NOW, null);
  }
  assert.equal(cleanOp({ meta: {} }).exists, true);
});

test("cleanOp keeps the org an op runs under, its name and its tag, all three or none, and nothing it does not know", () => {
  const org = { org: "aaaaAAAA00001111", on: "Night Owls", ot: "NX7" };
  const read = (meta) => cleanOp({ meta: { shape: "squad", ...meta } }).meta;
  const { org: id, on, ot, ...rest } = read({ ...org, sponsor: "x" });
  assert.deepEqual([{ org: id, on, ot }, rest], [org, read({})]);
  for (const meta of [{ ...org, org: "short" }, { ...org, on: " " }, { ...org, ot: "nx7" }, { ...org, ot: undefined }, { org: org.org }, { org: 7, on: {}, ot: [] }]) assert.deepEqual(read(meta), read({}), JSON.stringify(meta));
  assert.ok(!["org", "on", "ot", "sponsor"].some((key) => key in read({ sponsor: "x" })));
});

test("newOpPlan: an op for an org says which, by its id, name and tag; without one it says nothing", () => {
  assert.deepEqual(newOpPlan("squad", { name: "raid", org: { id: "aaaaAAAA00001111", n: "Night Owls", tag: "NX7", r: "owner" } }).meta, { shape: "squad", name: "RAID", org: "aaaaAAAA00001111", on: "Night Owls", ot: "NX7" });
  for (const org of [null, undefined]) assert.deepEqual(newOpPlan("squad", { org }).meta, { shape: "squad" });
});

test("cleanOp: units", () => {
  const { units } = cleanOp({
    meta: { shape: "company", name: "\u202Eop\n" + "x".repeat(99) },
    units: {
      p1: { kind: "platoon", name: "ONE", order: 500 }, p7: { name: "NO" }, s49: { name: "NO" }, s50: { name: "NO" }, s0: { name: "NO" }, constructor: { name: "NO" },
      s1: { kind: "platoon", name: "A".repeat(90), title: "T".repeat(90), parent: "p1", order: -4 },
      s2: { name: 7, title: {}, parent: "p3", order: "1" }, s3: "text", s4: { parent: "s1" },
      p2: { name: "TWO", parent: "p1" },
    },
  });
  assert.deepEqual(Object.keys(units).sort(), ["p1", "p2", "s1", "s2", "s4"]);
  assert.deepEqual(units.p1, { id: "p1", kind: "platoon", name: "ONE", title: "", parent: null, order: 99 });
  assert.deepEqual(units.s1, { id: "s1", kind: "squad", name: "A".repeat(24), title: "T".repeat(40), parent: "p1", order: 0 });
  assert.deepEqual(units.s2, { id: "s2", kind: "squad", name: "BRAVO", title: "", parent: null, order: 0 });
  assert.equal(units.s4.parent, null);
  assert.equal(units.p2.parent, null);
});

test("cleanOp: an unknown shape is a squad op, which always has exactly the squad s1", () => {
  const clean = cleanOp({ meta: { shape: "fleet", name: 5 }, units: { p1: {}, s1: { name: "WOLF", parent: "p1" }, s2: {} } });
  assert.deepEqual([clean.meta.shape, clean.meta.name], ["squad", ""]);
  assert.deepEqual(clean.units, { s1: { id: "s1", kind: "squad", name: "WOLF", title: "", parent: null, order: 0 } });
  assert.equal(cleanOp({ meta: {} }).units.s1.name, "ALPHA");
});

test("cleanOp: assign", () => {
  const { assign } = cleanOp({
    ...newOpPlan("platoon"),
    assign: {
      a: { unit: "s2", role: "medic", lead: "platoon" }, b: { unit: "s9", role: "admiral", lead: "galaxy" },
      c: { unit: "p1" }, d: "s1", e: { unit: "constructor" }, f: { unit: ["s1"] },
    },
  });
  const none = { unit: null, role: "member", lead: null };
  assert.deepEqual(assign, { a: { unit: "s2", role: "medic", lead: "platoon" }, b: none, c: none, e: none, f: none });
});

test("cleanOp: the eleven roles are taken, and anything else is a teammate", () => {
  const read = (role) => cleanOp({ ...newOpPlan("squad"), assign: { a: { role } } }).assign.a.role;
  const known = ["member", "medic", "marine", "heavy", "sniper", "pilot", "copilot", "gunner", "engineer", "miner", "salvager"];
  assert.deepEqual(known.map(read), known);
  for (const odd of ["leader", "co-pilot", "Pilot", "pilot ", "boss", "", 7, null, ["pilot"], undefined]) assert.equal(read(odd), "member", String(odd));
});

test("cleanOp: the three leads are taken, and anything else is none", () => {
  const read = (lead) => cleanOp({ ...newOpPlan("company"), assign: { a: { lead } } }).assign.a.lead;
  assert.deepEqual(["squad", "platoon", "company"].map(read), ["squad", "platoon", "company"]);
  for (const odd of ["leader", "Squad", "squad ", "", 1, null, ["squad"], undefined]) assert.equal(read(odd), null, String(odd));
});

test("cleanOp: the slow record", () => {
  const { roster } = cleanOp({
    roster: {
      a: {
        handle: "<b>X</b>\u202E\u0007" + "y".repeat(50), lvl: "flying", st_at: "now", loco: "swim", crew: "cook",
        place: { 0: "Stanton", 2: 7, 3: "P".repeat(200) }, ship: "S".repeat(500), veh: "bike", shard: {},
        ct: { id: 4, t: "T".repeat(500), g: "G".repeat(500), o: "O".repeat(500), n: -4, m: 1e9, end: Infinity },
        qt: { n: "N".repeat(500), state: "warp", dest: 5, eta: "x" }, jn: "short", in_game: "no", seen: NOW, ver: "9".repeat(99), evil: 1,
      },
      b: "not a record", c: null, "bad uid": {}, d: { ct: { o: "no title" }, qt: { state: "idle" }, place: Array(20).fill("X"), jn: "Abcd_-12" },
    },
  });
  assert.deepEqual(Object.keys(roster), ["a", "d"]);
  const { a, d } = roster;
  assert.ok(a.handle.startsWith("<b>X</b>yy"));
  assert.equal(a.handle.length, 40);
  assert.deepEqual([a.lvl, a.st_at, a.loco, a.crew, a.veh, a.shard, a.jn, a.in_game], ["unknown", undefined, "unknown", undefined, undefined, "", "", true]);
  assert.deepEqual(a.place, ["Stanton", "P".repeat(80)]);
  assert.deepEqual([a.ship.length, a.ver.length, "evil" in a], [120, 20, false]);
  assert.deepEqual(a.ct, { id: "", t: "T".repeat(100), g: "G".repeat(80), o: "O".repeat(160), n: 0, m: 99, end: undefined });
  assert.deepEqual(a.qt, { n: "N".repeat(80), state: "off", dest: "", eta: undefined });
  assert.deepEqual([d.handle, d.ct, d.qt, d.place.length, d.jn], ["?", undefined, undefined, 8, "Abcd_-12"]);
});

test("the health step: a whole number from 0 to 5 reaches the member without the fast record, anything else is unknown", () => {
  const read = (hb) => viewOf(slow({ hb })).hb;
  for (const step of [0, 1, 2, 3, 4, 5]) assert.equal(read(step), step);
  for (const odd of [-1, 6, 2.5, "3", true, null, NaN, Infinity, [3], {}, undefined]) assert.equal(read(odd), undefined, String(odd));
});

/** The keys of the fast record that program 0.2.2 added, while nobody sends them. */
const NO_NEW_FAST = Object.fromEntries(["xt", "air", "atm", "g", "sf", "cm", "sv", "ping", "al", "drop"].map((key) => [key, undefined]));

test("cleanOp: the fast record", () => {
  const { vitals } = cleanOp({
    vitals: {
      a: { hp: 250, o2: "9", hr: 72.6, bt: -4, rad: 1e12, food: -1, water: 200, tox: 7, hull: NaN, sh: 101, h2: 5, qf: null, seen: NOW },
      b: { hp: 5 }, c: 4,
    },
  });
  assert.deepEqual(vitals, {
    a: { hp: 100, o2: undefined, hr: 73, bt: 0, rad: 1_000_000, food: 0, water: 100, tox: undefined, hull: undefined, sh: 100, h2: 5, qf: undefined, seen: NOW, ...NO_NEW_FAST },
  }, "a record that does not say when it was written is not used");
});

test("opTree: platoons and squads in order, squads without a platoon last", () => {
  const ids = (list) => list.map((unit) => unit.id);
  const tree = opTree(cleanOp({
    meta: { shape: "company" },
    units: { p1: { order: 1 }, p2: { order: 0 }, s10: { parent: "p1", order: 0 }, s2: { parent: "p1", order: 0 }, s1: { parent: "p1", order: 3 }, s3: { parent: "p2" }, s4: {} },
  }));
  assert.deepEqual(ids(tree.platoons), ["p2", "p1"]);
  assert.deepEqual(ids(tree.platoons[1].squads), ["s2", "s10", "s1"]);
  assert.deepEqual(ids(tree.squads), ["s3", "s2", "s10", "s1", "s4"]);
  assert.deepEqual(ids(tree.loose), ["s4"]);
  const single = opTree(op("squad"));
  assert.deepEqual([single.platoons, ids(single.squads)], [[], ["s1"]]);
});

// ---- members ----

test("levels come from the slow record", () => {
  const level = (extra) => viewOf(slow(extra)).level;
  for (const lvl of ["up", "low", "down", "dead", "unknown"]) assert.equal(level({ lvl }), lvl);
  assert.equal(level({ lvl: "crit" }), "critical");
  assert.equal(level({ lvl: "down", in_game: false }), "notingame");
  assert.equal(viewOf(slow({ in_game: false })).live, false);
  assert.equal(viewOf(slow({ lvl: "dead" })).live, true);
});

test("offline after 25 s with the fast record, 150 s without; hidden after 10 minutes", () => {
  const at = (secs, extra) => slow({ seen: NOW - secs * 1000, ...extra });
  assert.equal(viewOf(at(150)).level, "up");
  assert.equal(viewOf(at(150.001)).level, "offline");
  assert.equal(viewOf(at(150.001, { in_game: false })).level, "offline");
  assert.equal(viewOf(at(25), fast({ seen: NOW - 60_000 })).level, "up", "the newest of the two counts");
  assert.equal(viewOf(at(60), fast({ seen: NOW - 25_000 })).level, "up");
  assert.equal(viewOf(at(60), fast({ seen: NOW - 25_001 })).level, "offline");
  assert.equal(viewOf(at(60), fast({ seen: NOW - 30_000 })).seenSecs, 30);
  assert.equal(viewOf(at(600)).level, "offline");
  assert.equal(viewOf(at(600.001)), undefined);
  assert.equal(viewOf(slow({ seen: undefined })), undefined);
  assert.equal(viewOf(at(-9)).seenSecs, 0);
});

test("downSecs only while down with a known start", () => {
  assert.equal(viewOf(slow({ lvl: "down", st_at: NOW - 42_900 })).downSecs, 42);
  assert.equal(viewOf(slow({ lvl: "down", st_at: NOW })).downSecs, 0);
  assert.equal(viewOf(slow({ lvl: "down" })).downSecs, null);
  assert.equal(viewOf(slow({ st_at: NOW - 42_000 })).downSecs, null);
});

test("members: fixed order, squad, role, and the facts a page needs", () => {
  const platoon = op("platoon", {
    u3: [slow({ handle: "bravo" })], u2: [slow({ handle: "Alpha" }), { unit: "s2", role: "pilot", lead: "platoon" }],
    u1: [slow({ handle: "alpha", ship: SHIP, loco: "seated", crew: "gunner" }), { unit: "s1" }, fast({ hp: 55, o2: 5, hr: 120 })],
  });
  const views = members(platoon, NOW);
  assert.deepEqual(views.map((v) => v.uid), ["u1", "u2", "u3"]);
  assert.deepEqual(views.map((v) => [v.unit, v.role, v.lead]), [["s1", "member", null], ["s2", "pilot", "platoon"], [null, "member", null]]);
  const [first, second] = views;
  assert.deepEqual(first.where, { text: "SEATED · Anvil Carrack", owner: "PILOT" });
  assert.deepEqual([first.hasVitals, first.hp, first.o2, first.hr, first.crew], [true, 55, 5, 120, "gunner"]);
  assert.deepEqual(first.hazards, [{ mark: "O2", tone: "bad", value: 5 }]);
  assert.deepEqual([second.hasVitals, second.hp, second.hazards], [false, undefined, []]);
  assert.deepEqual(squadMembers(platoon, "s2", NOW).map((v) => v.uid), ["u2"]);
  assert.deepEqual(unassigned(platoon, NOW).map((v) => v.uid), ["u3"]);
});

test("why the game is not connected: known reasons, a short install name, a new identity", () => {
  const read = (extra) => {
    const { gl, ch, id } = cleanOp({ roster: { a: slow(extra) } }).roster.a;
    return [gl, ch, id];
  };
  for (const gl of ["wait", "notel", "refused", "nogame"]) assert.deepEqual(read({ gl, ch: "HOTFIX", id: "new" }), [gl, "HOTFIX", "new"]);
  assert.deepEqual(read({}), [undefined, "", undefined]);
  assert.deepEqual(read({ gl: "constructor", ch: 7, id: "old" }), [undefined, "", undefined]);
  assert.deepEqual(read({ gl: ["wait"], ch: ` ptu\u202E${"x".repeat(40)}`, id: true }), [undefined, `PTU${"X".repeat(21)}`, undefined]);
  const view = viewOf(slow({ in_game: false, gl: "wait", ch: "PTU" }));
  assert.deepEqual([view.level, view.gl, view.ch], ["notingame", "wait", "PTU"]);
});

/** A member of s1 whose slow record is `secs` old. */
const aged = (secs, handle, extra, vitals) => [slow({ handle, seen: NOW - secs * 1000, ...extra }), { unit: "s1" }, vitals];
const uidsOf = (views) => views.map(({ uid }) => uid);

const [LINK, LINK_2, LINK_OTHER] = ["c-aaaaaaaaaaaaaaaa", "c-bbbbbbbbbbbbbbbb", "c-cccccccccccccccc"];
/** The same op when everyone in it joined by the links of one page, which says that it acts for this one. */
function tied(op, uid, links = {}) {
  for (const [id, record] of Object.entries(op.roster)) record.jn = links[id] ?? LINK;
  Object.assign(op.claims, { [claimKey(LINK)]: "page", [claimKey(LINK_2)]: "page", [claimKey(LINK_OTHER)]: "other" });
  if (uid) op.pages.page = uid;
  return op;
}

test("a stranger who takes a silent player's callsign, and their link too, does not make their row go", () => {
  const shown = (uid, links, secs = 200) => members(tied(op("platoon", { victim: aged(secs, "KESTREL"), eve: aged(1, "KESTREL", { id: "new" }) }), uid, links), NOW).map((view) => [view.uid, view.level]);
  const both = [["eve", "up"], ["victim", "offline"]];
  assert.deepEqual(shown("victim", { eve: LINK_OTHER }), both, "their own link");
  assert.deepEqual(shown("victim", { eve: "" }), both, "none");
  assert.deepEqual(shown("victim"), both, "the victim's link, copied from their record");
  assert.deepEqual(shown(null), both, "and when the victim's page says nothing");
  assert.deepEqual(shown("victim", { eve: LINK_OTHER }, 601), [["eve", "up"]], "gone after ten minutes, as anybody");
  const copied = tied(op("platoon", { victim: aged(200, "KESTREL"), eve: aged(1, "KESTREL", { id: "new" }) }), "victim", { eve: LINK_OTHER });
  copied.pages.other = "eve";
  assert.equal(members(copied, NOW).length, 2, "a page of their own that acts for them");
});

test("a player whose program came back with a new id through their own board has one row", () => {
  for (const links of [{ now: LINK_2 }, {}]) assert.deepEqual(uidsOf(members(tied(op("platoon", { old: aged(200, "KESTREL"), now: aged(1, "KESTREL", { id: "new" }) }), "now", links), NOW)), ["now"]);
});

test("someone's earlier identity is not shown beside the new one", () => {
  const tie = (people, page = "now") => tied(op("platoon", people), page);
  const shown = (people) => uidsOf(members(tie(people, people.three ? "three" : "now"), NOW));
  const now = (handle = "KESTREL", extra = {}) => aged(1, handle, { id: "new", ...extra });
  assert.deepEqual(shown({ old: aged(200, "Kestrel"), now: now() }), ["now"], "without case");
  assert.deepEqual(shown({ old: aged(200, "KESTREL"), now: now("KESTREL", { in_game: false }) }), ["now"], "also when the new one is not in game");
  assert.deepEqual(shown({ old: aged(200, "KESTREL"), now: aged(1, "KESTREL") }), ["now", "old"], "a callsign alone proves nothing");
  assert.deepEqual(shown({ old: aged(91, "KESTREL"), now: now() }), ["now", "old"], "exactly 90 seconds apart");
  assert.deepEqual(shown({ old: aged(91.001, "KESTREL"), now: now() }), ["now"]);
  assert.deepEqual(shown({ a: now(), b: aged(60, "KESTREL", { id: "new" }) }), ["a", "b"], "a program that is alive refreshes every 60 s");
  assert.deepEqual(shown({ one: aged(400, "KESTREL"), two: aged(200, "KESTREL", { id: "new" }), three: now() }), ["three"]);
  assert.deepEqual(shown({ old: aged(200, "KESTREL"), now: now("MOROZ") }), ["old", "now"], "a callsign of their own stays, offline");
  assert.deepEqual(shown({ old: aged(200, ""), now: now("?") }).sort(), ["now", "old"], "an unknown callsign says nothing");

  const both = tie({ old: aged(200, "KESTREL"), now: now() });
  assert.equal(companySummary(both, NOW, null).strength.text, "1/1");
  assert.equal(platoonSummary(both, "p1", NOW, null).squads[0].views.length, 1);
});

test("who is an earlier identity does not depend on the fast records that are loaded", () => {
  const people = (vitals) => ({ old: aged(120, "KESTREL", {}, vitals), now: aged(1, "KESTREL", { id: "new" }) });
  for (const vitals of [undefined, fast({ seen: NOW - 100_000 }), fast({ seen: NOW })]) {
    const each = tied(op("platoon", people(vitals)), "now");
    assert.deepEqual(uidsOf(members(each, NOW)), ["now"]);
    assert.deepEqual(vitalsInterest(each, { kind: "squad", id: "s1" }, null), ["now", "old"]);
  }
});

test("an earlier identity that led a platoon takes nobody's mark", () => {
  const leader = { unit: "s1", lead: "platoon" };
  const people = (id) => tied(op("company", {
    old: [slow({ handle: "KESTREL", seen: NOW - 200_000 }), leader], now: [slow({ handle: "KESTREL", id })], other: [slow(), { unit: "s4", lead: "platoon" }],
  }), "now");
  assert.deepEqual(movePatch(people("new"), "other", "s1", NOW), { unit: "s1" });
  assert.deepEqual(leadsToClear(people("new"), "now", "platoon", NOW), []);
  assert.deepEqual(movePatch(people(undefined), "other", "s1", NOW), { unit: "s1", lead: null }, "a member who is only offline still leads");
});

test("in a squad op everyone is in s1", () => {
  const one = op("squad", { a: [slow()], b: [slow(), { unit: "s4", role: "medic" }] });
  assert.deepEqual(members(one, NOW).map((v) => [v.unit, v.role]), [["s1", "member"], ["s1", "medic"]]);
  assert.deepEqual(unassigned(one, NOW), []);
});

test("everyone who carries a nonce", () => {
  const claim = (...uids) => op("squad", Object.fromEntries(["a", "b", "c"].map((uid) => [uid, [slow(uids.includes(uid) ? { jn: "Abcd1234" } : {})]])));
  assert.deepEqual(membersWithNonce(claim("b"), "Abcd1234"), ["b"]);
  assert.deepEqual([membersWithNonce(claim("a", "b"), "Abcd1234"), membersWithNonce(claim(), "Abcd1234"), membersWithNonce(claim(), "")], [["a", "b"], [], []]);
});

test("hazards: each threshold on both sides", () => {
  const cases = [
    [{ o2: 30.1 }, ""], [{ o2: 30 }, "O2 warn"], [{ o2: 10.1 }, "O2 warn"], [{ o2: 10 }, "O2 bad"], [{ o2: 0 }, "O2 bad"],
    [{ rad: 0.01 }, ""], [{ rad: 0.29 }, ""], [{ rad: 0.3 }, "RAD warn"],
    [{ bt: 35 }, ""], [{ bt: 34.5 }, "COLD warn"], [{ bt: 39 }, ""], [{ bt: 39.5 }, "HOT warn"],
    [{ tox: 1 }, ""], [{ tox: 2 }, "INTOX warn"], [{ tox: 3 }, "INTOX bad"],
    [{ water: 20 }, ""], [{ water: 15 }, "WATER warn"], [{ food: 20 }, ""], [{ food: 15 }, "FOOD warn"], [{}, ""], [undefined, ""],
  ];
  for (const [vitals, wanted] of cases) {
    assert.equal(hazards(vitals).map((h) => `${h.mark} ${h.tone}`).join(), wanted, JSON.stringify(vitals));
  }
});

test("hazards: the spec's order with the bad ones first, and only for someone standing", () => {
  const all = { food: 0, water: 0, tox: 3, bt: 30, rad: 2, o2: 20 };
  assert.deepEqual(hazards(all).map((h) => h.mark), ["INTOX", "O2", "RAD", "COLD", "WATER", "FOOD"]);
  for (const [lvl, count] of [["up", 6], ["low", 6], ["crit", 6], ["down", 0], ["dead", 0], ["unknown", 0]]) {
    assert.equal(viewOf(slow({ lvl }), fast(all)).hazards.length, count, lvl);
  }
  assert.deepEqual(viewOf(slow({ in_game: false }), fast(all)).hazards, []);
});

// ---- summaries ----

test("strength", () => {
  const views = squad({
    a: [{}], b: [{ lvl: "low" }], c: [{ lvl: "crit" }], d: [{ lvl: "unknown" }], e: [{ lvl: "down" }], f: [{ lvl: "dead" }],
    g: [{ in_game: false }], h: [{ seen: NOW - 200_000 }],
  });
  assert.deepEqual(strength(views), { total: 8, effective: 4, down: 1, dead: 1, away: 2, text: "4/8" });
  assert.equal(strength([]).text, "0/0");
});

const ct = (id, t, extra = {}) => ({ ct: { id, t, n: 0, m: 5, ...extra } });

test("mission: the leader's contract wins over the majority", () => {
  const people = { a: [ct("1", "ESCORT", { n: 3 })], b: [ct("1", "ESCORT")], c: [ct("2", "SALVAGE", { g: "G", o: "Fly", n: 1, end: NOW + 60_000 }), { lead: "squad" }], d: [{}] };
  assert.deepEqual(mission(squad(people), { meUid: "a" }), {
    id: "2", title: "SALVAGE", giver: "G", objective: "Fly", done: 1, total: 5, endsAt: NOW + 60_000, onIt: 1, of: 4, notOn: ["A", "B", "D"],
  });
  const away = { ...people, c: [{ ...people.c[0], in_game: false }, people.c[1]] };
  assert.equal(mission(squad(away)).title, "ESCORT", "a leader who is away does not decide");
  assert.equal(mission(squad(away)).of, 3);
  const idle = { ...people, c: [{}, people.c[1]] };
  assert.equal(mission(squad(idle)).title, "ESCORT", "nor one without a contract");
  const two = { ...people, a: [people.a[0], { lead: "squad" }] };
  assert.equal(mission(squad(two)).title, "ESCORT", "of several leaders the first by handle");
});

test("mission: majority, then yours, then the first title", () => {
  const tie = { a: [ct("1", "SALVAGE")], b: [ct("2", "ESCORT")] };
  assert.equal(mission(squad({ ...tie, c: [ct("1", "SALVAGE")] }), { meUid: "b" }).title, "SALVAGE");
  assert.equal(mission(squad(tie), { meUid: "a" }).title, "SALVAGE");
  assert.equal(mission(squad(tie), { meUid: "x" }).title, "ESCORT");
  assert.equal(mission(squad(tie)).title, "ESCORT");
  assert.equal(mission(squad({ a: [{}] })), null);
  assert.equal(mission([]), null);
  assert.equal(mission(squad({ a: [{ ...ct("1", "X"), in_game: false }] })), null);
});

test("mission: the same contract by id, or by title when either has no id", () => {
  const onIt = (one, two) => mission(squad({ a: [one], b: [two] }), { meUid: "a" }).onIt;
  assert.equal(onIt(ct("1", "ESCORT"), ct("1", "ESCORT DUTY")), 2);
  assert.equal(onIt(ct("1", "ESCORT"), ct("2", "ESCORT")), 1);
  assert.equal(onIt(ct("1", "ESCORT"), ct("", "ESCORT")), 2);
  assert.equal(onIt(ct("", "ESCORT"), ct("", "SALVAGE")), 1);
});

test("mission: objective and progress from the leader when on it, else what most say and the furthest count", () => {
  const people = { a: [ct("1", "X", { o: "old", n: 1 })], b: [ct("1", "X", { o: "new", n: 2 })], c: [ct("1", "X", { o: "mid", n: 1 })] };
  const read = (views) => { const m = mission(views); return [m.objective, m.done]; };
  assert.deepEqual(read(squad(people)), ["old", 2], "of three objectives that of the first id");
  assert.deepEqual(read(squad({ ...people, d: people.b })), ["new", 2]);
  assert.deepEqual(read(squad({ ...people, c: [people.c[0], { lead: "squad" }] })), ["mid", 1]);
});

/** With the ship, as the game counts it; seated is certainly inside. */
const aboard = { ship: SHIP };
const seated = { ship: SHIP, loco: "seated" };
const pilot = (qt) => ({ ship: SHIP, crew: "pilot", loco: "seated", qt: { n: "Carrack", state: "idle", ...qt } });

test("readiness: each kind", () => {
  const read = (people, extra = {}) => {
    const views = squad(people);
    return readiness(views, [...views, ...squad(extra)], NOW);
  };
  const flat = { ship: null, model: "", etaSecs: null, dest: "" };
  const ship = { ship: SHIP, model: "Anvil Carrack", etaSecs: null, dest: "" };
  assert.deepEqual(read({}), { kind: "NONE", ...flat });
  assert.deepEqual(read({ a: [{ lvl: "dead" }], b: [{ in_game: false }] }), { kind: "NONE", ...flat });
  assert.deepEqual(read({ a: [{}], b: [{}], c: [aboard] }), { kind: "ON FOOT", ...flat });
  assert.deepEqual(read({ a: [{}], b: [aboard] }), { kind: "SPLIT", ...flat }, "half is not a majority");
  assert.deepEqual(read({ a: [{}], b: [aboard], c: [{ ship: "Cutlass" }] }), { kind: "SPLIT", ...flat });
  assert.deepEqual(read({ a: [{}], b: [seated], c: [seated] }), { kind: "ABOARD", ...ship }, "one person elsewhere changes nothing");
  assert.equal(read({ a: [{}], b: [seated], c: [seated], d: [{ lvl: "dead" }], e: [{ in_game: false }] }).kind, "ABOARD", "the dead and the away do not vote");
  assert.deepEqual(read({ a: [{}], b: [seated], c: [aboard] }), { kind: "AT SHIP", ...ship }, "nobody pilots it, and one is on foot");
  assert.equal(read({ a: [aboard] }).kind, "AT SHIP");
  assert.equal(read({ a: [aboard], p: [pilot({ state: "idle" })] }).kind, "ABOARD", "on foot in a ship someone pilots");
  assert.equal(read({ a: [aboard], p: [pilot({ state: "cooldown" })] }).kind, "ABOARD");
  assert.equal(read({ a: [aboard] }, { p: [pilot()] }).kind, "ABOARD", "its pilot is in another squad");
  assert.equal(read({ a: [{ ...aboard, loco: "eva" }], p: [pilot()] }).kind, "AT SHIP", "someone outside is never aboard");
  assert.deepEqual(read({ a: [aboard], p: [pilot({ state: "aligning", dest: "Hurston" })] }), { kind: "SPOOLING", ...ship, dest: "Hurston" });
  const traveling = pilot({ state: "traveling", dest: "Hurston", eta: NOW + 41_500 });
  assert.deepEqual(read({ a: [aboard] }, { p: [traveling] }), { kind: "QUANTUM", ...ship, etaSecs: 42, dest: "Hurston" }, "a pilot in another squad");
  assert.equal(read({ a: [aboard], p: [{ ...traveling, qt: { ...traveling.qt, eta: NOW - 9000 } }] }).etaSecs, 0);
  assert.equal(read({ a: [aboard], p: [{ ...traveling, qt: { ...traveling.qt, eta: undefined } }] }).etaSecs, null);
  assert.equal(read({ a: [aboard] }, { p: [{ ...traveling, in_game: false }] }).kind, "AT SHIP", "a pilot who is away does not count");
  assert.equal(read({ a: [aboard] }, { p: [{ ...traveling, ship: "Other" }] }).kind, "AT SHIP");
});

test("ride: who is aboard, and nothing about the ship's state without its pilot", () => {
  const views = squad({ a: [seated], b: [seated], c: [{}], d: [{ ...aboard, in_game: false }], e: [aboard] });
  assert.deepEqual(ride(views, views, "a", NOW), {
    ship: SHIP, model: "Anvil Carrack", owner: "PILOT", status: { a: "aboard", b: "aboard", c: "not aboard", d: "not aboard", e: "at the ship" },
    aboard: 2, total: 5, atShip: ["E"], notAboard: ["C"], away: ["D"],
    seated: ["A", "B"], walking: [], likely: [], unknown: [], otherSeats: [],
    veh: undefined, pilot: null, pilotAway: false, pilotUnclear: false, gunners: [], hull: undefined, shields: undefined, h2: undefined, qf: undefined, quantum: null,
    alarms: undefined, faces: undefined, cm: undefined, mode: undefined, drop: undefined, landed: false,
  });
  const none = ride(squad({ a: [{}] }), [], "a", NOW);
  assert.deepEqual([none.ship, none.model, none.status, none.aboard, none.total, none.notAboard, none.pilot], [null, "", {}, 0, 1, [], null]);
});

test("ride: on foot with the ship is aboard only while someone pilots it; outside it is never", () => {
  const read = (flying) => {
    const views = squad({ a: [{ ...aboard, loco: "on_foot" }], e: [{ ...aboard, loco: "eva" }], g: [{ ...seated, crew: "gunner" }], p: [flying] });
    const bar = ride(views, views, "a", NOW);
    return [bar.aboard, bar.atShip, bar.notAboard, views[0].where.text];
  };
  for (const state of ["off", "idle", "aligning", "traveling", "cooldown"]) assert.deepEqual(read(pilot({ state })), [3, [], ["E"], "ABOARD Anvil Carrack"], state);
  assert.deepEqual(read({ ...aboard, loco: "on_foot" }), [1, ["A", "P"], ["E"], "AT Anvil Carrack"], "the pilot got up");
  assert.deepEqual(read({ ...pilot(), in_game: false }), [1, ["A"], ["E"], "AT Anvil Carrack"], "the pilot is away");
});

test("someone who got out of a single-seat ship is at it, whatever the game still says", () => {
  const { where } = viewOf(slow({ ship: "Aegis Sabre : A", loco: "on_foot" }));
  assert.deepEqual(where, { text: "AT Aegis Sabre", owner: "A" });
});

test("members: a pilot in another squad puts everyone who is with the ship aboard", () => {
  const everyone = members(op("platoon", { a: [slow({ ...aboard, loco: "on_foot" }), { unit: "s1" }], p: [slow(pilot()), { unit: "s2" }] }), NOW);
  assert.equal(everyone.find(({ uid }) => uid === "a").where.text, "ABOARD Anvil Carrack");
});

test("ride: the pilot's facts, with and without their fast record", () => {
  const people = { a: [aboard], g: [{ ...aboard, crew: "gunner" }], p: [pilot({ state: "traveling", dest: "Hurston", eta: NOW + 9000 })] };
  const views = squad(people);
  const slowOnly = ride(views.slice(0, 1), views, "a", NOW);
  assert.deepEqual([slowOnly.pilot, slowOnly.gunners, slowOnly.hull, slowOnly.total], ["P", ["G"], undefined, 1]);
  assert.deepEqual(slowOnly.quantum, { state: "traveling", dest: "Hurston", etaSecs: 9 });
  const full = squad({ ...people, p: [people.p[0], null, fast({ hull: 92, sh: 100, h2: 80, qf: 65 })] });
  const bar = ride(full, full, "a", NOW);
  assert.deepEqual([bar.hull, bar.shields, bar.h2, bar.qf], [92, 100, 80, 65]);
  const noDrive = squad({ a: [aboard], p: [{ ...aboard, crew: "pilot" }] });
  assert.deepEqual([ride(noDrive, noDrive, "a", NOW).pilot, ride(noDrive, noDrive, "a", NOW).quantum], ["P", null]);
});

test("ride: the pilot may be in another squad, and says what kind of vehicle it is", () => {
  const views = squad({ a: [{ ...aboard, veh: "ground" }], b: [aboard], p: [{ ...pilot(), veh: "spaceship" }] });
  const mine = views.filter(({ uid }) => uid !== "p");
  assert.deepEqual([ride(mine, views, "a", NOW).pilot, ride(mine, views, "a", NOW).veh], ["P", "spaceship"]);
  assert.deepEqual([ride(mine, mine, "a", NOW).pilot, ride(mine, mine, "a", NOW).veh], [null, "ground"]);
});

test("a pilot in another squad whose program stops: the same record stays loaded, and they go away once", () => {
  const seen = [];
  let loaded = ["a"];
  for (let secs = 0; secs <= 200; secs += 1) {
    const now = NOW + secs * 1000;
    // Twice a second: once with the records asked for before, once with those just asked for.
    for (let turn = 0; turn < 2; turn += 1) {
      const vitals = { a: fast({ seen: now }), p: fast({ hull: 90 }) };
      const raw = op("platoon", { a: [slow({ ...aboard, handle: "A", seen: now }), { unit: "s1" }], p: [slow({ ...pilot(), handle: "P" }), { unit: "s2" }] });
      const at = { ...raw, vitals: Object.fromEntries(loaded.map((uid) => [uid, vitals[uid]])) };
      const wanted = [...new Set([...vitalsInterest(at, { kind: "squad", id: "s1" }, "a"), ...rideInterest(at, ["s1"], "a", now)])];
      assert.deepEqual(wanted, ["a", "p"], `after ${secs} s`);
      const everyone = members(at, now);
      const bar = ride(everyone.filter(({ unit }) => unit === "s1"), everyone, "a", now);
      assert.equal(bar.pilot, "P");
      if (loaded.includes("p") && seen.at(-1) !== bar.pilotAway) seen.push(bar.pilotAway);
      if (bar.pilotAway) assert.deepEqual([bar.hull, bar.quantum], [undefined, null]);
      loaded = wanted;
    }
  }
  assert.deepEqual(seen, [false, true]);
});

test("rideInterest: nobody without a ship or without its pilot", () => {
  assert.deepEqual(rideInterest(op("squad", { a: [slow()] }), ["s1"], "a", NOW), []);
  assert.deepEqual(rideInterest(op("squad", { a: [slow(aboard)], p: [slow({ ship: "Other", crew: "pilot" })] }), ["s1"], "a", NOW), []);
});

test("ride: whoever is away is told apart from whoever could still board", () => {
  const views = squad({ a: [aboard], b: [{ in_game: false }], c: [{}], d: [{ lvl: "dead" }], e: [{ seen: NOW - 200_000 }] });
  const { notAboard, away } = ride(views, views, "a", NOW);
  assert.deepEqual([notAboard, away], [["C", "D"], ["B", "E"]]);
});

test("ride: a tie goes to your ship", () => {
  const views = squad({ a: [{ ship: "Beta" }], b: [{ ship: "Alpha" }] });
  assert.equal(ride(views, views, "a", NOW).ship, "Beta");
  assert.equal(ride(views, views, null, NOW).ship, "Alpha");
});

test("casualties: longest first, unknown times last", () => {
  const down = (handle, secs) => slow({ handle, lvl: "down", st_at: secs === null ? undefined : NOW - secs * 1000, place: ["Stanton", "Hurston"] });
  const platoon = op("platoon", {
    a: [down("A", null), { unit: "s1" }], b: [down("B", 5), { unit: "s2" }], c: [down("C", 90)],
    d: [slow({ lvl: "dead" })], e: [{ ...down("E", 500), in_game: false }],
  });
  assert.deepEqual(casualties(members(platoon, NOW), platoon), {
    down: [
      { uid: "c", handle: "C", unit: null, squad: "", place: "Hurston", downSecs: 90 },
      { uid: "b", handle: "B", unit: "s2", squad: "BRAVO", place: "Hurston", downSecs: 5 },
      { uid: "a", handle: "A", unit: "s1", squad: "ALPHA", place: "Hurston", downSecs: null },
    ],
    dead: 1,
  });
  assert.deepEqual(casualties([], platoon), { down: [], dead: 0 });
});

test("shards counts what the live members are on", () => {
  assert.deepEqual(shards(squad({ a: [{ shard: "x" }], b: [{ shard: "y" }], c: [{ shard: "y" }], d: [{ shard: "z", in_game: false }], e: [{}] })), { count: 2, common: "y" });
  assert.deepEqual(shards([]), { count: 0, common: null });
});

const company = () => op("company", {
  me: [slow({ handle: "ME", place: ["Stanton", "Lorville"] }), { unit: "s1" }],
  boss: [slow({ handle: "BOSS" }), { unit: "s4", lead: "company" }],
  chief: [slow({ handle: "CHIEF", place: ["Stanton", "Lorville"] }), { unit: "s2", lead: "platoon" }],
  lead: [slow({ handle: "LEAD", lvl: "crit", place: ["Pyro", "Bloom"] }), { unit: "s1", role: "pilot", lead: "squad" }],
  hurt: [slow({ handle: "HURT", lvl: "down", st_at: NOW - 5000, place: ["Stanton", "Lorville"] }), { unit: "s1" }],
  stray: [slow({ handle: "STRAY", lvl: "down" })],
}, { name: "big op" });

test("squadSummary", () => {
  const card = squadSummary(company(), "s1", NOW, "me");
  assert.deepEqual([card.id, card.name, card.title, card.parent, card.leader], ["s1", "ALPHA", "", "p1", "LEAD"]);
  assert.deepEqual([card.strength.text, card.mission, card.readiness.kind, card.place], ["2/3", null, "ON FOOT", "Lorville"]);
  assert.deepEqual(card.exceptions, [
    { uid: "hurt", handle: "HURT", level: "down", downSecs: 5 }, { uid: "lead", handle: "LEAD", level: "critical", downSecs: null },
  ]);
  assert.deepEqual(handles(card.views), ["HURT", "LEAD", "ME"]);
  const empty = squadSummary(company(), "s6", NOW, "me");
  assert.deepEqual([empty.leader, empty.place, empty.exceptions, empty.readiness.kind], [null, null, [], "NONE"]);
  assert.equal(squadSummary(company(), "s9", NOW, "me"), null);
  assert.equal(squadSummary(company(), "p1", NOW, "me"), null);
});

test("platoonSummary and companySummary", () => {
  const first = platoonSummary(company(), "p1", NOW, "me");
  assert.deepEqual([first.id, first.name, first.leader, first.strength.text], ["p1", "1ST PLATOON", "CHIEF", "3/4"]);
  assert.deepEqual(first.squads.map((s) => s.id), ["s1", "s2", "s3"]);
  assert.deepEqual([first.unassigned, handles(first.views)], [null, ["CHIEF", "HURT", "LEAD", "ME"]], "a platoon of a company does not show whom it does not count");
  assert.equal(platoonSummary(company(), "p2", NOW, "me").leader, null);
  assert.equal(platoonSummary(company(), "s1", NOW, "me"), null);
  const all = companySummary(company(), NOW, "me");
  assert.deepEqual([all.name, all.leader, all.strength.text, all.strength.down], ["BIG OP", "BOSS", "4/6", 2]);
  assert.deepEqual([all.platoons.map((p) => p.id), all.squads, handles(all.unassigned)], [["p1", "p2"], [], ["STRAY"]]);
  assert.equal(all.platoons[0].squads[0].strength.text, "2/3");
});

test("platoonSummary: a platoon op counts its unassigned members; a leader without a squad leads the first platoon", () => {
  const platoon = op("platoon", { a: [slow({ handle: "A" }), { unit: "s1" }], b: [slow({ handle: "B" }), { lead: "platoon" }] });
  const view = platoonSummary(platoon, "p1", NOW, null);
  assert.deepEqual([view.strength.text, view.leader, handles(view.unassigned)], ["2/2", "B", ["B"]]);
});

// ---- views ----

test("defaultView: every branch", () => {
  const big = op("company", {
    boss: [slow(), { unit: "s4", lead: "company" }], chief: [slow(), { unit: "s5", lead: "platoon" }], stray: [slow(), { lead: "platoon" }],
    grunt: [slow(), { unit: "s2" }], lost: [slow()],
  });
  const co = { kind: "company" };
  const cases = [["boss", null, co], ["chief", null, { kind: "platoon", id: "p2" }], ["stray", null, { kind: "platoon", id: "p1" }],
    ["grunt", null, { kind: "squad", id: "s2" }], ["lost", null, co], [null, null, co], ["constructor", null, co],
    ["boss", "s3", { kind: "squad", id: "s3" }], [null, "s9", co], [null, "p1", co]];
  for (const [me, unit, wanted] of cases) assert.deepEqual(defaultView(big, me, unit), wanted, `${me} ${unit}`);
  const platoon = op("platoon", { boss: [slow(), { lead: "company" }] });
  assert.deepEqual(defaultView(platoon, null, null), { kind: "platoon", id: "p1" });
  assert.deepEqual(defaultView(platoon, "boss", null), { kind: "platoon", id: "p1" }, "a platoon op has no company view");
  assert.deepEqual(defaultView(op("squad"), "x", "s4"), { kind: "squad", id: "s1" });
});

test("validView keeps only views this op has", () => {
  const view = (kind, id) => ({ kind, id });
  assert.deepEqual(validView(op("company"), { kind: "company" }), { kind: "company" });
  assert.equal(validView(op("platoon"), { kind: "company" }), null);
  assert.deepEqual(validView(op("platoon"), view("squad", "s3")), view("squad", "s3"));
  assert.equal(validView(op("platoon"), view("squad", "s4")), null);
  assert.equal(validView(op("platoon"), view("squad", "p1")), null);
  assert.equal(validView(op("squad"), view("platoon", "p1")), null);
  assert.equal(validView(op("squad"), null), null);
});

test("trail goes as far as the view does", () => {
  const labels = (shape, view, options) => trail(op(shape, {}, options), view).map((part) => part.label);
  const s4 = { kind: "squad", id: "s4" };
  assert.deepEqual(trail(op("company", {}, { name: "big op" }), s4), [
    { label: "BIG OP", view: { kind: "company" }, current: false },
    { label: "2ND PLATOON", view: { kind: "platoon", id: "p2" }, current: false },
    { label: "DELTA", view: s4, current: true },
  ]);
  assert.deepEqual(labels("company", { kind: "platoon", id: "p1" }), ["COMPANY", "1ST PLATOON"]);
  assert.deepEqual(labels("company", { kind: "company" }), ["COMPANY"]);
  assert.deepEqual(labels("platoon", { kind: "platoon", id: "p1" }), ["1ST PLATOON"]);
  assert.deepEqual(labels("platoon", { kind: "squad", id: "s2" }), ["1ST PLATOON", "BRAVO"]);
  assert.deepEqual(labels("squad", { kind: "squad", id: "s1" }), []);
});

test("vitalsInterest: only what the view shows", () => {
  const big = op("company", {
    z: [slow(), { unit: "s1" }], a: [slow(), { unit: "s1" }], b: [slow(), { unit: "s2" }], c: [slow(), { unit: "s4" }], d: [slow()],
    gone: [null, { unit: "s1" }],
  });
  const wants = (view, me, open) => vitalsInterest(big, view, me, open);
  assert.deepEqual(wants({ kind: "squad", id: "s1" }, "c", []), ["a", "c", "z"]);
  assert.deepEqual(wants({ kind: "squad", id: "s1" }, "a", ["s2", "s1"]), ["a", "b", "z"]);
  assert.deepEqual(wants({ kind: "squad", id: "s1" }, null, [null]), ["a", "d", "z"], "null: the members without a squad");
  assert.deepEqual(wants({ kind: "platoon", id: "p1" }, "d"), ["a", "b", "d", "z"]);
  assert.deepEqual(wants({ kind: "platoon", id: "p1" }, null, ["s4"]), ["a", "b", "z"]);
  assert.deepEqual(wants({ kind: "company" }, "a", ["s1"]), ["a"]);
  assert.deepEqual(wants({ kind: "company" }, null), []);
  assert.deepEqual(vitalsInterest(op("squad", { b: [slow()], a: [slow()] }), { kind: "squad", id: "s1" }, null), ["a", "b"]);
});

// ---- times nobody can mean ----

const DAY = 86_400_000;

test("cleanOp: a time outside 2020 to 2100 is unknown, not moved to an edge", () => {
  const [first, last] = [Date.UTC(2020, 0, 1), Date.UTC(2100, 0, 1)];
  const read = (time) => {
    const { meta, roster, vitals } = cleanOp({
      meta: { created: time }, roster: { a: { st_at: time, seen: time, ct: { t: "T", end: time }, qt: { n: "N", eta: time } } }, vitals: { a: { seen: time } },
    });
    return [meta.created, roster.a.st_at, roster.a.seen, roster.a.ct.end, roster.a.qt.eta, vitals.a?.seen];
  };
  for (const time of [first, NOW, last]) assert.deepEqual(read(time), Array(6).fill(time), String(time));
  for (const time of [NOW / 1000, 0, 1, -1e300, 1e300, first - 1, last + 1]) assert.deepEqual(read(time), Array(6).fill(undefined), String(time));
});

test("downSecs: a start up to five minutes ahead is 0; further ahead or over 24 hours ago is null", () => {
  const down = (st_at) => viewOf(slow({ lvl: "down", st_at })).downSecs;
  assert.equal(down(NOW - DAY), 86_400);
  for (const st_at of [NOW + 1, NOW + 5000, NOW + 300_000]) assert.equal(down(st_at), 0, String(st_at));
  for (const st_at of [NOW - DAY - 1, NOW + 300_001, NOW / 1000, -1e300, 1e300]) assert.equal(down(st_at), null, String(st_at));
});

test("etaSecs is null for an arrival over 24 hours ahead, and 0 for one that has passed", () => {
  const read = (eta) => {
    const views = squad({ a: [aboard], p: [pilot({ state: "traveling", eta })] });
    const [chip, bar] = [readiness(views, views, NOW), ride(views, views, "a", NOW)];
    assert.equal(chip.etaSecs, bar.quantum.etaSecs);
    return chip.etaSecs;
  };
  assert.equal(read(NOW + DAY), 86_400);
  assert.equal(read(NOW - 9000), 0);
  for (const eta of [NOW + DAY + 1, NOW / 1000, -1e300, 1e300]) assert.equal(read(eta), null, String(eta));
});

// ---- odd input ----

test("a handle with nothing visible in it is unknown", () => {
  const handle = (value) => cleanOp({ roster: { a: { handle: value } } }).roster.a.handle;
  for (const blank of ["\u3164", "\u2800", "\u115F", "\u034F\uFE0F", " \u2800 \u3164 "]) assert.equal(handle(blank), "?");
  assert.equal(handle("\u2800KES\u3164TREL"), "KESTREL");
  assert.equal(newOpPlan("squad", { squads: [{ name: "\u3164" }] }).units.s1.name, "ALPHA");
});

test("newOpPlan: a blank or non-numeric count is the default", () => {
  const squads = (squadsPerPlatoon) => Object.keys(newOpPlan("platoon", { squadsPerPlatoon }).units).length - 1;
  for (const blank of ["", "  ", "three", null, undefined, [], true, {}]) assert.equal(squads(blank), 3, JSON.stringify(blank));
  assert.deepEqual([squads("0"), squads(0), squads(" 4 ")], [2, 2, 4]);
});

test("members of a squad without a platoon are unassigned, so nobody is counted without being shown", () => {
  for (const shape of ["platoon", "company"]) {
    const raw = {
      meta: { shape }, units: { p1: {}, s1: { parent: "p1" }, s2: { parent: "p4" }, s3: {} },
      roster: { a: slow({ handle: "A", lvl: "down" }), b: slow({ handle: "B" }), c: slow({ handle: "C" }) },
      assign: { a: { unit: "s2", role: "medic" }, b: { unit: "s3" }, c: { unit: "s1" } },
    };
    const clean = cleanOp(raw);
    assert.deepEqual(clean.assign.a, { unit: null, role: "medic", lead: null });
    const view = shape === "platoon" ? platoonSummary(clean, "p1", NOW, null) : companySummary(clean, NOW, null);
    assert.deepEqual([view.strength.total, handles(view.unassigned)], [3, ["A", "B"]], shape);
  }
});

test("a platoon op always has exactly one platoon, and starts in it", () => {
  const start = (units) => {
    const clean = cleanOp({ meta: { shape: "platoon" }, units });
    const view = defaultView(clean, null, null);
    assert.deepEqual(validView(clean, parseOpHash(opHash({ code: CODE, view })).view), view);
    return [view.id, opTree(clean).platoons.map((p) => [p.id, p.squads.map((s) => s.id)])];
  };
  assert.deepEqual(start({ s1: { parent: "p1" }, s2: {} }), ["p1", [["p1", ["s1"]]]]);
  assert.deepEqual(start(null), ["p1", [["p1", []]]]);
  assert.deepEqual(start({ p3: {}, p2: {}, s1: { parent: "p3" }, s2: { parent: "p2" } }), ["p2", [["p2", ["s2"]]]]);
});

// ---- choices between several ----

/** The honest pilot of a ship, with numbers, somebody aboard, and whoever else is given. */
const flownBy = (handle, more = {}) => op("platoon", {
  me: [slow({ ...seated, handle: "ME" }), { unit: "s1" }], good: [slow({ ...pilot({ state: "idle" }), handle }), { unit: "s1" }, fast({ hull: 92, sh: 60, h2: 50, qf: 40 })], ...more,
});
/** Somebody who says that they fly it as well, about to be hit and off to nowhere. */
const EVE = (handle, unit) => [slow({ ...pilot({ state: "traveling", dest: "PYRO", eta: NOW + 900_000 }), handle }), unit && { unit }, fast({ hull: 1, sh: 0, h2: 1, qf: 1, al: { m: 1, h: 1 }, sf: [0, 0, 0, 0], cm: { d: 0, n: 0 } })];
const bar = (made) => {
  const everyone = members(made, NOW);
  const views = everyone.filter(({ unit }) => unit === "s1");
  const { pilot: who, pilotUnclear: unclear, hull, shields, h2, qf, alarms, faces, cm, quantum } = ride(views, everyone, "me", NOW);
  return { who, unclear, hull, shields, h2, qf, alarms, faces, cm, quantum: quantum?.state, alert: shipAlert(views, everyone, "me"), ready: readiness(views, everyone, NOW).kind, own: ownQuantum(everyone.find(({ uid }) => uid === "me"), everyone, NOW) };
};
const NOBODY = { who: null, unclear: true, hull: undefined, shields: undefined, h2: undefined, qf: undefined, alarms: { m: 1, h: 1, unsure: ["m", "h"] }, faces: undefined, cm: undefined, quantum: undefined, alert: "MISSILE?", ready: "ABOARD", own: null };

test("with two who say that they fly one ship nobody does, and none of their numbers show, whatever their names and squads", () => {
  for (const handle of ["PILOT", "MOROZ"]) {
    const honest = bar(flownBy(handle));
    assert.deepEqual([honest.who, honest.unclear, honest.hull, honest.alert, honest.ready], [handle, false, 92, "", "ABOARD"]);
    for (const [liar, unit] of [["EVE", "s1"], ["AAA", "s2"], ["EVE", null], ["PILOT", "s1"], ["PILOT", "s2"]]) assert.deepEqual(bar(flownBy(handle, { eve: EVE(liar, unit) })), NOBODY, `${handle}, ${liar} ${unit}`);
  }
});

test("whoever lies about flying a ship hides no missile and no hits, and what only one of several reports has a question mark", () => {
  const alarmed = (good, eve) => {
    const made = flownBy("MOROZ", eve && { eve: EVE("AAA", "s2") });
    made.vitals.good.al = good;
    if (eve) made.vitals.eve.al = eve === "none" ? undefined : eve;
    const { alert, alarms, who, hull } = bar(made);
    return [alert, alarms && Object.keys(alarms).sort().join(), who, hull];
  };
  assert.deepEqual(alarmed({ m: 1, p: 2 }, "none"), ["MISSILE?", "m,unsure", null, undefined], "the pilot reports it");
  assert.deepEqual(alarmed(undefined, { m: 1, w: 1 }), ["MISSILE?", "m,unsure", null, undefined], "the other one does");
  assert.deepEqual(alarmed({ h: 1 }, "none"), ["UNDER FIRE?", "h,unsure", null, undefined]);
  assert.deepEqual(alarmed({ h: 1 }, { m: 1 }), ["MISSILE?", "h,m,unsure", null, undefined], "the missile first");
  assert.deepEqual(alarmed({ p: 2 }, { x: 1 }), ["", undefined, null, undefined], "no alarm");
  assert.deepEqual(alarmed({ m: 1, p: 2 }), ["MISSILE", "m,p", "MOROZ", 92], "one pilot");
  assert.deepEqual(alarmed({ h: 1 }), ["UNDER FIRE", "h", "MOROZ", 92]);
});

test("of two pilots in one ship the one who reports the drive counts", () => {
  const second = [slow({ ...aboard, loco: "seated", crew: "pilot", handle: "AAA" }), { unit: "s1" }];
  assert.deepEqual(bar(flownBy("MOROZ", { second })), bar(flownBy("MOROZ")), "numbers and all");
  const views = squad({ a: [{ ...aboard, crew: "pilot" }], b: [pilot({ state: "aligning", dest: "Hurston" })] });
  assert.equal(readiness(views, views, NOW).kind, "SPOOLING");
  assert.equal(ride(views, views, "a", NOW).pilot, "B");
  const none = squad({ a: [{ ...aboard, crew: "pilot" }], b: [{ ...aboard, crew: "pilot" }] });
  assert.deepEqual([ride(none, none, "a", NOW).pilot, ride(none, none, "a", NOW).pilotUnclear], [null, true], "two without a drive");
  const one = squad({ a: [{ ...aboard, crew: "pilot" }], b: [aboard] });
  assert.deepEqual([ride(one, one, "a", NOW).pilot, ride(one, one, "a", NOW).pilotUnclear], ["A", false], "one without a drive");
  // The drive makes the pilot, and hides no alarm of the other one.
  const made = flownBy("MOROZ", { second: [...second, fast({ al: { m: 1 } })] });
  assert.deepEqual([bar(made).who, bar(made).hull, bar(made).alert], ["MOROZ", 92, "MISSILE?"]);
  made.vitals.good.al = { m: 1 };
  assert.equal(bar(made).alert, "MISSILE", "nor adds a doubt to the pilot's own");
});

test("once the other one is away, is dead, or has left the seat, the pilot shows again", () => {
  const honest = bar(flownBy("MOROZ"));
  const [record, ...rest] = EVE("AAA", "s1");
  for (const change of [{ in_game: false }, { lvl: "dead" }, { crew: "gunner" }, { ship: "Aegis Sabre : AAA" }]) assert.deepEqual([bar(flownBy("MOROZ", { eve: [{ ...record, ...change }, ...rest] })).who, bar(flownBy("MOROZ", { eve: [{ ...record, ...change }, ...rest] })).hull], ["MOROZ", 92], JSON.stringify(change));
  const silent = [{ ...record, seen: NOW - 200_000 }, rest[0]];
  assert.deepEqual(bar(flownBy("MOROZ", { eve: silent })), honest);
  assert.deepEqual(bar(flownBy("MOROZ", { eve: silent, more: EVE("BBB", "s2") })), NOBODY, "one who is away is not named instead");
});

test("the one pilot of a ship counts whoever they are and wherever they sit", () => {
  const only = { me: [slow({ ...seated, handle: "ME" }), { unit: "s1" }] };
  for (const unit of ["s1", "s2", null]) assert.deepEqual([bar(op("platoon", { ...only, eve: EVE("AAA", unit) })).who, bar(op("platoon", { ...only, eve: EVE("AAA", unit) })).hull], ["AAA", 1]);
});

test("somebody who copies the id of a squad's contract does not replace it", () => {
  const real = (n, o = "Reach the relay") => ct("1", "ESCORT", { g: "Guild", o, n, m: 5, end: NOW + 60_000 });
  const eve = [ct("1", "FREE CREDITS", { g: "EVE", o: "Go to evil.example", n: 99, m: 99, end: NOW - 60_000 })];
  const read = (people, meUid) => { const m = mission(squad(people), { meUid }); return m && [m.title, m.giver, m.objective, m.done, m.total, m.endsAt - NOW]; };
  const honest = ["ESCORT", "Guild", "Reach the relay", 2, 5, 60_000];
  assert.deepEqual(read({ a: [real(2)], b: [real(1)], eve }), honest);
  assert.deepEqual(read({ a: [real(2)], b: [real(1)], c: [real(2, "Defend it")], eve }), honest);
  for (const me of [undefined, "a", "x"]) assert.deepEqual(read({ a: [real(2)], eve }, me), honest, "one against one: the smaller total");
  assert.deepEqual(read({ a: [real(2), { lead: "squad" }], eve }), honest, "and a leader who tracks it decides, as ever");
  assert.deepEqual(read({ a: [real(1), { lead: "squad" }], b: [real(3)], eve }), [...honest.slice(0, 3), 1, 5, 60_000]);
  const other = [ct("1", "ESCORT", { g: "Guild", o: "Reach the relay", n: 99, m: 100 })];
  assert.deepEqual(read({ a: [real(2)], b: [real(1)], eve: other }), honest, "another total is another count");
  assert.deepEqual(read({ a: [real(2)], eve: other }), honest);
});

test("a squad without a leader that plays in two languages has its contract, under one of the two titles", () => {
  const de = (n, more = {}) => ct("1", "Eskorte", { g: "Gilde", o: "Erreiche das Relais", n, m: 5, ...more });
  const en = (n, more = {}) => ct("1", "Escort", { g: "Guild", o: "Reach the relay", n, m: 5, ...more });
  const read = (people, meUid) => { const m = mission(squad(people), { meUid }); return [m.title, m.giver, m.objective, `${m.done}/${m.total}`, m.endsAt && m.endsAt - NOW]; };
  const [german, english] = [["Eskorte", "Gilde", "Erreiche das Relais"], ["Escort", "Guild", "Reach the relay"]];
  assert.deepEqual(read({ a: [de(1)], b: [en(2)] }), [...german, "2/5", null], "the first id's, and the highest count");
  assert.deepEqual(read({ a: [de(1)], b: [en(2)] }, "b"), [...english, "2/5", null], "your own");
  assert.deepEqual(read({ a: [de(3)], b: [en(2)], c: [en(1)] }, "a"), [...english, "3/5", null], "what most say");
  assert.deepEqual(read({ a: [de(1)], b: [en(1, { end: NOW + 60_000 })] }), [...german, "1/5", 60_000], "an end that one of two reports");
  assert.deepEqual(read({ a: [de(1, { end: NOW + 60_000 })], b: [en(1, { end: NOW + 60_900 })], c: [en(1, { end: NOW + 900_000 })] }), [...english, "1/5", 60_000], "two ends within a minute are one");
  assert.deepEqual(read({ a: [en(2)], b: [en(3, { m: 6 })] }), [...english, "2/5", null], "a total that grows is behind for a moment, and never none");
  assert.deepEqual(read({ a: [en(2)], b: [en(3, { m: 6 })] }, "b"), [...english, "3/6", null]);
  assert.deepEqual(read({ a: [en(0, { m: 0 })], b: [en(3)] }), [...english, "3/5", null], "one without a total says nothing of it");
});

test("names in the invite text that are addresses without https are no links, and read as they are", () => {
  const made = op("platoon", {}, { squadsPerPlatoon: 2 });
  const [link] = inviteLinks(SITE, CODE, made).squads.map(({ link: each }) => each);
  for (const [name, plain] of [["discord.gg/abc", "discord.gg/abc"], ["evil.com/x", "evil.com/x"], ["www.evil.example", "www.evil.example"], ["1st.Platoon", "1st.Platoon"], ["St. Elmo", "St. Elmo"], ["A_B~C#D\\E", "ABCDE"]]) {
    Object.assign(made.units.s1, { name, title: name });
    made.meta.name = name;
    const [first, , squadLine] = inviteText(SITE, CODE, made).split("\n");
    for (const text of [first, squadLine.slice(0, -link.length)]) assert.doesNotMatch(text, /\S\.(?=[^\s\u200B])|\/(?!\u200B)/, name);
    assert.equal(first.replaceAll("\u200B", ""), plain);
    assert.ok(squadLine.endsWith(`: ${link}`), "the op's own link is untouched");
  }
});

test("exceptions: down longest first, then critical", () => {
  const down = (secs) => [slow({ handle: `D${secs}`, lvl: "down", st_at: NOW - secs * 1000 })];
  const card = squadSummary(op("squad", { a: [slow({ handle: "A", lvl: "crit" })], b: down(5), c: down(90) }), "s1", NOW, null);
  assert.deepEqual(handles(card.exceptions), ["D90", "D5", "A"]);
});

test("mission: with the first leader away the majority decides, not the second leader", () => {
  const views = squad({
    a: [{ ...ct("1", "ESCORT"), in_game: false }, { lead: "squad" }], b: [ct("2", "SALVAGE"), { lead: "squad" }], c: [ct("3", "MINE")], d: [ct("3", "MINE")],
  });
  assert.equal(mission(views).title, "MINE");
});

const leadsOp = () => cleanOp({
  ...newOpPlan("company"),
  roster: Object.fromEntries(["a", "b", "c", "d", "e"].map((uid) => [uid, { handle: uid, lvl: "up", seen: NOW }])),
  assign: {
    a: { unit: "s1", lead: "platoon" }, b: { unit: "s2" }, c: { unit: "s4", lead: "platoon" }, d: { unit: "s5", lead: "company" },
    gone: { unit: "s2", lead: "platoon" },
  },
});

test("leadsToClear: one commander per op, one leader per platoon", () => {
  const op = leadsOp();
  assert.deepEqual(leadsToClear(op, "b", "platoon", NOW), ["a"], "not the other platoon's, and not someone who left");
  assert.deepEqual(leadsToClear(op, "b", "company", NOW), ["d"]);
  assert.deepEqual(leadsToClear(op, "a", "platoon", NOW), []);
  assert.deepEqual(leadsToClear(op, "a", null, NOW), []);
  assert.deepEqual(leadsToClear(op, "e", "platoon", NOW), ["a"], "without a squad they lead the first platoon");
});

test("movePatch: a leader who comes to a platoon that has one loses the mark", () => {
  const op = leadsOp();
  assert.deepEqual(movePatch(op, "a", "s5", NOW), { unit: "s5", lead: null });
  assert.deepEqual(movePatch(op, "a", "s2", NOW), { unit: "s2" });
  assert.deepEqual(movePatch(op, "d", "s1", NOW), { unit: "s1" });
  assert.deepEqual(movePatch(op, "e", null, NOW), { unit: null });
});

const squadLeads = (shape = "company") => cleanOp({
  ...newOpPlan(shape),
  roster: Object.fromEntries(["a", "b", "c", "d", "e"].map((uid) => [uid, { handle: uid, lvl: "up", seen: NOW }])),
  assign: {
    a: { unit: "s1", role: "pilot", lead: "squad" }, b: { unit: "s1" }, c: { unit: "s2", lead: "squad" }, d: { unit: "s1", lead: "platoon" },
    gone: { unit: "s1", lead: "squad" },
  },
});

test("leadsToClear: one leader per squad", () => {
  const op = squadLeads();
  assert.deepEqual(leadsToClear(op, "b", "squad", NOW), ["a"], "not the other squad's, not the platoon leader, not someone who left");
  assert.deepEqual(leadsToClear(op, "a", "squad", NOW), []);
  assert.deepEqual(leadsToClear(op, "a", null, NOW), []);
  assert.deepEqual(leadsToClear(op, "b", "platoon", NOW), ["d"]);
  const single = cleanOp({ meta: {}, roster: { a: { handle: "a", seen: NOW }, b: { handle: "b", seen: NOW } }, assign: { a: { lead: "squad" } } });
  assert.deepEqual(leadsToClear(single, "b", "squad", NOW), ["a"], "in a squad op everyone is in the one squad, assigned or not");
});

test("movePatch: a squad leader who is moved loses the lead", () => {
  const op = squadLeads();
  assert.deepEqual(movePatch(op, "a", "s3", NOW), { unit: "s3", lead: null }, "also to a squad without a leader");
  assert.deepEqual(movePatch(op, "a", null, NOW), { unit: null, lead: null });
  assert.deepEqual(movePatch(op, "a", "s1", NOW), { unit: "s1" });
  assert.deepEqual(movePatch(op, "b", "s2", NOW), { unit: "s2" });
});

test("a squad is led by who has the lead, whatever their role", () => {
  const op = squadLeads();
  assert.deepEqual(["s1", "s2", "s3"].map((id) => squadSummary(op, id, NOW, null).leader), ["a", "c", null]);
  const nowhere = cleanOp({ ...newOpPlan("platoon"), roster: { a: { handle: "a", seen: NOW } }, assign: { a: { lead: "squad" } } });
  assert.deepEqual(members(nowhere, NOW).map(({ lead, leadText: words }) => [lead, words]), [[null, ""]], "without a squad there is none to lead");
});

test("the words for a lead", () => {
  assert.deepEqual(["squad", "platoon", "company", null].map((lead) => leadText(lead, "company")), ["Squad leader", "Platoon leader", "Commander", ""]);
  assert.deepEqual([leadText("squad", "platoon"), leadText("squad", "squad")], ["Squad leader", "Leader"]);
  assert.equal(members(squadLeads(), NOW).find(({ uid }) => uid === "a").leadText, "Squad leader");
});

test("leadStars: more for whoever leads more", () => {
  assert.deepEqual([null, "squad", "platoon", "company"].map(leadStars), [0, 1, 2, 3]);
});

test("leadChoices: what each shape has, and nobody leads a squad they are not in", () => {
  const view = { unit: "s1", lead: null };
  assert.deepEqual(["squad", "platoon", "company"].map((shape) => leadChoices(view, shape)),
    [["squad"], ["squad", "platoon"], ["squad", "platoon", "company"]]);
  assert.deepEqual(leadChoices({ ...view, unit: null }, "company"), ["platoon", "company"]);
  assert.deepEqual(leadChoices({ ...view, lead: "company" }, "platoon"), ["squad", "platoon", "company"], "a lead someone has is always there");
});

test("squadLeadButton: gives the lead, takes it away, or points to ORG", () => {
  const button = (unit, lead, shape = "company") => squadLeadButton({ unit, lead }, shape);
  assert.deepEqual(button("s1", null), { text: "Squad leader", pressed: false, lead: "squad" });
  assert.deepEqual(button("s1", "squad"), { text: "Squad leader", pressed: true, lead: null });
  assert.deepEqual(button("s1", null, "squad"), { text: "Leader", pressed: false, lead: "squad" });
  assert.deepEqual(button("s1", "platoon"), { note: "Platoon leader · change it in PARTY" });
  assert.deepEqual(button("s1", "company"), { note: "Commander · change it in PARTY" });
  for (const lead of [null, "platoon", "company"]) assert.equal(button(null, lead), null);
});

test("names typed in ORG are cut as at creation: never half of a two-part character", () => {
  const typed = `${"x".repeat(23)}\u{1F680}`;
  const { units } = newOpPlan("squad", { squads: [{ name: typed, title: `${typed}${"y".repeat(20)}` }] });
  assert.equal(typedUnitName(typed), "X".repeat(23));
  assert.equal(typedUnitName(typed), units.s1.name);
  assert.equal(typedTitle(`${typed}${"y".repeat(20)}`), units.s1.title);
});
