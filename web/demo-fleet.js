// The demo ops of the fleet view: many ships at once, each with a part of its own, a pure function of the script and the seconds
// since it started, like demo.js. All names of people are invented.
import { DEMO_ME, DEMO_NONCE, DEMO_PAGE } from "./demo.js";
import { claimKey, newOpPlan } from "./op.js";

const VERSION = "0.2.5";
/** One turn of the script. */
const TURN_SECS = 120;
const SHARD = "demo-shard-a";
/** The claim that tells the viewer's page who its player is. */
const CLAIM = claimKey(DEMO_NONCE);

const stepOf5 = (value) => 5 * Math.floor(value / 5);
const between = (value, low, high) => Math.min(high, Math.max(low, value));
/** From 0 at `from` to 1 at `to`. */
const ramp = (u, from, to) => between((u - from) / (to - from), 0, 1);

/** What each ship does at second `u` of the turn: the pilot's two records, as far as they are about the ship. */
const PARTS = {
  // A missile first, then hits; both stay a while.
  attacked: (u) => ({
    slow: { state: "idle", mm: "scm" },
    fast: { hull: Math.round(88 - 40 * ramp(u, 10, 100)), sh: stepOf5(70 - 60 * ramp(u, 0, 60)), ...(u % 60 < 35 ? { al: { m: 1, s: 1 } } : u % 60 < 50 ? { al: { h: 1, s: 2, p: 1 } } : { al: { s: 2 } }) },
  }),
  jumping: (u, startOfTurn) => ({
    slow: u < 90 ? { state: "traveling", mm: "nav", dest: "Port Tressler", eta: startOfTurn + 90_000 } : u < 105 ? { state: "cooldown", mm: "nav" } : { state: "aligning", mm: "nav", dest: "Port Tressler" },
    fast: { hull: 100, sh: 100 },
  }),
  spooling: (u) => ({ slow: u < 100 ? { state: "aligning", mm: "nav", dest: "Seraphim Station" } : { state: "idle", mm: "nav" }, fast: { hull: 97, sh: 100 } }),
  cooling: (u) => ({ slow: { state: u < 80 ? "cooldown" : "idle", mm: "nav" }, fast: { hull: 81, sh: 95 } }),
  landed: () => ({ slow: { state: "idle", mm: "scm", ld: true }, fast: { hull: 100, sh: 100 } }),
  cruising: () => ({ slow: { state: "idle", mm: "nav" }, fast: { hull: 100, sh: 100 } }),
  fighting: (u) => ({ slow: { state: "idle", mm: "scm" }, fast: { hull: 76, sh: stepOf5(85 - 40 * ramp(u, 20, 60) + 40 * ramp(u, 70, 110)) } }),
  hit: (u) => ({ slow: { state: "idle", mm: "scm" }, fast: { hull: Math.round(44 - 10 * ramp(u, 0, 100)), sh: 15, al: u < 90 ? { h: 1, t: 1, w: 2 } : { t: 1, w: 2 } } }),
  battered: () => ({ slow: { state: "idle", mm: "scm" }, fast: { hull: 19, sh: 0, al: { p: 2, w: 1, t: 2, s: 2, c: 1, r: 1 } } }),
};

/** `crew`: who sits where; whoever has no seat stands. The four of `fleet` come first. `part` null: somebody who is not in the op flies it. */
const SHIPS = [
  { ship: "Anvil Carrack", part: "attacked", handles: ["VANGUARD", "KESTREL", "HALYARD", "TUNGSTEN", "MAGPIE", "COBALT"], pilot: 2, gunners: [3, 4], down: 5 },
  { ship: "RSI Constellation Andromeda", part: "jumping", handles: ["BULWARK", "THISTLE", "ANVIL", "CORDITE"], pilot: 2, gunners: [3] },
  { ship: "Drake Cutlass Black", part: null, owner: "OUTRIDER", handles: ["IRONWOOD", "SALTMARSH"], pilot: null, gunners: [0, 1] },
  { ship: "Aegis Hammerhead", part: "fighting", handles: ["GRANITE", "SPARROW", "TINDER", "HEMLOCK", "COPPERHEAD", "MARLIN", "SEXTANT", "FERROUS"], pilot: 2, gunners: [1, 3, 4, 5], hurt: 6 },
  { ship: "Anvil Valkyrie", part: "landed", handles: ["NIGHTJAR", "HOLLOW"], pilot: 0, gunners: [1] },
  { ship: "Aegis Gladius", part: "cruising", handles: ["VESPER"], pilot: 0, gunners: [] },
  { ship: "Aegis Gladius", part: "hit", handles: ["BRACKEN"], pilot: 0, gunners: [], hurt: 0 },
  { ship: "Crusader Mercury Star Runner", part: "spooling", handles: ["LANTERN", "SABLE", "MISTRAL"], pilot: 0, gunners: [1] },
  { ship: "MISC Freelancer", part: "battered", handles: ["HARRIER", "JUNIPER"], pilot: 1, gunners: [0] },
  { ship: "Origin 600i", part: "cooling", handles: ["OBSIDIAN", "TEMPEST", "WICKER"], pilot: 1, gunners: [2] },
  { ship: "Argo Raft", part: "cruising", handles: ["CAIRN", "PLOVER"], pilot: 0, gunners: [] },
  { ship: "Esperia Prowler", part: "fighting", handles: ["LODESTAR", "DRIFTWOOD", "PALISADE"], pilot: 0, gunners: [] },
  { ship: "RSI Zeus", part: "hit", handles: ["OSPREY", "TALLOW"], pilot: 0, gunners: [1] },
  { ship: "Tumbril Cyclone", part: "landed", veh: "ground", handles: ["QUARRY"], pilot: 0, gunners: [] },
];
const WALKERS = ["FLINTLOCK", "GANNET", "RIPTIDE", "PARALLAX", "STARLING", "UMBER", "BASALT", "CINDER", "WAYFARER", "ASHBANK", "COLDGATE", "LARKFIELD"];
/** Of those on foot: down, dead, and away (who is in no box). */
const [FALLEN, DEAD, AWAY] = [2, 4, 5];

/** The scripts: how many ships, how many people in no ship, and the shape of the op. */
export const FLEETS = {
  fleet: { ships: 4, walkers: 7, shape: "platoon" },
  "fleet-12": { ships: 12, walkers: 12, shape: "company" },
  "fleet-14": { ships: 14, walkers: 12, shape: "company" },
};
const NAMES = { platoon: "NIGHT SHIFT", company: "COPPER COMPANY" };
const MOST_SQUADS = { platoon: 3, company: 6 };

/** Health of someone with nothing, with a wound that heals, or down. */
function bodyOf(index, u, { hurt, down }) {
  if (down) return { hp: 0, lvl: "down", since: 20 + u };
  const hp = hurt ? 34 : 100 - ((index * 13) % 45);
  return { hp, lvl: hp < 40 ? "low" : "up" };
}

/**
 * The demo at `now` (Unix ms) for a run that began at `startedAt`, as `demoOp` in demo.js gives it. The viewer is `DEMO_ME`, the
 * commander, aboard the first ship.
 * @param {string} script one of FLEETS
 */
export function fleetOp(script, now, startedAt) {
  const { ships, walkers, shape } = FLEETS[script];
  const { meta, units } = newOpPlan(shape, { name: NAMES[shape], squadsPerPlatoon: 3 });
  const secs = Math.floor((now - startedAt) / 1000);
  const tick = startedAt + secs * 1000;
  const u = ((secs % TURN_SECS) + TURN_SECS) % TURN_SECS;
  const startOfTurn = tick - u * 1000;
  const op = { meta: { ...meta, by: DEMO_PAGE, created: startedAt }, units, assign: {}, roster: {}, vitals: {}, pages: { [DEMO_PAGE]: DEMO_ME }, claims: { [CLAIM]: { by: DEMO_PAGE, slot: "0" } }, slots: { [DEMO_PAGE]: { 0: CLAIM } } };

  function add(handle, squad, body, slow, fast = {}, seen = tick) {
    const uid = handle === SHIPS[0].handles[0] ? DEMO_ME : `demo-${handle.toLowerCase()}`;
    op.assign[uid] = { unit: `s${1 + (squad % MOST_SQUADS[shape])}`, role: slow.crew === "pilot" || slow.crew === "gunner" ? slow.crew : "marine", ...(uid === DEMO_ME && { lead: shape }) };
    op.roster[uid] = {
      handle, lvl: body.lvl, hb: Math.ceil(body.hp / 20), ...(body.since !== undefined && { st_at: tick - body.since * 1000 }),
      ...slow, ...(uid === DEMO_ME && { jn: DEMO_NONCE, jk: CLAIM }), shard: SHARD, in_game: true, ch: "LIVE", seen, ver: VERSION,
    };
    op.vitals[uid] = { hp: body.hp, o2: 100, hr: body.lvl === "dead" ? 0 : 62 + ((handle.length * 7) % 30), bt: 37, food: 80, water: 75, ...fast, seen };
  }

  SHIPS.slice(0, ships).forEach(({ ship, part, owner, veh = "spaceship", handles, pilot, gunners, hurt, down }, i) => {
    const channel = `${ship} : ${owner ?? handles[pilot]}`;
    const { slow, fast } = part ? PARTS[part](u, startOfTurn) : {};
    const place = part === "jumping" && u < 90 ? ["Stanton"] : ["Stanton", "Crusader", "Orison"];
    handles.forEach((handle, index) => {
      const seat = index === pilot ? "pilot" : gunners.includes(index) ? "gunner" : null;
      const { mm, ld, ...drive } = slow ?? {};
      const steers = seat === "pilot" && { qt: { n: ship, ...drive }, mm, ...(ld && { ld }) };
      add(handle, i, bodyOf(index + i, u, { hurt: index === hurt, down: index === down }),
        { place, ship: channel, veh, ...(seat ? { loco: "seated", crew: seat } : { loco: "on_foot" }), ...steers }, steers ? fast : {});
    });
  });

  WALKERS.slice(0, walkers).forEach((handle, index) => {
    const body = index === DEAD ? { hp: 0, lvl: "dead", since: 90 } : bodyOf(index, u, { hurt: index === 1, down: index === FALLEN });
    add(handle, index, body, { place: ["Stanton", "Crusader", "Daymar"], loco: "on_foot" }, {}, index === AWAY ? tick - 200_000 : tick);
  });
  return op;
}
