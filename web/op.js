// Pure rules of an op (squads, platoons, company): no DOM, no network, no clock (time is passed in as `now`, Unix ms).
//
// Unknown values: numbers a page prints (hp, o2, hr, hull, fuel) are `undefined`, as `percentText` expects;
// times, ids and names that may be missing are `null`; texts are "".
import { sha256 } from "./digest.js";
import { matchSeats } from "./boarding.js";
import { isPlain } from "./names.js";
import {
  APP_NAME, LOCOS, ROLES, VEHICLES, byHandle, clamp, cleanPercent, cleanText, isAbsent,
  isRecord, manned, mostShared, mostSharedValues, oneOf, otherShard, parseShip, sameArea, whereabouts,
} from "./logic.js";

/** A member whose fast record the page has is offline when the newest `seen` is older than this. */
export const OFFLINE_FAST_MS = 25_000;
/** The same when the page has only the slow record. */
export const OFFLINE_SLOW_MS = 150_000;
/** A program refreshes its slow record every 60 s, so one older than another by more than this has stopped. */
const SUPERSEDED_MS = 90_000;
/** Members not heard from for longer than this are not shown at all. */
const HIDDEN_AFTER_MS = 600_000;

// Times come from other people's clocks and programs. One outside these years is a mistake (seconds for milliseconds, say),
// and so is a span of more than a day.
const TIME_FROM = Date.UTC(2020, 0, 1);
const TIME_TO = Date.UTC(2100, 0, 1);
const LONGEST_SPAN_MS = 86_400_000;
/** PC clocks differ: a moment that seems to be ahead by up to this much is taken as now. */
const CLOCK_SKEW_MS = 300_000;

// Hazard thresholds, provisional until real sessions say otherwise. LOW, WARN and BAD include the number itself.
const O2_LOW = 30;
const O2_BAD = 10;
// The rate from which the game's own telemetry viewer cautions; a small background rate is normal.
const RAD_WARN = 0.3;
const COLD_BELOW_C = 35;
const HOT_ABOVE_C = 39;
const TOX_WARN = 2;
const TOX_BAD = 3;
const WATER_LOW = 15;
const FOOD_LOW = 15;
/** How many hazard marks a row has room for: show `hazards.slice(0, HAZARDS_SHOWN)`. */
export const HAZARDS_SHOWN = 3;

export const SHAPES = ["squad", "platoon", "company"];
/** The scripted ops: one of each shape, the largest platoon and company, a platoon you have joined without a squad, and three with many ships (see demo-fleet.js). */
export const DEMOS = [...SHAPES, "full-platoon", "full-company", "newcomer", "handover", "fleet", "fleet-12", "fleet-14"];
/** How many platoons a company can have, and how many squads each platoon: from, to, and unless told. */
export const SIZES = { platoons: { from: 2, to: 6, usual: 2 }, squads: { from: 2, to: 8, usual: 3 } };
export const SQUAD_NAMES = [
  "ALPHA", "BRAVO", "CHARLIE", "DELTA", "ECHO", "FOXTROT", "GOLF", "HOTEL",
  "INDIA", "JULIETT", "KILO", "LIMA", "MIKE", "NOVEMBER", "OSCAR", "PAPA",
  "QUEBEC", "ROMEO", "SIERRA", "TANGO", "UNIFORM", "VICTOR", "WHISKEY", "XRAY", "YANKEE", "ZULU",
];
export const PLATOON_NAMES = ["1ST PLATOON", "2ND PLATOON", "3RD PLATOON", "4TH PLATOON", "5TH PLATOON", "6TH PLATOON"];

const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const NONCE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const OP_NAME_LIMIT = 40;
const UNIT_NAME_LIMIT = 24;
const TITLE_LIMIT = 40;
const INSTALL_LIMIT = 24;
const PLATOON_ID = /^p[1-6]$/;
const SQUAD_ID = /^s([1-9]|[1-3][0-9]|4[0-8])$/;
const UID = /^[\w-]{1,128}$/;
/** An org's id and its tag. */
export const ORG = /^[A-Za-z0-9]{16}$/;
export const TAG = /^[A-Z0-9]{2,6}$/;
const NONCE = /^[\w-]{8,32}$/;
/** What this site makes. A nonce of another form was public before anyone could claim it, so its claim says nothing. */
const OWN_NONCE = /^c-[A-Za-z0-9]{16}$/;
const CLAIM_KEY = /^[\w-]{32}$/;
const CLAIM_SLOT = /^([0-9]|[1-4][0-9])$/;
const LEVELS = { up: "up", low: "low", crit: "critical", down: "down", dead: "dead", unknown: "unknown" };
const LEADS = ["squad", "platoon", "company"];
const LEAD_TEXTS = { squad: "Squad leader", platoon: "Platoon leader", company: "Commander" };
const CREWS = ["pilot", "gunner", "crew"];
/** Why the game is not connected, as a program reports it; the words for each are in readout.js. */
const LINKS = ["wait", "notel", "refused", "nogame"];
/** The game itself when nobody is in it. */
const GAME_STATES = ["menu", "load"];
/** What someone in a seat operates. */
const OPERATIONS = ["flight", "combat", "turret", "missile", "scan", "mining", "qnav", "refuel", "salvage"];
const MASTER_MODES = ["nav", "scm", "stealth"];
const SEVERITIES = ["minor", "moderate", "severe"];
const INJURIES = 4;
/** The lights of a vehicle and the levels each can have. */
const ALARMS = { m: [1], h: [1], x: [1], p: [1, 2], w: [1, 2], t: [1, 2], s: [1, 2], c: [1, 2], q: [1, 2], r: [1, 2] };
const DRIVES = ["off", "idle", "aligning", "traveling", "cooldown"];
const EFFECTIVE = ["up", "low", "critical", "unknown"];
/** What the brief record holds as the slow record has it. It also has `pl`, the last part of the place. */
export const BRIEF = ["handle", "lvl", "hb", "st_at", "in_game", "gs", "shard", "jn", "id", "ship", "crew", "loco", "seen"];
/** What of it says how someone is and not who they are: only this is taken from a brief record where there is a slow one. */
const STATE = ["lvl", "hb", "st_at", "in_game", "gs", "shard", "ship", "crew", "loco", "seen"];

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const matching = (pattern, value) => (typeof value === "string" && pattern.test(value) ? value : null);
/** Whether this can be a player's or a page's id, and so a part of a path on the hub. */
export const isUid = (value) => matching(UID, value) !== null;
/** The map's own entry: ids come from outside, so "constructor" must not find anything. */
export const own = (map, key) => (typeof key === "string" && Object.hasOwn(map, key) ? map[key] : undefined);
/** Clean text cut to `limit` without leaving half of a two-part character at the end. */
const text = (value, limit) => cleanText(value, limit).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
/** A Unix ms time, or undefined when nobody can mean it: moving it to an edge would only make another wrong time. */
const cleanTime = (value) => (Number.isFinite(value) && value >= TIME_FROM && value <= TIME_TO ? value : undefined);
/** The names of the squads are letters while there are any. */
const defaultName = (id) => (id[0] === "p" ? PLATOON_NAMES : SQUAD_NAMES)[Number(id.slice(1)) - 1] ?? `SQUAD ${id.slice(1)}`;

// ---- creating an op ----

/** A name as typed on the setup page: clean, upper case, within the limit (which upper-casing can pass). */
const typedName = (value, limit) => text(cleanText(value, Infinity).toUpperCase(), limit);
export const typedUnitName = (value) => typedName(value, UNIT_NAME_LIMIT);
export const typedTitle = (value) => typedName(value, TITLE_LIMIT);
export const typedOpName = (value) => typedName(value, OP_NAME_LIMIT);

function count(value, { from, to, usual }) {
  const typed = typeof value === "string" && value.trim() !== "";
  const number = typed || typeof value === "number" ? Math.round(Number(value)) : NaN;
  return Number.isFinite(number) ? clamp(number, from, to) : usual;
}

/**
 * The units of a new op. `options`: `name`, `platoons` (company only) and `squadsPerPlatoon` (platoon and company), both within
 * `SIZES`, `squads` (`[{ name, title }]`, overrides the default names in order, across the company).
 * An unknown shape makes a squad op. `org`: `{ id, n, tag }` of the org that it is run for, null for nobody.
 * @returns {{ meta: { shape: string, name?: string, org?: string, on?: string, ot?: string }, units: Object<string, { kind: "platoon"|"squad", name: string, title?: string, parent?: string, order: number }> }}
 * Ready to write as it is, once the caller has added `created` (the server's time) and `by` (their uid) to `meta`.
 */
export function newOpPlan(shape, options) {
  const { name, platoons, squadsPerPlatoon, squads, org } = options ?? {};
  const kind = oneOf(SHAPES, shape) ?? "squad";
  const opName = typedOpName(name);
  const units = {};
  let made = 0;
  const addSquad = (order, parent) => {
    const id = `s${made + 1}`;
    const asked = Array.isArray(squads) ? squads[made] : null;
    const title = typedTitle(asked?.title);
    units[id] = {
      kind: "squad", name: typedUnitName(asked?.name) || defaultName(id),
      ...(title && { title }), ...(parent && { parent }), order,
    };
    made += 1;
  };
  if (kind === "squad") addSquad(0);
  else {
    for (let p = 0; p < (kind === "company" ? count(platoons, SIZES.platoons) : 1); p += 1) {
      const id = `p${p + 1}`;
      units[id] = { kind: "platoon", name: defaultName(id), order: p };
      for (let s = 0; s < count(squadsPerPlatoon, SIZES.squads); s += 1) addSquad(s, id);
    }
  }
  return { meta: { shape: kind, ...(opName && { name: opName }), ...(org && { org: org.id, on: org.n, ot: org.tag }) }, units };
}

const pickFrom = (alphabet, values) => Array.from(values, (value) => alphabet[Math.abs(value) % alphabet.length]).join("");

/** A new op code from 12 random whole numbers (`crypto.getRandomValues(new Uint32Array(12))`). @returns {string} 12 characters */
export function newCode(randomValues) {
  return pickFrom(CODE_ALPHABET, randomValues);
}

/** A new join nonce from 16 random whole numbers. @returns {string} "c-" and 16 characters of A-Z a-z 0-9 */
export function newNonce(randomValues) {
  return `c-${plainText(randomValues)}`;
}

/** A text of A-Z a-z 0-9, a character for each random whole number. */
export const plainText = (randomValues) => pickFrom(NONCE_ALPHABET, randomValues);

/** Whether a nonce has the form of those that are claimed before anyone can read them. */
export const isOwnNonce = (nonce) => typeof nonce === "string" && OWN_NONCE.test(nonce);

/** How many claims an identity can make in an op: the hub gives it this many slots, each for one claim and for good. */
const CLAIM_SLOTS = 50;
/** The first slot that is free, or null. `used`: those that are not. */
export function freeSlot(...used) {
  for (let slot = 0; slot < CLAIM_SLOTS; slot += 1) if (!used.some((slots) => slots.has(String(slot)))) return String(slot);
  return null;
}

/**
 * Where a nonce is claimed on the hub: a digest of it, in the form of a nonce. Everyone in the op can read the claims, and must not
 * learn a nonce from them before a program has uploaded it; whoever reads it in a record finds its claim. @returns {string} 32 characters
 */
export function claimKey(nonce) {
  const bytes = sha256(nonce).slice(0, 24);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

/** A code as shown. @returns {string} "XXXX-XXXX-XXXX" */
export function formatCode(code) {
  return code.match(/.{1,4}/g).join("-");
}

/** A code as typed: case, spaces and dashes do not matter, O is 0, I and L are 1. @returns {string|null} 12 characters, or null */
export function parseCode(typed) {
  const code = String(typed ?? "").toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(code) ? code : null;
}

// ---- links ----

/**
 * A view is `{ kind: "company" }`, `{ kind: "platoon", id }`, `{ kind: "squad", id }` or, in any op, `{ kind: "fleet" }`. An address can also ask for
 * `{ kind: "overlay" }`, which is no view of the board: see overlay.js.
 * @typedef {{ kind: "company"|"platoon"|"squad"|"fleet", id?: string }} View
 */

/** The views without an id, and their short forms. */
const WHOLE_OP = { company: "co", fleet: "fl" };

/** A view from its short form in an address. @returns {View|{ kind: "overlay" }|null} */
export function parseView(value) {
  if (value === "ov") return { kind: "overlay" };
  const whole = Object.keys(WHOLE_OP).find((kind) => WHOLE_OP[kind] === value);
  if (whole) return { kind: whole };
  if (matching(PLATOON_ID, value)) return { kind: "platoon", id: value };
  return matching(SQUAD_ID, value) ? { kind: "squad", id: value } : null;
}

/** The short form: "co", "fl", "p1", "s3"; null for no view, and for the overlay, as nothing on the site links to it. */
export const packView = (view) => own(WHOLE_OP, view?.kind) ?? view?.id ?? null;

/**
 * What the page's address says. Malformed parts are null.
 * @returns {{ demo: string|null, given: boolean, code: string|null, unit: string|null, me: string|null, view: View|null }}
 * `demo`: one of DEMOS. `given`: the address has a code, valid or not. `unit`: the squad an invite link names.
 */
export function parseOpHash(hash) {
  const params = new URLSearchParams(String(hash ?? "").replace(/^#/, ""));
  return {
    demo: params.has("demo") ? (oneOf(DEMOS, params.get("demo") || "squad") ?? null) : null,
    given: Boolean(params.get("r")),
    code: parseCode(params.get("r")),
    unit: matching(SQUAD_ID, params.get("u")),
    me: matching(UID, params.get("me")),
    view: parseView(params.get("v")),
  };
}

/**
 * The inverse of `parseOpHash`; every part may be left out, and `demo` keeps the demo's address.
 * @returns {string} "#r=CODE&u=s1&me=uid&v=p1", or "" when there is nothing to say
 */
export function opHash({ demo, code, unit, me, view }) {
  const parts = Object.entries({ demo, r: code, u: unit, me, v: packView(view) });
  const given = parts.filter(([, value]) => value).map(([key, value]) => `${key}=${value}`);
  return given.length ? `#${given.join("&")}` : "";
}

/** The link that asks the program to join. @returns {string} */
export function joinLink(code, nonce) {
  return `versetak://join/${code}${nonce ? `?n=${nonce}` : ""}`;
}

/** The link that asks the program to leave the op it is in. */
export const LEAVE_LINK = "versetak://leave";

/**
 * The links to hand out. `site` is the site's address without a hash; `op` is a clean op.
 * @returns {{ general: string, squads: { id: string, name: string, title: string, link: string }[] }} squads in board order
 */
export function inviteLinks(site, code, op) {
  const link = (unit) => `${site.replace(/\/+$/, "")}/${opHash({ code, unit })}`;
  return { general: link(), squads: opTree(op).squads.map(({ id, name, title }) => ({ id, name, title, link: link(id) })) };
}

/** An address as Discord shows it without a preview card. */
const withoutCard = (link) => `<${link}>`;

/** What someone new has to do, as plain text to send along with a link. */
export const JOIN_STEPS = [
  "How to join:",
  "1. In Star Citizen: Options > Comms, FOIP, VR & Head Tracking > Game Telemetry = Yes. Then restart the game.",
  `2. Get VerseTAK: ${withoutCard("https://github.com/Deltawerks/versetak/releases/latest")} - unzip, start versetak.exe (if Windows asks: More info > Run anyway).`,
  "3. Open your link, press SHARE MY STATUS, then Join.",
].join("\n");

/**
 * The block to paste in a chat: op name, code, one line per squad (a squad op: the one link), then how to join.
 * Only the first link is plain, so that Discord draws one preview card and not one per link.
 * @returns {string}
 */
export function inviteText(site, code, op) {
  const { general, squads } = inviteLinks(site, code, op);
  return [nameOf(op), formatCode(code), ...(op.meta.shape === "squad" ? [general] : inviteLines(squads)), "", JOIN_STEPS].join("\n");
}

/**
 * A name for the text that somebody pastes in a chat under their own name. Others typed it, so nothing in it may call people, become a
 * link or change how the rest looks. What markup is made of is left out, and a sign of no width stands after each @ and each slash, and after
 * a dot inside a word: a chat makes a link of "evil.example/x" as well. To the eye the name stays the same.
 */
function chatName(name) {
  let bare = name.replace(/[<>[\]()*`|_~#\\]/g, "");
  // What is left on both sides of one can be another.
  while (bare.includes("://")) bare = bare.replaceAll("://", "");
  return bare.trim().replace(/[@/]|(?<=\S)\.(?=\S)/g, "$&\u200B");
}

const nameOf = (op) => chatName(op.meta.name) || `${APP_NAME} op`;
const unitNameOf = ({ id, name }) => chatName(name) || defaultName(id);
function inviteLine({ id, name, title, link }, index) {
  const does = chatName(title);
  return `${unitNameOf({ id, name })}${does ? ` (${does})` : ""}: ${index ? withoutCard(link) : link}`;
}
const inviteLines = (squads) => squads.map(inviteLine);

/** The longest message Discord takes, in characters. */
export const MESSAGE_LIMIT = 2000;

/**
 * For a company whose `inviteText` is longer than one message: the same for each platoon, under the op's name and the platoon's.
 * Empty for every other op, and then `inviteText` is the one to copy. @returns {{ id: string, name: string, text: string }[]}
 */
export function platoonInvites(site, code, op) {
  if (inviteText(site, code, op).length <= MESSAGE_LIMIT) return [];
  const { squads } = inviteLinks(site, code, op);
  return opTree(op).platoons.map(({ id, name }) => {
    const lines = inviteLines(squads.filter((squad) => own(op.units, squad.id).parent === id));
    return { id, name, text: [nameOf(op), unitNameOf({ id, name }), formatCode(code), ...lines, "", JOIN_STEPS].join("\n") };
  });
}

// ---- reading the database: other people's programs wrote it, so trust no type or length ----

/**
 * A squad op has exactly the squad s1, and a platoon op exactly one platoon (its first, or p1 when it has none), so each
 * always has the view it starts in.
 */
function cleanUnits(raw, shape) {
  const given = Object.fromEntries(Object.entries(isRecord(raw) ? raw : {}).filter(([, unit]) => isRecord(unit)));
  const platoons = Object.keys(given).filter((id) => PLATOON_ID.test(id)).sort();
  const kept = { squad: [], platoon: [platoons[0] ?? "p1"], company: platoons }[shape];
  const squads = shape === "squad" ? ["s1"] : Object.keys(given).filter((id) => SQUAD_ID.test(id));
  const clean = (id) => {
    const unit = own(given, id) ?? {};
    return {
      id,
      kind: id[0] === "p" ? "platoon" : "squad",
      name: text(unit.name, UNIT_NAME_LIMIT) || defaultName(id),
      title: text(unit.title, TITLE_LIMIT),
      parent: id[0] === "s" && kept.includes(unit.parent) ? unit.parent : null,
      order: Number.isFinite(unit.order) ? clamp(unit.order, 0, 99) : 0,
    };
  };
  return Object.fromEntries([...kept, ...squads].map((id) => [id, clean(id)]));
}

const whole = (value, low, high) => (Number.isFinite(value) ? clamp(Math.round(value), low, high) : undefined);

/** A number within its limits, or undefined: one outside them is not a reading. */
const within = (value, low, high) => (Number.isFinite(value) && value >= low && value <= high ? value : undefined);
const wholeWithin = (value, low, high) => (Number.isInteger(value) ? within(value, low, high) : undefined);

/** The injuries that are whole, newest first. */
function cleanInjuries(raw) {
  return Object.values(isRecord(raw) ? raw : {}).filter(isRecord)
    .map(({ p, s, t, at }) => ({ p: text(p, 24), s: oneOf(SEVERITIES, s), t: oneOf([1, 2, 3], t), at: cleanTime(at) }))
    .filter(({ p, s, t, at }) => p && s && t && at !== undefined)
    .sort((a, b) => b.at - a.at).slice(0, INJURIES);
}

/** One pilot sample. An omitted door state is different from closed. */
function cleanDrop(raw) {
  if (!isRecord(raw) || typeof raw.landed !== "boolean") return undefined;
  const { landed } = raw;
  const alt = landed ? undefined : wholeWithin(raw.alt, 1, 65535);
  const gear = oneOf(["up", "lowering", "down", "raising"], raw.gear);
  if (!landed && !(alt <= 2000) && (!gear || gear === "up")) return undefined;
  return {
    landed, alt, gear,
    speed: landed ? undefined : wholeWithin(raw.speed, 0, 5000),
    vsi: landed ? undefined : wholeWithin(raw.vsi, -5000, 5000),
    open: typeof raw.open === "boolean" ? raw.open : undefined,
  };
}

function cleanFaces(raw) {
  const isFace = (value) => wholeWithin(value, 0, 100) !== undefined;
  return Array.isArray(raw) && [1, 2, 4].includes(raw.length) && raw.every(isFace) ? raw : undefined;
}

function cleanCountermeasures(raw) {
  const [d, n] = isRecord(raw) ? [wholeWithin(raw.d, 0, 999), wholeWithin(raw.n, 0, 999)] : [];
  return d === undefined || n === undefined ? undefined : { d, n };
}

function cleanAlarms(raw) {
  if (!isRecord(raw)) return undefined;
  const lit = Object.entries(ALARMS).filter(([key, levels]) => levels.includes(raw[key])).map(([key]) => [key, raw[key]]);
  return lit.length ? Object.fromEntries(lit) : undefined;
}

function cleanContract(raw) {
  const title = isRecord(raw) ? text(raw.t, 100) : "";
  if (!title) return undefined;
  return {
    id: text(raw.id, 80), t: title, g: text(raw.g, 80), o: text(raw.o, 160),
    n: whole(raw.n, 0, 99) ?? 0, m: whole(raw.m, 0, 99) ?? 0, end: cleanTime(raw.end),
  };
}

/** The contract somebody last quit or failed, as the log of their game says it; null for anything that is not whole. */
function cleanQuit(raw) {
  const [title, how, at] = isRecord(raw) ? [text(raw.t, 100), oneOf(["q", "f"], raw.h), cleanTime(raw.at)] : [];
  return title && how && at !== undefined ? { title, how, at } : null;
}

function cleanDrive(raw) {
  const name = isRecord(raw) ? text(raw.n, 80) : "";
  if (!name) return undefined;
  return { n: name, state: oneOf(DRIVES, raw.state) ?? "off", dest: text(raw.dest, 80), eta: cleanTime(raw.eta) };
}

function cleanSlow(raw) {
  return {
    handle: text(raw.handle, 40) || "?",
    // Of the name as it came: cleaning takes away what makes it another one.
    plain: isPlain(raw.handle),
    lvl: oneOf(Object.keys(LEVELS), raw.lvl) ?? "unknown",
    hb: wholeWithin(raw.hb, 0, 5),
    st_at: cleanTime(raw.st_at),
    loco: oneOf(LOCOS, raw.loco) ?? "unknown",
    crew: oneOf(CREWS, raw.crew),
    // Firebase returns an array with gaps as an object.
    place: isRecord(raw.place) ? Object.values(raw.place).map((part) => text(part, 80)).filter(Boolean).slice(0, 8) : [],
    ship: text(raw.ship, 120),
    veh: oneOf(VEHICLES, raw.veh),
    shard: text(raw.shard, 80),
    ct: cleanContract(raw.ct),
    quit: cleanQuit(raw.cq),
    qt: cleanDrive(raw.qt),
    jn: matching(NONCE, raw.jn) ?? "",
    ...(matching(CLAIM_KEY, raw.jk) && { jk: raw.jk }),
    in_game: raw.in_game !== false,
    gl: oneOf(LINKS, raw.gl),
    ch: typedName(raw.ch, INSTALL_LIMIT),
    id: oneOf(["new"], raw.id),
    seen: cleanTime(raw.seen),
    ver: text(raw.ver, 20),
    op: oneOf(OPERATIONS, raw.op),
    seat: text(raw.seat, 32),
    arm: raw.arm === true || undefined,
    gs: oneOf(GAME_STATES, raw.gs),
    ld: raw.ld === true || undefined,
    mm: oneOf(MASTER_MODES, raw.mm),
    inj: cleanInjuries(raw.inj),
  };
}

function cleanFast(raw) {
  return {
    hp: cleanPercent(raw.hp),
    o2: cleanPercent(raw.o2),
    hr: whole(raw.hr, 0, 300),
    bt: cleanPercent(raw.bt),
    rad: Number.isFinite(raw.rad) ? clamp(raw.rad, 0, 1_000_000) : undefined,
    food: cleanPercent(raw.food),
    water: cleanPercent(raw.water),
    tox: oneOf([1, 2, 3], raw.tox),
    hull: cleanPercent(raw.hull),
    sh: cleanPercent(raw.sh),
    h2: cleanPercent(raw.h2),
    qf: cleanPercent(raw.qf),
    xt: wholeWithin(raw.xt, -300, 2000),
    air: raw.air === false ? false : undefined,
    atm: within(raw.atm, 0, 100),
    g: within(raw.g, 0, 20),
    sf: cleanFaces(raw.sf),
    drop: cleanDrop(raw.drop),
    cm: cleanCountermeasures(raw.cm),
    sv: wholeWithin(raw.sv, 0, 500),
    ping: wholeWithin(raw.ping, 0, 5000),
    al: cleanAlarms(raw.al),
    seen: cleanTime(raw.seen),
  };
}

/** The records of a `{ uid: record }` map that are usable, each through `clean`. */
function cleanByUid(value, clean, usable = () => true) {
  const entries = Object.entries(isRecord(value) ? value : {});
  return Object.fromEntries(entries.filter(([uid, v]) => UID.test(uid) && isRecord(v) && usable(v)).map(([uid, v]) => [uid, clean(v)]));
}

const cleanBrief = (raw) => cleanSlow({ ...raw, place: raw.pl ? [raw.pl] : [] });

/**
 * Everyone's record: the slow one where the page has it, else the brief one, marked `brief`: what only the slow record says is not
 * known then. The two are written one after the other, so how someone is comes from the newer one. Who they are never does: a
 * brief record is for showing.
 */
function cleanRoster(slows, briefs) {
  const newest = ([uid, slow]) => {
    const brief = own(briefs, uid);
    if (!(brief?.seen > slow.seen)) return [uid, slow];
    return [uid, { ...slow, ...Object.fromEntries(STATE.map((key) => [key, brief[key]])) }];
  };
  const marked = Object.entries(briefs).map(([uid, brief]) => [uid, { ...brief, brief: true }]);
  return Object.fromEntries([...marked, ...Object.entries(slows).map(newest)]);
}

/** The claims as the page each names, and the slots those pages have used for them. */
function cleanClaims(raw) {
  const claims = {};
  const claimSlots = new Map();
  for (const [key, claim] of Object.entries(isRecord(raw) ? raw : {})) {
    const by = isRecord(claim) && CLAIM_KEY.test(key) && matching(CLAIM_SLOT, claim.slot) ? matching(UID, claim.by) : undefined;
    if (!by) continue;
    claims[key] = by;
    claimSlots.set(by, (claimSlots.get(by) ?? new Set()).add(claim.slot));
  }
  return { claims, claimSlots };
}

/** A map from keys of this form to ids. */
const cleanIds = (raw, form) => Object.fromEntries(Object.entries(isRecord(raw) ? raw : {}).filter(([key, id]) => form.test(key) && matching(UID, id)));

/** The org that an op runs for, as its `meta` says; nothing unless it says all of it. */
function cleanOrgOf(meta) {
  const [org, on, ot] = [matching(ORG, meta.org), text(meta.on, 40), matching(TAG, meta.ot)];
  return org && on && ot ? { org, on, ot } : {};
}

/**
 * The op with every value checked; never throws. Every other function here takes this result.
 * @returns {{ exists: boolean,
 *   meta: { shape: string, name: string, by: string, offer: string, created: number|undefined, org?: string, on?: string, ot?: string },
 *   units: Object<string, { id: string, kind: "platoon"|"squad", name: string, title: string, parent: string|null, order: number }>,
 *   assign: Object<string, { unit: string|null, role: string, lead: "squad"|"platoon"|"company"|null }>,
 *   roster: Object<string, object>, briefs: Object<string, object>, vitals: Object<string, object>, pages: Object<string, string>, claims: Object<string, string>, claimSlots: Map<string, Set<string>> }}
 * `meta.org`, `on`, `ot`: the id, name and tag of the org that it runs for; there are all three or none. `roster`: everyone in the op. Someone of whom the page has the brief record alone is marked `brief`. `briefs`: the brief records by themselves.
 * `isWhole`: the page has the slow record of every member there is. Whom the page acts for and whom the op can go to is decided on nothing less.
 * `ghosts`: who has a brief record and, as the hub has said, no slow one: no members, and nowhere else in the op.
 * `pages`: for a page's id the player it says it acts for. `claims`: for a nonce, by its `claimKey`, the page that made it. See you.js. `claimSlots`: for a page the slots its claims name.
 * `roster` and `vitals` keep the database's keys: texts are "" when missing, `place` is a list, everything else is undefined
 * when missing. Times outside 2020 to 2100 count as missing. A squad op (also what an unknown shape becomes) always has
 * exactly the squad `s1`, a platoon op exactly one platoon. `assign.unit` is null for a squad without a platoon in a larger op.
 */
export function cleanOp(raw) {
  const meta = isRecord(raw?.meta) ? raw.meta : {};
  const shape = oneOf(SHAPES, meta.shape) ?? "squad";
  const units = cleanUnits(raw?.units, shape);
  // A squad that belongs to no platoon has no card in a larger op, so its members count as unassigned.
  const isPlace = (id) => own(units, id)?.kind === "squad" && (shape === "squad" || units[id].parent !== null);
  const briefs = cleanByUid(raw?.brief, cleanBrief);
  return {
    exists: isRecord(raw?.meta),
    meta: { shape, name: text(meta.name, OP_NAME_LIMIT), by: matching(UID, meta.by) ?? "", offer: matching(UID, meta.offer) ?? "", created: cleanTime(meta.created), ...cleanOrgOf(meta) },
    units,
    assign: cleanByUid(raw?.assign, ({ unit, role, lead }) => ({
      unit: isPlace(unit) ? unit : null, role: oneOf(ROLES, role) ?? "member", lead: oneOf(LEADS, lead) ?? null,
    })),
    roster: cleanRoster(cleanByUid(raw?.roster, cleanSlow), briefs),
    briefs,
    isWhole: raw?.whole === true,
    ghosts: Array.isArray(raw?.ghosts) ? raw.ghosts : [],
    vitals: cleanByUid(raw?.vitals, cleanFast, (record) => cleanTime(record.seen) !== undefined),
    pages: cleanIds(raw?.pages, UID),
    ...cleanClaims(raw?.claims),
  };
}

/**
 * The units in order.
 * @returns {{ platoons: (Unit & { squads: Unit[] })[], squads: Unit[], loose: Unit[] }} Units are as in `cleanOp`.
 * `squads` is every squad in board order; `loose` the ones without a platoon (in a squad op, its one squad).
 */
export function opTree(op) {
  const number = ({ id }) => Number(id.slice(1));
  const units = Object.values(op.units).sort((a, b) => a.order - b.order || number(a) - number(b));
  const inside = (parent) => units.filter((unit) => unit.kind === "squad" && unit.parent === parent);
  const platoons = units.filter((unit) => unit.kind === "platoon").map((unit) => ({ ...unit, squads: inside(unit.id) }));
  const loose = inside(null);
  return { platoons, squads: [...platoons.flatMap((platoon) => platoon.squads), ...loose], loose };
}

// ---- members ----

/** The tier of the worst injury (1 is the worst), or undefined. */
export const worstTier = (injuries) => (injuries.length ? Math.min(...injuries.map(({ t }) => t)) : undefined);

/**
 * The hazard marks for a fast record: bad ones first, otherwise in the order O2, RAD, COLD, HOT, INJ, INTOX, WATER, FOOD.
 * `level` is the member's level when known: only someone up, low or critical has marks.
 * @returns {{ mark: string, tone: "warn"|"bad", value: number|object[] }[]} the value of INJ is the injuries themselves; all that apply; a row shows the first `HAZARDS_SHOWN`
 */
export function hazards(vitals, level = "up", injuries = []) {
  if (!["up", "low", "critical"].includes(level)) return [];
  const { o2, rad, bt, tox, water, food } = vitals ?? {};
  // A comparison with undefined is false, so what is unknown gives no mark.
  const marks = [
    [o2 <= O2_LOW, "O2", o2, o2 <= O2_BAD],
    [rad >= RAD_WARN, "RAD", rad],
    [bt < COLD_BELOW_C, "COLD", bt],
    [bt > HOT_ABOVE_C, "HOT", bt],
    [injuries.length > 0, "INJ", injuries, worstTier(injuries) === 1],
    [tox >= TOX_WARN, "INTOX", tox, tox >= TOX_BAD],
    [water <= WATER_LOW, "WATER", water],
    [food <= FOOD_LOW, "FOOD", food],
  ].filter(([applies]) => applies).map(([, mark, value, bad]) => ({ mark, tone: bad ? "bad" : "warn", value }));
  return [...marks.filter(({ tone }) => tone === "bad"), ...marks.filter(({ tone }) => tone === "warn")];
}

/** The squad somebody is in, null for none: in a squad op everybody is in its one. */
export function unitOf(op, uid) {
  return op.meta.shape === "squad" ? "s1" : (own(op.assign, uid)?.unit ?? null);
}

const keys = new Map();
/** The page that made the nonce a record carries; undefined when it cannot be told: only a nonce of this site's form was claimed before it could be read. */
export function pageOfNonce(op, nonce) {
  if (!isOwnNonce(nonce)) return undefined;
  if (!keys.has(nonce)) keys.set(nonce, claimKey(nonce));
  return own(op.claims, keys.get(nonce));
}

/**
 * The records left behind by a program that vanished and came back under a new identity. A callsign proves nothing, and neither does the
 * nonce of a link: both can be read and copied. So the page that made the links of both must say that it acts for the newer one, which
 * nobody can say in its place. That one must also say that its identity is new, and the older must have missed a refresh. Only the slow
 * records decide: the answer is the same in every view of a board, whatever else is loaded, as the brief record says all of it too.
 * @returns {Set<string>} uids
 */
export function earlierSelves(op) {
  const records = Object.entries(op.roster).filter(([, { handle }]) => handle !== "?");
  const fresh = records.filter(([uid, { id, jn }]) => id === "new" && own(op.pages, pageOfNonce(op, jn)) === uid);
  const isEarlier = ([, { handle, seen, jn }]) => fresh.some(([, other]) =>
    other.handle.toLowerCase() === handle.toLowerCase() && other.seen - seen > SUPERSEDED_MS && pageOfNonce(op, jn) === pageOfNonce(op, other.jn));
  return new Set(records.filter(isEarlier).map(([uid]) => uid));
}

/** A span in whole seconds; null when it is unknown, longer than a day, or below zero by more than clocks differ. */
const spanSecs = (ms) => (ms >= -CLOCK_SKEW_MS && ms <= LONGEST_SPAN_MS ? Math.max(0, Math.floor(ms / 1000)) : null);

function memberOf(op, uid, record, now, heardAt) {
  const vitals = own(op.vitals, uid);
  const seen = Math.max(record.seen ?? -Infinity, vitals?.seen ?? -Infinity);
  const age = Math.max(0, heardAt - seen);
  const offline = age > (vitals ? OFFLINE_FAST_MS : OFFLINE_SLOW_MS);
  const level = offline ? "offline" : record.in_game && !record.gs ? LEVELS[record.lvl] : "notingame";
  const { handle, hb, loco, crew, place, ship, veh, shard, ct, quit, qt, gl, ch, ver, op: operates, seat, arm, gs, ld, mm, jn } = record;
  const inj = record.inj.map((injury) => ({ ...injury, ago: now - injury.at }));
  const { role = "member", lead: given = null } = own(op.assign, uid) ?? {};
  const unit = unitOf(op, uid);
  const lead = given === "squad" && unit === null ? null : given;
  const view = {
    uid, handle, level, hb, brief: record.brief === true,
    live: level !== "offline" && level !== "notingame",
    seenSecs: Math.floor(age / 1000),
    downSecs: level === "down" ? spanSecs(now - record.st_at) : null,
    unit, role, lead, leadText: leadText(lead, op.meta.shape),
    loco, crew, place, ship, veh, shard, ct, quit, qt, gl, ch, ver, op: operates, seat, arm, gs, ld, mm, inj, jn,
    hasVitals: Boolean(vitals), vitalsAge: vitals ? now - vitals.seen : Infinity,
    hp: vitals?.hp, o2: vitals?.o2, hr: vitals?.hr,
    hull: vitals?.hull, sh: vitals?.sh, h2: vitals?.h2, qf: vitals?.qf,
    bt: vitals?.bt, rad: vitals?.rad, tox: vitals?.tox, food: vitals?.food, water: vitals?.water,
    xt: vitals?.xt, air: vitals?.air, atm: vitals?.atm, g: vitals?.g,
    sf: vitals?.sf, cm: vitals?.cm, al: vitals?.al, sv: vitals?.sv, ping: vitals?.ping,
    drop: vitals?.drop,
    hazards: hazards(vitals, level, inj),
  };
  return { view, seen, hidden: age > HIDDEN_AFTER_MS };
}

/**
 * Everyone heard from in the last 10 minutes, by handle, then uid: an order that never changes with someone's level.
 * The earlier selves of people who are here under a new identity are left out.
 * `heardAt`: the moment to judge by whether someone is still heard from, when that is not `now`: a page without a connection hears nobody.
 * @returns {MemberView[]}
 * @typedef {object} MemberView
 * @property {string} uid
 * @property {string} handle "?" until known
 * @property {"up"|"low"|"critical"|"down"|"dead"|"unknown"|"notingame"|"offline"} level
 * @property {number|undefined} hb the health in fifths, rounded up, from the slow record: known in every view; undefined from a program older than 0.2.5
 * @property {boolean} brief the page has only their brief record: what is not in that looks as if it were unknown, and is not to be shown
 * @property {boolean} live not offline and not notingame (a dead member is live)
 * @property {number} seenSecs seconds since the newest record
 * @property {number|null} downSecs seconds down; null when not down, or when the start is unknown, over 24 hours ago or over 5 minutes ahead
 * @property {string|null} unit squad id; always "s1" in a squad op
 * @property {string} role one of ROLES in logic.js
 * @property {"squad"|"platoon"|"company"|null} lead "squad" only for someone who is in one
 * @property {string} leadText the words for it, "" without one
 * @property {"unknown"|"on_foot"|"eva"|"seated"} loco
 * @property {"pilot"|"gunner"|"crew"|undefined} crew
 * @property {string[]} place outermost first, may be empty
 * @property {string} ship display ship, "" when none (see `parseShip` in logic.js)
 * @property {boolean} [inferredShip] ship derived from a crew match, not a reported channel
 * @property {"seat"|"recent"|"landed"|"pilot"|"flown"} [estimate] why boarding is uncertain
 * @property {string} [seatModel] model from a live station, independent of the ship channel
 * @property {string} [channelModel] the same, only when it can be compared with a ship channel's: the seat's maker is known
 * @property {string} [seatId] original station identifier when seat is a readable label
 * @property {string|undefined} veh
 * @property {string} shard "" when unknown
 * @property {{ id: string, t: string, g: string, o: string, n: number, m: number, end: number|undefined }|undefined} ct tracked contract
 * @property {{ title: string, how: "q"|"f", at: number }|null} quit the contract they last quit ("q") or failed ("f"), and when
 * @property {{ n: string, state: string, dest: string, eta: number|undefined }|undefined} qt controlled vehicle and its quantum drive
 * @property {"wait"|"notel"|"refused"|"nogame"|undefined} gl why the game is not connected
 * @property {string} ver the version of their program, "" when unknown
 * @property {string} ch the game install their program reads ("LIVE"), "" when unknown
 * @property {{ text: string, owner: string }} where as `whereabouts` in logic.js gives it
 * @property {boolean} hasVitals the page has the fast record; without it the numbers below are undefined
 * @property {number|undefined} hp
 * @property {number|undefined} o2
 * @property {number|undefined} hr
 * @property {number|undefined} hull
 * @property {number|undefined} sh shields
 * @property {number|undefined} h2
 * @property {number|undefined} qf
 * @property {number|undefined} bt body temperature in °C
 * @property {number|undefined} rad radiation rate; a program leaves it out at 0
 * @property {number|undefined} tox intoxication, 1 to 3; a program leaves it out at 0
 * @property {number|undefined} food
 * @property {number|undefined} water
 * @property {string|undefined} op what they operate from their seat
 * @property {string} seat the seat's name, "" when unknown
 * @property {true|undefined} arm in an armistice zone
 * @property {string} jn the nonce of the link their program joined by, "" when unknown
 * @property {"menu"|"load"|undefined} gs the game itself, while nobody is in it
 * @property {{ p: string, s: string, t: 1|2|3, at: number, ago: number }[]} inj injuries, newest first; `ago` in ms
 * @property {number} vitalsAge ms since the fast record was written, Infinity without one
 * @property {ReturnType<typeof cleanDrop>} drop the pilot's terrain and landing instruments
 * @property {{ mark: string, tone: "warn"|"bad", value: number|object[] }[]} hazards as `hazards()`
 */
export function members(op, now, heardAt = now, recentSeats) {
  const all = byHandle(Object.entries(op.roster).map(([uid, member]) => ({ uid, member })));
  const shown = all.map(({ uid, member }) => memberOf(op, uid, member, now, heardAt)).filter(({ hidden }) => !hidden);
  const earlier = earlierSelves(op);
  const current = shown.map(({ view }) => view).filter(({ uid }) => !earlier.has(uid));
  const views = matchSeats(current, now, recentSeats);
  // The pilot of someone's ship may be anyone in the op.
  const flown = new Set([...new Set(views.map(({ ship }) => ship))].filter((ship) => manned(ship, views)));
  return views.map((view) => ({ ...view, where: whereabouts(view, flown.has(view.ship)) }));
}

/** Whether the page has the slow record of everyone there. */
export const isLoaded = (views) => !views.some(({ live, brief }) => live && brief);

/** The members of one squad. @returns {MemberView[]} */
export function squadMembers(op, squadId, now) {
  return members(op, now).filter(({ unit }) => unit === squadId);
}

/** The members nobody has placed in a squad yet; always empty in a squad op. @returns {MemberView[]} */
export function unassigned(op, now) {
  return members(op, now).filter(({ unit }) => unit === null);
}

/** A value of the connection is only as good as the record it came in. */
const isFresh = ({ level, vitalsAge }) => level !== "offline" && vitalsAge <= OFFLINE_FAST_MS;

/**
 * The frame rate of this shard's server: yours when you are on it, else the newest from someone who is; null when nobody
 * there sends one. `shard`: the one that is named beside it.
 */
export function serverRate(everyone, me, shard) {
  const there = everyone.filter((view) => shard && view.shard === shard && view.sv !== undefined && isFresh(view));
  const isYou = ({ uid }) => uid === me?.uid;
  return (there.find(isYou) ?? there.sort((a, b) => a.vitalsAge - b.vitalsAge)[0])?.sv ?? null;
}

/** Your round trip to the server in ms, or null. */
export const ownPing = (me) => (me && isFresh(me) ? me.ping ?? null : null);

/** Everyone whose record carries this nonce, live or not. @returns {string[]} uids */
export function membersWithNonce(op, nonce) {
  return nonce ? Object.keys(op.roster).filter((uid) => op.roster[uid].jn === nonce) : [];
}

// ---- summaries: each takes member views, in the order `members` gives them ----

/**
 * @returns {{ total: number, effective: number, down: number, dead: number, away: number, text: string }}
 * `effective`: live and up, low, critical or unknown. `away`: offline or not in game. `text`: "8/9".
 */
export function strength(views) {
  const having = (...levels) => views.filter(({ level }) => levels.includes(level)).length;
  const effective = having(...EFFECTIVE);
  return {
    total: views.length, effective, down: having("down"), dead: having("dead"), away: having("offline", "notingame"),
    text: `${effective}/${views.length}`,
  };
}

const squadLeader = (views) => views.find(({ lead }) => lead === "squad");
const sameContract = (a, b) => (a.id && b.id ? a.id === b.id : a.t === b.t);

/**
 * The value that more of these members give than any other. Of several that as many give it is the one of `meUid`, the player this page
 * shows as you, else that of the member whose id sorts first, so that every board without a player of its own says the same.
 * `read(ct)`; `isSame(a, b)`: two values that count as one.
 */
function voted(views, read, meUid, isSame = (a, b) => a === b) {
  const values = views.map(({ uid, ct }) => ({ uid, value: read(ct) }));
  const votes = ({ value }) => values.filter((other) => isSame(other.value, value)).length;
  const most = Math.max(...values.map(votes));
  const tied = values.filter((each) => votes(each) === most).sort((a, b) => compare(a.uid, b.uid));
  return (tied.find(({ uid }) => uid === meUid) ?? tied[0])?.value;
}

/** Two programs work out the end of one contract to within this. */
const SAME_END_MS = 60_000;

/**
 * What the members on one contract say of it, when no leader decides. Anybody can write anything in their own record, so it is what most of
 * them say. First the total: a copy that claims to be finished has another one. A tie on it goes to the viewer, else to the smaller, but no total is
 * none. Then the rest among those who have that total; the count is the highest of theirs. Two who play in different languages have
 * the same contract under two titles, and one of the two shows.
 */
function agreedContract(group, meUid) {
  const totals = group.map(({ ct }) => ct.m);
  const votes = (total) => totals.filter((other) => other === total).length;
  const most = Math.max(...totals.map(votes));
  const tied = totals.filter((total) => votes(total) === most);
  const mine = group.find(({ uid }) => uid === meUid)?.ct.m;
  const total = tied.includes(mine) ? mine : Math.min(...(tied.some(Boolean) ? tied.filter(Boolean) : tied));
  const agreed = group.filter(({ ct }) => ct.m === total);
  const ending = agreed.filter(({ ct }) => ct.end !== undefined);
  return {
    id: voted(agreed.some(({ ct }) => ct.id) ? agreed.filter(({ ct }) => ct.id) : agreed, ({ id }) => id, meUid),
    t: voted(agreed, ({ t }) => t, meUid), g: voted(agreed, ({ g }) => g, meUid), o: voted(agreed, ({ o }) => o, meUid),
    n: Math.max(...agreed.map(({ ct }) => ct.n)), m: total,
    end: ending.length ? voted(ending, ({ end }) => end, meUid, (a, b) => Math.abs(a - b) <= SAME_END_MS) : undefined,
  };
}

/**
 * The squad's contract: the leader's when the leader is live and tracks one, else the one most live members track
 * (a tie goes to the one `meUid` tracks, then to the first title). While not everyone's slow record is loaded it is the
 * leader's or none, as the others could track something else, and `of` is null: who is on it is not known.
 * Without a leader's, what it says is what most of those on it say, see `agreedContract`.
 * @returns {{ id: string, title: string, giver: string, objective: string, done: number, total: number, endsAt: number|null, onIt: number, of: number, notOn: string[] }|null}
 * `endsAt` is Unix ms, `of` the live members, `notOn` the handles of the live members who do not track it.
 */
export function mission(views, { meUid } = {}) {
  const live = views.filter((view) => view.live);
  const tracking = live.filter(({ ct }) => ct);
  if (!tracking.length) return null;
  const onIt = (contract) => tracking.filter(({ ct }) => sameContract(ct, contract));
  const leader = tracking.find((view) => view === squadLeader(views));
  const isCounted = isLoaded(views);
  if (!leader && !isCounted) return null;
  const mine = tracking.find(({ uid }) => uid === meUid);
  const isMine = ({ ct }) => Boolean(mine && sameContract(ct, mine.ct));
  const [chosen] = leader ? [leader] : [...tracking].sort((a, b) =>
    onIt(b.ct).length - onIt(a.ct).length || isMine(b) - isMine(a) || compare(a.ct.t, b.ct.t) || compare(a.ct.id, b.ct.id));
  const group = onIt(chosen.ct);
  const ct = leader ? leader.ct : agreedContract(group, meUid);
  return {
    id: ct.id, title: ct.t, giver: ct.g, objective: ct.o, done: ct.n, total: ct.m, endsAt: ct.end ?? null,
    onIt: group.length, of: isCounted ? live.length : null, notOn: isCounted ? live.filter((view) => !group.includes(view)).map(({ handle }) => handle) : [],
  };
}

/** Whether someone's own contract is the one `mission()` gives for their squad (null for none). */
export const isSquadMission = (ct, squads) => Boolean(squads) && sameContract(ct, { id: squads.id, t: squads.title });

const vehicleKind = (ship, pilot, present) => pilot?.veh ??
  mostShared(present.filter((view) => ship && view.ship === ship).map(({ veh }) => veh)) ?? undefined;

/** Only a tie can put a ship ahead of a ground vehicle. Keep the viewer's choice among equals. */
function sharedShip(present, everyone, meUid, tied = mostSharedValues(present.map((v) => v.ship))) {
  if (tied.length < 2) return tied[0] ?? null;
  const kinds = new Map(tied.map((ship) => [ship, vehicleKind(ship, pilotOf(everyone, ship), present)]));
  const choices = tied.some((ship) => kinds.get(ship) === "spaceship")
    ? tied.filter((ship) => kinds.get(ship) !== "ground") : tied;
  const mine = present.find(({ uid }) => uid === meUid)?.ship;
  return choices.includes(mine) ? mine : choices[0];
}
const crewOf = (everyone, ship, crew) => everyone.filter((view) => !isAbsent(view) && view.ship === ship && view.crew === crew);
/** Everyone who is there and says that they fly the ship. */
export const pilotsOfShip = (everyone, ship) => crewOf(everyone, ship, "pilot");
/**
 * Whoever flies the ship: the only one who is there and says so, or, as a second seat can say it too, the only one of them who reports the
 * drive. Anybody can say it in their own record, and callsign and squad are their own word as well, so beyond that nobody is preferred:
 * then it is undefined, and nothing is shown of what any of them reports but an alarm, see `alarmsOf`.
 */
export function pilotOf(everyone, ship) {
  const pilots = pilotsOfShip(everyone, ship);
  const driving = pilots.filter(({ qt }) => qt);
  const choice = driving.length ? driving : pilots;
  return choice.length === 1 ? choice[0] : undefined;
}
/**
 * The lights that are on in a ship: its pilot's. When others say that they fly it too, whoever lies must not be able to hide that it is being
 * shot at: a missile or hits that only one of those others reports are on as well, and named in `unsure`.
 * @returns {{ m?: 1, h?: 1, unsure?: ("m"|"h")[] }|undefined} by the letters of `al` in the fast record
 */
export function alarmsOf(everyone, ship) {
  const lights = pilotOf(everyone, ship)?.al;
  const unsure = ["m", "h"].filter((light) => !lights?.[light] && pilotsOfShip(everyone, ship).some(({ al }) => al?.[light]));
  return unsure.length ? { ...lights, ...Object.fromEntries(unsure.map((light) => [light, 1])), unsure } : lights;
}
/** Seconds until an arrival, 0 once it has passed; null when it is unknown or more than a day ahead. */
const secondsUntil = (at, now) => (at - now <= LONGEST_SPAN_MS ? Math.max(0, Math.ceil((at - now) / 1000)) : null);

/** On foot a member can be aboard in flight or estimated aboard after landing. */
function shipGroup(view, ship, flown) {
  if (view.ship !== ship || view.loco === "eva") return "not aboard";
  return flown || view.loco === "seated" || view.estimate ? "aboard" : "at the ship";
}

/** A quantum drive as it stands at `now`, null without one. */
export const driveOf = (drive, now) => (drive ? { state: drive.state, dest: drive.dest, etaSecs: secondsUntil(drive.eta, now) } : null);

/** Arrival on your ship, even when the squad's ride is another one. Only a pilot reports the drive. */
export function ownQuantum(me, everyone, now) {
  if (!me?.live || isAbsent(me) || me.loco === "eva" || me.inferredShip) return null;
  const drive = me.qt ?? (me.ship && pilotOf(everyone.filter((v) => !otherShard(me, v)), me.ship)?.qt);
  if (drive?.state !== "traveling") return null;
  const quantum = driveOf(drive, now);
  return quantum.etaSecs > 0 ? quantum : null;
}

/**
 * What the squad's live members (not the dead) are doing. `everyone` is `members(op, now)`: the pilot may be in another squad.
 * @returns {{ kind: "ON FOOT"|"IN VEHICLES"|"ABOARD"|"AT SHIP"|"SPOOLING"|"QUANTUM"|"SPLIT"|"NONE", ship: string|null, model: string, etaSecs: number|null, dest: string }}
 * The majority decides. While most are with one ship: its SPOOLING or QUANTUM, else ABOARD when all of those with it are
 * aboard, else AT SHIP. Otherwise ON FOOT when most have no ship and are not seated, IN VEHICLES when most have none and are, else SPLIT.
 * `ship` (the channel) and `model` are set for ABOARD, AT SHIP, SPOOLING and QUANTUM; `dest` for the last two; `etaSecs` for QUANTUM.
 */
export function readiness(views, everyone, now) {
  const result = (kind, extra) => ({ kind, ship: null, model: "", etaSecs: null, dest: "", ...extra });
  const present = views.filter((view) => !isAbsent(view));
  const isMost = (number) => number * 2 > present.length;
  if (!present.length) return result("NONE");
  const ship = mostShared(present.map((view) => view.ship));
  if (ship && isMost(present.filter((view) => view.ship === ship).length)) {
    const { model } = parseShip(ship);
    const drive = pilotOf(everyone, ship)?.qt;
    if (drive?.state === "traveling") return result("QUANTUM", { ship, model, etaSecs: secondsUntil(drive.eta, now), dest: drive.dest });
    if (drive?.state === "aligning") return result("SPOOLING", { ship, model, dest: drive.dest });
    const flown = manned(ship, everyone);
    const inside = present.filter((view) => view.ship === ship).every((view) => shipGroup(view, ship, flown) === "aboard");
    const estimated = present.some((v) => v.ship === ship && v.estimate);
    return result(inside ? "ABOARD" : "AT SHIP", { ship, model, ...(estimated && { estimated }) });
  }
  const isSeated = (view) => view.loco === "seated";
  if (isMost(present.filter((view) => !view.ship && !isSeated(view)).length)) return result("ON FOOT");
  if (isMost(present.filter((view) => !view.ship && isSeated(view)).length)) return result("IN VEHICLES");
  // Two channels in one named area may be a carrier and a vehicle in its bay.
  const first = present[0];
  const mixed = new Set(present.map((v) => v.ship).filter(Boolean)).size > 1 &&
    present.every((v) => v.shard && v.shard === first.shard && v.place.length && v.place.at(-1) === first.place.at(-1));
  return result("SPLIT", mixed ? { mixed } : {});
}

/**
 * The vehicle bar follows the largest crew. In a tie ships outrank ground vehicles, then the viewer's vehicle wins.
 * @returns {{ ship: string|null, model: string, owner: string, status: Object<string, string>, aboard: number, total: number, atShip: string[], notAboard: string[],
 *   seated: string[], walking: string[], likely: string[], unknown: string[], otherSeats: { handle: string, model: string }[],
 *   away: string[], veh: string|undefined, pilot: string|null, pilotAway: boolean, pilotUnclear: boolean, gunners: string[], hull: number|undefined, shields: number|undefined, h2: number|undefined, qf: number|undefined,
 *   drop: ReturnType<typeof cleanDrop>, quantum: { state: "off"|"idle"|"aligning"|"traveling"|"cooldown", dest: string, etaSecs: number|null }|null }}
 * `ship` is null when nobody is in one. `status` is by uid; `atShip`, `notAboard`, `away`, `pilot` and `gunners` are handles.
 * `seated` and `walking` describe the occupants. `likely` is the subset whose presence is estimated.
 * A ground-vehicle seat does not reveal whether the vehicle is still in a carrier.
 * `veh` is the kind of vehicle, as the pilot says, else as most with the ship do. A pilot who is offline or not in game is still
 * named, with `pilotAway`, but their last numbers are not given.
 * From `pilot` on, everything is empty unless that ship's pilot is in the op; the numbers need the pilot's fast record. It is empty also when
 * several say that they fly it, and then `pilotUnclear` is true, see `pilotOf`; only `alarms` may still have something, see `alarmsOf`.
 */
export function ride(views, everyone, meUid, now) {
  const present = views.filter((view) => !isAbsent(view));
  const ship = sharedShip(present, everyone, meUid);
  const flown = manned(ship, everyone);
  const here = present.filter((v) => ship && v.ship === ship && v.loco !== "eva" && !v.inferredShip);
  const differs = (value, known) => Boolean(value) && known.length > 0 && !known.includes(value);
  const shards = here.map((p) => p.shard).filter(Boolean);
  const places = here.map((p) => p.place.at(-1)).filter(Boolean);
  /** Certainly not where the ship is. False also while nobody can tell. */
  const isElsewhere = (v) => differs(v.shard, shards) || differs(v.place.at(-1), places);
  function group(v) {
    if (isAbsent(v)) return "not aboard";
    // A different seat in the same area says which vehicle, not which one
    // contains the other. Some stations report a channel but no vehicle type.
    if (v.loco === "seated" && v.ship !== ship && (v.ship || v.veh === "ground")
      && here.some((p) => sameArea(p, v))) return "other vehicle";
    if (!v.ship && v.loco === "seated") return isElsewhere(v) ? "not aboard" : "unknown";
    if (v.ship !== ship && v.loco === "on_foot" && here.some((p) => sameArea(p, v))) return "unknown";
    return shipGroup(v, ship, flown);
  }
  const status = ship ? Object.fromEntries(views.map((v) => [v.uid, group(v)])) : {};
  const inGroup = (group) => views.filter(({ uid }) => status[uid] === group);
  const flying = ship ? pilotOf(everyone, ship) : undefined;
  const isUnclear = Boolean(ship) && !flying && pilotsOfShip(everyone, ship).length > 0;
  const pilot = flying ?? (isUnclear ? undefined : everyone.find((view) => ship && !view.live && view.ship === ship && view.crew === "pilot"));
  const drive = flying?.qt;
  // A stationary pilot sends a heartbeat every ten seconds. Don't carry an
  // old approach forward on a fresh roster update or after changing seats.
  const drop = flying?.loco === "seated" && (!flying.inferredShip || flying.estimate === "pilot") && flying.veh === "spaceship"
    && flying.level !== "down" && drive?.state !== "traveling" && flying.vitalsAge <= 15_000
    ? flying.drop : undefined;
  const missing = inGroup("not aboard");
  const passengers = inGroup("aboard");
  const names = (people) => people.map((v) => v.handle);
  return {
    ship, model: "", owner: "", ...parseShip(ship),
    status,
    aboard: passengers.length,
    seated: names(passengers.filter((v) => v.loco === "seated")),
    walking: names(passengers.filter((v) => v.loco === "on_foot")),
    likely: names(passengers.filter((v) => v.estimate)),
    unknown: names(inGroup("unknown")),
    otherSeats: inGroup("other vehicle").map((v) => ({ handle: v.handle, model: parseShip(v.ship)?.model || v.seatModel || "ground vehicle" })),
    total: views.length,
    atShip: inGroup("at the ship").map(({ handle }) => handle),
    notAboard: missing.filter((v) => v.live).map(({ handle }) => handle),
    away: missing.filter(({ live }) => !live).map(({ handle }) => handle),
    veh: vehicleKind(ship, pilot, present),
    pilot: pilot?.handle ?? null, pilotAway: Boolean(pilot && !flying), pilotUnclear: isUnclear,
    gunners: pilot ? crewOf(everyone, ship, "gunner").map(({ handle }) => handle) : [],
    hull: flying?.hull, shields: flying?.sh, h2: flying?.h2, qf: flying?.qf,
    alarms: ship ? alarmsOf(everyone, ship) : undefined, faces: flying?.sf, cm: flying?.cm, mode: flying?.mm,
    drop, landed: drop?.landed ?? Boolean(flying?.ld),
    quantum: driveOf(drive, now),
  };
}

/**
 * Whose fast record tells about the ships of these squads: whoever sits in them as pilot, who may be in another squad.
 * It goes by the brief records, and by the slow one of whoever has no other. Whether someone is offline depends on which of their records are loaded, so a rule that
 * asked for that would undo itself: load, find them offline, drop the record, find them live, load again.
 * @returns {string[]} uids
 */
export function rideInterest(op, squadIds, meUid, now) {
  const roster = firstRecords(op);
  const everyone = members({ ...op, roster, vitals: {} }, now);
  const ships = new Set();
  for (const id of squadIds) {
    const present = everyone.filter((v) => v.unit === id && !isAbsent(v));
    const tied = mostSharedValues(present.map((v) => v.ship));
    // Brief records omit vehicle type. Keep the tied pilots available without
    // changing subscriptions as their full records load.
    if (tied.length > 1 && present.some((v) => tied.includes(v.ship) && own(op.briefs, v.uid))) {
      for (const ship of tied) ships.add(ship);
    } else {
      ships.add(sharedShip(present, everyone, meUid, tied));
    }
  }
  return pilotsOf(roster, ships);
}

/** Everyone's record as the page has it before it asks for any. What is asked for goes by these: by a slow record it could undo itself. */
const firstRecords = (op) => ({ ...op.roster, ...op.briefs });
/** Whoever sits at the controls of one of these ships, by a map of records. */
const pilotsOf = (roster, ships) => Object.keys(roster).filter((uid) => roster[uid].ship && ships.has(roster[uid].ship) && roster[uid].crew === "pilot");

/**
 * Whose fast record tells about the ships of the whole op: whoever sits at the controls of one. By the slow records alone, as in `rideInterest`.
 * @returns {string[]} uids
 */
export function fleetInterest(op, now) {
  return members({ ...op, vitals: {} }, now).filter(({ ship, loco, crew }) => ship && loco === "seated" && crew === "pilot").map(({ uid }) => uid);
}

/** What to call out about a squad: its ship is being shot at, as the pilot's program says. With a question mark when several say that they fly it. @returns {"MISSILE"|"UNDER FIRE"|"MISSILE?"|"UNDER FIRE?"|""} */
export function shipAlert(views, everyone, meUid) {
  const ship = sharedShip(views.filter((v) => !isAbsent(v)), everyone, meUid);
  const alarms = ship ? alarmsOf(everyone, ship) : undefined;
  const light = ["m", "h"].find((each) => alarms?.[each]);
  return light ? `${light === "m" ? "MISSILE" : "UNDER FIRE"}${alarms.unsure?.includes(light) ? "?" : ""}` : "";
}

const longestDown = (a, b) => (b.downSecs ?? -1) - (a.downSecs ?? -1);

/**
 * Who is down, longest first (an unknown start last), and how many are dead. The times are the ones in `views`.
 * @returns {{ down: { uid: string, handle: string, unit: string|null, squad: string, place: string, downSecs: number|null }[], dead: number }}
 * `squad` is its name ("" without one), `place` the innermost place ("" when unknown).
 */
export function casualties(views, op) {
  const down = views.filter(({ level }) => level === "down").sort(longestDown);
  return {
    down: down.map(({ uid, handle, unit, place, downSecs }) =>
      ({ uid, handle, unit, squad: own(op.units, unit)?.name ?? "", place: place.at(-1) ?? "", downSecs })),
    dead: strength(views).dead,
  };
}

/** The server shards the live members are on. @returns {{ count: number, common: string|null }} how many, and the most common one */
export function shards(views) {
  const known = views.filter(({ live, shard }) => live && shard).map(({ shard }) => shard);
  return { count: new Set(known).size, common: mostShared(known) };
}

function squadCard(squad, everyone, now, meUid) {
  const views = everyone.filter(({ unit }) => unit === squad.id);
  const at = (level) => views.filter((view) => view.level === level);
  return {
    id: squad.id, name: squad.name, title: squad.title, parent: squad.parent,
    leader: squadLeader(views)?.handle ?? null,
    strength: strength(views),
    mission: mission(views, { meUid }),
    readiness: readiness(views, everyone, now),
    alert: shipAlert(views, everyone, meUid),
    place: mostShared(views.filter((view) => !isAbsent(view)).map(({ place }) => place.at(-1))),
    exceptions: [...at("down").sort(longestDown), ...at("critical")]
      .map(({ uid, handle, level, downSecs }) => ({ uid, handle, level, downSecs })),
    views,
  };
}

/**
 * Everything a squad's card or tile shows; null when there is no such squad.
 * @returns {SquadSummary|null}
 * @typedef {object} SquadSummary
 * @property {string} id
 * @property {string} name
 * @property {string} title "" when none
 * @property {string|null} parent platoon id
 * @property {string|null} leader handle of the member marked as squad leader
 * @property {object} strength as `strength()`
 * @property {object|null} mission as `mission()`
 * @property {object} readiness as `readiness()`
 * @property {string} alert as `shipAlert()`
 * @property {string|null} place the innermost place most present members (live, not dead) are in
 * @property {{ uid: string, handle: string, level: "down"|"critical", downSecs: number|null }[]} exceptions down, longest first, then critical
 * @property {MemberView[]} views
 */
export function squadSummary(op, squadId, now, meUid) {
  const squad = own(op.units, squadId);
  return squad?.kind === "squad" ? squadCard(squad, members(op, now), now, meUid) : null;
}

/** The platoon a member belongs to through their squad; without one, the first platoon. */
function platoonOf(op, unit) {
  return own(op.units, unit)?.parent ?? opTree(op).platoons[0]?.id ?? null;
}

/** The words for a lead, "" for none. The one squad of a squad op needs no "squad". */
export function leadText(lead, shape) {
  if (lead === "squad" && shape === "squad") return "Leader";
  return LEAD_TEXTS[lead] ?? "";
}

/** How many stars stand before a callsign: one for a squad, two for a platoon, three for the op. */
export const leadStars = (lead) => LEADS.indexOf(lead) + 1;

/** The leads to offer someone (a MemberView): those the op's shape has, the squad's only in a squad, and whatever they have now. */
export function leadChoices({ unit, lead }, shape) {
  const offered = { squad: unit !== null, platoon: shape !== "squad", company: shape === "company" };
  return LEADS.filter((each) => offered[each] || each === lead);
}

/**
 * What the role menu says about leading someone's squad; null for someone without one.
 * @returns {{ text: string, pressed: boolean, lead: "squad"|null }|{ note: string }|null} a button, with what pressing it
 * gives them, or a line for someone who leads more than a squad.
 */
export function squadLeadButton({ unit, lead }, shape) {
  if (unit === null) return null;
  if (lead && lead !== "squad") return { note: `${leadText(lead, shape)} · change it in PARTY` };
  return { text: leadText("squad", shape), pressed: lead === "squad", lead: lead ? null : "squad" };
}

/** Who else among the members shown carries this mark in the squad `unit`, in its platoon, or anywhere for "company". */
function otherLeads(op, uid, lead, unit, now) {
  const area = { squad: (id) => id, platoon: (id) => platoonOf(op, id), company: () => null }[lead];
  return members(op, now).map((view) => view.uid)
    .filter((other) => other !== uid && own(op.assign, other)?.lead === lead && area(unitOf(op, other)) === area(unit));
}

/** Whose mark goes when `uid` gets this one: an op has one commander, a platoon and a squad one leader each. `lead` null takes a mark away. @returns {string[]} uids */
export function leadsToClear(op, uid, lead, now) {
  return lead ? otherLeads(op, uid, lead, unitOf(op, uid), now) : [];
}

/**
 * What to write to move someone to a squad (null for none). A squad leader leaves that lead behind; a platoon leader who
 * comes to a platoon that has one loses the mark.
 */
export function movePatch(op, uid, unit, now) {
  const lead = own(op.assign, uid)?.lead;
  const left = lead === "squad" && unit !== unitOf(op, uid);
  const clash = lead === "platoon" && platoonOf(op, unit) !== platoonOf(op, op.assign[uid].unit)
    && otherLeads(op, uid, "platoon", unit, now).length > 0;
  return { unit, ...((left || clash) && { lead: null }) };
}

function platoonCard(op, platoon, everyone, now, meUid) {
  const inSquads = everyone.filter(({ unit }) => own(op.units, unit)?.parent === platoon.id);
  // A platoon op has one platoon, so everyone in it counts, placed or not.
  const views = op.meta.shape === "platoon" ? everyone : inSquads;
  const leads = (view) => view.lead === "platoon";
  const leader = inSquads.find(leads) ?? everyone.find((view) => leads(view) && platoonOf(op, view.unit) === platoon.id);
  return {
    id: platoon.id, name: platoon.name, title: platoon.title, leader: leader?.handle ?? null,
    strength: strength(views), shards: shards(views),
    squads: platoon.squads.map((squad) => squadCard(squad, everyone, now, meUid)),
    views,
  };
}

/**
 * A platoon with its squads; null when there is no such platoon.
 * @returns {{ id: string, name: string, title: string, leader: string|null, strength: object, shards: object, squads: SquadSummary[], unassigned: MemberView[]|null, views: MemberView[] }|null}
 * `leader` is the handle of the member marked as platoon leader. `strength`, `shards` and `views` (give these to `casualties`)
 * cover the platoon's squads, and in a platoon op the unassigned members too. `unassigned` is null in a company op: there they
 * belong to the company, so a platoon does not show whom it does not count.
 */
export function platoonSummary(op, platoonId, now, meUid, everyone = members(op, now)) {
  const platoon = opTree(op).platoons.find(({ id }) => id === platoonId);
  if (!platoon) return null;
  const loose = op.meta.shape === "platoon" ? everyone.filter(({ unit }) => unit === null) : null;
  return { ...platoonCard(op, platoon, everyone, now, meUid), unassigned: loose };
}

/**
 * The whole op.
 * @returns {{ name: string, leader: string|null, strength: object, shards: object, platoons: object[], squads: SquadSummary[], unassigned: MemberView[], views: MemberView[] }}
 * `name` is "" when the op has none. `leader` is the commander's handle. `platoons` are as `platoonSummary` without `unassigned`.
 * `squads` are only the squads without a platoon (none in an op this site made); their members are in `unassigned`. `strength`, `shards` and `views` cover everyone.
 */
export function companySummary(op, now, meUid, everyone = members(op, now)) {
  const { platoons, loose } = opTree(op);
  return {
    name: op.meta.name,
    leader: everyone.find(({ lead }) => lead === "company")?.handle ?? null,
    strength: strength(everyone), shards: shards(everyone),
    platoons: platoons.map((platoon) => platoonCard(op, platoon, everyone, now, meUid)),
    squads: loose.map((squad) => squadCard(squad, everyone, now, meUid)),
    unassigned: everyone.filter(({ unit }) => unit === null),
    views: everyone,
  };
}

// ---- views ----

/** The view when this op has it (from an address, which may name a unit of another op), else null. @returns {View|null} */
export function validView(op, view) {
  if (view?.kind === "fleet") return view;
  if (view?.kind === "company") return op.meta.shape === "company" ? view : null;
  return view && own(op.units, view.id)?.kind === view.kind ? view : null;
}

/** The view with the whole op in it. @returns {View} */
export function topView(op) {
  if (op.meta.shape === "squad") return { kind: "squad", id: "s1" };
  return op.meta.shape === "platoon" ? { kind: "platoon", id: platoonOf(op, null) } : { kind: "company" };
}

/** One level up from a valid view, with the name of what is there; null at the top. @returns {{ label: string, view: View }|null} */
export function upView(op, view) {
  const top = topView(op);
  if (packView(top) === packView(view)) return null;
  // Of a squad op there is no trail: there the way out of the fleet is named after the squad.
  if (view.kind === "fleet") return { label: trail(op, top)[0]?.label ?? own(op.units, top.id).name, view: top };
  // A squad without a platoon has only the op itself above it.
  const { label, view: above } = trail(op, view).at(-2) ?? trail(op, top)[0];
  return { label, view: above };
}

/**
 * Where a visitor starts: `validView(op, hash.view) ?? defaultView(op, meUid, hash.unit)`.
 * In order: the op's one squad; the invited squad; the commander's company; the leader's platoon; the member's squad; the whole op.
 * @returns {View}
 */
export function defaultView(op, meUid, inviteUnit) {
  if (op.meta.shape === "squad") return topView(op);
  const invited = validView(op, { kind: "squad", id: inviteUnit });
  if (invited) return invited;
  const { unit = null, lead = null } = own(op.assign, meUid) ?? {};
  if (lead === "company") return topView(op);
  if (lead === "platoon" && platoonOf(op, null)) return { kind: "platoon", id: platoonOf(op, unit) };
  return unit ? { kind: "squad", id: unit } : topView(op);
}

/**
 * The top bar's trail for a valid view, outermost first; empty in a squad op.
 * @returns {{ label: string, view: View, current: boolean }[]} `current` marks the last part, the view itself.
 * An op without a name is labelled "COMPANY". The fleet view has none: it is no unit, and the way back from it is `upView`.
 */
export function trail(op, view) {
  if (op.meta.shape === "squad" || view.kind === "fleet") return [];
  const unit = own(op.units, view.id);
  const chain = [own(op.units, unit?.parent), unit].filter(Boolean).map(({ id, kind, name }) => ({ label: name, view: { kind, id } }));
  const top = op.meta.shape === "company" ? [{ label: op.meta.name || "COMPANY", view: { kind: "company" } }] : [];
  return [...top, ...chain].map((part, index, all) => ({ ...part, current: index === all.length - 1 }));
}

/**
 * Whose fast record the page must load. When a uid leaves this list, also drop its record from what goes into `cleanOp`:
 * a fast record that no longer updates makes its member look offline after 25 s.
 * It goes by the roster alone, never by who is shown: whether someone counts as offline depends on the records that are loaded.
 * @param {(string|null)[]} [openSquads] squads unfolded under yours in the squad view, null for the members without one; ignored in the other views
 * @returns {string[]} uids, sorted, without duplicates
 */
export function vitalsInterest(op, view, meUid, openSquads = []) {
  const inView = {
    squad: (unit) => unit === view.id || openSquads.includes(unit),
    platoon: (unit) => own(op.units, unit)?.parent === view.id,
    company: () => false,
    fleet: () => false,
  }[view.kind];
  const uids = Object.keys(op.roster).filter((uid) => inView(unitOf(op, uid)));
  return [...new Set(meUid ? [...uids, meUid] : uids)].sort();
}

/**
 * Whose slow record the page must load; of everyone else it has the brief one. Those it shows one by one: in the squad view the
 * squad and every block that is unfolded, in the platoon view the platoon, in the fleet view everyone, and everywhere you and
 * whoever a dialog shows. And the few that a summary of the others needs: whoever flies the ship of a squad that is shown (what its drive does),
 * and in the company view each squad's leader (its objective).
 * @param {{ openSquads?: (string|null)[], person?: string|null, everyone?: boolean, also?: (string|null|undefined)[] }} [open] `openSquads`:
 * as in `vitalsInterest`. `person`: whose card is open: it also says what their squad's mission is. `everyone`: a dialog is open that
 * has a line for each. `also`: whom else the page has to know
 * @returns {string[]} uids, sorted, without duplicates
 */
export function detailInterest(op, view, meUid, now, { openSquads = [], person = null, everyone = false, also = [] } = {}) {
  const parentOf = (id) => own(op.units, id)?.parent ?? null;
  const inView = {
    squad: (uid) => unitOf(op, uid) === view.id || openSquads.includes(unitOf(op, uid)),
    platoon: (uid) => op.meta.shape === "platoon" || parentOf(unitOf(op, uid)) === view.id,
    company: () => false,
    fleet: () => true,
  }[view.kind];
  const isShown = {
    squad: ({ id, parent }) => id === view.id || (parent !== null && parent === parentOf(view.id)),
    platoon: ({ parent }) => parent === view.id,
    company: () => true,
    fleet: () => false,
  }[view.kind];
  const roster = firstRecords(op);
  const uids = Object.keys(op.roster);
  const squads = opTree(op).squads.filter(isShown).map(({ id }) => id);
  const leaders = view.kind === "company" ? uids.filter((uid) => own(op.assign, uid)?.lead === "squad" && squads.includes(unitOf(op, uid))) : [];
  const squad = person && unitOf(op, person);
  const onCard = uids.filter((uid) => uid === person || (squad && unitOf(op, uid) === squad));
  const shown = [...(everyone ? uids : uids.filter(inView)), ...onCard];
  // Whoever has a line of their own is aboard only while somebody flies the ship. The company view gives nobody a line, not even you.
  const ships = new Set([...shown, ...(view.kind === "company" ? [] : [meUid])].map((uid) => own(roster, uid)?.ship).filter(Boolean));
  const others = [...pilotsOf(roster, ships), ...rideInterest(op, squads, meUid, now), ...leaders, ...also.filter(isUid)];
  return [...new Set([...shown, ...others, ...(meUid ? [meUid] : [])])].sort();
}
