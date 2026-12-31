// The overlay view: the player's squad as a few lines on a page without a background, for the window on top of the game. It
// only reads: it writes nothing to the op and keeps nothing in the browser.
import { cleanTheme, percentText, pipCount } from "../logic.js";
import { cleanOp, isOwnNonce, own } from "../op.js";
import { overlay } from "../overlay.js";
import { pingTone, serverTone } from "../readout.js";
import { WAKE, createWake, steadyTime } from "../timing.js";
import { $, make, setPips, setText, syncList } from "./dom.js";
import { makeLeadStar, setLeadStar } from "./member.js";
import { makeHealthBar } from "./parts.js";
import { showTheme } from "./shell.js";

const PIPS = 20;
/** How long the first contact with the hub may take before the page says that there is none. */
const SLOW_MS = 10_000;

function drawLocation({ place = "", qt = "" } = {}) {
  $("overlay-location").hidden = !place;
  setText($("overlay-place"), place);
  $("overlay-qt").hidden = !qt;
  setText($("overlay-qt"), qt);
}

function drawNetwork({ server = null, ping = null } = {}) {
  const reading = (id, value, tone) => {
    const node = $(id);
    const next = value === null ? "missing" : tone(value);
    if (node.dataset.tone !== next) node.dataset.tone = next;
    setText(node, value === null ? "—" : String(value));
  };
  $("overlay-network").hidden = server === null && ping === null;
  reading("overlay-server", server, serverTone);
  reading("overlay-ping", ping, pingTone);
}

function createLine() {
  const root = make("li", "overlay-line");
  return {
    root, star: makeLeadStar(root), text: make("span", "overlay-text", root), state: make("span", "overlay-state", root),
    percent: make("span", "overlay-percent", root), bar: makeHealthBar(root, PIPS),
  };
}

function updateLine(item, { level, text, state, bar, hp, self = false, lead = null, leadText = "" }) {
  item.root.classList.toggle("overlay-self", self);
  setLeadStar(item.star, { lead, leadText });
  if (item.root.dataset.level !== level) item.root.dataset.level = level;
  setText(item.text, text);
  setText(item.state, state);
  item.state.hidden = !state;
  item.percent.hidden = bar === null;
  setText(item.percent, bar === null ? "" : percentText(hp));
  item.bar.hidden = bar === null;
  if (bar !== null) setPips(item.bar, pipCount(bar, PIPS));
}

export function createOverlay(settings = {}) {
  const items = new Map();
  let s = null; // the open op, made in `open`
  const wake = createWake(() => {
    s.lost = false;
    s.heardAt = s.clock.now();
    render();
  }, WAKE);

  function render() {
    // The store may tell its status before it has given its watch.
    if (!s?.watch) return;
    const now = s.clock.now();
    if (!s.clock.isSure() && !s.isAsleep) {
      // The device slept: nobody was heard since, and the hub's clock has to be measured anew.
      Object.assign(s, { isAsleep: true, lost: true, heardAt: now });
      wake.stop();
      s.watch.reconnect().catch(() => {});
    }
    const { lines, interest, network, location } = s.gone ? { lines: [], interest: [] }
      : overlay(s.op, s.me, now, {
        showSelf: s.watchPreferences ? s.showSelf : settings.showSelf,
        lost: s.lost, heardAt: s.lost ? s.heardAt ?? now : now,
      });
    if (s.op || s.gone) s.watch.setInterest(interest);
    drawLocation(location);
    drawNetwork(network);
    $("overlay").classList.toggle("lost", s.lost);
    syncList($("overlay"), items, lines, createLine, updateLine);
  }

  function onChange(raw) {
    const op = cleanOp(raw);
    s.op = op.exists ? op : null;
    const nonce = own(op.roster, s.me)?.jn;
    if (s.watchPreferences && s.nonce !== nonce) {
      s.stopPreferences?.();
      s.nonce = nonce;
      s.showSelf = false;
      showTheme(cleanTheme(null));
      const mine = s;
      s.stopPreferences = isOwnNonce(nonce) ? s.watchPreferences(nonce, (theme, showSelf) => {
        if (s !== mine || s.nonce !== nonce) return;
        showTheme(cleanTheme(theme));
        s.showSelf = showSelf === true;
        render();
      }) : null;
    }
    s.gone = !op.exists;
    if (!s.lost) s.heardAt = s.clock.now();
    else if (s.connected) wake.data();
    render();
  }

  /** The hub's parts come back one by one after a reconnect, so the lines stay as they were until they are in. */
  function onStatus({ offset, connected, problem }) {
    const dropped = s.connected && !connected;
    const back = !s.connected && connected;
    s.clock.told(offset, back);
    if (s.clock.isSure()) s.isAsleep = false;
    s.connected = connected;
    if (dropped || problem) {
      wake.stop();
      s.lost = true;
    } else if (back && s.lost) wake.back();
    render();
  }

  function close() {
    wake.stop();
    clearTimeout(s?.slow);
    s?.watch.stop();
    s?.stopPreferences?.();
    s = null;
    drawLocation();
    drawNetwork();
    syncList($("overlay"), items, [], createLine, updateLine);
  }

  return {
    /** Shows the squad of the player the address names. Whatever is missing (the op, the player) leaves the page empty. */
    open(store, link) {
      close();
      const code = link.code ?? store.code;
      if (!code || !link.me) return;
      s = {
        me: link.me, op: null, watch: null,
        showSelf: false,
        watchPreferences: store.watchOverlayPreferences && ((nonce, tell) => store.watchOverlayPreferences(code, nonce, tell)),
        gone: false,      // the hub has said that there is no such op, or none any more
        clock: steadyTime(), // the hub's time, see timing.js
        connected: false,
        isAsleep: false,  // the device slept, and the hub's time is not known again yet
        lost: false,      // the lines are old: no connection, or the hub refused the page
        heardAt: null,    // when the hub last told something, by the hub's clock. A dead line is noticed only some time after that
      };
      s.slow = setTimeout(() => {
        if (s.connected) return;
        s.lost = true;
        render();
      }, SLOW_MS);
      s.watch = store.watchSquad(code, s.me, onChange, onStatus);
      render();
    },
    close,
    render,
  };
}
