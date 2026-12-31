// The demo op: a scripted night, a pure function of the shape and the seconds since it started. It is the site's offline
// mode and the source of its pictures. All names of people are invented.
import { claimKey, newOpPlan } from "./op.js";

/** The viewer's uid: the leader of the first squad. */
export const DEMO_ME = "demo-me";
/** The id of the page that made the link someone joined by, in the form the hub gives them. */
const pageOf = (handle) => `${handle}Page`.padEnd(28, "0");
/** The nonce of the link that page made. */
const nonceOf = (handle) => `c-${`${handle}Nonce`.padEnd(16, "0")}`;
/** Its claim on the hub: worked out once, as the op is made anew every second. */
const claimOf = new Map();
function claimed(handle) {
  if (!claimOf.has(handle)) claimOf.set(handle, claimKey(nonceOf(handle)));
  return claimOf.get(handle);
}
/** The viewer's page. */
export const DEMO_PAGE = pageOf("VANGUARD");
/** The nonce of the link that page made for the viewer. */
export const DEMO_NONCE = nonceOf("VANGUARD");
/** One turn of the script: a fight, a death, a flight. */
const TURN_SECS = 120;
/** The demo repeats after this long: two turns, there and back again. */
export const DEMO_LOOP_SECS = 2 * TURN_SECS;

/** Squads start their turn this much ahead of the one before. Someone is down for 22 s of a turn, so six squads cover it all. */
const OFFSET_SECS = 20;
const AWAY_SECS = 200;
const DEADLINE_SECS = 900;
const VERSION = "0.2.5";
const OLDER_VERSION = "0.2.1";

// Seconds within a turn.
const FIGHT = [4, 12, 46, 66]; // starts, is at its height, dies down, is over
const DOWNED = { hit: 12, down: 20, up: 42 };
const KILLED = { hit: 26, down: 34, dead: 46, back: 60 };
const BOARD = 50; // the pilot first, then the others two seconds apart
const AIRBORNE = 62;
const SPOOL = 64;
const DEPART = 74;
const ARRIVE = 100;
const TOUCHDOWN = 104;
const LAND = 106;
const STEPS = [14, 32, SPOOL, ARRIVE, 112]; // when each objective is done

// Places in a squad with a part to play.
const MEDIC = 1;
const PILOT = 2;
const GUNNER = 3;
const DOWNS = 4;
const DIES = 5;
const ROVER = 6;
const ELSEWHERE = 8;

/** Still on the version before: nothing about surroundings, seats or injuries comes from them. */
const OLDER = [DOWNS, DIES];
/** Someone who is late starts the game while you watch: these are seconds within the demo's loop. */
const AT_MENU = 150;
const LOADING = 195;

const ROVER_NAME = "Tumbril Cyclone";
const ASHORE = ["Clear the landing zone", "Secure the cargo", "Get everyone aboard", "Fly to the drop-off", "Hand over the cargo"];
const ON_SITE = ["Reach the outpost", "Clear the perimeter", "Hold the terminal", "Upload the data", "Leave the area"];

/** `roles` go with `handles`, one each. `leader`: the place of the squad's leader, the first unless told. `kind`: "mobile" squads fly from one place to the other, "split" ones are spread over a ship, a rover and the ground. */
const SQUADS = [
  {
    title: "RIFLES", kind: "mobile", ship: "Anvil Carrack",
    handles: ["VANGUARD", "KESTREL", "HALYARD", "TUNGSTEN", "MAGPIE", "COBALT", "LODESTAR", "DRIFTWOOD", "PALISADE"],
    roles: ["marine", "medic", "pilot", "gunner", "marine", "sniper", "engineer", "heavy", "miner"],
    places: [["Stanton", "microTech", "New Babbage"], ["Stanton", "microTech", "Port Tressler"]],
    contracts: [["Recover Stolen Cargo [300 REP]", "Northline Freight"], ["Escort the Survey Team", "Northline Freight"]],
  },
  {
    title: "HEAVY WEAPONS", kind: "split", ship: "Drake Cutlass Black",
    handles: ["IRONWOOD", "SALTMARSH", "CINDER", "BASALT", "OSPREY", "TALLOW", "QUARRY", "FLINTLOCK"],
    leader: PILOT, roles: ["heavy", "medic", "pilot", "gunner", "heavy", "marine", "heavy", "member"],
    places: [["Stanton", "Hurston", "Lorville"], ["Stanton", "Hurston", "Lorville"]],
    contracts: [["Break the Blockade", "Harrow Security"], ["Hold the Refinery [150 REP]", "Harrow Security"]],
  },
  {
    title: "RECON", kind: "ground",
    handles: ["NIGHTJAR", "HOLLOW", "VESPER", "BRACKEN", "LANTERN", "SABLE", "MISTRAL"],
    roles: ["marine", "medic", "sniper", "marine", "sniper", "engineer", "member"],
    places: [["Stanton", "Crusader", "Daymar"], ["Stanton", "Crusader", "Daymar"]],
    contracts: [["Find the Missing Crew", "Tidewater Rescue"], ["Map the Wreck Site", "Tidewater Rescue"]],
  },
  {
    title: "ASSAULT", kind: "mobile", ship: "RSI Constellation Andromeda",
    handles: ["BULWARK", "THISTLE", "ANVIL", "CORDITE", "GANNET", "RIPTIDE", "PARALLAX", "STARLING"],
    leader: PILOT, roles: ["marine", "medic", "pilot", "gunner", "marine", "copilot", "marine", "heavy"],
    places: [["Stanton", "ArcCorp", "Area18"], ["Stanton", "ArcCorp", "Baijini Point"]],
    contracts: [["Clear the Hijacked Station", "Harrow Security"], ["Return the Prisoners", "Harrow Security"]],
  },
  {
    title: "ANTI-VEHICLE", kind: "ground",
    handles: ["HARRIER", "JUNIPER", "OBSIDIAN", "TEMPEST", "WICKER", "CAIRN", "PLOVER"],
    leader: MEDIC, roles: ["heavy", "medic", "heavy", "marine", "heavy", "engineer", "miner"],
    places: [["Stanton", "Crusader", "Yela"], ["Stanton", "Crusader", "Yela"]],
    contracts: [["Stop the Armoured Column", "Harrow Security"], ["Guard the Relay [200 REP]", "Tidewater Rescue"]],
  },
  {
    title: "BOARDING", kind: "mobile", ship: "Aegis Hammerhead",
    handles: ["GRANITE", "SPARROW", "TINDER", "HEMLOCK", "COPPERHEAD", "MARLIN", "SEXTANT", "FERROUS", "UMBER"],
    roles: ["marine", "medic", "pilot", "gunner", "marine", "copilot", "engineer", "salvager", "member"],
    places: [["Stanton", "Crusader", "Orison"], ["Stanton", "Crusader", "Seraphim Station"]],
    contracts: [["Take Back the Tanker", "Northline Freight"], ["Search the Derelict", "Tidewater Rescue"]],
  },
];

/** The squads of the largest ops: after those above, the same parts played by others. */
const FIRST_HALVES = ["ASH", "BRIAR", "COLD", "DUSK", "EMBER", "FROST", "GALE", "HAZEL", "INK", "JADE", "KELP", "LARK", "MOSS", "NORTH", "OAK", "PINE", "RUST", "SALT", "THORN", "UPPER", "WREN"];
const SECOND_HALVES = ["BANK", "CLIFF", "DELL", "FALL", "FIELD", "GATE", "HELM", "LINE", "MARK", "POINT", "REACH", "RIDGE", "SHORE", "STONE", "WATCH", "WOOD"];
const OTHERS = SECOND_HALVES.flatMap((second) => FIRST_HALVES.map((first) => `${first}${second}`));
const MOST_SQUADS = 48;
{
  const parts = [...SQUADS];
  let used = 0;
  while (SQUADS.length < MOST_SQUADS) {
    const part = parts[SQUADS.length % parts.length];
    SQUADS.push({ ...part, handles: OTHERS.slice(used, used += part.handles.length) });
  }
}

/** Someone whose program vanished and came back under a new identity: the first one's record stayed behind. */
const EARLIER = { uid: "demo-kestrel-before", squad: 0, index: MEDIC };

/**
 * Who is away, whose game is not connected (then with the reason and the install), and who is marked as platoon leader or
 * commander, which is never a squad's leader: `[squad, place in it]`.
 */
const CASTS = {
  squad: { squads: 1, away: [0, 6], menu: [[0, 7, "wait", "HOTFIX"]], leads: [] },
  platoon: { squads: 3, away: [2, 6], menu: [[0, 7, "refused", "PTU"], [1, 7, "notel", "HOTFIX"]], leads: [[1, 0, "platoon"]] },
  company: { squads: 6, away: [4, 6], menu: [[0, 7, "refused", "PTU"], [1, 7, "notel", "HOTFIX"], [3, 6, "wait", "LIVE"], [5, 7, "nogame"]], leads: [[1, 0, "platoon"], [4, 0, "platoon"], [3, 0, "company"]] },
};

/** The largest ops: what is said of the company, and a leader for each platoon. */
CASTS["full-platoon"] = { ...CASTS.platoon, squads: 8, sizes: { squadsPerPlatoon: 8 } };
CASTS["full-company"] = {
  ...CASTS.company, squads: MOST_SQUADS, sizes: { platoons: 6, squadsPerPlatoon: 8 },
  leads: [[1, 0, "platoon"], [9, 0, "platoon"], [19, 0, "platoon"], [25, 0, "platoon"], [33, 0, "platoon"], [43, 0, "platoon"], [3, 0, "company"]],
};

const mod = (value, by) => ((value % by) + by) % by;
const between = (value, low, high) => Math.min(high, Math.max(low, value));
/** From 0 at `from` to 1 at `to`. */
const ramp = (u, from, to) => between((u - from) / (to - from), 0, 1);
const stepOf5 = (value) => 5 * Math.floor(value / 5);
const isAt = (spot, squad, index) => spot[0] === squad && spot[1] === index;

/** The latest of the given moments of the turn, as seconds before now; before the first one it is the last turn's. */
const sinceLatest = (u, moments) => Math.min(...moments.map((moment) => mod(u - moment, TURN_SECS)));

/** Health, and the state the game would report. Every squad member takes a hit or two during the fight. */
function healthOf(index, u) {
  if (index === DOWNS) {
    const since = sinceLatest(u, [DOWNED.down, DOWNED.up]);
    if (u >= DOWNED.down && u < DOWNED.up) return { hp: 0, state: "down", since };
    const hp = u < DOWNED.down ? 100 - 88 * ramp(u, DOWNED.hit, DOWNED.down) : 25 + 75 * ramp(u, DOWNED.up, 80);
    return { hp: Math.round(hp), since };
  }
  if (index === DIES) {
    const since = sinceLatest(u, [KILLED.down, KILLED.dead, KILLED.back]);
    if (u >= KILLED.dead && u < KILLED.back) return { hp: 0, state: "dead", since };
    if (u >= KILLED.down && u < KILLED.dead) return { hp: 0, state: "down", since };
    return { hp: Math.round(u < KILLED.down ? 100 - 88 * ramp(u, KILLED.hit, KILLED.down) : 100), since };
  }
  const hit = 14 + ((index * 11) % 28);
  const depth = index === MEDIC ? 86 : 30 + ((index * 17 + 34) % 45);
  return { hp: Math.round(100 - depth * ramp(u, hit - 8, hit) * (1 - ramp(u, hit + 4, hit + 26))) };
}

/** The health in fifths, as the slow record has it. */
const fifthsOf = ({ hp }) => Math.ceil(hp / 20);
const levelOf = ({ hp, state }) => state ?? (hp < 20 ? "crit" : hp < 40 ? "low" : "up");

function heartOf(index, u, { state }) {
  if (state === "dead") return 0;
  if (state === "down") return 48 + (u % 3);
  const rest = 58 + ((index * 3) % 13);
  const peak = 126 + ((index * 13) % 30);
  const effort = ramp(u, FIGHT[0], FIGHT[1]) * (1 - ramp(u, FIGHT[2], FIGHT[3]));
  return Math.round(rest + effort * (peak - rest) + 3 * Math.sin(u * 0.7 + index));
}

/** What the suit and the body report. Four troubles are dealt out to the first four of a squad, a different one each. */
function bodyOf(squad, index, u) {
  const trouble = index < 4 ? ["cold", "thirst", "air", "radiation"][(index + squad) % 4] : null;
  const during = (from, to) => ramp(u, from, from + 12) * (1 - ramp(u, to, to + 12));
  const body = { o2: 100, bt: 36.5 + (index % 3) * 0.5, food: 90 - 5 * (index % 5), water: 85 - 5 * (index % 4) };
  if (trouble === "cold") body.bt = Math.round(2 * (37 - 4 * during(70, 100))) / 2;
  if (trouble === "thirst") body.water = stepOf5(60 - 50 * during(20, 90));
  if (trouble === "air") body.o2 = Math.round(100 - 93 * ramp(u, 10, 46) * (1 - ramp(u, 50, 58)));
  // Always a trace, and for a short while enough to matter.
  if (trouble === "radiation") body.rad = Number((0.02 + 2.4 * during(28, 40)).toPrecision(2));
  // The first squad has a second one short of air, one the medicine got to, and one far away from the fight, in a bar.
  if (squad === 0 && index === GUNNER) body.o2 = Math.round(100 - 76 * ramp(u, 26, 40) * (1 - ramp(u, 54, 62)));
  if (squad === 0 && index === DOWNS && u >= DOWNED.up && u < 80) body.tox = u < 66 ? 2 : 1;
  if (squad === 0 && index === ELSEWHERE && u >= 30 && u < 90) body.tox = u < 42 || u >= 64 ? 2 : 3;
  // And you: chilled on the way, with something against it.
  if (squad === 0 && index === 0 && u >= 78 && u < 98) body.tox = u < 90 ? 3 : 2;
  return body;
}

/** The take-off goes wrong: the shields fail, the ship is hit, a missile follows, and the jump saves everyone. */
function alarmsAt(u) {
  if (u < AIRBORNE || u >= DEPART) return {};
  return { al: u < 65 ? { s: 1 } : u < 67 ? { s: 2 } : u < 71 ? { h: 1, s: 2 } : { m: 1, s: 2 } };
}

/** What the pilot of a ship under fire has left: the shield's faces, and decoys and noise. */
function defences(u) {
  const drain = ramp(u, AIRBORNE, DEPART) * (1 - ramp(u, 80, 98));
  const sf = [90, 25, 60, 45].map((most) => stepOf5(100 - most * drain));
  const fired = Math.floor(between(u - AIRBORNE, 0, 12));
  return { sh: stepOf5((sf[0] + sf[1] + sf[2] + sf[3]) / 4), sf, cm: { d: 24 - 2 * fired, n: 12 - Math.floor(fired / 2) } };
}

/** The ship's pilot reports its state; `h2` and `qf` are used on the way and filled up after landing. */
const shipState = (flight) => ({ hull: 92, sh: 100, h2: 80 - stepOf5(20 * flight), qf: 90 - stepOf5(30 * flight) });

/** Where the member is: aboard or not, seated or not, and what they steer. `here` is the place the squad is at this moment. */
function positionOf(squad, index, u, { from, to, state, startOfTurn }) {
  const { kind, ship, handles } = SQUADS[squad];
  const owned = (name, owner) => `${name} : ${handles[owner]}`;
  const seat = { [PILOT]: "pilot", [GUNNER]: "gunner" }[index];
  const inSeat = (crew) => (crew ? { loco: "seated", crew } : { loco: "on_foot" });

  if (kind === "split") {
    if (index === ROVER) {
      return {
        slow: { place: from, ship: owned(ROVER_NAME, ROVER), veh: "ground", ...inSeat("pilot"), qt: { n: ROVER_NAME, state: "off" } },
        fast: { hull: 78, sh: 0, h2: 65, qf: 0 },
      };
    }
    if (![MEDIC, PILOT, GUNNER].includes(index)) return { slow: { place: from, loco: "on_foot" } };
    // It stays over the fight, and is shot at.
    const sh = stepOf5(90 - 60 * ramp(u, 10, 40) + 60 * ramp(u, 70, 110));
    return {
      slow: { place: from, ship: owned(ship, PILOT), veh: "spaceship", ...inSeat(seat), ...(seat === "pilot" && { qt: { n: ship, state: "idle" }, mm: "scm" }) },
      fast: seat === "pilot" ? { hull: 64, sh, sf: [stepOf5(between(sh - 20, 0, 100)), stepOf5(between(sh + 20, 0, 100))], h2: 70, qf: 85, ...(u >= 16 && u < 42 && { al: { h: 1 } }) } : {},
    };
  }

  const boards = BOARD + (index === PILOT ? 0 : 2 * index);
  // The crew leaves last.
  const leaves = LAND + ({ [PILOT]: 10, [GUNNER]: 9 }[index] ?? index);
  const place = u < DEPART ? from : u < ARRIVE ? from.slice(0, 1) : to;
  if (kind === "ground" || state === "dead" || u < boards || u >= leaves) return { slow: { place, loco: "on_foot" } };
  // The pilot gets up as soon as the ship has landed; from then on nobody flies it.
  const steering = index === PILOT && u < LAND;
  const drive = u < SPOOL ? { state: "idle" }
    : u < DEPART ? { state: "aligning", dest: to.at(-1) }
    : u < ARRIVE ? { state: "traveling", dest: to.at(-1), eta: startOfTurn + ARRIVE * 1000 }
    : { state: "cooldown" };
  return {
    slow: { place, ship: owned(ship, PILOT), veh: "spaceship", ...inSeat(index === PILOT && !steering ? undefined : seat), ...(steering && { qt: { n: ship, ...drive }, mm: u >= SPOOL && u < ARRIVE ? "nav" : "scm", ...((u < AIRBORNE || u >= TOUCHDOWN) && { ld: true }) }) },
    fast: steering ? { ...shipState(ramp(u, DEPART, ARRIVE)), ...defences(u), ...alarmsAt(u) } : {},
  };
}

/** On another shard: digging on a moon, and in a bar in between. */
function awayFromAll(u) {
  if (u >= 28 && u < 92) return { slow: { place: ["Stanton", "ArcCorp", "Area18"], loco: "on_foot", arm: true }, fast: {} };
  const ship = "MISC Prospector";
  return {
    slow: { place: ["Stanton", "ArcCorp", "Wala"], ship: `${ship} : ${SQUADS[0].handles[ELSEWHERE]}`, veh: "spaceship", loco: "seated", crew: "pilot", qt: { n: ship, state: "idle" } },
    fast: { hull: 96, sh: 100, h2: 75, qf: 80 },
  };
}

const STATIONS = ["Port Tressler", "Baijini Point", "Seraphim Station"];
/** The climate outside, by the last part of the place. */
const CLIMATES = {
  "New Babbage": { xt: -24, atm: 0.9, g: 1 }, Lorville: { xt: 44, atm: 1.1, g: 0.9 }, Daymar: { xt: 31, atm: 0.6, g: 0.3 },
  Yela: { xt: -42, air: false, atm: 0.2, g: 0.3 }, Orison: { xt: 12, atm: 1, g: 1 },
};
const INDOORS = { xt: 21, atm: 1, g: 1 };
const VACUUM = { xt: -120, air: false, atm: 0, g: 0 };

/** What is around someone. The leaders work outside the stations, and the medics where it is coldest. */
function surroundingsOf(index, { place, ship }) {
  const here = place.at(-1);
  if (ship) return INDOORS;
  if (STATIONS.includes(here)) return index === 0 ? VACUUM : INDOORS;
  if (here === "New Babbage" && index === MEDIC) return { ...CLIMATES[here], xt: -60 };
  return CLIMATES[here] ?? INDOORS;
}

/** The seat of someone who has one and what they do in it. */
function dutyOf(squad, { loco, crew, qt }) {
  if (loco !== "seated") return {};
  if (crew === "gunner") return { seat: "Upper turret", op: "turret" };
  if (qt?.n === "MISC Prospector") return { seat: "Pilot seat", op: "mining" };
  return { seat: "Pilot seat", op: qt?.state === "aligning" ? "qnav" : SQUADS[squad].kind === "split" && qt?.state === "idle" ? "scan" : "flight" };
}

/** What the gunner brought home from the fight, until the medic has seen to it. */
function injuriesOf(index, u, startOfTurn) {
  if (index !== GUNNER || u < 24 || u >= 104) return [];
  const minor = { p: "Torso", s: "minor", t: 3, at: startOfTurn + 24_000 };
  return u < 34 ? [minor] : [{ p: "Left arm", s: "severe", t: 1, at: startOfTurn + 34_000 }, minor];
}

/** You have the game's Debug Info setting on: the server struggles in the middle of the fight. */
function connectionOf(u) {
  const strain = ramp(u, 30, 44) * (1 - ramp(u, 50, 62));
  return { sv: Math.round(28 - 23 * strain), ping: 10 * Math.round(9 + 46 * strain) };
}

/** `run` counts the turns: each one is a contract of its own, as a finished one never starts again. */
function contractOf(squad, run, u, startOfTurn) {
  const { kind, contracts } = SQUADS[squad];
  const [title, giver] = contracts[mod(run, 2)];
  const objectives = kind === "mobile" ? ASHORE : ON_SITE;
  const done = STEPS.filter((step) => u >= step).length;
  return {
    id: `demo-contract-${squad + 1}-${run + 1}`, t: title, g: giver, o: objectives[Math.min(done, objectives.length - 1)],
    n: done, m: objectives.length, end: startOfTurn + DEADLINE_SECS * 1000,
  };
}

/** One member's two records at `tick` (ms), which is `secs` after the start. */
function memberAt(squad, index, secs, tick) {
  // Those who play a part again are not in step with the first ones.
  const along = secs + squad * OFFSET_SECS + 7 * Math.floor(squad / 6);
  const u = mod(along, TURN_SECS);
  const run = Math.floor(along / TURN_SECS);
  const turn = mod(run, 2);
  const startOfTurn = tick - u * 1000;
  const { handles, places } = SQUADS[squad];
  const health = healthOf(index, u);
  const elsewhere = squad === 0 && index === ELSEWHERE;
  const position = elsewhere
    ? awayFromAll(u)
    : positionOf(squad, index, u, { from: places[turn], to: places[1 - turn], state: health.state, startOfTurn });
  const older = OLDER.includes(index);
  const injuries = injuriesOf(index, u, startOfTurn);
  return {
    slow: {
      handle: handles[index], lvl: levelOf(health), hb: fifthsOf(health), ...(health.since !== undefined && { st_at: tick - health.since * 1000 }),
      ...position.slow, shard: elsewhere ? "demo-shard-b" : "demo-shard-a",
      // The gunner forgot to share the contract, so there is someone who is not on it.
      ...(index !== GUNNER && { ct: contractOf(squad, run, u, startOfTurn) }),
      ...(!older && { ...dutyOf(squad, position.slow), jn: nonceOf(handles[index]), jk: claimed(handles[index]) }), ...(injuries.length && { inj: injuries }),
      in_game: true, ch: "LIVE", seen: tick, ver: older ? OLDER_VERSION : VERSION,
    },
    fast: {
      hp: health.hp, hr: heartOf(index, u, health), ...bodyOf(squad, index, u), ...position.fast,
      ...(!older && surroundingsOf(index, position.slow)), ...(squad === 0 && index === 0 && connectionOf(u)), seen: tick,
    },
  };
}

/**
 * The demo at `now` (Unix ms) for a run that began at `startedAt`: a raw op in the database's shape, to be given to `cleanOp`.
 * The same whole second since `startedAt` always gives the same op. The viewer is `DEMO_ME`.
 * @param {string} script one of DEMOS in op.js: "full-platoon" has 8 squads and "full-company" 6 platoons of 8, "newcomer" is the platoon with the viewer in no squad,
 * "handover" the squad whose owner offers the op to the viewer
 * @returns {{ meta: object, units: object, assign: object, roster: object, vitals: object, pages: object, claims: object, slots: object }}
 * `vitals` holds everyone; a page that wants to behave as it does online keeps only the uids from `vitalsInterest`.
 */
export function demoOp(script, now, startedAt) {
  const newcomer = script === "newcomer";
  const handover = script === "handover";
  const cast = newcomer ? "platoon" : handover ? "squad" : script;
  const shape = cast.replace("full-", "");
  const { squads, away, menu, leads, sizes } = CASTS[cast];
  const names = { squad: "SALVAGE RUN", platoon: "NIGHT SHIFT", company: "COPPER COMPANY" };
  const { meta, units } = newOpPlan(shape, { ...sizes, name: names[shape], squads: SQUADS.map(({ title }) => ({ title })) });
  const secs = Math.floor((now - startedAt) / 1000);
  const tick = startedAt + secs * 1000;
  const op = { meta: { ...meta, by: handover ? pageOf(SQUADS[0].handles[GUNNER]) : DEMO_PAGE, created: startedAt, ...(handover && { offer: DEMO_PAGE }) }, units, assign: {}, roster: {}, vitals: {}, pages: {}, claims: {}, slots: {} };

  SQUADS.slice(0, squads).forEach(({ handles, roles, leader = 0 }, squad) => handles.forEach((handle, index) => {
    const uid = squad === 0 && index === 0 ? DEMO_ME : `demo-${handle.toLowerCase()}`;
    const lead = leads.find((spot) => isAt(spot, squad, index))?.[2] ?? (index === leader ? "squad" : null);
    op.assign[uid] = { unit: `s${squad + 1}`, role: roles[index], ...(lead && { lead }) };
    const inMenu = menu.find((spot) => isAt(spot, squad, index));
    if (inMenu) {
      const [, , gl, ch] = inMenu;
      const along = mod(secs, DEMO_LOOP_SECS);
      const gs = squad > 0 || along < AT_MENU ? null : along < LOADING ? "menu" : "load";
      op.roster[uid] = { handle, lvl: "unknown", in_game: false, ...(gs ? { gs } : { gl }), ...(ch && { ch }), seen: tick, ver: VERSION };
      op.vitals[uid] = { seen: tick };
      return;
    }
    // Someone who is away left the same last record behind, however late it is.
    const isAway = isAt(away, squad, index);
    const { slow, fast } = isAway ? memberAt(squad, index, -squad * OFFSET_SECS, tick - AWAY_SECS * 1000) : memberAt(squad, index, secs, tick);
    op.roster[uid] = slow;
    // Everyone who joined from a board was recognised there.
    if (slow.jn) {
      op.claims[claimed(handle)] = { by: pageOf(handle), slot: "0" };
      op.slots[pageOf(handle)] = { 0: claimed(handle) };
      op.pages[pageOf(handle)] = uid;
    }
    op.vitals[uid] = fast;
  }));

  if (newcomer) {
    op.assign[DEMO_ME] = { role: "member" };
    op.assign[`demo-${SQUADS[0].handles[PILOT].toLowerCase()}`].lead = "squad";
  }

  const earlier = memberAt(EARLIER.squad, EARLIER.index, 0, tick - AWAY_SECS * 1000);
  op.assign[EARLIER.uid] = { unit: `s${EARLIER.squad + 1}`, role: SQUADS[EARLIER.squad].roles[EARLIER.index] };
  op.roster[EARLIER.uid] = earlier.slow;
  op.vitals[EARLIER.uid] = earlier.fast;
  op.roster[`demo-${earlier.slow.handle.toLowerCase()}`].id = "new";

  if (shape !== "squad") {
    const uid = "demo-wayfarer";
    op.roster[uid] = {
      handle: "WAYFARER", lvl: "up", loco: "on_foot", place: ["Stanton", "microTech", "Port Tressler"],
      shard: "demo-shard-a", in_game: true, seen: tick, ver: OLDER_VERSION,
    };
    op.vitals[uid] = { hp: 100, o2: 100, hr: 64 + (mod(secs, 4) % 3), bt: 37, food: 70, water: 65, seen: tick };
  }
  return op;
}
