// Small parts every view of a squad can use: hazard tags, the readiness chip, the health bar. Each has a `make…` that
// builds it once and a `set…` that updates it in place. Their looks are in css/squad.css under "small parts".
import { pipCount } from "../logic.js";
import { HAZARDS_SHOWN } from "../op.js";
import { UNSURE, activityText, hazardText, readyText, readyTip } from "../readout.js";
import { make, makePips, setPips, setText, setTitle } from "./dom.js";

/** Keeps `count` children of this kind. */
function keep(parent, count, tag, className) {
  while (parent.children.length > count) parent.lastChild.remove();
  while (parent.children.length < count) make(tag, className, parent);
}

/** As many children as there are entries, each a text with its tone. */
export function setToned(parent, entries, tag, className) {
  keep(parent, entries.length, tag, className);
  entries.forEach(({ text, tone }, i) => {
    setText(parent.children[i], text);
    if (parent.children[i].dataset.tone !== tone) parent.children[i].dataset.tone = tone;
  });
  parent.hidden = !entries.length;
}

/** What someone operates, as a chip after the text of their seat. */
export const makeActivity = (parent) => make("span", "mark activity", parent);

export function setActivity(chip, view) {
  setText(chip, activityText(view));
  chip.hidden = !chip.textContent;
}

export const makeMarks = (parent) => make("span", "marks", parent);

/** `hazards` as on a MemberView, the most urgent first; a row has room for `limit` of them. */
export function setMarks(marks, hazards, limit = HAZARDS_SHOWN) {
  const shown = hazards.slice(0, limit);
  keep(marks, shown.length, "span", "mark");
  shown.forEach((hazard, i) => {
    const tag = marks.children[i];
    setText(tag, hazard.mark);
    setTitle(tag, hazardText(hazard));
    if (tag.dataset.tone !== hazard.tone) tag.dataset.tone = hazard.tone;
  });
}

/** Marks on one line that may be too short for them: the last ones go, and a number says how many. */
export function makeMarksLine(parent) {
  const line = make("div", "marks-line", parent);
  return { marks: makeMarks(line), more: make("span", "marks-more", line) };
}

export function setMarksLine({ marks, more }, hazards) {
  setMarks(marks, hazards, hazards.length);
  // Whatever has no room has wrapped to a line that is cut off. The number needs room too, so it is counted again with it.
  const cut = () => hazards.filter((_, i) => marks.children[i].offsetTop - marks.offsetTop >= marks.clientHeight);
  setText(more, "");
  let hidden = cut();
  if (hidden.length) {
    setText(more, `+${hidden.length}`);
    hidden = cut();
    setText(more, `+${hidden.length}`);
  }
  setTitle(more, hidden.map(hazardText).join(" · "));
}

export const makeReadyChip = (parent) => make("span", "mark ready", parent);

/** `readiness` as `readiness()` in op.js gives it, or null for no chip. */
export function setReadyChip(chip, readiness) {
  const text = readiness ? readyText(readiness) : "";
  chip.hidden = !text;
  setText(chip, text);
  if (!text) return;
  chip.dataset.kind = readiness.mixed ? "MIXED" : readiness.kind;
  setTitle(chip, readyTip(readiness));
}

/** What is called out about a squad beside its readiness: `alert` as `shipAlert()` in op.js gives it. */
export function makeAlert(parent) {
  const chip = make("span", "mark alert", parent);
  chip.dataset.tone = "bad";
  chip.hidden = true;
  return chip;
}

export function setAlert(chip, alert = "") {
  setText(chip, alert);
  const words = alert.startsWith("MISSILE") ? "A missile is coming at their ship" : alert ? "Their ship is being hit" : "";
  setTitle(chip, alert.endsWith("?") ? `${words}. ${UNSURE}` : words);
  chip.hidden = !alert;
}

/** A health bar of any number of cells, coloured by the nearest `data-level`. */
export const makeHealthBar = (parent, cells) => makePips("hp", parent, cells);

export function setHealthBar(bar, view) {
  setPips(bar, ["dead", "unknown"].includes(view.level) ? 0 : pipCount(view.hp, bar.children.length));
}

/** Progress as pips: `cells` of them, `lit` from the left. */
export function setSteps(bar, cells, lit) {
  if (bar.children.length !== cells) delete bar.dataset.lit;
  keep(bar, cells, "i", "");
  setPips(bar, lit);
}
