// The company view: a panel per platoon, in it a tile per squad, in it a pip per person. Only who needs attention is named.
import { calmLine, companyLayout, exceptionLine } from "../echelon.js";
import { make, makeName, makeText, setName, setText, setTitle, syncList } from "./dom.js";
import { createPipTip } from "./pip-tip.js";
import { makeOpener, makePeople, makeUnitHead, setOpener, setPeople, setTone, setUnitHead } from "./unit-parts.js";

/** The entry for members without a squad, among the squads' ids. */
const UNASSIGNED = "none";
const EXCEPTIONS = 2;

function createTile(id, on) {
  const root = make(id === UNASSIGNED ? "div" : "li", "tile frame");
  make("span", "edge", root);
  if (id === UNASSIGNED) {
    root.classList.add("loose");
    return { root, head: makeUnitHead(root, false), people: makePeople(root, on.card) };
  }
  const open = () => on.go({ kind: "squad", id });
  // The whole tile is the way in.
  root.addEventListener("click", open);
  const head = makeUnitHead(root, true);
  const people = makePeople(root, on.card);
  const line = make("div", "tile-line", root);
  const parts = Array.from({ length: EXCEPTIONS }, () => {
    const part = make("p", "exception", line);
    const tag = make("span", "exception-tag", part);
    part.append(" ");
    const item = { root: part, tag, uid: null };
    item.handle = makeName("exception-handle", part, () => on.card(item.uid));
    part.append(" ");
    return Object.assign(item, { time: make("span", "exception-time", part) });
  });
  return { root, head, people, line, parts, more: make("p", "exception-more", line), calm: make("p", "tile-calm", line) };
}

/** The readiness stands in the head, or before the last line of a tile that has no room for it there. */
function placeReady({ head, line }, below) {
  const ready = head.ready.parentElement;
  if ((ready.parentElement === line) === below) return;
  if (below) line.insertBefore(ready, line.firstChild);
  else head.root.insertBefore(ready, head.opener);
}

/** `shape`: "wide", "narrow" or "flat", as `companyLayout` gives it. */
function updateTile(item, squad, me, shape = "wide") {
  setUnitHead(item.head, squad);
  setTone(item.root, squad.views);
  setPeople(item.people, squad.views, me);
  if (!item.parts) return;
  placeReady(item, shape !== "wide");
  const { parts, more } = exceptionLine(squad.exceptions, shape === "wide" ? EXCEPTIONS : 1);
  item.parts.forEach((part, i) => {
    const news = parts[i];
    part.root.hidden = !news;
    if (!news) return;
    setText(part.tag, news.tag);
    part.uid = news.uid;
    setName(part.handle, news.handle);
    setText(part.time, news.time);
  });
  setText(item.more, more);
  const calm = !squad.views.length ? "Nobody is in this squad yet." : parts.length ? "" : calmLine(squad);
  setText(item.calm, calm);
  setTitle(item.calm, calm);
}

function createPanel(id, on) {
  const root = make("section", "platoon-panel");
  const head = make("div", "platoon-head", root);
  head.addEventListener("click", () => on.go({ kind: "platoon", id }));
  const name = make("h2", "platoon-name", head);
  const leader = make("span", "platoon-leader", head);
  makeText("span", "label", leader, "Ldr");
  leader.append(" ");
  return {
    root, head, name, leader, handle: make("span", "platoon-handle", leader), strength: make("span", "platoon-strength", head), opener: makeOpener(head),
    list: make("ul", "tiles", root), tiles: new Map(),
  };
}

/** `root` is filled here once. `on`: go(view), card(uid) (open that person's card). */
export function createCompany(root, on) {
  const panels = new Map();
  createPipTip(root);
  // Always there, so that no tile changes its height when someone is placed.
  const loose = createTile(UNASSIGNED, on);
  /** `company` as `companySummary` gives it; `me`: your own uid, or null. */
  return function update({ platoons, unassigned }, me) {
    const layout = companyLayout(platoons.length, Math.max(1, ...platoons.map(({ squads }) => squads.length)));
    for (const [name, value] of [["--columns", layout.columns], ["--rows", layout.rows], ["--tile-columns", layout.tileColumns], ["--tile-rows", layout.tileRows]]) {
      root.style.setProperty(name, value);
    }
    Object.assign(root.dataset, { rows: layout.rows, tile: layout.tile });
    syncList(root, panels, platoons, (id) => createPanel(id, on), (panel, platoon) => {
      setText(panel.name, platoon.name);
      setTitle(panel.name, platoon.name);
      setOpener(panel.opener, platoon.name);
      panel.leader.classList.toggle("unknown", !platoon.leader);
      setText(panel.handle, platoon.leader ?? "");
      setText(panel.strength, platoon.strength.text);
      syncList(panel.list, panel.tiles, platoon.squads, (id) => createTile(id, on), (tile, squad) => updateTile(tile, squad, me, layout.tile));
    });
    updateTile(loose, { name: "Unassigned", title: "", strength: { text: String(unassigned.length) }, readiness: null, views: unassigned }, me);
    if (root.lastChild !== loose.root) root.append(loose.root);
  };
}
