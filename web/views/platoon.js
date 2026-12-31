// The platoon view: the squads side by side as cards, with a compact row per member.
import { cardLayout, cardMission, moreLine, pipText, rowsShown, shortWhere } from "../echelon.js";
import { duration } from "../logic.js";
import { LEVEL_TAGS } from "../readout.js";
import { make, makeName, makeText, setName, setIcon, setText, setTitle, syncList } from "./dom.js";
import { makeLeadStar, setLeadStar } from "./member.js";
import { makeActivity, makeHealthBar, makeMarks, setActivity, setHealthBar, setMarks } from "./parts.js";
import { makeJoin, makeUnitHead, setJoin, setTone, setUnitHead } from "./unit-parts.js";

/** The entry for members without a squad, among the squads' ids. */
const UNASSIGNED = "none";
const CELLS = 10;
const MARKS = 2;
/** So many people are drawn in a card. The line under them says how many more there are, as when there is no room. */
const ROWS_DRAWN = 200;
/** The height kept for the line that says how many are out of sight, in rem; as in echelon.css. */
const MORE_REM = 1.375;

function createMember(uid, on) {
  const root = make("li", "member");
  const role = make("span", "icon-slot", root);
  const callsign = make("span", "member-callsign", root);
  const star = makeLeadStar(callsign);
  const handle = makeName("member-handle", callsign, () => on.card(uid));
  const state = make("span", "visually-hidden", root);
  const meter = make("span", "member-meter", root);
  const bar = makeHealthBar(meter, CELLS);
  const clock = make("span", "member-clock", meter);
  makeText("span", "", clock, "Down");
  const place = make("span", "member-place", root);
  return {
    root, role, star, handle, state, bar, clock, time: make("span", "member-time", clock),
    where: make("span", "member-where", place), activity: makeActivity(place), marks: makeMarks(root),
  };
}

function updateRow(item, view, me) {
  const { level } = view;
  if (item.root.dataset.level !== level) item.root.dataset.level = level;
  item.root.classList.toggle("you", view.uid === me);
  setIcon(item.role, view.role);
  setLeadStar(item.star, view);
  setName(item.handle, view.handle);
  setTitle(item.handle, pipText(view));
  setText(item.state, LEVEL_TAGS[level]);
  setHealthBar(item.bar, view);
  item.bar.hidden = level === "down";
  item.clock.hidden = level !== "down";
  setText(item.time, view.downSecs === null ? "" : duration(view.downSecs));
  const where = shortWhere(view);
  setText(item.where, where);
  setTitle(item.where, where);
  setActivity(item.activity, view);
  setMarks(item.marks, view.hazards, MARKS);
}

function createCard(id, on) {
  const root = make("li", "squad-card frame");
  make("span", "edge", root);
  const loose = id === UNASSIGNED;
  root.classList.toggle("loose", loose);
  const head = makeUnitHead(root, !loose);
  // The whole header is the way in.
  if (!loose) head.root.addEventListener("click", () => on.go({ kind: "squad", id }));
  const item = { root, head, rows: new Map() };
  if (!loose) {
    item.join = makeJoin(head, () => on.join(id));
    const order = make("div", "card-order", root);
    item.leader = make("p", "card-leader", order);
    makeText("span", "label", item.leader, "Ldr");
    item.leader.append(" ");
    item.leaderName = make("span", "", item.leader);
    item.objective = make("p", "card-objective", order);
    item.count = make("p", "card-count", order);
  }
  item.list = make("ul", "card-list", root);
  if (!loose) {
    item.more = make("p", "card-more", root);
    item.more.hidden = true;
    item.views = [];
    // Whoever does scroll sees others, and others are out of sight.
    item.list.addEventListener("scroll", () => drawMore(item), { passive: true });
  }
  item.empty = make("p", "hint", root);
  return item;
}

const heightOf = (element) => element.getBoundingClientRect().height;

/** How many of a card's people have room, as the page is drawn now. */
function measure({ root, list, views }, rem) {
  const row = list.firstChild ? heightOf(list.firstChild) : 0;
  const height = root.getBoundingClientRect().bottom - list.getBoundingClientRect().top;
  return { row, shown: rowsShown(views.length, { height, row, line: MORE_REM * rem }) };
}

/** Nobody scrolls a display they only look at, so the last line says who is missing from it. */
function drawMore(item) {
  const { list, more, views, row = 0, shown = views.length } = item;
  const { text, alarm } = moreLine(views, shown, row && shown < views.length ? Math.round(list.scrollTop / row) : 0);
  more.hidden = !text;
  setText(more, text);
  more.classList.toggle("alarm", alarm);
}

/** First every card is measured and then every card is changed, so that the page is laid out once. */
function fitCards(cards) {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const squads = cards.filter(({ more }) => more);
  const sizes = squads.map((item) => measure(item, rem));
  squads.forEach((item, i) => {
    Object.assign(item, sizes[i]);
    item.list.classList.toggle("cut", item.shown < item.views.length);
    item.list.style.setProperty("--shown", item.shown);
    drawMore(item);
  });
}

function updateCard(item, squad, me, joining, on) {
  setUnitHead(item.head, squad);
  if (item.join) setJoin(item.join, squad.name, joining, squad.views.some(({ uid }) => uid === me));
  setTone(item.root, squad.views);
  if (item.leader) {
    const { text, count } = cardMission(squad.mission);
    item.leader.classList.toggle("unknown", !squad.leader);
    setText(item.leaderName, squad.leader ?? "");
    setTitle(item.leader, squad.leader ?? "");
    setText(item.objective, text);
    setTitle(item.objective, [squad.mission?.title, squad.mission?.objective].filter(Boolean).join(" · "));
    setText(item.count, count);
  }
  const leftOut = Math.max(0, squad.views.length - ROWS_DRAWN);
  syncList(item.list, item.rows, squad.views.slice(0, ROWS_DRAWN), (uid) => createMember(uid, on), (row, view) => updateRow(row, view, me));
  item.views = squad.views;
  setText(item.empty, !item.more && leftOut ? `${leftOut} more are not shown here.` : squad.views.length || !item.leader ? "" : "Nobody is in this squad yet.");
}

/** `root` is filled here once. `on`: go(view), join(squadId), card(uid) (open that person's card). */
export function createPlatoon(root, on) {
  const cards = new Map();
  const fit = () => fitCards([...cards.values()]);
  new ResizeObserver(fit).observe(root);
  /** `platoon` as `platoonSummary` gives it; `me`: your own uid, or null. `joining`: you share and are in no squad. */
  return function update({ squads, unassigned }, me, joining) {
    const shown = [...squads];
    // Always there in a platoon op, so that the cards keep their height when someone is placed.
    if (unassigned) {
      shown.push({ id: UNASSIGNED, name: "Unassigned", title: "", strength: { text: String(unassigned.length) }, readiness: null, views: unassigned });
    }
    const { columns, rows } = cardLayout(squads.length);
    root.style.setProperty("--columns", columns);
    root.style.setProperty("--rows", rows);
    root.classList.toggle("two-rows", rows > 1);
    syncList(root, cards, shown, (id) => createCard(id, on), (card, squad) => updateCard(card, squad, me, joining, on));
    fit();
  };
}
