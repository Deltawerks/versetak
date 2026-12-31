// The fleet view: a tile per ship with its state, its hull and shields and a box per person aboard, and under the tiles
// a band with whoever is seated in no ship and one with whoever is on foot. A display: nothing in it
// has to be pressed, and a tile stays where it is whatever happens to its ship.
import { exceptionLine } from "../echelon.js";
import { SHIPS_SHOWN, faultMarks, fleetLayout, footLayout, moreShips } from "../fleet.js";
import { percentText, pipCount } from "../logic.js";
import { hullTone, ownerText } from "../readout.js";
import { make, makeName, makePips, makeText, setIcon, setName, setPips, setText, setTitle, syncList } from "./dom.js";
import { createPipTip } from "./pip-tip.js";
import { makePeople, setPeople } from "./unit-parts.js";

const DOWN_SHOWN = 2;
const CELLS = 20;
/** The tile for the ships that have none, among the ships' names: no name has a line break in it. */
const MORE = "\nmore";
const SEATS = { pilot: "Pilot", gunner: "Gunner" };
const CREW = { mark: ({ seatMark }) => seatMark, words: ({ seatMark }) => SEATS[seatMark] ?? "" };
const IN_BAND = { layout: footLayout, mark: () => "" };

function makeGauge(parent, label) {
  const root = make("div", "ship-gauge", parent);
  makeText("span", "ride-label", root, label);
  return { root, bar: makePips("ship-bar", root, CELLS), value: make("span", "ship-percent", root) };
}

function setGauge({ root, bar, value }, percent, tone = "") {
  setPips(bar, pipCount(percent, CELLS));
  setText(value, percentText(percent));
  if (root.dataset.tone !== tone) root.dataset.tone = tone;
}

function createShip(on) {
  const root = make("li", "ship");
  make("span", "edge", root);
  const head = make("div", "ship-head", root);
  const item = {
    root, head, icon: make("span", "icon-slot", head), model: make("h3", "ship-model", head), owner: make("p", "ship-owner", head),
  };
  const state = make("div", "ship-state", root);
  item.alarms = make("p", "ship-alarms", state);
  item.state = make("p", "ship-doing", state);
  item.doing = make("span", "ship-word", item.state);
  item.state.append(" ");
  item.dest = make("span", "ship-dest", item.state);
  item.state.append(" ");
  item.time = make("span", "ship-time", item.state);
  item.faults = make("p", "ship-faults", root);
  item.gauges = make("div", "ship-gauges", root);
  item.hull = makeGauge(item.gauges, "Hull");
  item.shields = makeGauge(item.gauges, "Shields");
  item.people = makePeople(root, on.card);
  const line = make("div", "tile-line", root);
  item.down = Array.from({ length: DOWN_SHOWN }, () => {
    const part = { root: make("p", "exception", line), uid: null };
    part.tag = make("span", "exception-tag", part.root);
    part.root.append(" ");
    part.handle = makeName("exception-handle", part.root, () => on.card(part.uid));
    part.root.append(" ");
    part.time = make("span", "exception-time", part.root);
    return part;
  });
  item.more = make("p", "exception-more", line);
  return item;
}

function createMore() {
  const root = make("li", "ship ship-rest");
  make("span", "edge", root);
  return { root, count: make("p", "ship-rest-count", root), alarm: make("p", "ship-rest-alarm", root) };
}

/** As many marks as there are lights. */
function setLights(root, lights) {
  while (root.children.length > lights.length) root.lastChild.remove();
  while (root.children.length < lights.length) make("span", "mark", root);
  lights.forEach(({ text, tone, urgent, title }, i) => {
    const mark = root.children[i];
    setText(mark, text);
    setTitle(mark, title);
    if (mark.dataset.tone !== tone) mark.dataset.tone = tone;
    mark.classList.toggle("urgent", urgent);
  });
}

function setTone(root, tone) {
  if ((root.dataset.tone ?? "") !== tone) root.dataset.tone = tone;
}

function updateShip(item, ship, me) {
  setTone(item.root, ship.tone);
  setIcon(item.icon, ship.veh);
  setText(item.model, ship.model);
  setText(item.owner, ship.owner);
  setTitle(item.head, [ship.model, ownerText(ship.owner)].filter(Boolean).join(" · "));

  setLights(item.alarms, ship.alarms);
  item.alarms.hidden = !ship.alarms.length;
  item.state.hidden = ship.alarms.length > 0;
  const { kind, text, dest, time } = ship.state;
  if (item.state.dataset.kind !== kind) item.state.dataset.kind = kind;
  setText(item.doing, text);
  setText(item.dest, dest ? `→ ${dest}` : "");
  setTitle(item.dest, dest);
  setText(item.time, time ? `· ${time}` : "");
  const { shown, more, hidden } = faultMarks(ship.faults);
  setLights(item.faults, [...shown, ...(more ? [{ text: more, tone: "", urgent: false, title: hidden }] : [])]);

  // Without a pilot there are none, but their place stays.
  item.gauges.classList.toggle("unknown", !ship.piloted);
  setGauge(item.hull, ship.hull, hullTone(ship.hull));
  setGauge(item.shields, ship.shields);
  setPeople(item.people, ship.crew, me, CREW);

  const line = exceptionLine(ship.down, DOWN_SHOWN);
  item.down.forEach((part, i) => {
    const news = line.parts[i];
    part.root.hidden = !news;
    if (!news) return;
    part.uid = news.uid;
    setText(part.tag, news.tag);
    setName(part.handle, news.handle);
    setText(part.time, news.time);
  });
  setText(item.more, line.more);
}

function updateMore({ root, count, alarm }, news) {
  setTone(root, news.alarm ? "down" : "");
  setText(count, news.count);
  setText(alarm, news.alarm);
}

/** A band of boxes under its words; it is left out while nobody is in it. */
function createBand(root, words, on) {
  const band = make("section", "foot frame", root);
  make("span", "edge", band);
  const head = make("h3", "foot-head", band);
  makeText("span", "foot-label", head, words);
  head.append(" ");
  const number = make("span", "foot-number", head);
  const people = makePeople(band, on.card);
  return function update(views, me) {
    band.hidden = !views.length;
    setText(number, String(views.length));
    const { rows } = footLayout(views.length);
    if (band.dataset.rows !== String(rows)) band.dataset.rows = rows;
    setPeople(people, views, me, IN_BAND);
  };
}

/** `root` is filled here once. `on`: card(uid) (open that person's card). */
export function createFleet(root, on) {
  createPipTip(root);
  const none = makeText("p", "ship-none", root, "Nobody is in a ship.");
  const list = make("ul", "ships", root);
  const tiles = new Map();
  const updateVehicles = createBand(root, "IN VEHICLES", on);
  const updateFoot = createBand(root, "ON FOOT", on);

  /** `fleet` as `fleetSummary` gives it; `me`: your own uid, or null. */
  return function update({ ships, vehicles, foot }, me) {
    const { columns, rows, scale } = fleetLayout(ships.length);
    for (const [name, value] of [["--columns", columns], ["--rows", rows], ["--scale", scale]]) list.style.setProperty(name, value);
    none.hidden = ships.length > 0;
    list.hidden = !ships.length;
    const more = moreShips(ships);
    const first = ships.length > SHIPS_SHOWN ? SHIPS_SHOWN - 1 : SHIPS_SHOWN;
    syncList(list, tiles, more.hidden ? [...ships, { id: MORE, ...more }] : ships, (id) => (id === MORE ? createMore() : createShip(on)), (item, entry) => {
      if (entry.id === MORE) {
        updateMore(item, entry);
        return;
      }
      // A page that scrolls has room for all of them, and there the last tile is the one that does not show.
      item.root.classList.toggle("beyond", ships.indexOf(entry) >= first);
      updateShip(item, entry, me);
    });
    updateVehicles(vehicles, me);
    updateFoot(foot, me);
  };
}