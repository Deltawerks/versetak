// The card of one person: everything the board knows about them, and it follows them while it is open.
import { pipCount } from "../logic.js";
import { LEVEL_TAGS, VITALS } from "../readout.js";
import { $, make, makeButton, makePips, makeText, setIcon, setPips, setText, setTitle, wireBackdrop, wireDialog } from "./dom.js";
import { makeClock, makeLeadStar, makeTrace, setCell, setClock, setLeadStar, setRole, setTrace } from "./member.js";
import { makeHealthBar, setHealthBar, setSteps, setToned } from "./parts.js";

const BAR = 10;
const HEALTH = 20;

/**
 * `on`: redraw() (it has opened or closed: load what it needs and draw it), role(uid) (open the role menu),
 * show(squadId) (go to that squad's view).
 */
export function createPersonCard(on, options) {
  const dialog = $("person");
  const backdrop = wireBackdrop(dialog, options);
  let uid = null;
  let unit = null;
  const close = () => { if (dialog.open) dialog.close(); };
  wireDialog(dialog);
  dialog.addEventListener("close", () => {
    uid = null;
    on.redraw();
  });

  /** A part under its heading. A new one is one line in either column. */
  function makePart(column, id, title) {
    const root = $(id);
    const heading = makeText("h3", "legend", root, title);
    column.append(root);
    return { root, heading };
  }
  const line = (part, className) => make("p", className, part.root);

  // ---- who and how ----

  const star = makeLeadStar($("person-stars"));
  const role = $("person-role");
  const roleParts = { role, roleIcon: make("span", "icon-slot", role), roleLabel: make("span", "role-label", role) };
  role.addEventListener("click", ({ detail }) => { if (!backdrop.isRest(detail)) on.role(uid); });
  $("person-show").addEventListener("click", ({ detail }) => {
    if (backdrop.isRest(detail)) return;
    const squad = unit;
    close();
    on.show(squad);
  });
  const state = $("person-state");
  const tag = make("p", "tag", state);
  const pct = make("p", "pct", state);
  const more = make("div", "person-state-more", state);
  const pips = makeHealthBar(more, HEALTH);
  const clock = makeClock(more);
  const note = make("p", "person-note", more);
  const help = make("p", "person-help", more);

  // ---- the parts ----

  const [left, right] = [$("person-left"), $("person-right")];
  const body = makePart(left, "person-body-part", "Body");
  const cells = new Map(VITALS.map(({ key, label }) => {
    const root = make("p", "vital person-cell");
    makeText("span", "vital-label", root, label);
    root.append(" ");
    const number = make("span", "person-number", root);
    const value = make("span", "vital-value", number);
    number.append(" ");
    return [key, { root, value, unit: make("span", "person-unit", number), bar: makePips("person-bar", root, BAR), trace: key === "hr" ? makeTrace(root) : null }];
  }));
  const grid = make("div", "person-cells", body.root);
  grid.append(...[...cells.values()].map(({ root }) => root));
  const sentences = make("ul", "person-sentences", body.root);

  const hurt = makePart(left, "person-injuries-part", "Injuries");
  const injuries = make("ul", "person-injuries", hurt.root);

  const around = makePart(left, "person-around-part", "Surroundings");
  const outside = make("div", "person-values person-around", around.root);
  const armistice = makeText("p", "person-second", around.root, "Armistice zone");

  const where = makePart(right, "person-where-part", "Where");
  const near = line(where, "person-near");
  const how = line(where, "person-main");
  const ship = line(where, "person-main");
  const owner = line(where, "person-second");
  const path = line(where, "person-path");
  const shard = line(where, "person-second");
  const elsewhere = makeText("span", "person-elsewhere", shard, "Other shard");
  shard.append(" ");
  const shardName = make("span", "", shard);

  const mission = makePart(right, "person-mission-part", "Mission");
  const whose = line(mission, "person-near");
  const title = line(mission, "person-main");
  const giver = line(mission, "person-second");
  const objective = line(mission, "person-path");
  const far = make("div", "person-far", mission.root);
  const steps = make("span", "pips step-pips", far);
  steps.setAttribute("aria-hidden", "true");
  const count = make("span", "person-count", far);
  const time = make("span", "person-time", far);

  const flight = makePart(right, "person-ship-part", "Ship");
  const shipName = line(flight, "person-main");
  const values = make("div", "person-values", flight.root);
  const quantum = line(flight, "person-quantum");

  const program = makePart(right, "person-program-part", "Program");
  const about = line(program, "person-second");

  /** Text in place, and a line with nothing to say is not there. */
  function say(element, text) {
    setText(element, text);
    element.hidden = !text;
  }

  function drawWho(who, view, shown) {
    ({ unit } = who);
    setText($("person-name"), who.handle);
    setTitle($("person-name"), who.handle);
    $("person-you").hidden = !who.you;
    setLeadStar(star, view);
    say($("person-lead"), who.leadText);
    setRole(roleParts, view);
    setText($("person-squad"), who.squad);
    $("person-show").hidden = who.unit === null || who.unit === shown;
  }

  function drawState({ level, health, clock: running, note: why, help: todo }, view) {
    if (state.dataset.level !== level) state.dataset.level = level;
    setText(tag, LEVEL_TAGS[level]);
    say(pct, health);
    pips.hidden = !health;
    setHealthBar(pips, view);
    setClock(clock, running);
    say(note, why);
    say(help, todo);
  }

  function drawBody({ cells: known, trace, sentences: marks }) {
    const byKey = new Map(known.map((cell) => [cell.key, cell]));
    for (const [key, item] of cells) {
      const cell = byKey.get(key);
      item.root.hidden = !cell;
      if (!cell) continue;
      setCell(item.root, cell);
      setText(item.value, cell.text);
      setText(item.unit, cell.unit);
      item.bar.hidden = cell.value === undefined;
      setPips(item.bar, pipCount(cell.value, BAR));
      if (item.trace) setTrace(item.trace, trace);
    }
    setToned(sentences, marks, "li", "person-sentence");
  }

  const drawInjuries = (entries) => setToned(injuries, entries, "li", "person-sentence");

  function drawAround(news) {
    setToned(outside, news.values, "span", "person-value");
    armistice.hidden = !news.armistice;
  }

  function drawWhere(news) {
    setText(where.heading, news.title);
    say(near, news.near);
    say(how, news.how);
    say(ship, news.ship);
    say(owner, news.owner);
    say(path, news.path);
    shard.hidden = !news.shard;
    elsewhere.hidden = !news.elsewhere;
    setText(shardName, news.shard ? `Shard ${news.shard}` : "");
  }

  function drawMission(news) {
    say(whose, news.whose);
    say(title, news.title);
    say(giver, news.giver);
    say(objective, news.objective);
    setSteps(steps, news.progress.cells, news.progress.lit);
    steps.hidden = !news.progress.cells;
    say(count, news.progress.text);
    say(time, news.left?.text ?? "");
    time.classList.toggle("late", Boolean(news.left?.late));
    far.hidden = !news.progress.text && !news.left;
  }

  function drawShip(news) {
    say(shipName, news.name);
    setToned(values, news.values.map(({ label, text, tone }) => ({ text: `${label} ${text}`, tone })), "span", "person-value");
    const { label = "", dest = "", time: eta = "" } = news.quantum ?? {};
    say(quantum, label && [`Quantum drive: ${label === "Quantum" ? "travelling" : label.toLowerCase()}`, dest && `→ ${dest}`, eta && `· ${eta}`].filter(Boolean).join(" "));
  }

  function drawProgram({ version, install, heard, ping, server }) {
    setText(about, [version && `VerseTAK ${version}`, install && `reads ${install}`, `last record ${heard}`, ping, server].filter(Boolean).join(" · "));
  }

  const parts = [[state, "state", drawState], [body.root, "body", drawBody], [hurt.root, "injuries", drawInjuries], [around.root, "surroundings", drawAround],
    [where.root, "where", drawWhere], [mission.root, "mission", drawMission],
    [flight.root, "ship", drawShip], [program.root, "program", drawProgram]];

  return {
    /** Whom it is open for, or null: their fast record is to be loaded. */
    uid: () => uid,
    open(next) {
      uid = next;
      on.redraw();
      if (!dialog.open) dialog.showModal();
      backdrop.opened();
    },
    close,
    /** `card` as `personCard` gives it, `view` that person's MemberView, `shown` the squad whose view is open, or null. */
    update(card, view, shown) {
      say($("person-gone"), "");
      for (const id of ["person-duty", "person-columns"]) $(id).hidden = false;
      drawWho(card.who, view, shown);
      for (const [root, name, draw] of parts) {
        root.hidden = !card[name];
        if (card[name]) draw(card[name], view);
      }
    },
    /** They are not among the members any more: `left` the op, or silent for so long that the board has dropped them. */
    gone(left) {
      say($("person-gone"), `${$("person-name").textContent} ${left ? "has left the op." : "has not been heard from for a while and is no longer on the board."}`);
      for (const id of ["person-duty", "person-columns", "person-state"]) $(id).hidden = true;
    },
  };
}
