// Routing and wiring: the address decides what shows, and everything else is plugged together here.
//
//   #                      the landing page
//   #r=CODE[&u=s1][&me=UID][&v=co|p1|s3|fl]   the board of an op
//   #r=CODE&me=UID&v=ov    the overlay: that player's squad alone on a page without a background, for the window that VerseTAK's
//                          program shows on top of the game. Nothing on the site links to it. With #demo in place of the code
//                          it shows the scripted op; the viewer there is demo-me
//   #demo[=squad|platoon|company|full-platoon|full-company|newcomer|handover]  the board of a scripted op, no network;
//                          the full ones have as many squads as fit, the newcomer has no squad yet, and in the
//                          handover the op is offered to you
//   #demo=fleet|fleet-12|fleet-14          the same with 4, 12 and 14 ships, for the fleet view: add &v=fl
//   #demo=landing                          the landing page without a network: ops made there last for the visit
//   #account                               your account; #demo=landing&account is what the demo has in its place
//   #account&org=ID&k=KEY                  the same, for somebody who goes on to that invite once they have an account
//   #org=ID[&k=KEY]                        an org's page; with a key it is an invite link
import { createBoard } from "./board.js";
import { demoStore } from "./demo-store.js";
import { APP_NAME, cleanLayout, cleanTheme, cleanThreshold } from "./logic.js";
import { recall, remember } from "./memory.js";
import { dropAllOf, forgetOp, keepOp, keptOps, shownAsYou, sweepDebriefCopies } from "./my-ops.js";
import { SHAPES, opHash, parseView } from "./op.js";
import { accountHash, orgHash } from "./orgs.js";
import { createSound } from "./sound.js";
import { routeOf } from "./store-rules.js";
import { firebaseStore } from "./store.js";
import { createAccount } from "./views/account.js";
import { createLanding } from "./views/landing.js";
import { createOrgPage } from "./views/org-page.js";
import { createOverlay } from "./views/overlay.js";
import { createSettings, showAlertNote } from "./views/settings.js";
import { showMessage, showScreen, showSoundLocked, showTheme } from "./views/shell.js";

const DEFAULT_THRESHOLD = 40;

// ---- settings: remembered, and applied at once ----

const settings = {
  theme: cleanTheme(recall("vt.theme")),
  showSelf: recall("vt.overlay.self") === "on",
  alert: recall("vt.alert") === "on",
  threshold: cleanThreshold(recall("vt.alert.below"), DEFAULT_THRESHOLD),
  tones: recall("vt.sound") === "on",
  layout: cleanLayout(recall("vt.layout")),
};

/** Chosen on the board or in Settings: both show it, for every squad opened in this browser. */
function setLayout(name) {
  settings.layout = name;
  remember("vt.layout", name);
  settingsDialog.show(settings);
  board.render();
}

const sound = createSound(settings, showSoundLocked);
const settingsDialog = createSettings({
  theme(name) {
    settings.theme = cleanTheme(name);
    remember("vt.theme", settings.theme);
    showTheme(settings.theme);
    board.render();
  },
  showSelf(on) {
    settings.showSelf = on;
    remember("vt.overlay.self", on ? "on" : null);
    board.render();
  },
  alert(on) {
    settings.alert = on;
    remember("vt.alert", on ? "on" : null);
    sound.start();
  },
  threshold(text) {
    settings.threshold = cleanThreshold(text, settings.threshold);
    remember("vt.alert.below", String(settings.threshold));
    return settings.threshold;
  },
  tones(on) {
    settings.tones = on;
    remember("vt.sound", on ? "on" : null);
    sound.start();
    sound.playLow();
  },
  layout: setLayout,
  testDown: sound.testDown,
  async test() {
    showAlertNote("");
    if (!(await sound.test())) showAlertNote("The sound could not be played.");
  },
});
showTheme(settings.theme);
settingsDialog.show(settings);

// ---- the debriefs this browser has kept for a day ----

/** A page that has had no contact with the hub by then goes by the PC's clock. */
const SWEEP_AFTER_MS = 30_000;
let hasSwept = false;

/** Takes out the old ones, once. By the hub's time, which they carry: the PC's clock may be days ahead. */
function sweepOnce(now) {
  if (hasSwept) return;
  hasSwept = true;
  sweepDebriefCopies(now);
}

// ---- the store: one online, one offline, each made when it is first needed ----

let online = null;
let offline = null;

function storeFor({ offline: demo, link }) {
  if (!demo) return (online ??= firebaseStore({ onTime: sweepOnce }));
  // An op created offline lives in the store that made it; a scripted op needs the store of its shape.
  if (!offline || (link.demo && !link.code && offline.shape !== link.demo)) offline = demoStore(link.demo ?? SHAPES[0]);
  return offline;
}

// ---- pages ----

const site = new URL(".", location.href).href;
const landingTitle = document.title;
/** The landing page's address: from an offline board it is the offline one, where nothing real can be created. */
const home = () => (routeOf(location.hash).offline ? "#demo=landing" : "#");
const board = createBoard({
  settings, sound, openSettings: settingsDialog.open, site, leave: () => { location.hash = home(); }, setLayout, keep: keepOp, forget: forgetOp,
});
const overlay = createOverlay(settings);
let creating = null; // aborts the op being made when the page is left: nobody would ever see it
let created = null; // the op this page has just made: its board starts with the invite panel

const isOffline = () => routeOf(location.hash).offline;
const account = createAccount({
  madeOps: () => keptOps().filter(({ mine }) => mine).length,
  callsign: () => shownAsYou(),
  known(name) {
    if (name) remember(HAS_ACCOUNT, "yes");
    for (const link of document.querySelectorAll("[data-account]")) link.textContent = name ? `PROFILE · ${name}` : "PROFILE";
  },
  openOrg: (org) => { location.hash = orgHash(org); },
  left() {
    remember(HAS_ACCOUNT, null);
    board.forgetAll();
  },
  settle: () => board.settle(),
});
// Reuse the full sign-up flow, including linking the guest identity and confirming
// any account switch. Keep the op, its listeners and the Party dialog in place.
const signup = document.getElementById("board-signup");
const profile = document.getElementById("account");
function leaveSignup() {
  if (profile.parentElement !== document.getElementById("signup-content")) return;
  if (signup.open) signup.close();
  account.close();
  profile.hidden = true;
  signup.parentElement.insertBefore(profile, signup);
}
function openSignup() {
  if (!online || signup.open || document.getElementById("board").hidden) return;
  document.getElementById("signup-content").append(profile);
  profile.hidden = false;
  signup.showModal();
  account.show(online, leaveSignup);
}
for (const id of ["board-create", "board-sign-in", "party-create", "party-sign-in"]) {
  document.getElementById(id).addEventListener("click", openSignup);
}
document.getElementById("signup-close").addEventListener("click", leaveSignup);
signup.addEventListener("close", () => { if (!signup.open) leaveSignup(); });

let startFor = null; // the org to start an op for, on the way from its page to the form
const orgPage = createOrgPage({
  site,
  // The page has been in contact with the hub now, and so it knows whether this browser has an account.
  met: account.know,
  toAccount: (org, key) => { location.hash = accountHash(org, key); },
  toOrg: (org) => location.replace(orgHash(org)),
  startOp(org) {
    startFor = org;
    location.hash = home();
  },
  leave: () => { location.hash = "#account"; },
  settle: () => board.settle(),
});
/** Remembered once the hub has said that this browser has an account: the home page asks the hub for nothing for whoever has none. */
const HAS_ACCOUNT = "vt.account";

/** The orgs that this player can run an op for, see setup.js. */
async function orgsToRunFor() {
  if (isOffline() || !(online?.me()?.signedUp || recall(HAS_ACCOUNT))) return [];
  const store = storeFor(routeOf(location.hash));
  const me = await store.ready();
  remember(HAS_ACCOUNT, me?.signedUp ? "yes" : null);
  account.know(store);
  return me?.signedUp ? store.myOrgs() : [];
}

const landing = createLanding({
  orgsToRunFor,
  kept: () => keptOps(isOffline()),
  forget(code, isTheirWish) {
    forgetOp(code, isOffline());
    if (isTheirWish) dropAllOf(code);
  },
  async exists(code) {
    const store = storeFor(routeOf(location.hash));
    const isThere = await store.exists(code);
    // The page has been in contact with the hub now, and so it knows whether this browser has an account.
    account.know(store);
    return isThere;
  },
  reopen({ code, view, demo }) {
    // A scripted op has no code in its address.
    location.hash = opHash({ demo, code: demo && offline?.code === code ? null : code, view: parseView(view) });
  },
  async create(plan) {
    const route = routeOf(location.hash);
    const store = storeFor(route);
    const { signal } = (creating = new AbortController());
    const code = await store.createOp(plan, { signal });
    if (signal.aborted) {
      // The visitor left in the moment between the hub's answer and this line.
      store.endOp(code).catch(() => {});
      return;
    }
    creating = null;
    created = code;
    location.hash = opHash({ demo: route.offline ? plan.meta.shape : null, code });
  },
  open(code) {
    location.hash = opHash({ demo: routeOf(location.hash).offline ? SHAPES[0] : null, code });
  },
});

// The return address belongs to this visit, never to a shared org link or
// whichever op another tab opened most recently. Keep it across a reload.
let returnBoard = null;
function boardLink(route) {
  const visiting = route.page === "account" || route.page === "org";
  if (visiting) {
    const active = board.background();
    if (!active) board.close();
    const saved = globalThis.history?.state?.board;
    const { code, unit, view, demo } = routeOf(saved ?? "").link;
    const restored = code && !demo && view?.kind !== "overlay" ? opHash({ code, unit, view }) : null;
    returnBoard = active ?? returnBoard ?? restored;
    if (returnBoard && saved !== returnBoard) history.replaceState({ board: returnBoard }, "");
  } else returnBoard = null;
  for (const link of document.querySelectorAll("[data-back-board]")) {
    link.hidden = !returnBoard;
    if (returnBoard) link.setAttribute("href", returnBoard);
    else link.removeAttribute("href");
  }
}

function show() {
  leaveSignup();
  const route = routeOf(location.hash);
  const { link } = route;
  // The overlay lies on top of the game, where there is no room for it and nothing can be pressed.
  document.getElementById("demo-band").hidden = !route.offline || link.view?.kind === "overlay";
  const runFor = startFor;
  startFor = null;
  creating?.abort();
  creating = null;
  for (const link of document.querySelectorAll("[data-home]")) link.setAttribute("href", home());
  for (const link of document.querySelectorAll("[data-account]")) link.setAttribute("href", route.offline ? "#demo=landing&account" : "#account");
  overlay.close();
  showTheme(settings.theme);
  account.close();
  orgPage.close();
  boardLink(route);
  if (link.view?.kind === "overlay") {
    board.close();
    overlay.open(storeFor(route), link);
    showScreen("overlay");
  } else if (route.page === "landing") {
    board.close();
    document.title = landingTitle;
    showScreen("landing");
    landing.show(runFor);
    account.know(online);
  } else if (route.page === "account") {
    document.title = `My profile · ${APP_NAME}`;
    showScreen("account");
    // In place of this address, so that Back does not lead to a page that goes on again.
    account.show(storeFor(route), route.org && route.key ? () => location.replace(orgHash(route.org, route.key)) : null);
  } else if (route.page === "org") {
    document.title = `Org · ${APP_NAME}`;
    showScreen("org-page");
    orgPage.show(storeFor(route), route);
  } else if (!link.demo && !link.code) {
    board.close();
    showMessage("The code in that link is not an op code. Check the link with whoever sent it.");
  } else {
    board.open(storeFor(route), link, { invite: Boolean(created) && created === link.code });
    created = null;
  }
}

for (const element of document.querySelectorAll("[data-app-name]")) element.textContent = APP_NAME;
document.getElementById("message-retry").addEventListener("click", () => location.reload());
setTimeout(() => sweepOnce(Date.now()), SWEEP_AFTER_MS);
addEventListener("hashchange", show);
// Tabs of this browser share a preference. The Windows overlay has its own browser
// profile and gets preferences from the board that started sharing.
addEventListener("storage", (event) => {
  if (event.key === "vt.overlay.self") {
    settings.showSelf = event.newValue === "on";
    settingsDialog.show(settings);
    board.render();
    overlay.render();
    return;
  }
  if (event.key !== "vt.theme") return;
  settings.theme = cleanTheme(event.newValue);
  settingsDialog.show(settings);
  if (document.documentElement.dataset.screen !== "overlay" || isOffline()) showTheme(settings.theme);
  board.render();
});
show();
setInterval(() => {
  board.render();
  overlay.render();
}, 1000);
