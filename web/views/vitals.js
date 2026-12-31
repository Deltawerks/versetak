// One member in the VITALS layout: every reading as a number. A row on a desktop, a card on a narrow screen.
import { duration } from "../logic.js";
import { LEVEL_TAGS, VITALS, injuryCell, vitalCells, vitalsSpoken } from "../readout.js";
import { make, makeName, makeText, setName, setText, setTitle } from "./dom.js";
import { makeClock, makeLeadStar, makeRole, makeWhere, setCell, setClock, setLeadStar, setRole, setWhere } from "./member.js";

export function createVitalsRow(uid, on) {
  const root = make("li", "vitals-row");
  const who = make("div", "cell who", root);
  const role = makeRole("", who, uid, on);
  const callsign = make("span", "callsign", who);
  const star = makeLeadStar(callsign);
  const handle = makeName("handle", callsign, () => on.card(uid));
  const you = makeText("span", "you-tag", who, "You");
  const state = make("div", "cell state", root);
  const tag = make("span", "tag", state);
  const clock = makeClock(state);
  const numbers = make("div", "numbers", root);
  const makeCell = (className, label) => {
    const cell = make("p", className, numbers);
    makeText("span", "vital-label", cell, label);
    cell.append(" ");
    return { root: cell, value: make("span", "vital-value", cell) };
  };
  const cells = VITALS.map(({ label }) => makeCell("cell vital", label));
  const injury = makeCell("cell vital injury none", "INJ");
  return { root, ...role, star, handle, you, tag, ...clock, cells, injury, ...makeWhere(root, uid, on) };
}

/** `row` as in member.js, with `you` for your own. `canClaim`: it shows THIS IS ME. */
export function updateVitalsRow(item, row, canClaim) {
  const { view, you } = row;
  if (item.root.dataset.level !== view.level) item.root.dataset.level = view.level;
  const spoken = vitalsSpoken(view);
  if (item.root.getAttribute("aria-label") !== spoken) item.root.setAttribute("aria-label", spoken);
  setRole(item, view);
  setLeadStar(item.star, view);
  setName(item.handle, view.handle);
  setTitle(item.handle, view.handle);
  item.you.hidden = !you;
  setText(item.tag, LEVEL_TAGS[view.level]);
  setClock(item, view.downSecs === null ? "" : duration(view.downSecs));
  vitalCells(view).forEach((cell, i) => {
    setText(item.cells[i].value, cell.text);
    setCell(item.cells[i].root, cell);
  });
  const worst = injuryCell(view);
  setText(item.injury.value, worst.text);
  setCell(item.injury.root, worst);
  item.injury.root.classList.toggle("none", !worst.text);
  setTitle(item.injury.root, worst.title);
  setWhere(item, row);
  item.claim.hidden = !canClaim;
}
