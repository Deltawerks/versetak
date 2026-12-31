// The debrief: what this browser saw of the op since it opened it. Pure rules: no DOM, no network, no clock (time is passed in, Unix ms).
import { APP_NAME, LOW_HP, isRecord, longDuration, percentText } from "./logic.js";
import { OFFLINE_FAST_MS, OFFLINE_SLOW_MS, members, mission, opTree, own } from "./op.js";
import { cleanCounts, cleanTasks } from "./orgs.js";
import { plainTitle } from "./readout.js";

const MAX_EVENTS = 200;
/** So many ups, downs and deaths of one member, and so many turns of one squad's contracts, are told within a minute; what comes beyond is one line. */
const MOST_IN_A_MINUTE = 6;
/** After that line they are told again once no more than this came in the last minute. */
const CALM = 3;
const MINUTE_MS = 60_000;
/** How many contracts are remembered per squad. */
const MAX_CONTRACTS = 20;
/** A contract was quit or failed by its squad when that was heard within this time of the last member's having it. */
const END_NEAR_MS = 30_000;
/** How long a browser keeps the debrief of an op that nobody looks at in it. */
export const COPY_FOR_MS = 24 * 60 * 60_000;

/**
 * An empty debrief starting now. Plain data that survives `JSON.stringify` and `JSON.parse`; read it with `debriefSummary`.
 * @returns {{ startedAt: number, at: number, members: object, contracts: object, events: object[], cut: boolean }}
 * `cut`: the first events have been dropped. `pace`: while there is something in it, the events of a member or a squad in the last minute, by key: `{ at: number[], cut: boolean }`, `cut` while they are left out.
 */
export function newDebrief(now) {
  return { startedAt: now, at: now, members: {}, contracts: {}, events: [], cut: false };
}

const listOf = (value) => (Array.isArray(value) ? value : []);
const isContract = (record) => isRecord(record) && typeof record.title === "string";
/** The entries of a record, each as `clean` gives it. */
const mapped = (record, clean) => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, clean(value)]));

/** A debrief as it was kept in the browser, without what is damaged in it; null when there is none or it is not one. @returns {ReturnType<typeof newDebrief>|null} */
export function readDebrief(text) {
  try {
    const state = JSON.parse(text);
    const usable = isRecord(state) && Number.isFinite(state.startedAt) && Number.isFinite(state.at)
      && isRecord(state.members) && isRecord(state.contracts) && Array.isArray(state.events);
    if (!usable) return null;
    const known = Object.entries(state.members).filter(([, member]) => isRecord(member));
    return {
      ...state, members: Object.fromEntries(known), contracts: mapped(state.contracts, (records) => listOf(records).filter(isContract)),
      events: state.events.filter(isRecord),
    };
  } catch {
    return null;
  }
}

/** Whether a new tab goes on from this copy. One from as far ahead was not written by a clock that can be believed. */
export const isRecent = (state, now) => Math.abs(now - state.at) <= COPY_FOR_MS;

/**
 * Which of the browser's copies are to be removed: those of other ops that are too old, and whatever is no debrief.
 * @param {[string, string|null][]} copies each with its key
 * @param {string} current the key of the op that is open
 * @returns {string[]} keys
 */
export const oldCopies = (copies, current, now) => copies.filter(([key, text]) => {
  const state = key === current ? null : readDebrief(text);
  return key !== current && !(state && isRecent(state, now));
}).map(([key]) => key);

const isSeen = (view) => Boolean(view?.live && view.level !== "unknown");
const conditionOf = ({ level }) => (level === "down" || level === "dead" ? level : "up");

const NEW_MEMBER = { handle: "?", squad: "", unit: null, full: false, cqAt: null, had: null, on: false, condition: null, seen: false, spellMs: null, downs: 0, downMs: 0, ups: 0, deaths: 0, lowestHp: null };

/** Whether a member's loaded record tells of a contract they quit or failed since the last step. */
const isNews = (before, view) => Boolean(view && !view.brief && view.quit && before?.full && view.quit.at !== before.cqAt);

/**
 * One member's running record. `condition` is the last one seen and stays while they are away, so a return repeats nothing.
 * `seen` says whether it was known at the last step; `spellMs` is how long they have been down, null when part of it was missed.
 * `ups` is how often they came back up after being down. `unit` is their squad's id, `full` whether the page had their full record at the
 * last step, and `cqAt` when by the log of their own game they quit or failed the contract that it last told of: see `stepEnds`.
 * `had` is the contract that they had last, and `on` whether they still have it as far as anybody knows: a program tells of none while its
 * player is not in the game, so that says nothing, but that they quit it does.
 */
function stepMember(before, view, squad, elapsed) {
  const seen = isSeen(view);
  const condition = seen ? conditionOf(view) : before.condition;
  const wasDown = before.condition === "down";
  // The time since the last step counts when they were down at its start and are known at its end.
  const watched = wasDown && before.seen && seen;
  // After a longer gap than this (the PC slept) nobody knows what happened in it.
  const limit = view?.hasVitals ? OFFLINE_FAST_MS : OFFLINE_SLOW_MS;
  const known = seen && before.condition !== null;
  const wentDown = known && condition === "down" && !wasDown;
  const foundDown = condition === "down" && before.condition === null;
  const cameUp = seen && wasDown && condition === "up";
  const died = known && condition === "dead" && before.condition !== "dead";
  const spellMs = wentDown ? 0 : watched && elapsed <= limit && before.spellMs !== null ? before.spellMs + elapsed : null;
  const full = Boolean(view && !view.brief);
  const ct = full ? view.ct : undefined;
  const hasQuit = isNews(before, view) && Boolean(before.had) && isSameTitle(view.quit.title, before.had.title);
  const lows = [before.lowestHp, seen && view.hasVitals ? view.hp : null].filter(Number.isFinite);
  return {
    wentDown, died, cameUp, spellMs,
    record: {
      handle: view?.handle ?? before.handle,
      squad: view ? squad : before.squad,
      unit: view ? view.unit : before.unit ?? null,
      full, cqAt: (full && view.quit ? view.quit.at : before.cqAt) ?? null,
      had: ct ? { id: ct.id, title: ct.t } : before.had ?? null,
      on: Boolean(ct) || (!(full && view.live) && !hasQuit && Boolean(before.on)),
      condition, seen,
      spellMs: condition === "down" ? spellMs : null,
      downs: before.downs + (wentDown || foundDown ? 1 : 0),
      downMs: before.downMs + (watched ? Math.min(elapsed, limit) : 0),
      ups: before.ups + (cameUp ? 1 : 0),
      deaths: before.deaths + (died ? 1 : 0),
      lowestHp: lows.length ? Math.min(...lows) : null,
    },
  };
}

/**
 * A contract as it is remembered, with what only an org's record of the op needs, see `debriefTasks`: `squad` is the name its squad had when
 * it was first seen, `most` the most objectives that were ever done, `ever` whether it was ever finished: it can be taken again.
 * What `stepEnds` adds: `heldAt` when a member of the squad last had it, `end` that one quit ("q") or failed ("f") it, `endSeen` when that
 * was heard, and `told` that the squad's contract has ended so; `againAt` when somebody took it again after that, until the next one of its
 * title ends. All times are the board's.
 */
const remembered = (record, squad) => ({ squad, most: record.done, ever: record.complete, ...record });

const isSameContract = (record, { id, title }) => (id && record.id ? id === record.id : title === record.title);

/** A title as it is compared: the log of the game and its contract can differ in the tags at the end, the spaces and the case. */
function comparable(title) {
  const plain = plainTitle(title);
  return (plain.replace(/(?:\[[^[\]]*\]|[*\s])+$/, "") || plain).trim().replace(/\s+/g, " ").toLowerCase();
}

const isSameTitle = (a, b) => comparable(a) === comparable(b);

const NO_END = { end: null, endSeen: null, told: false };

/**
 * A squad's remembered contracts after what its members have now, and what they last quit or failed. The time in a member's log says only
 * whether that is a new one: the clocks of two PCs are never compared. What the page cannot have seen happen does not count: an old one
 * that comes with a record that loads later, with a member who moves in, after a gap or in a debrief from another tab.
 * One member who leaves a contract that another still has does not end it, also when that one is not in the game just now, and one that
 * somebody takes again has not ended. `known`: the members' running records after this step.
 */
function stepEnds(records, id, squad, state, known, now) {
  const loaded = squad.filter(({ brief }) => !brief);
  const isHeld = (record) => loaded.some(({ ct }) => ct && isSameContract(record, { id: ct.id, title: ct.t }));
  const isAway = (record) => squad.some(({ uid, live }) => !live && known[uid].on && isSameContract(record, known[uid].had));
  const isPast = ({ endSeen }) => now - endSeen > END_NEAR_MS;
  const next = records.map((record) => {
    if (!isHeld(record)) return isAway(record) ? { ...record, heldAt: now } : record;
    // One that has not shown yet is most often of a member who left it to the others.
    const isAgain = record.told || (record.end && isPast(record));
    return { ...record, heldAt: now, ...(isAgain && NO_END), ...(record.told && { againAt: now }) };
  });

  const isClose = now - state.at <= END_NEAR_MS;
  for (const view of loaded) {
    const before = own(state.members, view.uid);
    if (!isClose || !isNews(before, view) || before.unit !== id) continue;
    const { title, how } = view.quit;
    const latest = () => next.filter((record) => isSameTitle(record.title, title))
      .reduce((best, record) => ((record.heldAt ?? 0) > (best?.heldAt ?? 0) ? record : best), null);
    // Of two with one title it is the one that they had.
    const last = before.had && isSameTitle(before.had.title, title) ? next.find((record) => isSameContract(record, before.had)) : latest();
    if (!last || !(last.heldAt >= state.at - END_NEAR_MS) || last.ever || last.end) continue;
    next.forEach((record, i) => {
      if (isSameTitle(record.title, title)) next[i] = { ...record, againAt: null, ...(record === last && { end: how, endSeen: now }) };
    });
  }

  const isKnown = loaded.length === squad.length;
  return next.map((record) => {
    if (!record.end || record.told) return record;
    if (isPast(record)) return { ...record, ...NO_END };
    const isOver = isKnown && !isHeld(record) && !isAway(record) && Math.abs(record.endSeen - record.heldAt) <= END_NEAR_MS;
    return isOver ? { ...record, told: true } : record;
  });
}

/**
 * What changed in a squad's contract. `records` are the contracts this squad has had, latest first: they are remembered so
 * that one read again later repeats nothing.
 * A lower count, or anything after the finish, is another member's older record and changes nothing. Only when neither
 * record has an id does a lower count mean that the contract was taken again.
 */
function stepContract(records, contract, squad) {
  const { id, title, objective, done, total } = contract;
  const before = records.find((record) => isSameContract(record, contract));
  const again = Boolean(before) && !id && !before.id && done < before.done;
  if (before && !again && (before.complete || done < before.done)) return { records, changed: false, finished: false };
  const complete = total > 0 && done >= total;
  const record = {
    ...before,
    // The members can be divided on the objective for a moment, and then there is none: the one it had is not told once more after that.
    id: id || (before?.id ?? ""), title, objective: objective || (before?.objective ?? ""), done, complete,
    squad: before?.squad ?? squad, most: Math.max(done, before?.most ?? 0), ever: complete || Boolean(before?.ever),
  };
  return {
    records: [record, ...records.filter((other) => other !== before)].slice(0, MAX_CONTRACTS),
    changed: Boolean(before && objective && (again || objective !== before.objective)),
    finished: Boolean(before && complete),
  };
}

/**
 * Of the events that came at this step, those that the list takes. Whoever writes a record can flip it as often as they like, and would
 * push everything else off the list: beyond a handful in a minute there is one line that says that more were left out, and no more of them
 * until they have slowed down. Every one counts, told or not, and the member's own numbers go by their record in any case.
 * @param {{ key: string, name: string, event: object }[]} news `name`: what the line calls them
 */
function paced(pace, news, now) {
  const next = new Map();
  for (const [key, before] of Object.entries(isRecord(pace) ? pace : {})) {
    const at = listOf(before?.at).filter((time) => Math.abs(now - time) < MINUTE_MS);
    if (at.length) next.set(key, { at, cut: before.cut === true && at.length > CALM });
  }
  const events = news.flatMap(({ key, name, event }) => {
    const { at, cut } = next.get(key) ?? { at: [], cut: false };
    const isTooMany = cut || at.length >= MOST_IN_A_MINUTE;
    next.set(key, { at: [...at, now].slice(-MOST_IN_A_MINUTE), cut: isTooMany });
    if (!isTooMany) return [{ ...event, by: key }];
    return cut ? [] : [{ at: now, kind: "more", ...name, by: key }];
  });
  return { events, pace: Object.fromEntries(next) };
}

/** Whose event it is: a member's or a squad's. One that was kept by an earlier version says only their name. */
const ownerOf = ({ by, handle, squad }) => by ?? handle ?? squad;

/**
 * The list cut to what it holds: the oldest event goes of whoever has the most in it, and of several with as many, the oldest of theirs.
 * So nobody can push out what the others did, alone or together, and a long op loses the first events of those who had the most.
 */
function trimmed(events) {
  const kept = [...events];
  while (kept.length > MAX_EVENTS) {
    const counts = new Map();
    for (const event of kept) counts.set(ownerOf(event), (counts.get(ownerOf(event)) ?? 0) + 1);
    const most = Math.max(...counts.values());
    kept.splice(kept.findIndex((event) => counts.get(ownerOf(event)) === most), 1);
  }
  return kept;
}

/**
 * The debrief after looking at the op once more; the given state is not changed. Call it on every update and about once a
 * second, with a clean op. Someone's first sighting is silent, and so is a return from offline in the same condition.
 * @returns {ReturnType<typeof newDebrief>} the next state
 */
export function debriefStep(state, op, now) {
  const elapsed = Math.max(0, now - state.at);
  const views = members(op, now);
  const byUid = new Map(views.map((view) => [view.uid, view]));
  const news = [];
  /** `key`: whose event it is, a member's or a squad's, and `name` what a line about them says. */
  const teller = (key, name) => (kind, details) => news.push({ key, name, event: { at: now, kind, ...details } });

  const uids = [...new Set([...byUid.keys(), ...Object.keys(state.members)])];
  const records = uids.map((uid) => {
    const view = byUid.get(uid);
    const before = Object.hasOwn(state.members, uid) ? state.members[uid] : NEW_MEMBER;
    const { record, wentDown, died, cameUp, spellMs } = stepMember(before, view, op.units[view?.unit]?.name ?? "", elapsed);
    const who = { handle: record.handle, squad: record.squad };
    const tell = teller(`member ${uid}`, who);
    if (wentDown) tell("down", { ...who, place: view.place.at(-1) ?? "" });
    if (cameUp) tell("up", { ...who, afterSecs: spellMs === null ? null : Math.floor(spellMs / 1000) });
    if (died) tell("dead", who);
    return [uid, record];
  });

  const contracts = { ...state.contracts };
  for (const { id, name } of opTree(op).squads) {
    const squad = views.filter(({ unit }) => unit === id);
    const contract = mission(squad);
    const tell = teller(`squad ${id}`, { squad: name });
    let had = (own(contracts, id) ?? []).map((record) => remembered(record, name));
    if (contract) {
      const { records: seen, changed, finished } = stepContract(had, contract, name);
      had = seen;
      if (changed) tell("objective", { squad: name, title: contract.title, objective: contract.objective });
      if (finished) tell("complete", { squad: name, title: contract.title });
    }
    if (!had.length) continue;
    contracts[id] = stepEnds(had, id, squad, state, Object.fromEntries(records), now);
    contracts[id].forEach(({ told, end, title }, i) => {
      if (told && !had[i].told) tell(end === "q" ? "quit" : "failed", { squad: name, title });
    });
  }
  const { events, pace } = paced(state.pace, news, now);
  const all = [...state.events, ...events];
  return {
    startedAt: state.startedAt, at: now, members: Object.fromEntries(records), contracts,
    events: trimmed(all), cut: Boolean(state.cut) || all.length > MAX_EVENTS,
    ...(Object.keys(pace).length && { pace }),
  };
}

/**
 * What the debrief dialog shows.
 * @returns {{ secs: number, cut: boolean,
 *   rows: { uid: string, handle: string, squad: string, downs: number, downSecs: number, deaths: number, lowestHp: number|null }[],
 *   events: { at: number, secs: number, kind: "down"|"up"|"dead"|"objective"|"complete"|"quit"|"failed"|"more", squad: string, handle?: string, place?: string, afterSecs?: number|null, title?: string, objective?: string }[] }}
 * `rows`: by handle, everyone who was down or dead or whose health was low; `lowestHp` is null when the page never had it.
 * Someone already down when first seen counts as down once, from that moment.
 * `events`: oldest first, at most 200, see `trimmed`; `secs` counts from the start, `eventText` gives the words.
 * Keys by kind: down has `handle`, `place`; up has `handle`, `afterSecs` (null when the page missed part of it); dead has
 * `handle`; objective has `title`, `objective`; complete, quit and failed have `title`; more (there was more of the same in that minute) has `handle` when it is about a member.
 */
export function debriefSummary(state, now) {
  const secondsIn = (at) => Math.max(0, Math.floor((at - state.startedAt) / 1000));
  const key = ({ handle, uid }) => `${handle.toLowerCase()}\n${uid}`;
  const rows = Object.entries(state.members)
    .filter(([, m]) => m.downs || m.deaths || (m.lowestHp !== null && m.lowestHp < LOW_HP))
    .map(([uid, { handle, squad, downs, downMs, deaths, lowestHp }]) =>
      ({ uid, handle, squad, downs, downSecs: Math.floor(downMs / 1000), deaths, lowestHp }))
    .sort((a, b) => (key(a) < key(b) ? -1 : 1));
  return { secs: secondsIn(now), cut: Boolean(state.cut), rows, events: state.events.map(({ by, ...event }) => ({ ...event, secs: secondsIn(event.at) })) };
}

// ---- what an org's record of the op has of it, see attendance-log.js ----

/** By member, what `cleanCounts` in orgs.js gives: times down, deaths, times back up and whole seconds down. Only those with any. */
export function debriefCounts(state) {
  const known = Object.entries(state.members).filter(([, member]) => isRecord(member));
  const counts = known.map(([uid, { downs, deaths, ups, downMs }]) => [uid, cleanCounts({ d: downs, k: deaths, b: ups, s: downMs / 1000 })]);
  return Object.fromEntries(counts.filter(([, count]) => Object.keys(count).length));
}

/**
 * The contracts as `cleanTasks` in orgs.js gives them: the squads in the board's order, each one's contracts latest first. A contract
 * has the name its squad had when it was first seen: with the one it has now, a rename would record all of them a second time.
 * `since`: when this page began to watch the op. An end from before it, in a debrief that was kept, may be old news: it is left out.
 * `live`, for `mergeTasks` in attendance.js alone: somebody has the contract now, or this page saw it taken again after its end.
 */
export const debriefTasks = (state, op, since = 0) => opTree(op).squads.flatMap(({ id, name }) =>
  listOf(own(state.contracts, id)).filter(isContract).map((record) => remembered(record, name)).flatMap((record) => {
    const e = record.told && !record.ever && record.endSeen >= since ? record.end : null;
    const tasks = cleanTasks([{ u: record.squad, t: plainTitle(record.title), n: record.most, c: record.ever, e }]);
    return record.heldAt === state.at || record.againAt >= since ? tasks.map((task) => ({ ...task, live: true })) : tasks;
  }));

/** One event in words, without its time: "KESTREL down · ALPHA · Lorville". @returns {string} */
export function eventText({ kind, handle, squad, place, afterSecs, title, objective }) {
  const joined = (...parts) => parts.filter(Boolean).join(" · ");
  if (kind === "down") return joined(`${handle} down`, squad, place);
  if (kind === "up") return afterSecs === null ? `${handle} back up` : `${handle} up after ${longDuration(afterSecs)}`;
  if (kind === "dead") return joined(`${handle} dead`, squad);
  if (kind === "more") return handle ? `${handle} went up and down too often: some of it is left out` : `${squad} changed contracts too often: some of it is left out`;
  if (kind === "objective") return `${squad} objective: ${objective}`;
  if (kind === "quit") return `${squad} quit contract: ${title}`;
  if (kind === "failed") return `${squad} contract failed: ${title}`;
  return `${squad} contract complete: ${title}`;
}

/** The time of day of a moment, on this device's clock: "21:14". */
export function clockTime(at) {
  const date = new Date(at);
  return [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
}

/** What the debrief covers: "Since 21:14 in this browser · 1:32:10". */
export const sinceText = (startedAt, secs) => `Since ${clockTime(startedAt)} in this browser · ${longDuration(secs)}`;

export const CUT_TEXT = "Earlier events are left out.";

/** The debrief as plain text for the clipboard; takes what `debriefSummary` returns. `opName` may be empty. @returns {string} */
export function debriefText({ secs, cut, rows, events }, opName) {
  const people = rows.map(({ handle, squad, downs, downSecs, deaths, lowestHp }) => {
    const facts = [
      downs > 0 && `down ${downs}x, ${longDuration(downSecs)} in total`,
      deaths > 0 && `dead ${deaths}x`,
      lowestHp !== null && `lowest health ${percentText(lowestHp)}`,
    ];
    return `${handle}${squad ? ` (${squad})` : ""}: ${facts.filter(Boolean).join(" · ")}`;
  });
  const blocks = [
    [`${opName || `${APP_NAME} op`} · debrief · ${longDuration(secs)}`],
    people.length ? people : ["Nobody went down."],
    [...(cut ? [CUT_TEXT] : []), ...events.map((event) => `${longDuration(event.secs)}  ${eventText(event)}`)],
  ];
  return blocks.filter((block) => block.length).map((block) => block.join("\n")).join("\n\n");
}
