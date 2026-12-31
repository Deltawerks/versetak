// The frame around every screen: which screen shows, the board's top bar, messages, the theme and the live announcements.
import { chipNumber } from "../echelon.js";
import { APP_NAME, percentText } from "../logic.js";
import { formatCode } from "../op.js";
import { LEVEL_TAGS, notInGameHelp, pingTone, serverTone, whyNotInGame } from "../readout.js";
import { $, announce, make, makeButton, setIcon, setText, setTitle, syncList } from "./dom.js";

/** What the one button about sharing says; in every other phase (see sharing.js) it is the way in. */
const SHARING = { sharing: "Stop sharing", leaving: "Leaving…" };
const READING_TIPS = {
  server: "From the game's Debug Info setting. Shown when someone on your shard has it on.",
  ping: "Your round trip to the server in milliseconds, from the game's Debug Info setting.",
};
const SCREENS = ["landing", "account", "org-page", "message", "board", "overlay"];

export const showTheme = (theme) => { document.documentElement.dataset.theme = theme; };

export function showScreen(name) {
  for (const id of SCREENS) {
    const inBoard = id === "account" && name === "board" && $("board-signup").open;
    $(id).hidden = id !== name && !inBoard;
  }
  // The size rules hang on this.
  document.documentElement.dataset.screen = name;
}

/**
 * `retry`: whether trying again could help. `busy`: no button at all, for the first moments of connecting.
 * `debrief`: there is a debrief of this op to open.
 */
export function showMessage(text, { retry = false, busy = false, debrief = false } = {}) {
  setText($("message-text"), text);
  $("message-retry").hidden = !retry;
  $("message-debrief").hidden = !debrief;
  $("message-actions").hidden = busy;
  document.title = APP_NAME;
  showScreen("message");
}

export function showSoundLocked(locked) {
  $("sound-locked").hidden = !locked;
}

/** Puts the note above everything, open dialogs included; the last thing raised is on top. */
function raiseToast() {
  const note = $("toast");
  if (!note.showPopover) return;
  if (note.matches(":popover-open")) note.hidePopover();
  if (note.textContent) note.showPopover();
}

let toastTimer;
function showToast(text) {
  setText($("toast"), text);
  raiseToast();
}

export function toast(text, ms = 4000) {
  showToast(text);
  announce(text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => showToast(""), ms);
}

// A dialog that opens meanwhile would cover it.
new MutationObserver(() => { if ($("toast").textContent) raiseToast(); })
  .observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });

/**
 * Your own state in the views that have no panel for you. `me` is your MemberView, or null for no chip. `offer`: the way into
 * a squad while you have none ("Join ALPHA"), else "": then NO SQUAD stands for the state, and the chip can be pressed.
 */
function drawOwnChip(me, offer) {
  const chip = $("own-chip");
  chip.hidden = !me;
  if (!me) return;
  if (chip.dataset.level !== me.level) chip.dataset.level = me.level;
  setText($("own-chip-state"), LEVEL_TAGS[me.level]);
  $("own-chip-state").hidden = Boolean(offer);
  $("own-chip-offer").hidden = !offer;
  $("own-chip-offer").setAttribute("aria-label", `No squad. ${offer}`);
  setText($("own-chip-number"), chipNumber(me, percentText(me.hp)));
  setTitle(chip, [offer, me.handle, offer && LEVEL_TAGS[me.level], whyNotInGame(me), notInGameHelp(me)].filter(Boolean).join(" · "));
}

/** Why what the board shows is old. The first goes by itself. */
const STALE = {
  lost: "Reconnecting: this is the last known state",
  refused: "The hub stopped answering this board: this is the last known state. Reload the page to go on.",
};

/** `on`: go(view), selectView(name), share(), stop(), how() (HOW TO JOIN), join() (JOIN or PICK YOUR SQUAD), invite(), org(), end(), debrief(), settings(). */
export function createTopBar(on) {
  const parts = new Map();
  setIcon($("up-icon"), "chevron");
  let above = null;
  let top = null;
  $("up").addEventListener("click", () => above && on.go(above.view));
  // A link for whoever wants it in another tab; pressed, it is a change of view like the others.
  $("wordmark").addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    if (top) on.go(top);
  });
  setIcon($("gear"), "gear");
  $("gear").addEventListener("click", on.settings);
  const views = ["board", "vitals", "fleet"];
  const buttons = views.map((name) => $(`${name}-open`));
  buttons.forEach((button, i) => {
    button.addEventListener("click", () => on.selectView(views[i]));
    button.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: views.length - 1 }[event.key];
      if (typeof next !== "number") return;
      event.preventDefault();
      const target = buttons[(next + views.length) % views.length];
      target.focus({ preventScroll: true });
      target.click();
    });
  });
  let phase = "watching";
  $("share").addEventListener("click", () => { if (phase !== "leaving") (phase === "sharing" ? on.stop : on.share)(); });
  $("how-open").addEventListener("click", on.how);
  $("own-chip-offer").addEventListener("click", on.join);
  $("invite-open").addEventListener("click", on.invite);
  $("org-open").addEventListener("click", on.org);
  $("end-open").addEventListener("click", on.end);
  for (const id of ["debrief-open", "message-debrief"]) $(id).addEventListener("click", on.debrief);

  function createPart() {
    const root = make("li", "trail-part");
    const item = { root, view: null };
    item.button = makeButton("trail-link", root, () => on.go(item.view));
    return item;
  }

  /** A number of the connection, or nothing at all while it is not known. */
  function drawReading(id, value, unit, toneOf) {
    $(id).hidden = value === null;
    if (value === null) return;
    setText($(`${id}-value`), `${value}${unit}`);
    if ($(id).dataset.tone !== toneOf(value)) $(id).dataset.tone = toneOf(value);
    setTitle($(id), READING_TIPS[id]);
  }

  /**
   * `trail` as `trail()` in op.js, `up` as `upView()`, `topOfOp` as `topView()` with its address in `topHref`. `server`: its frames per second, `ping`: yours in ms, each null when
   * nobody says. `phase` as in sharing.js; `creator`: this browser holds the op; `how` says whether HOW TO JOIN shows; `offer` is
   * the words for getting into a squad, "" for none. A company with a name has it as the
   * trail's first part, so that name is not said twice. `tag`: of the org that the op runs for, "" for none. `activeView`: board, vitals or fleet, empty on a unit overview.
   */
  return function update({ name, tag, code, trail, up, topOfOp, topHref, companyNamed, shard, server, ping, strength, own, stale, phase: now, creator, how, offer, activeView }) {
    const tagged = (text) => (tag ? `[${tag}] ${text}` : text);
    const title = tagged(name || formatCode(code));
    setText($("op-title"), companyNamed ? "" : title);
    setTitle($("op-title"), title);
    document.title = `${title} · ${APP_NAME}`;
    syncList($("trail-list"), parts, trail.map((part, i) => ({ ...part, label: companyNamed && i === 0 ? tagged(part.label) : part.label, id: part.view.id ?? "co" })), createPart, (item, part) => {
      item.view = part.view;
      setText(item.button, part.label);
      setTitle(item.button, part.label);
      if (part.current) item.button.setAttribute("aria-current", "page");
      else item.button.removeAttribute("aria-current");
    });
    $("trail").hidden = !trail.length;
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(views[i] === activeView)));
    above = up;
    top = topOfOp;
    if ($("wordmark").getAttribute("href") !== topHref) $("wordmark").setAttribute("href", topHref);
    $("up").hidden = !up;
    setText($("up-label"), up?.label ?? "");
    setTitle($("up"), up ? `Back to ${up.label}` : "");
    $("up").setAttribute("aria-label", up ? `Back to ${up.label}` : "");
    // Hidden but still there, so that nothing in the bar moves when it becomes known.
    $("shard").parentElement.classList.toggle("unknown", !shard);
    setText($("shard"), shard ?? "");
    setTitle($("shard"), shard ?? "");
    drawReading("server", server, " FPS", serverTone);
    drawReading("ping", ping, "", pingTone);
    setText($("upcount"), `${strength.text} up`);
    drawOwnChip(own, offer);
    phase = now;
    setText($("share"), SHARING[phase] ?? "Share my status");
    $("share").classList.toggle("primary", !SHARING[phase]);
    $("share").setAttribute("aria-disabled", String(phase === "leaving"));
    $("top-how").hidden = !how;
    $("end-open").hidden = !creator;
    document.body.classList.toggle("stale", Boolean(stale));
    setText($("stale"), STALE[stale] ?? "");
  };
}
