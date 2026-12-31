// Party controls for this op. Permanent org membership is managed on the org page.
import { createField } from "../edit.js";
import { healthWords } from "../echelon.js";
import { ROLES, ROLE_LABELS } from "../logic.js";
import { companySummary, leadChoices, leadText, members, opTree, typedOpName, typedTitle, typedUnitName } from "../op.js";
import { aloneNames } from "../names.js";
import { hereText, levelText } from "../readout.js";
import { pageName, takerOf } from "../you.js";
import { $, announce, make, makeButton, makeText, setIcon, setText, setTitle, syncList, wireDialog } from "./dom.js";
import { setPip } from "./unit-parts.js";

const REFUSED = "The hub did not accept that change.";
const NOT_YOURS = "That is not yours to change on this board.";
const NO_CONNECTION = "No connection. Try again when the board is live.";
/** The question whether to end the op goes away by itself after this long. */
const CONFIRM_MS = 30_000;
/** For this long after it appears it cannot be answered with yes: a double click on END OP ends here. */
const REST_MS = 500;
const HAND_HELP = "Handing over needs VerseTAK 0.2.2 or newer on their PC, shared from the board, and a plain name that only they have carried here.";
const TOO_MANY = "Too many players have passed through this op for this browser to keep track of names. Handing over is off here.";
const NAMES_SHOWN = 3;

/** Which names nobody can be handed the op by, "" when there is none. */
function namesOff({ full, shared }) {
  if (full) return TOO_MANY;
  if (!shared.length) return "";
  const more = shared.length - NAMES_SHOWN;
  const names = shared.slice(0, NAMES_SHOWN).join(", ") + (more > 0 ? ` and ${more} more` : "");
  return shared.length === 1 ? `More than one player has carried the name ${names} here. Handing over to that name is off.`
    : `More than one player has carried each of the names ${names} here. Handing over to those names is off.`;
}
/** The entry for members without a squad. Headings start with a sign no uid can have. */
const LOOSE = "#none";

function addOptions(parent, entries) {
  for (const [value, text] of entries) makeText("option", "", parent, text).value = value;
}

/** A key that steps through a list. On a closed list the browser reports a change for each step. */
const isStep = ({ key, altKey }) => !altKey && (/^(Arrow|Page|Home$|End$)/.test(key) || (key.length === 1 && key !== " "));

/**
 * `on`: isLive() (the hub answers now), isMember(uid) (still in the op), renames() (which names are theirs to change, see `renameAccess` in you.js), setOpName(name), setUnit(id, { name | title }), move(uid, unit), setRole(uid, role),
 * setLead(uid, lead), offer(uid of a page, or null to withdraw, of its player, and isWanted(), to be asked right before it is written), end(): each returns a promise that fails when the hub refuses; that of `offer` with the reason "unsure" when it cannot be told who is here. `redraw()` asks for an update from the op;
 * it is also called when the dialog has closed.
 */
export function createOrgPanel(on) {
  const dialog = $("org");
  const units = new Map();
  const people = new Map();
  const fields = new Set();
  let ending = null; // the end that is under way, one per op
  let confirmTimer = null;
  let restTimer = null; // while it runs the question is too new for a yes
  let isCreator = false;
  let offered = ""; // the name of whoever the op is offered to
  let asking = null; // `{ uid, page }`: whom you are about to offer it to
  let offering = null; // the offer that is under way, `{ uid, sent }`: until it is sent it can be called off
  let candidate = null; // what there is to say about them: `{ name, squad, here }`
  let off = ""; // which callsigns nobody can be handed the op by
  let session = {}; // changes with the op, so that a late answer for the last one is told apart
  wireDialog(dialog);

  function say(text) {
    setText($("org-note"), text);
    if (text) announce(text);
  }

  /**
   * What a text and a list have in common: a box with the hint "Enter saves" while there is something to save.
   * `commit()` is the only way anything here is saved; losing the focus never does. `canSave()` false: it has gone from the op,
   * or is not theirs to change any more, which `isBarred()` tells.
   */
  function wire(control, { store, canSave = () => true, isBarred = () => false, ...rules }) {
    const box = make("span", "org-field");
    control.replaceWith(box);
    box.append(control);
    makeText("span", "org-hint", box, "Enter saves").setAttribute("aria-hidden", "true");
    const field = createField({ ...rules, onRelease: on.redraw });

    const draw = () => box.classList.toggle("edited", field.unsaved(control.value) !== null);
    const put = (value) => {
      if (control.value !== value) control.value = value;
      draw();
    };
    const undo = () => put(field.leave());

    function commit() {
      if (field.unsaved(control.value) !== null) {
        if (!canSave()) {
          undo();
          if (isBarred()) say(NOT_YOURS);
          return;
        }
        if (!on.isLive()) {
          say(NO_CONNECTION);
          return;
        }
      }
      const value = field.commit(control.value);
      if (value !== null) {
        const mine = session;
        say("");
        field.hold(value, store(value)).then((saved) => { if (!saved && dialog.open && session === mine) say(REFUSED); });
      }
      put(field.shown());
    }

    // Whatever the reason: Tab, a click elsewhere, the dialog closing, another window, the row going away.
    box.addEventListener("focusout", (event) => { if (!event.relatedTarget || !box.contains(event.relatedTarget)) undo(); });
    // The first Esc is for the edit, the next one for the dialog.
    box.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !field.isEdited(control.value)) return;
      event.preventDefault();
      event.stopPropagation();
      undo();
    });
    fields.add({ undo, drop: field.drop });
    return {
      box, commit, undo,
      edit() {
        field.edit();
        draw();
      },
      update: (value) => put(field.update(value, control.value)),
    };
  }

  /**
   * A text is saved by Enter or by its tick, which shows while there is something to save. `which`: the part of `on.renames()` that lets
   * them change it; whoever may not has it as plain text, or `none` when there is none. `plain`: the class of that text.
   */
  function wireText(input, { which, plain, none = "", ...rules }) {
    const mayEdit = () => on.renames()[which];
    const { box, commit, edit, undo, update } = wire(input, { ...rules, canSave: mayEdit, isBarred: () => !mayEdit() });
    const text = make("p", `org-plain ${plain}`);
    text.hidden = true;
    box.parentElement.insertBefore(text, box.nextSibling);
    const tick = makeButton("org-tick", box, () => {
      commit();
      // The tick goes away once there is nothing to save; whoever used it by keyboard stays at the field.
      if (document.activeElement === tick) input.focus();
    });
    setIcon(make("span", "icon-slot", tick), "tick");
    tick.setAttribute("aria-label", "Save");
    input.addEventListener("input", edit);
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      commit();
    });
    // Before the field loses the focus, which would put the text back.
    tick.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      commit();
    });
    return (value) => {
      const isTheirs = mayEdit();
      // What they were typing is not kept for when it is theirs to change again.
      if (!isTheirs && !box.hidden) undo();
      box.hidden = !isTheirs;
      text.hidden = isTheirs;
      setText(text, value || none);
      setTitle(text, value);
      update(value);
    };
  }

  /** A list is saved when something is picked from it, or by Enter after stepping through it while it is closed. */
  function wireSelect(select, rules) {
    const { commit, edit, undo, update } = wire(select, { ...rules, optional: true });
    let stepping = false;
    select.addEventListener("pointerdown", () => { stepping = false; });
    // In some browsers the wheel turns a closed list too.
    select.addEventListener("wheel", () => { stepping = true; }, { passive: true });
    select.addEventListener("keydown", (event) => {
      if (isStep(event)) stepping = true;
      if (event.key !== "Enter") return;
      stepping = false;
      commit();
    });
    select.addEventListener("change", () => {
      edit();
      if (stepping) return;
      commit();
      // Refused for want of a connection: a pick is made again, there is nothing to go on typing.
      undo();
    });
    return update;
  }

  function makeField(parent, limit, className) {
    const input = make("input", `field ${className}`, parent);
    Object.assign(input, { type: "text", maxLength: limit, spellcheck: false, autocomplete: "off" });
    return input;
  }

  function createUnit(id) {
    const squad = id[0] === "s";
    const root = make("li", squad ? "org-unit" : "org-unit org-platoon");
    const name = makeField(root, 24, "org-name");
    const item = { root, name, setName: wireText(name, { which: "units", plain: "org-name", clean: typedUnitName, store: (value) => on.setUnit(id, { name: value }) }) };
    if (squad) {
      item.title = makeField(root, 40, "org-title");
      item.title.placeholder = "what it does";
      item.setTitle = wireText(item.title, { which: "units", plain: "org-title", clean: typedTitle, optional: true, store: (value) => on.setUnit(id, { title: value }) });
    }
    else item.holder = make("p", "org-holder", root);
    return item;
  }

  function updateUnit(item, { kind, name, title, leader }) {
    item.setName(name);
    item.name.setAttribute("aria-label", `Name of ${kind} ${name}`);
    if (item.holder) setText(item.holder, leader ? `Leader: ${leader}` : "No leader yet");
    if (!item.title) return;
    item.setTitle(title);
    item.title.setAttribute("aria-label", `What ${name} does`);
  }

  function createPerson(key) {
    if (key[0] === "#") {
      const root = make("li", "org-group");
      return { root, text: make("h4", "legend", root) };
    }
    const root = make("li", "org-person");
    const pip = make("span", "pip", root);
    pip.setAttribute("role", "img");
    const handle = make("span", "org-handle", root);
    const rights = (field) => ({ canSave: () => on.isMember(key) && on.access(key)[field], isBarred: () => on.isMember(key) && !on.access(key)[field] });
    const makeSelect = () => make("select", "field select", root);
    const [unit, role, lead] = [makeSelect(), makeSelect(), makeSelect()];
    const invite = makeButton("btn small party-send", root, () => on.partyOrgs.send(key));
    invite.hidden = true;
    const hand = makeButton("btn small org-hand-over", root, () => askToOffer(key), "Hand over");
    addOptions(role, ROLES.map((name) => [name, ROLE_LABELS[name]]));
    return {
      root, pip, handle, unit, role, lead, hand, invite, page: null,
      setUnit: wireSelect(unit, { ...rights("unit"), store: (value) => on.move(key, value || null) }),
      setRole: wireSelect(role, { ...rights("role"), store: (value) => on.setRole(key, value) }),
      setLead: wireSelect(lead, { ...rights("lead"), store: (value) => on.setLead(key, value || null) }),
    };
  }

  /** The list of squads. An op's units never change, only their names, and not under someone who has the list open. */
  function setSquads({ unit }, { platoons }) {
    if (!unit.options.length) {
      addOptions(unit, [["", "Unassigned"]]);
      for (const { squads } of platoons) addOptions(make("optgroup", "", unit), squads.map(({ id, name }) => [id, name]));
    }
    if (unit === document.activeElement) return;
    const groups = unit.querySelectorAll("optgroup");
    platoons.forEach(({ name, squads }, i) => {
      if (groups[i].label !== name) groups[i].label = name;
      squads.forEach((squad, j) => setText(groups[i].children[j], squad.name));
    });
  }

  /** The leads this person can have here. The list changes with their squad, but not under someone who has it open. */
  function setLeads({ lead }, view, shape) {
    const choices = ["", ...leadChoices(view, shape)];
    if (choices.join() === lead.dataset.choices || (lead === document.activeElement && lead.options.length)) return;
    lead.dataset.choices = choices.join();
    lead.replaceChildren();
    addOptions(lead, choices.map((value) => [value, leadText(value, shape) || "No lead"]));
  }

  function updatePerson(item, entry, tree, { shape }) {
    if (item.text) {
      setText(item.text, entry.text);
      return;
    }
    const { view } = entry;
    const access = on.access(view.uid);
    item.role.disabled = !access.role;
    item.lead.disabled = !access.lead;
    item.unit.disabled = !access.unit;
    setPip(item.pip, view);
    setTitle(item.pip, levelText(view));
    item.pip.setAttribute("aria-label", `${levelText(view)}${healthWords(view)}`);
    setText(item.handle, view.handle);
    setTitle(item.handle, view.handle);
    // In a squad op there is one squad to be in.
    const single = shape === "squad";
    item.unit.parentElement.hidden = single;
    if (!single) {
      setSquads(item, tree);
      item.setUnit(view.unit ?? "");
      item.unit.setAttribute("aria-label", `Squad of ${view.handle}`);
    }
    setLeads(item, view, shape);
    item.setLead(view.lead ?? "");
    item.lead.setAttribute("aria-label", `Lead of ${view.handle}`);
    item.setRole(view.role);
    item.role.setAttribute("aria-label", `Role of ${view.handle}`);
    item.page = entry.taker;
    on.partyOrgs?.drawButton(item.invite, view);
    item.hand.hidden = !isCreator || Boolean(offered) || Boolean(offering) || !entry.taker;
    item.hand.setAttribute("aria-label", `Hand the op over to ${view.handle}`);
  }

  // ---- handing the op over: asked once, then offered until it is taken or withdrawn ----

  function drawHand() {
    $("org-hand").hidden = !isCreator;
    $("org-hand").classList.toggle("idle", !asking && !offered && !offering);
    setText($("org-hand-text"), offered ? `Offered to ${offered}` : offering ? "Offering…"
      : asking ? `Hand this op over to ${candidate.name}? They will be the one who can end it.` : HAND_HELP);
    for (const id of ["org-hand-yes", "org-hand-who", "org-hand-where"]) $(id).hidden = !asking || Boolean(offered);
    $("org-hand-no").hidden = Boolean(offered) || (offering ? offering.sent : !asking);
    if (asking) {
      setText($("org-hand-who"), [candidate.name, candidate.squad, candidate.here].join(" · "));
      setText($("org-hand-where"), `The op goes to the browser ${candidate.name} shared from.`);
    }
    $("org-hand-twins").hidden = !off;
    setText($("org-hand-twins"), off);
    $("org-withdraw").hidden = !offered;
  }

  function askToOffer(uid) {
    asking = { uid, page: people.get(uid).page };
    say("");
    on.redraw();
    // On the harmless one: a key that is held down must not answer.
    $("org-hand-no").focus();
  }

  async function offer(page, uid = null) {
    say(on.isLive() ? "" : NO_CONNECTION);
    if (!on.isLive()) return;
    const mine = page === null ? null : { uid, sent: false };
    const here = session;
    asking = null;
    offering = mine;
    on.redraw();
    const isWanted = () => {
      if (offering !== mine) return false;
      mine.sent = true;
      drawHand();
      return true;
    };
    try {
      await on.offer(page, uid, isWanted);
    } catch ({ reason }) {
      if (dialog.open && session === here && offering === mine) say(reason === "unsure" ? NO_CONNECTION : REFUSED);
    }
    if (session !== here || offering !== mine) return;
    offering = null;
    on.redraw();
  }

  /** Nothing of an offer is written yet while the page still finds out who is here. */
  function callOff() {
    if (offering && !offering.sent) offering = null;
  }

  $("org-hand-yes").addEventListener("click", () => { if (asking) offer(asking.page, asking.uid); });
  $("org-hand-no").addEventListener("click", () => {
    const button = people.get((asking ?? offering)?.uid)?.hand;
    asking = null;
    callOff();
    on.redraw();
    button?.focus();
  });
  $("org-withdraw").addEventListener("click", () => offer(null));

  // ---- ending the op: a click, and another one on the question ----

  function drawEnd() {
    $("org-end").hidden = !isCreator || !$("org-confirm").hidden;
    $("org-end").disabled = Boolean(ending);
    setText($("org-end"), ending ? "Ending…" : "End the op");
  }

  function closeConfirm() {
    clearTimeout(confirmTimer);
    clearTimeout(restTimer);
    restTimer = null;
    $("org-confirm").hidden = true;
    drawEnd();
  }

  function lapse() {
    // Only for someone who was at it: nobody is taken away from what they are typing elsewhere.
    const wasThere = $("org-confirm").contains(document.activeElement);
    closeConfirm();
    if (wasThere) $("org-end").focus();
  }

  const setName = wireText($("org-op"), { which: "op", plain: "org-name", none: "no name", clean: typedOpName, store: on.setOpName });

  const [opField] = fields; // the one field that stays when another op is opened

  async function end() {
    const mine = (ending = {});
    drawEnd();
    let failed = false;
    try {
      await on.end();
    } catch {
      failed = true;
    }
    if (ending !== mine) return; // another op is open by now
    ending = null;
    drawEnd();
    if (!failed || !dialog.open) return;
    say("The hub did not end the op.");
    // Back to the button, unless they have gone on to something else. The hidden button may still count as focused.
    const at = document.activeElement;
    if ([dialog, document.body, null].includes(at) || $("org-confirm").contains(at)) $("org-end").focus();
  }

  function askToEnd() {
    say(on.isLive() ? "" : NO_CONNECTION);
    if (!on.isLive()) return;
    closeConfirm();
    $("org-confirm").hidden = false;
    confirmTimer = setTimeout(lapse, CONFIRM_MS);
    restTimer = setTimeout(() => { restTimer = null; }, REST_MS);
    drawEnd();
    // On the harmless one: Enter or Space pressed by habit must not end the op.
    $("org-cancel").focus();
  }

  $("org-end").addEventListener("click", askToEnd);
  $("org-cancel").addEventListener("click", () => {
    closeConfirm();
    $("org-end").focus();
  });
  $("org-really").addEventListener("click", () => {
    if (!isCreator || ending || restTimer !== null || $("org-confirm").hidden) return;
    if (!on.isLive()) {
      say(NO_CONNECTION);
      return;
    }
    say("");
    closeConfirm();
    end();
  });
  dialog.addEventListener("close", () => {
    asking = null;
    callOff();
    closeConfirm();
    say("");
    on.redraw();
  });

  function close() {
    if (dialog.open) dialog.close();
  }

  function open() {
    say("");
    if (!dialog.open) dialog.showModal();
    on.redraw();
  }

  return {
    open,
    /** The same, already at the question whether to end the op. */
    openEnd() {
      open();
      if (isCreator && !ending) askToEnd();
    },
    close,
    isOpen: () => dialog.open,
    /** Puts every edit back. For a change of address under the open dialog: the focus stays, but they went somewhere else. */
    putBack() {
      for (const field of fields) field.undo();
    },
    /** Another op, or none: nothing of this one may show there. */
    reset() {
      close();
      closeConfirm();
      for (const field of fields) field.drop();
      session = {};
      ending = null;
      asking = null;
      offering = null;
      units.clear();
      people.clear();
      for (const field of fields) if (field !== opField) fields.delete(field);
      $("org-units").replaceChildren();
      $("org-people").replaceChildren();
    },
    /** Draws only while the dialog is open. `creator`: the op is this browser's. `names`: what the page remembers of who carried which, see names.js. */
    update(op, now, creator, names) {
      if (!dialog.open) return;
      const tree = opTree(op);
      const single = op.meta.shape === "squad";
      const { leader: commander, platoons } = companySummary(op, now, null);
      setName(op.meta.name);
      // Only a company has someone in command.
      $("org-commander").hidden = single || (op.meta.shape !== "company" && !commander);
      setText($("org-commander"), commander ? `Commander: ${commander}` : "No commander yet");
      const rows = tree.platoons.flatMap(({ squads, ...platoon }, i) => [{ ...platoon, leader: platoons[i].leader }, ...squads]);
      syncList($("org-units"), units, [...rows, ...(single ? tree.loose : [])], createUnit, updateUnit);

      const everyone = members(op, now);
      isCreator = creator;
      offered = op.meta.offer && (pageName(op, op.meta.offer) ?? "another browser");
      const alone = aloneNames(op.roster, names);
      off = namesOff(alone);
      // Until every member's own record is there, nobody can be told from somebody with their name.
      const taker = (view) => (creator && op.isWhole ? takerOf(op, view, alone) : null);
      const asked = everyone.find(({ uid }) => uid === asking?.uid);
      // While somebody's record is still to come the question stays: it is all looked at again before the offer is made.
      if (offered || !asked || (op.isWhole && taker(asked) !== asking.page)) asking = null;
      if (asking) {
        const { at, first } = names.players[asked.uid];
        candidate = {
          name: asked.handle, squad: tree.squads.find(({ id }) => id === asked.unit)?.name ?? "no squad", here: hereText(now - at, first),
        };
      }
      drawHand();
      $("org-people").classList.toggle("owned", creator);
      const inside = (id) => everyone.filter(({ unit }) => unit === id).map((view) => ({ uid: view.uid, view, taker: taker(view) }));
      const loose = inside(null);
      const parents = new Map(tree.platoons.map(({ id, name }) => [id, name]));
      const entries = [
        ...(loose.length ? [{ id: LOOSE, text: "Unassigned" }, ...loose] : []),
        ...tree.squads.flatMap(({ id, name, parent }) => {
          const views = inside(id);
          return views.length ? [{ id: `#${id}`, text: [parents.get(parent), name].filter(Boolean).join(" · ") }, ...views] : [];
        }),
      ];
      syncList($("org-people"), people, entries, createPerson, (item, entry) => updatePerson(item, entry, tree, op.meta));
      $("org-nobody").hidden = entries.length > 0;
      if (!creator && !$("org-confirm").hidden) closeConfirm();
      drawEnd();
    },
  };
}
