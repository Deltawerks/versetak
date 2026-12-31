// The dialogs for getting people in: the invite links, waiting for the program, and picking a squad.
import { JOIN_STEPS, formatCode, inviteLinks, inviteText, opTree, platoonInvites } from "../op.js";
import { $, announce, make, makeButton, makeText, setText, wireCopy, wireDialog } from "./dom.js";

/** The squads of an op under their platoons: `[{ name, squads }]`; `name` is "" for squads without one. */
function grouped(op) {
  const { platoons, loose } = opTree(op);
  return [...platoons, ...(loose.length ? [{ name: "", squads: loose }] : [])];
}

function addLink(parent, name, title, link) {
  const row = make("li", "invite-row", parent);
  const label = make("p", "invite-name", row);
  makeText("span", "invite-squad", label, name);
  if (title) makeText("span", "invite-title", label, title);
  const field = make("input", "field invite-link", row);
  Object.assign(field, { type: "text", readOnly: true, value: link });
  field.setAttribute("aria-label", `Link for ${name}`);
  field.addEventListener("focus", () => field.select());
  const button = makeButton("btn small", row, () => {}, "Copy");
  button.setAttribute("aria-description", name);
  wireCopy(button, () => link);
}

export function createInvitePanel() {
  const dialog = $("invite");
  let text = "";
  wireDialog(dialog);
  wireCopy($("invite-all"), () => text);
  wireCopy($("invite-steps"), () => JOIN_STEPS);

  /** Opens with the op as it is now; `site` is the site's address. */
  return function open(site, code, op) {
    const { general, squads } = inviteLinks(site, code, op);
    const single = op.meta.shape === "squad";
    const linkOf = new Map(squads.map(({ id, link }) => [id, link]));
    text = inviteText(site, code, op);
    // More than one message holds: a message for each platoon.
    const parts = platoonInvites(site, code, op);
    $("invite-all").hidden = parts.length > 0;
    $("invite-platoons").hidden = !parts.length;
    $("invite-platoons").replaceChildren(...parts.map((part) => {
      const button = makeButton("btn", null, () => {}, `Copy ${part.name}`);
      wireCopy(button, () => part.text);
      return button;
    }));
    setText($("invite-op"), op.meta.name);
    setText($("invite-code"), formatCode(code));
    setText($("invite-help"), single
      ? "Paste the link in your Discord. It puts people straight into your squad."
      : "Paste the links in your Discord. Each squad's link puts people straight into that squad.");
    $("invite-groups").replaceChildren(...(single ? [] : grouped(op)).map(({ name, squads: inside }) => {
      const group = make("section", "invite-group");
      if (name) makeText("h3", "legend", group, name);
      const list = make("ul", "", group);
      for (const squad of inside) addLink(list, squad.name, squad.title, linkOf.get(squad.id));
      return group;
    }));
    $("invite-general").replaceChildren();
    if (single) addLink($("invite-general"), op.units.s1.name, op.units.s1.title, general);
    else addLink($("invite-general"), "Anyone", "they pick their squad themselves", general);
    if (!dialog.open) dialog.showModal();
  };
}

/** Puts the three steps in the place kept for them in `parent`. `onShare` is what their SHARE MY STATUS does. */
export function addJoinSteps(parent, onShare) {
  const steps = $("join-steps").content.cloneNode(true);
  steps.querySelector("[data-share]").addEventListener("click", onShare);
  parent.querySelector("[data-steps]").replaceWith(steps);
}

/** The same steps for the views that have no panel for them. */
export function createHowPanel(onShare) {
  const dialog = $("how");
  const close = () => { if (dialog.open) dialog.close(); };
  wireDialog(dialog);
  addJoinSteps(dialog, () => {
    close();
    onShare();
  });
  return { open: () => { if (!dialog.open) dialog.showModal(); }, close };
}

/** How long the program may take to answer before the panel says what could be wrong. */
const LATE_MS = 8000;
/** The box's title while the page waits for the hub or for the program, and when it does not. */
const TITLE_WAITING = "Waiting for VerseTAK on this PC…";
const TITLE_IDLE = "Share my status";

export function createWaitingPanel() {
  const dialog = $("waiting");
  let timer = null;
  wireDialog(dialog);
  /** The advice has its place from the start, so that no button moves when it appears. */
  const showLate = (late) => $("waiting-late").classList.toggle("unknown", !late);
  const sayLate = () => {
    showLate(true);
    announce($("waiting-late-text").textContent);
  };
  // Without a link (in the demo) there is nothing to open, and "#" would be the landing page.
  $("waiting-open").addEventListener("click", (event) => {
    if (!event.currentTarget.href.startsWith("versetak:")) event.preventDefault();
  });
  /**
   * `parts`: what shows of the box beside its title. `note`: a sentence of its own, "" for none. With one the page waits for
   * nobody: the hub has not answered, or the page cannot tell who you are. Then the title does not say that it waits.
   */
  const show = (parts, note) => {
    clearTimeout(timer);
    showLate(false);
    for (const id of ["waiting-first", "waiting-help", "waiting-again", "waiting-late"]) $(id).hidden = !parts.includes(id);
    setText($("waiting-title-text"), note ? TITLE_IDLE : TITLE_WAITING);
    $("waiting-pips").hidden = Boolean(note);
    $("waiting-note").hidden = !note;
    setText($("waiting-note"), note);
    if (!dialog.open) dialog.showModal();
    if (note) announce(note);
  };
  dialog.addEventListener("close", () => clearTimeout(timer));
  return {
    /** Before there is a link: the hub is being asked. */
    begin: () => show(["waiting-first", "waiting-help"], ""),
    /** `link` starts the program, null in the demo, which has none. `failed`: the browser has said already that nothing answers to it. `note` as in `show`. */
    open(link, { failed = false, note = "" } = {}) {
      $("waiting-open").href = link ?? "#";
      show(["waiting-first", "waiting-help", "waiting-again", "waiting-late"], note);
      if (failed) sayLate();
      else timer = setTimeout(sayLate, LATE_MS);
    },
    /** Nobody is waited for; this is why, or what to do. */
    say: (note) => show([], note),
    close: () => { if (dialog.open) dialog.close(); },
  };
}

/** Asks before a link replaces who you are marked as. `onSwitch(uid)`. */
export function createSwitchPanel(onSwitch) {
  const dialog = $("switch");
  let uid = null;
  wireDialog(dialog);
  $("switch-yes").addEventListener("click", () => {
    dialog.close();
    onSwitch(uid);
  });
  return {
    open(next, handle) {
      uid = next;
      setText($("switch-text"), `This link says you are ${handle}. Switch?`);
      if (!dialog.open) dialog.showModal();
    },
    close: () => { if (dialog.open) dialog.close(); },
  };
}

/** `onPick(squadId)`. The panel closes itself. */
export function createPickPanel(onPick) {
  const dialog = $("pick");
  wireDialog(dialog);
  return {
    open(op) {
      if (dialog.open) return;
      $("pick-groups").replaceChildren(...grouped(op).map(({ name, squads }) => {
        const group = make("section", "pick-group");
        if (name) makeText("h3", "legend", group, name);
        for (const squad of squads) {
          const button = makeButton("btn pick-squad", group, () => {
            dialog.close();
            onPick(squad.id);
          });
          makeText("span", "pick-name", button, squad.name);
          if (squad.title) makeText("span", "pick-title", button, squad.title);
        }
        return group;
      }));
      dialog.showModal();
    },
    close: () => { if (dialog.open) dialog.close(); },
  };
}
