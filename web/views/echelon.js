// The platoon, company and fleet views: the strip on top and the casualty ticker at the bottom are the same for all, and between
// them stand the platoon's squads as cards, the company's platoons as panels, or the ships as tiles.
import { shardsText, stripNumbers, tickerLine, tickerSlots } from "../echelon.js";
import { casualties } from "../op.js";
import { createCompany } from "./company.js";
import { createFleet } from "./fleet.js";
import { $, make, makeName, makeText, setName, setText, setTitle, syncList } from "./dom.js";
import { createPickBand } from "./pick-band.js";
import { createPlatoon } from "./platoon.js";

/** The narrowest an entry of the ticker may be, in rem. */
const SLOT_REM = 23;

function createStrip(root) {
  const name = make("h2", "title echelon-name", root);
  const numbers = new Map();
  const list = make("div", "echelon-numbers", root);
  const shards = make("p", "echelon-shards", root);
  const leader = make("p", "echelon-leader", root);
  const leaderLabel = make("span", "label", leader);
  leader.append(" ");
  const leaderName = make("span", "echelon-handle", leader);

  const createNumber = () => {
    const item = { root: make("p", "echelon-number") };
    item.label = make("span", "label", item.root);
    item.root.append(" ");
    item.value = make("span", "echelon-value", item.root);
    return item;
  };

  return function update({ name: text, strength, shards: split, leader: who }, rank) {
    setText(name, text);
    setTitle(name, text);
    syncList(list, numbers, stripNumbers(strength), createNumber, (item, { label, value, alarm }) => {
      setText(item.label, label);
      setText(item.value, value);
      item.root.classList.toggle("alarm", alarm);
    });
    setText(shards, shardsText(split));
    // Hidden but still there, so that nothing beside it moves.
    leader.classList.toggle("unknown", !who);
    setText(leaderLabel, rank);
    setText(leaderName, who ?? "");
    setTitle(leaderName, who ?? "");
  };
}

function createTicker(root, on) {
  const none = makeText("p", "ticker-none", root, "Nobody down");
  const label = makeText("p", "ticker-label", root, "Down");
  const list = make("ul", "ticker-list", root);
  const more = make("p", "ticker-more", root);
  const dead = make("p", "ticker-dead", root);
  const entries = new Map();
  let slots = 1;
  let last = { down: [], dead: 0 };

  const createEntry = (uid) => {
    const item = { root: make("li", "ticker-entry") };
    item.handle = makeName("ticker-handle", item.root, () => on.card(uid));
    item.rest = make("span", "ticker-rest", item.root);
    item.time = make("span", "ticker-time", item.root);
    return item;
  };

  function draw() {
    const line = tickerLine(last, slots);
    const calm = !line.shown.length;
    root.classList.toggle("alarm", !calm);
    none.hidden = !calm;
    label.hidden = calm;
    list.style.setProperty("--slots", slots);
    syncList(list, entries, line.shown, createEntry, (item, { handle, rest, time }) => {
      setName(item.handle, handle);
      setText(item.rest, rest);
      setText(item.time, time);
      setTitle(item.root, [handle, rest].filter(Boolean).join(" · "));
    });
    setText(more, line.more);
    setTitle(more, line.hidden);
    setText(dead, line.dead);
  }

  // Slots of equal width: a longer name or a running clock moves nobody else.
  new ResizeObserver(() => {
    const now = tickerSlots(list.clientWidth, SLOT_REM * parseFloat(getComputedStyle(document.documentElement).fontSize));
    if (now === slots) return;
    slots = now;
    draw();
  }).observe(list);

  return (news) => {
    last = news;
    draw();
  };
}

/** `on`: go(view), join(squadId), pick() (open the dialog with every squad), card(uid) (open that person's card). */
export function createEchelonView(on) {
  const updateBand = createPickBand($("pick-band"), on);
  const updateStrip = createStrip($("echelon-strip"));
  const updateTicker = createTicker($("ticker"), on);
  const updateCompany = createCompany($("company"), on);
  const updatePlatoon = createPlatoon($("platoon"), on);
  const updateFleet = createFleet($("fleet"), on);
  const draw = { company: updateCompany, platoon: updatePlatoon, fleet: updateFleet };

  /**
   * `kind` is "company", "platoon" or "fleet" and `summary` what `companySummary`, `platoonSummary` or `fleetSummary` gives; `op` the clean op.
   * `me`: your own uid, or null. `joining`: you share and are in no squad.
   */
  return function update({ kind, summary, op, me, joining }) {
    const isWholeCompany = kind === "company" || (kind === "fleet" && op.meta.shape === "company");
    updateStrip({ ...summary, name: summary.name || "Company" }, isWholeCompany ? "Cmdr" : "Ldr");
    updateBand({ kind, summary, joining });
    for (const each of Object.keys(draw)) $(each).hidden = each !== kind;
    draw[kind](summary, me, joining);
    updateTicker(casualties(summary.views, op));
  };
}
