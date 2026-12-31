// One member: your own panel and the squad's rows show the same parts in a different arrangement.
// A row is `{ uid, view, trace, withYou, sameArea, otherShard }`; `view` is a MemberView (see op.js).
import { SVG, icon } from "../icons.js";
import { ROLE_LABELS, duration, percentText, pipCount, showsHealth } from "../logic.js";
import { leadStars } from "../op.js";
import { LEVEL_TAGS, airCell, locoOf, notInGameHelp, ownCells, seatText, surroundings, whyNotInGame } from "../readout.js";
import { make, makeButton, makeName, makePips, makeText, setIcon, setName, setPips, setText, setTitle, syncList } from "./dom.js";
import { makeActivity, makeHealthBar, makeMarks, makeMarksLine, setActivity, setHealthBar, setMarks, setMarksLine, setToned } from "./parts.js";

const ROLE_TITLES = { ...ROLE_LABELS, heavy: "Heavy weapon" };
const PIPS = 20;

export function makeRole(className, parent, uid, on) {
  const role = makeButton(`role ${className}`, parent, () => on.pickRole(uid));
  return { role, roleIcon: make("span", "icon-slot", role), roleLabel: make("span", "role-label", role) };
}

/** The stars of whoever leads something, or none. Their words are the title and what a screen reader says. */
export function makeLeadStar(parent) {
  const star = make("span", "lead-star", parent);
  star.setAttribute("role", "img");
  return star;
}

export function setLeadStar(star, { lead, leadText }) {
  const count = leadStars(lead);
  star.hidden = !count;
  if (star.children.length !== count) star.replaceChildren(...Array.from({ length: count }, () => icon("leader")));
  setTitle(star, leadText);
  star.setAttribute("aria-label", leadText);
}

function makeAvatar(parent) {
  const avatar = make("span", "avatar", parent);
  setIcon(make("span", "icon-slot", avatar), "avatar");
}

/** The heart rate's last minute. The drawing is made once; only its points change. */
export function makeTrace(parent) {
  const svg = document.createElementNS(SVG, "svg");
  const attributes = { class: "trace", viewBox: "0 0 59 160", preserveAspectRatio: "none", "aria-hidden": "true" };
  for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value);
  const trace = document.createElementNS(SVG, "polyline");
  svg.append(trace);
  parent.append(svg);
  return trace;
}

export function setTrace(trace, points) {
  if (trace.getAttribute("points") !== points) trace.setAttribute("points", points);
}

export function setRole(item, { handle, role, canEditRole }) {
  setIcon(item.roleIcon, role);
  setText(item.roleLabel, ROLE_LABELS[role]);
  item.role.disabled = !canEditRole;
  setTitle(item.role, canEditRole ? ROLE_TITLES[role] : `${ROLE_TITLES[role]} · Only this player or their squad leader can change it`);
  item.role.setAttribute("aria-label", `Role of ${handle}: ${ROLE_TITLES[role]}${canEditRole ? ". Change" : ""}`);
}

export function makeClock(parent) {
  const clock = make("p", "clock", parent);
  makeText("span", "clock-label", clock, "Down for");
  clock.append(" ");
  const spoken = make("span", "visually-hidden", clock);
  const time = make("span", "clock-time", clock);
  time.setAttribute("aria-hidden", "true");
  return { clock, spoken, time };
}

/** Orbitron's digits differ in width, so each character of a running clock sits in its own fixed cell. */
export function setClock({ clock, time, spoken }, text) {
  clock.hidden = !text;
  setText(spoken, text);
  while (time.children.length > text.length) time.lastChild.remove();
  while (time.children.length < text.length) make("i", "", time);
  [...text].forEach((character, i) => {
    setText(time.children[i], character);
    time.children[i].classList.toggle("colon", character === ":");
  });
}

/** Where someone is: how they move as an icon, two lines, and THIS IS ME. */
export function makeWhere(root, uid, on) {
  const where = make("div", "cell where", root);
  const locoIcon = make("span", "icon-slot", where);
  const spokenLoco = make("span", "visually-hidden", where);
  const lines = make("div", "where-lines", where);
  const place = make("p", "where-main", lines);
  const second = make("p", "where-second", lines);
  const station = make("p", "where-station", lines);
  const duty = make("span", "station-duty", station);
  station.append(" ");
  const stationName = make("span", "station-name", station);
  return {
    locoIcon, spokenLoco, whereKind: make("span", "where-kind", place), where: make("span", "", place),
    second, station, duty, stationName, activity: makeActivity(where),
    claim: makeButton("btn small claim", where, () => on.claim(uid), "This is me"),
  };
}

/** Colours a cell with a number, and dims it while the number is not known. */
export function setCell(root, { text, tone }) {
  if ((root.dataset.tone ?? "") !== tone) root.dataset.tone = tone;
  root.classList.toggle("none", text === "--");
}

/** Oxygen as a thin line of ticks with its number. */
function makeAir(parent) {
  const air = make("div", "air", parent);
  makeText("span", "air-label", air, "O2");
  air.append(" ");
  return { air, airPips: makePips("", air, PIPS), airValue: make("span", "air-value", air) };
}

function setAir({ air, airPips, airValue }, view) {
  const cell = airCell(view);
  setCell(air, cell);
  setPips(airPips, pipCount(cell.value, PIPS));
  setText(airValue, percentText(cell.value));
}

/** The readings of your own body: two rows, as many columns as it takes. */
function setReadout({ readout, readoutCells }, view) {
  const cells = ownCells(view);
  readout.style.setProperty("--columns", Math.max(1, Math.ceil(cells.length / 2)));
  readout.style.setProperty("--cells", Math.max(1, cells.length));
  const create = () => {
    const root = make("p", "vital readout-cell");
    const label = make("span", "vital-label", root);
    root.append(" ");
    return { root, label, value: make("span", "vital-value", root) };
  };
  syncList(readout, readoutCells, cells.map((cell) => ({ ...cell, id: cell.key })), create, (item, cell) => {
    setText(item.label, cell.label);
    setText(item.value, cell.text);
    setCell(item.root, cell);
  });
}

export function createRow(uid, on) {
  const root = make("li", "row");
  const who = make("div", "cell who", root);
  makeAvatar(who);
  const callsign = make("span", "callsign", who);
  const star = makeLeadStar(callsign);
  const handle = makeName("handle", callsign, () => on.card(uid));
  const role = makeRole("cell", root, uid, on);
  const health = make("div", "cell health", root);
  const pct = make("span", "pct", health);
  const meter = make("div", "meter", health);
  const track = make("div", "health-track", meter);
  const tag = make("span", "tag", track);
  const clock = makeClock(track);
  const pips = makeHealthBar(track, PIPS);
  const air = makeAir(meter);
  const marks = makeMarks(make("div", "cell hazards", root));
  const pulse = make("div", "cell pulse", root);
  setIcon(make("span", "icon-slot", pulse), "heart");
  makeText("span", "visually-hidden", pulse, "Heart rate ");
  const hr = make("span", "hr", pulse);
  const trace = makeTrace(pulse);
  return { root, star, handle, ...role, tag, pct, pips, ...air, marks, ...clock, hr, trace, ...makeWhere(root, uid, on) };
}

export function createOwnPanel(uid, on) {
  const root = make("div", "own-grid");
  const identity = make("div", "identity", root);
  makeAvatar(identity);
  const names = make("div", "names", identity);
  const heading = make("div", "own-heading", names);
  makeText("span", "you-tag", heading, "You");
  const quantum = make("span", "own-quantum", heading);
  const handle = makeName("handle", names, () => on.card(uid));
  const duty = make("div", "duty", names);
  const role = makeRole("", duty, uid, on);
  const lead = make("span", "mark seat lead", duty);
  setIcon(make("span", "icon-slot", lead), "leader");
  const leadLabel = make("span", "lead-label", lead);
  const seat = make("span", "mark seat own-seat", duty);

  const vitals = make("div", "vitals", root);
  const tag = make("p", "tag", vitals);
  const pct = make("p", "pct", vitals);
  const pips = makeHealthBar(vitals, PIPS);
  const under = make("div", "under", vitals);
  const gauges = make("div", "gauges", under);
  const oxygen = make("div", "gauge", gauges);
  makeText("span", "label", oxygen, "O2");
  const o2Pips = makePips("o2", oxygen, PIPS);
  const o2 = make("span", "gauge-value", oxygen);
  const pulse = make("div", "gauge", gauges);
  makeText("span", "label", pulse, "HR");
  const hr = make("span", "gauge-value", pulse);
  const trace = makeTrace(pulse);
  const clock = makeClock(under);
  const marksLine = makeMarksLine(vitals);
  // While nothing comes from your game, the reason or what to do stands in the place of the numbers.
  const advice = make("p", "advice", vitals);

  const readout = make("div", "readout", root);

  const here = make("div", "here", root);
  const first = make("div", "here-first", here);
  const locoIcon = make("span", "icon-slot", first);
  const spokenLoco = make("span", "visually-hidden", first);
  const ownerLine = make("div", "here-second", here);
  return {
    root, own: true, handle, quantum, ...role, lead, leadLabel, seat, tag, pct, pips, marksLine, advice, readout, readoutCells: new Map(), o2Pips, o2, hr, trace, ...clock, locoIcon, spokenLoco,
    where: make("p", "where-main", first), second: make("p", "where-second", ownerLine), activity: makeActivity(ownerLine), around: make("p", "surroundings", here),
    offer: makeButton("btn small primary offer", root, on.join),
    claim: makeButton("btn small claim", root, () => on.claim(null), "Not you?"),
  };
}

const SAME_AREA_TIP = "Same named place as you. The game does not say whether you are in the same room.";

/**
 * What the WHERE cell says: an optional emphasised start, the main text, a second line, and the full text as a tooltip.
 * `secondTip`: the second line's own tooltip, when the cell's says something else.
 */
export function whereOf({ view, withYou, sameArea, otherShard }, loco = locoOf(view)) {
  if (view.level === "offline") return { text: `last seen ${duration(view.seenSecs)} ago` };
  if (view.level === "notingame") return { text: whyNotInGame(view) };
  const { text, owner } = view.where;
  const tip = owner ? `${text} · Owner ${owner}` : text;
  // The ship line and EVA already say how someone is moving; at a place it needs its own line.
  const named = Boolean(view.ship || view.seatModel) || view.loco === "eva";
  // In a row the figure alone says "on foot" to the eye.
  const second = named || view.loco === "on_foot" ? "" : loco.text;
  if (!otherShard && view.seatModel && (!view.ship || view.estimate === "pilot")) {
    const evidence = view.estimate === "pilot" ? "Likely match from pilot seat and crew's ship owner" : "Model from the seat. Vehicle owner unknown.";
    const ground = view.veh === "ground";
    return { kind: ground ? "GROUND VEHICLE" : "SEATED", text: "",
      second: ground ? `SEATED · ${view.seatModel}` : view.seatModel, tip: `${view.seatModel} · ${evidence}` };
  }
  if (!otherShard && view.estimate) {
    const reason = view.estimate === "landed" ? "They may have just stepped off."
      : view.estimate === "flown" ? "The board is only guessing who flies this ship."
      : view.estimate === "seat" ? "Matching crew seat and pilot" : "Recent seat, still near the ship";
    return { kind: view.loco === "seated" ? "SEATED" : "ON FOOT", text: "",
      second: text.replace(/^SEATED · /, ""), tip: `${tip} · ${reason}` };
  }
  if (!otherShard && view.loco === "seated" && view.veh === "ground") {
    return { kind: "GROUND VEHICLE", text: "", second: view.ship ? text : "SEATED · Vehicle unconfirmed", tip: `${loco.text} · ${tip}` };
  }
  if (sameArea && view.loco === "seated" && !view.ship) {
    return { kind: "SEATED", text: "", second: "Ship unconfirmed", tip: `${loco.text} · ${text} · Ship unconfirmed` };
  }
  if (withYou) return { kind: "WITH YOU", text: "", second: view.loco === "eva" ? loco.text : named ? text : second, tip: `WITH YOU · ${tip}` };
  if (sameArea) return { kind: "SAME AREA", text: "", second: text, tip: SAME_AREA_TIP, secondTip: tip };
  if (otherShard) return { kind: "OTHER SHARD", elsewhere: true, text: ` · ${text}`, second, tip: `OTHER SHARD · ${tip}` };
  return { text, second, tip, owner };
}

/** Your own panel has room for how you are moving first, then where; aboard a ship, the ship first, then its owner. */
function updateOwnWhere(item, view, where, loco) {
  if (view.live && (view.estimate || where.kind)) where = view.where;
  const named = !where.tip || Boolean(view.ship || view.seatModel) || view.loco === "eva";
  const first = named ? where.text : loco.text || where.text;
  const second = where.owner ? `Owner ${where.owner}` : first === where.text ? "" : where.text;
  setText(item.where, first);
  setText(item.second, second);
  item.second.classList.toggle("owner", Boolean(where.owner));
}

/** What only the icon shows, in words for a screen reader. */
function speakLoco(item, loco) {
  const [word] = loco.text.split(" · ");
  const shown = `${item.where.textContent} ${item.second.textContent}`;
  setText(item.spokenLoco, word && !shown.includes(word) ? `${loco.text} ` : "");
}

/**
 * Draws a row or your own panel. `canClaim` shows its button: THIS IS ME on a row, NOT YOU? on your panel.
 * `silence`: what your own panel says while you are offline.
 */
export function updateMember(item, row, canClaim, silence = "") {
  const { view } = row;
  if (item.root.dataset.level !== view.level) item.root.dataset.level = view.level;
  setText(item.tag, LEVEL_TAGS[view.level]);
  setName(item.handle, view.handle);
  setTitle(item.handle, view.handle);
  setRole(item, view);
  item.claim.hidden = !canClaim;

  const hp = showsHealth(view) ? view.hp : undefined;
  setText(item.pct, percentText(hp));
  setHealthBar(item.pips, { ...view, hp });
  // A row shows the most urgent; your own panel as many as its line takes.
  if (item.own) setMarksLine(item.marksLine, view.hazards);
  else setMarks(item.marks, view.hazards);
  setClock(item, view.downSecs === null ? "" : duration(view.downSecs));

  setText(item.hr, String((view.live ? view.hr : undefined) ?? "--"));
  setTrace(item.trace, row.trace);

  if (item.own) {
    const qt = row.quantum;
    item.quantum.hidden = !qt;
    setText(item.quantum, qt ? `QT ${duration(qt.etaSecs)}` : "");
    setTitle(item.quantum, qt ? `Time to quantum arrival${qt.dest ? " · " + qt.dest : ""}` : "");
    const { loco, where } = drawWhere(item, row);
    updateOwnWhere(item, view, where, loco);
    setToned(item.around, surroundings(view), "span", "");
    setText(item.advice, view.level === "offline" ? silence : notInGameHelp(view));
    item.root.classList.toggle("advised", Boolean(item.advice.textContent));
    speakLoco(item, loco);
    item.lead.hidden = !view.leadText;
    setText(item.leadLabel, view.leadText);
    setTitle(item.lead, view.leadText);
    setText(item.seat, seatText(view));
    // It keeps its place, so that sitting down moves nothing.
    item.seat.classList.toggle("unknown", !item.seat.textContent);
    setReadout(item, view);
    setPips(item.o2Pips, pipCount(view.o2, PIPS));
    setText(item.o2, percentText(view.o2));
    return;
  }
  // On the board a casualty or lost signal replaces even a cached full bar.
  // When no start time is known the label alone still says DOWN.
  const reading = hp !== undefined;
  item.pct.hidden = item.pips.hidden = !reading;
  item.tag.hidden = (view.level === "up" && reading) || view.downSecs !== null;
  item.air.hidden = !view.live || view.level === "dead";
  setLeadStar(item.star, view);
  setAir(item, view);
  setWhere(item, row);
}

/** What your own panel and a row have in common: the icon and the tooltips. */
function drawWhere(item, row) {
  const { view } = row;
  const loco = locoOf(view);
  setIcon(item.locoIcon, loco.icon ?? (view.live && view.ship ? "spaceship" : ""));
  setTitle(item.locoIcon, loco.text);
  const where = whereOf(row, loco);
  setTitle(item.where.parentElement, where.tip ?? where.text);
  setActivity(item.activity, view);
  return { loco, where };
}

/** Fills in what `makeWhere` made. */
export function setWhere(item, row) {
  const { loco, where } = drawWhere(item, row);
  setText(item.whereKind, where.kind ?? "");
  item.whereKind.classList.toggle("elsewhere", Boolean(where.elsewhere));
  setText(item.where, where.text);
  setText(item.second, where.second ?? "");
  setTitle(item.second, where.secondTip ?? "");
  // The game names the station. The player-assigned squad role is independent.
  const { view } = row;
  const role = seatText(view);
  const seat = view.live && view.level !== "dead" && view.loco === "seated" ? view.seat || (view.seatId && role) : "";
  item.station.hidden = !seat;
  setText(item.stationName, seat || "");
  setText(item.duty, seat ? (role && role.toLowerCase() !== seat.toLowerCase() ? role : "Station") : "");
  setTitle(item.station, seat ? view.seatId || seat : "");
  speakLoco(item, loco);
}
