// The squad view: the mission strip, your own panel, the squad window with one block per squad shown, and the ride bar.
import { downText, notUpText } from "../readout.js";
import { NOTICES } from "../sharing.js";
import { $, make, makeButton, setIcon, setText, setTitle, syncList } from "./dom.js";
import { addJoinSteps } from "./join.js";
import { createOwnPanel, createRow, updateMember } from "./member.js";
import { updateMissionStrip } from "./mission.js";
import { createVitalsRow, updateVitalsRow } from "./vitals.js";
import { makeAlert, makeReadyChip, setAlert, setReadyChip } from "./parts.js";
import { updateVehicleBar } from "./vehicle.js";

/** The two ways to show a member, see LAYOUTS in logic.js. */
const ROWS = { board: [createRow, updateMember], vitals: [createVitalsRow, updateVitalsRow] };

/** A squad's header bar and its rows are one unit, so that any number of them can stand under each other. */
function createBlock(id, on) {
  const root = make("section", "squad-block");
  const bar = makeButton("squad-bar", make("h3", "", root), () => on.toggleBlock(id));
  // One line on a desktop, two on a phone.
  const first = make("span", "squad-line", bar);
  const second = make("span", "squad-line", bar);
  setIcon(make("span", "icon-slot chevron", first), "chevron");
  const body = make("div", "squad-body");
  body.id = `squad-body-${id}`;
  bar.setAttribute("aria-controls", body.id);
  const item = {
    root, bar, body,
    name: make("span", "squad-name", first), title: make("span", "squad-title", first), count: make("span", "squad-count", first),
    down: make("span", "squad-down", second), summary: make("span", "squad-summary", second), alert: makeAlert(second), ready: makeReadyChip(second),
    list: make("ul", "squad", body), empty: make("p", "hint", body), more: make("p", "hint", body), rows: new Map(),
  };
  root.append(body);
  return item;
}

function updateBlock(item, { name, title, strength, views, rows, leftOut, open, readiness, alert }, canClaim, layout, on) {
  item.bar.setAttribute("aria-expanded", String(open));
  item.body.hidden = !open;
  setText(item.name, name);
  setText(item.title, title);
  setTitle(item.title, title);
  setText(item.count, `${strength.text} up`);
  // Folded, the header is all there is to see of the squad, so it names whoever is down.
  setText(item.down, downText(views, !open));
  setTitle(item.down, downText(views, true));
  setText(item.summary, notUpText(views));
  setTitle(item.summary, notUpText(views));
  setReadyChip(item.ready, readiness);
  setAlert(item.alert, alert);
  if (!open) return;
  if (item.layout !== layout) {
    item.layout = layout;
    item.list.replaceChildren();
    item.rows.clear();
  }
  const [create, update] = ROWS[layout];
  syncList(item.list, item.rows, rows, (uid) => create(uid, on), (row, entry) => update(row, entry, canClaim));
  setText(item.more, leftOut ? `${leftOut} more are not shown here.` : "");
  setText(item.empty, rows.some(({ you }) => !you) ? "" : views.length
    ? "Nobody else is here yet. Press INVITE and send the link to your squad."
    : "Nobody is in this squad yet. Press INVITE and send them their link.");
}

/** `on`: pickRole(uid) (open the role menu), card(uid) (open that person's card), claim(uid, or null for "not you"), toggleBlock(id), share() (ask the program to join), join() (into the squad offered), pickRow() (show THIS IS ME on the rows). */
export function createSquadView(on) {
  const blocks = new Map();
  let own = null;
  addJoinSteps($("own-watching"), on.share);
  $("pick-row").addEventListener("click", () => {
    on.pickRow();
    // The button is gone now; the rows are where to go on.
    $("squads").focus({ preventScroll: true });
  });

  function drawOwn(me, phase, offer, picking, others) {
    const panel = $("own");
    if (own && own.uid !== me?.uid) {
      own.root.remove();
      own = null;
      delete panel.dataset.level;
    }
    if (me) {
      if (!own) {
        own = { uid: me.uid, ...createOwnPanel(me.uid, on) };
        panel.append(own.root);
      }
      if (panel.dataset.level !== me.view.level) panel.dataset.level = me.view.level;
      updateMember(own, me, true, NOTICES[phase === "waiting" ? "waiting" : "stopped"]);
      own.offer.hidden = !offer;
      setText(own.offer, offer);
      setTitle(own.offer, offer);
    }
    $("own-watching").hidden = Boolean(me);
    // It keeps its place, so that nothing moves when somebody joins.
    $("pick-row").classList.toggle("unknown", picking || !others);
    setText($("own-notice"), phase === "left" || phase === "stopped" ? NOTICES[phase] : "");
    setText($("own-hint"), picking ? "Press THIS IS ME on your row." : phase === "waiting" ? NOTICES.waiting : "");
  }

  /**
   * `me` is your own row or null; `blocks` are `{ id, name, title, strength, views, rows, leftOut, open, readiness, alert }`, the squad in
   * view first: `views` is everyone in it, `rows` the ones to list, `leftOut` how many more there are (`you` in VITALS only, as the board has you in your panel), `readiness` null for no chip.
   * `phase` as in sharing.js; `offer`: the words for getting into a squad while you have none, else "". `mission` and `ride` are those of the squad in view. `layout`: one of LAYOUTS. `picking`: every row shows THIS IS ME.
   */
  return function update({ me, phase, offer, picking, blocks: shown, layout, mission, ride, now }) {
    updateMissionStrip(mission, now);
    drawOwn(me, phase, offer, picking, shown.some(({ rows }) => rows.some(({ you }) => !you)));
    $("squad-head").hidden = !shown.some(({ open, rows }) => open && rows.length);
    $("squad-panel").dataset.layout = layout;
    syncList($("squads"), blocks, shown, (id) => createBlock(id, on), (item, block) => updateBlock(item, block, picking, layout, on));
    updateVehicleBar(ride);
  };
}
