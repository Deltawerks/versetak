// What a squad's tile (company view) and its card (platoon view) have in common.
import { healthWords, pipFill, pipLayout, pipText, unitTone } from "../echelon.js";
import { icon } from "../icons.js";
import { make, makeButton, makeName, makeText, setIcon, setText, setTitle, syncList } from "./dom.js";
import { makeAlert, makeReadyChip, setAlert, setReadyChip } from "./parts.js";

/**
 * The way into a unit: a chevron. What it stands in opens the unit wherever it is pressed, and the button's own press gets
 * there too, so it does nothing itself.
 */
export function makeOpener(parent) {
  const button = makeButton("unit-go", parent, () => {});
  setIcon(make("span", "icon-slot", button), "chevron");
  return button;
}

export function setOpener(button, name) {
  const label = `Open ${name}`;
  if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
}

/** Name and title line, strength, readiness. `opens`: with a chevron at the end. */
export function makeUnitHead(parent, opens) {
  const root = make("div", "unit-head", parent);
  const names = make("div", "unit-names", root);
  const open = make("h3", "unit-open", names);
  return {
    root, names, open, name: make("span", "unit-name", open), title: make("span", "unit-title", open), alert: makeAlert(names),
    strength: make("p", "unit-strength", root), ready: makeReadyChip(make("p", "unit-ready", root)),
    opener: opens ? makeOpener(root) : null,
  };
}

/** For a squad you may join: its JOIN button, which does not open it, and the tag for your own. */
export function makeJoin(head, onJoin) {
  const join = makeButton("btn small primary unit-join", head.names, (event) => {
    event.stopPropagation();
    onJoin();
  }, "Join");
  return { join, yours: makeText("span", "you-tag unit-yours", head.names, "Yours") };
}

export function setJoin({ join, yours }, name, joining, mine) {
  join.hidden = !joining;
  join.setAttribute("aria-label", `Join ${name}`);
  yours.hidden = !mine;
}

export function setUnitHead(head, { name, title, strength, readiness, alert }) {
  setText(head.name, name);
  setText(head.title, title);
  setTitle(head.open, [name, title].filter(Boolean).join(" · "));
  setText(head.strength, strength.text);
  setReadyChip(head.ready, readiness);
  setAlert(head.alert, alert);
  if (head.opener) setOpener(head.opener, name);
}

/** Colours the edge of a tile or card by its worst member. */
export function setTone(root, views) {
  const tone = unitTone(views);
  if ((root.dataset.tone ?? "") !== tone) root.dataset.tone = tone;
}

/** A person's box: the colour is their level, and it is as full as their health. */
export function setPip(pip, view) {
  if (pip.dataset.level !== view.level) pip.dataset.level = view.level;
  const fill = pipFill(view);
  if (fill === null) delete pip.dataset.fill;
  else if (pip.dataset.fill !== String(fill)) pip.dataset.fill = fill;
}

/** `onCard(uid)`: a press on a pip. */
export function makePeople(parent, onCard) {
  const create = (uid) => ({ root: makeName("pip", null, () => onCard(uid)) });
  return { root: make("div", "people", parent), cache: new Map(), create };
}

/** What a squad's pips say beside the level: who leads it. */
const LEADS = { mark: ({ lead }) => (lead === "squad" ? "chevron" : ""), words: () => "" };

/**
 * One pip per member, in the given order. `me`: your own uid, or null. `layout`: how many rows and columns for so many people.
 * `mark(view)`: the icon over a pip, "" for none, and `words(view)`: what it stands for, for the tooltip.
 */
export function setPeople(people, views, me, { layout = pipLayout, mark = LEADS.mark, words = LEADS.words } = {}) {
  const { rows, columns } = layout(views.length);
  if (people.shape !== `${rows}x${columns}`) {
    people.shape = `${rows}x${columns}`;
    people.root.style.setProperty("--rows", rows);
    people.root.style.setProperty("--columns", columns);
  }
  syncList(people.root, people.cache, views, people.create, (item, view) => {
    const { root } = item;
    setPip(root, view);
    const text = [pipText(view), words(view)].filter(Boolean).join(" · ");
    setTitle(root, text);
    const label = `${text}${healthWords(view)}. Details`;
    if (root.getAttribute("aria-label") !== label) root.setAttribute("aria-label", label);
    root.classList.toggle("you", view.uid === me);
    const over = mark(view);
    if (over === (item.mark ?? "")) return;
    item.mark = over;
    root.classList.toggle("leads", over === "chevron");
    root.replaceChildren(...(over ? [icon(over)] : []));
  });
}
