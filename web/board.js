// The board: one op from its store to the screen. It keeps what this page knows (who you are, where you look, the clock),
// asks the store for the slow and the fast records it needs, and hands every view what to draw.
import {
  alerts, cleanText, lowHealthAlert, otherShard, pushSample, sameArea, sortSquad, tracePoints, withYou,
} from "./logic.js";
import { LAST_MS, attendanceLog } from "./attendance-log.js";
import { readSeats, trackSeats } from "./boarding.js";
import { debriefStep, newDebrief, readDebrief } from "./debrief.js";
import { fleetSummary } from "./fleet.js";
import { debriefCopy, dropEveryOp, keepDebriefCopy } from "./my-ops.js";
import { NOT_SET_UP } from "./new-op.js";
import { onceInTab, recall, recallFresh, recallInTab, remember, rememberInTab } from "./memory.js";
import { aloneNames, forgetNames, mergeNames, readNames, stepNames } from "./names.js";
import { EXPECT_FOR_MS, oldStatuses } from "./store-rules.js";
import { goTo } from "./navigation.js";
import {
  LEAVE_LINK, cleanOp, companySummary, defaultView, detailInterest, fleetInterest, freeSlot, isOwnNonce, joinLink, leadsToClear, members, membersWithNonce, mission, movePatch, newNonce, opHash, opTree, own, ownPing, packView, platoonSummary, readiness,
  ownQuantum, ride, rideInterest, serverRate, shards, shipAlert, strength, topView, trail, unitOf, upView, validView, vitalsInterest,
} from "./op.js";
import { NEWS, NOTICES, askToLeave, askToShare, newSharing, recordOf, stepSharing } from "./sharing.js";
import { createTopBar, showMessage, showScreen, toast } from "./views/shell.js";
import { createHowPanel, createInvitePanel, createPickPanel, createSwitchPanel, createWaitingPanel } from "./views/join.js";
import { personCard } from "./person.js";
import { createPersonCard } from "./views/person.js";
import { createRolePanel } from "./views/role.js";
import { launch } from "./views/launch.js";
import { createSquadView } from "./views/squad.js";
import { createDebriefPanel } from "./views/debrief.js";
import { createEchelonView } from "./views/echelon.js";
import { createHandBand } from "./views/hand-band.js";
import { createOrgPanel } from "./views/org.js";
import { createPartyOrgs, needsUpdate } from "./views/party-orgs.js";
import { $, announce } from "./views/dom.js";
import { WAKE, createWake, steadyTime } from "./timing.js";
import { assignmentAccess, isMember, linkSays, packYou, pageName, pageOfNonce, pinned, placement, renameAccess, takerOf, unpackYou } from "./you.js";

const SLOW_MS = 10_000;
/** How long the rows show THIS IS ME. */
const PICKING_MS = 20_000;
const LONG_NOTE_MS = 10_000;
/** How often the page tries to have a new nonce accepted. */
const CLAIM_TRIES = 3;
/** How long the page waits before it looks for its player again when nothing was decided: mostly the hub could not say who is in the op. */
const MEET_AGAIN_MS = 5000;
/** How long a press of SHARE MY STATUS waits for the hub. Browsers start a program only within some seconds of a press. */
const PRESS_MS = 4000;
/** How often the debrief is kept, for a reload and for a new tab. It is kept once more whenever the page is hidden or left. */
const KEEP_MS = 10_000;
/** The tone for one member is not played again within this, however often their record says that they are down. */
const TONE_REST_MS = 10_000;
/** So many rows are drawn of one squad. No squad is that large, but anybody with the link can fill one. */
const ROWS_DRAWN = 200;
/** The block of members without a squad, among the squads' ids. */
const UNASSIGNED = "none";
/** Remembered for the browser, not for one op: HOW TO JOIN has opened by itself. */
const EXPLAINED = "vt.how";

/** What the waiting box says instead of waiting, or beside it. */
const BOX = {
  silent: "The hub is not answering. Check your connection and press SHARE MY STATUS again.",
  unclear: "Press SHARE MY STATUS once more, or pick your row.",
  noSlot: "This browser has started sharing too often in this op to know you by itself. Pick your row.",
};

/** Why a player cannot pick their own squad on this board, and what to do. */
const NO_PICK = {
  old: "Update VerseTAK to pick your squad here.",
  elsewhere: "Pick your squad on the board you shared from, or ask whoever holds the op.",
};
const NOT_YOURS = "That is not yours to change on this board.";

const MESSAGES = {
  connecting: "Connecting to the op…",
  unreachable: "Cannot reach the hub. Trying again.",
  unconfigured: NOT_SET_UP,
  refused: "The hub refused to open this op. Try again, or check the link.",
  missing: "There is no such op. Check the link with whoever sent it.",
  ended: "This op has ended.",
};

/** `deps`: settings (the live object), sound, openSettings(), site (the site's address without a hash), leave() (to the landing page), setLayout(name) (see LAYOUTS in logic.js),
 * keep(op, offline) and forget(code, offline): the ops this browser has opened, see my-ops.js. */
export function createBoard({ settings, sound, openSettings, site, leave, setLayout, keep, forget }) {
  let s = null; // the open op's state, made in `open`

  const serverNow = () => s.clock.now();
  /** For spans on this page alone: it goes on evenly whatever becomes of the PC's clock. */
  const steadyNow = () => performance.now();
  const pageNow = () => s.frozenAt ?? serverNow();
  const key = (name) => `vt.${name}.${s.code}`;
  let isKeeping = true; // until they sign out: the page goes on for a moment then, and must leave nothing of an op in the browser
  /** Remembers something about this op in the browser; null forgets it. */
  const rememberOfOp = (name, value) => { if (isKeeping) remember(key(name), value); };
  const meUid = () => s.you?.uid ?? null;

  /** The hub answers now. A write made without it would wait in a queue and look as if it were saved. */
  function isLive() {
    return s.connected && !s.stale;
  }

  // Recheck at commit too. Leadership, ownership or the player's squad can change with a menu open.
  const access = (uid) => assignmentAccess(s.op, s.store.uid, uid);
  /** @returns {Promise<boolean>} whether it wrote */
  const forMember = async (uid, field, write) => {
    if (!s?.op || !isMember(s.op, uid)) return false;
    if (!access(uid)[field]) {
      toast(NOT_YOURS);
      return false;
    }
    await write();
    return true;
  };
  const writeAssign = (uid, patch) => forMember(uid, "role" in patch ? "role" : "unit", () => s.store.setAssign(s.code, uid, patch));

  /** Gives someone a lead, null for none, and takes it from whoever has it. */
  const writeLead = (uid, lead) => forMember(uid, "lead", () => s.store.setLead(s.code, uid, lead, leadsToClear(s.op, uid, lead, pageNow())));

  const openInvite = createInvitePanel();
  const waiting = createWaitingPanel();
  const how = createHowPanel(share);
  const pick = createPickPanel(joinSquad);
  const switchTo = createSwitchPanel((uid) => {
    choose(uid, "link");
  });
  const roles = createRolePanel({ pick: assign, lead: giveLead, access });
  const person = createPersonCard({ redraw: () => render(), role: pickRole, show: (id) => go({ kind: "squad", id }) });
  const wake = createWake(resume, WAKE);
  const debriefPanel = createDebriefPanel(() => (s?.debrief ? { state: s.debrief, now: s.debrief.at, name: s.name } : null));
  const partyOrgs = createPartyOrgs({ site, redraw: () => render(), confirm: whoIsHere });
  $("party-pair").addEventListener("click", () => {
    if (!s?.op || !isLive() || s.bound || s.pressed || isHere(certain())) return;
    org.close();
    share();
  });
  const org = createOrgPanel({
    partyOrgs,
    isLive,
    redraw: () => render(),
    renames: () => renameAccess(s.op, s.store.uid),
    setOpName: (name) => s.store.setOpName(s.code, name),
    setUnit: (id, names) => s.store.setUnit(s.code, id, names),
    isMember: (uid) => isMember(s.op, uid),
    access,
    move: (uid, unit) => writeAssign(uid, movePatch(s.op, uid, unit, pageNow())),
    setRole: (uid, role) => writeAssign(uid, { role }),
    setLead: writeLead,
    offer,
    async end() {
      const { store, code, attendance } = s;
      const offline = Boolean(s.link.demo);
      const done = store.endOp(code, await attendance.last());
      attendance.ending(done);
      await done;
      forget(code, offline);
      // Only when the visitor is still here: they may have opened another op meanwhile, or gone on to their profile.
      if (s?.store === store && s.code === code && !s.background) leave();
    },
  });
  const updateHandBand = createHandBand({ take: takeOp, later: takeLater });
  /** Into the squad that is offered, or to the list of them. */
  const join = () => (s.offer?.unit ? joinSquad(s.offer.unit) : pick.open(s.op));
  const updateTopBar = createTopBar({
    selectView,
    go, share, stop, how: how.open, join, invite: () => openInvite(site, s.code, s.op), settings: openSettings,
    org: org.open, end: org.openEnd, debrief: debriefPanel.open,
  });
  const updateSquad = createSquadView({
    share, join,
    pickRole,
    card: person.open,
    claim: (uid) => (uid ? choose(uid, "row") : notYou()),
    pickRow() {
      s.pickingUntil = steadyNow() + PICKING_MS;
      render();
    },
    toggleBlock(id) {
      rememberOfOp(foldName(id), isOpen(id) ? "closed" : "open");
      render();
    },
  });
  const updateEchelon = createEchelonView({ go, card: person.open, join: joinSquad, pick: () => pick.open(s.op) });

  // ---- actions ----

  function address(view) {
    const { demo, unit } = s.link;
    // In the demo the scripted op needs no code in its address.
    return opHash({ demo, code: demo && s.code === s.store.code ? null : s.code, unit, view });
  }

  function go(view) {
    goTo(address(s.view), address(view), { location, history });
  }

  // Fleet is op-wide. Keep the squad we were inspecting, even if it isn't ours.
  // From a unit overview prefer our own squad in that unit, then its first squad.
  function selectView(name) {
    if (!s?.op) return;
    if (name === "fleet") {
      if (s.view.kind !== "fleet") go({ kind: "fleet" });
      return;
    }
    const { op, view, link } = s;
    const remembered = view.kind === "fleet" ? s.beforeFleet : view;
    const target = validView(op, remembered);
    if (settings.layout !== name) setLayout(name);
    if (view.kind === "squad") return;
    if (target?.kind === "squad") return go(target);
    const { squads } = opTree(op);
    const within = target?.kind === "platoon" ? squads.filter((squad) => squad.parent === target.id) : squads;
    const mine = unitOf(op, meUid());
    const squad = within.find(({ id }) => id === mine) ?? within.find(({ id }) => id === link.unit) ?? within[0] ?? squads[0];
    if (squad) go({ kind: "squad", id: squad.id });
  }

  // Esc goes up a level. While a dialog is open it is the dialog's, and in a field it is the edit's.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.repeat || event.defaultPrevented || !s?.op || s.background) return;
    if (document.querySelector("dialog[open]") || document.activeElement?.matches("input, textarea, select")) return;
    const up = upView(s.op, s.view);
    if (up) go(up.view);
  });

  async function change(action) {
    try {
      await action;
    } catch {
      toast("The hub did not accept that change.");
    }
  }

  /** `write()` begins the change; without a connection there is none, and a note says so. Settles with the write, and never fails. */
  async function changeLive(write) {
    if (isLive()) await change(write());
    else toast("No connection. Try again when the board is live.");
  }

  function assign(uid, patch) {
    changeLive(() => writeAssign(uid, patch));
  }

  function giveLead(uid, lead) {
    return changeLive(() => writeLead(uid, lead));
  }

  /** The only way "you" changes: `{ uid, by }` (see you.js), or null for nobody. What hung on the previous one is reset. */
  function setYou(you) {
    s.you = you;
    s.linkMe = null;
    s.myHp = undefined;
    s.placed = false;
    s.toldWhy = false;
    s.pickingUntil = 0;
    pick.close();
    switchTo.close();
    rememberOfOp("me", packYou(you));
  }

  const sayNoPick = () => toast(needsUpdate(own(s.op.roster, meUid())) ? NO_PICK.old : NO_PICK.elsewhere, LONG_NOTE_MS);

  /** Pressed by you, for yourself. */
  function joinSquad(unit) {
    if (!s.you) return;
    if (!access(s.you.uid).unit) {
      sayNoPick();
      return;
    }
    assign(s.you.uid, movePatch(s.op, s.you.uid, unit, pageNow()));
    if (isLive()) go({ kind: "squad", id: unit });
  }

  function pickRole(uid) {
    if (!s?.op || !access(uid).role) return;
    const view = members(s.op, pageNow()).find((member) => member.uid === uid);
    if (view) roles.open(view, s.op.meta.shape);
  }

  /** Starts the program on this PC with a link that asks it to join. Its record will carry the nonce, and that is how the page finds you. */
  function start(nonce, note = "") {
    s.pressed = null;
    s.asked = true;
    s.askedUntil = steadyNow() + EXPECT_FOR_MS;
    s.sharing = askToShare(s.sharing, steadyNow());
    s.watch.expect(true);
    const link = joinLink(s.code, nonce);
    if (s.store.simulateJoin) {
      s.store.simulateJoin(s.code, nonce);
      waiting.open(null, { note });
    } else {
      waiting.open(link, { failed: !launch(link), note });
    }
  }

  /** SHARE MY STATUS. With a nonce at hand the program starts at once; else the hub has to accept a new one first, and one press waits for that. */
  async function share() {
    if (!s?.op || s.pressed || isHere(certain())) return;
    const nonce = unseenNonce();
    if (nonce) {
      start(nonce);
      return;
    }
    if (!isLive()) {
      waiting.say(BOX.silent);
      return;
    }
    const mine = s;
    const press = (s.pressed = {});
    const isWaiting = () => s === mine && s.pressed === press && !mine.background;
    waiting.begin();
    const timer = setTimeout(() => {
      if (!isWaiting()) return;
      s.pressed = null;
      waiting.say(BOX.silent);
    }, PRESS_MS);
    try {
      const made = await makeNonce();
      if (isWaiting()) start(made);
    } catch (error) {
      if (!isWaiting()) return;
      s.pressed = null;
      if (error.reason === "no slot") start(null, BOX.noSlot);
      else {
        waiting.close();
        toast("The hub did not accept that change.");
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** Asks the program on this PC to leave the op. What says that it did is its record going away. */
  function stop() {
    const { store, code } = s;
    if (store.simulateLeave) store.simulateLeave(code);
    else if (!launch(LEAVE_LINK)) {
      toast(NEWS["no answer"], LONG_NOTE_MS);
      return;
    }
    s.sharing = askToLeave(s.sharing, steadyNow());
    render();
    announce("Leaving…");
  }

  /** `record`: what the op says about you, see sharing.js. The page's own time: the hub's stands still without a connection. */
  function followSharing(record) {
    const { state, news } = stepSharing(s.sharing, { uid: meUid(), record, connected: isLive(), now: steadyNow() });
    s.sharing = state;
    if (news === "left") {
      // A note that it did not answer is out of date now.
      toast("");
      announce(NOTICES.left);
    } else if (news) toast(NEWS[news], LONG_NOTE_MS);
  }

  // ---- who you are ----

  /**
   * The op as the hub has it now, with the slow record of every member, or null when that cannot be had. Who somebody is, and whom
   * the op may go to, is decided on this and on nothing less. The page goes on from it.
   */
  async function sure() {
    const mine = s;
    const raw = await mine.watch.confirm().catch(() => null);
    if (s !== mine || !s.op || !raw?.whole) return null;
    const op = cleanOp(raw);
    if (!op.exists) return null;
    s.op = op;
    return op;
  }

  /** The same, with the names that everyone in it carries remembered; null also while the board is not live. For an invite from the party. */
  async function whoIsHere() {
    const op = await sure();
    if (!op || !isLive()) return null;
    rememberNames(pageNow());
    return op;
  }

  /**
   * What the page has to know every member by their slow record for, or null: the op may change hands, or it looks for its player.
   * With each new reason the hub is asked anew who is there. Nothing here may come from a member's record: anybody can write one, and
   * what is loaded would change it.
   */
  function needsEveryone() {
    if (org.isOpen()) return "org";
    if (isOffered() && !recallInTab(laterKey())) return "offer";
    return s.asked && steadyNow() < s.askedUntil ? "player" : null;
  }

  /**
   * Whose slow record may say that they are this page's player: whoever the page took for that before, and until then whoever has its
   * nonce in the brief record. Once the nonce has had its owner nobody else is looked at for it.
   */
  function candidates() {
    const kept = keptNonce();
    if (!kept) return [];
    return kept.owner ? [kept.owner] : Object.keys(s.op.briefs).filter((uid) => s.op.briefs[uid].jn === kept.nonce);
  }

  /**
   * The nonce of this page's links in this op, `{ nonce, seen, owner }`, or null. It is kept in the browser and read anew each time,
   * as another tab may have changed it. `seen`: a record has carried it, so everyone can know it and no link gets it any more.
   * `owner`: the record the page took for its player's by it; whoever else carries it copied it.
   */
  function keptNonce() {
    try {
      const { nonce, seen, owner } = JSON.parse(recallFresh(key("nonce")));
      return isOwnNonce(nonce) ? { nonce, seen: seen === true, owner: typeof owner === "string" ? owner : null } : null;
    } catch {
      return null;
    }
  }
  const keepNonce = (kept) => rememberOfOp("nonce", kept && JSON.stringify(kept));
  /** Whether the op shows that this page made the nonce. A claim stays for as long as its op lives. */
  const isClaimed = (nonce) => pageOfNonce(s.op, nonce) === s.store.uid;
  /** The nonce a link may have, or null. Right after the hub has accepted its claim the op may not show that yet. */
  function unseenNonce() {
    const kept = keptNonce();
    return kept && !kept.seen && !membersWithNonce(s.op, kept.nonce).length && (kept.nonce === s.claimed || isClaimed(kept.nonce)) ? kept.nonce : null;
  }

  /**
   * A new nonce, claimed on the hub before anybody sees it. Fails when the hub refuses, when another op is open by then, or with the
   * `reason` "no slot" when this browser has no claims left.
   */
  function makeNonce() {
    const mine = s;
    const tryOut = async () => {
      const refused = new Set();
      for (let left = CLAIM_TRIES - 1; ; left -= 1) {
        const slot = freeSlot(mine.op?.claimSlots.get(mine.store.uid) ?? new Set(), mine.slots, refused);
        if (slot === null) throw Object.assign(new Error("no slot is left"), { reason: "no slot" });
        const nonce = newNonce(crypto.getRandomValues(new Uint32Array(16)));
        try {
          await mine.store.claim(mine.code, nonce, slot);
        } catch (error) {
          refused.add(slot);
          if (left && s === mine) continue;
          throw error;
        }
        mine.slots.add(slot);
        if (s !== mine) throw new Error("the op was left");
        s.claimed = nonce;
        keepNonce({ nonce, seen: false, owner: null });
        return nonce;
      }
    };
    mine.making ??= tryOut().finally(() => { mine.making = null; });
    return mine.making;
  }

  /** Gives the nonce up: only a record with the next one can become the page's player by itself. */
  function giveUpNonce() {
    const had = keptNonce();
    keepNonce(null);
    s.claimed = null;
    s.asked = false;
    // Made now, so that the next press can start the program at once. When it fails, that press tries again.
    if (had && isLive()) makeNonce().catch(() => {});
  }

  /** The player this page acts for, as far as the hub's answers are in. */
  const certain = () => (s.bound ? null : pinned(s.op, s.store.uid));

  // Only the page that made this player's join link can colour their HUD.
  // A callsign selected through THIS IS ME or a copied address never suffices.
  function syncOverlayPreferences(uid) {
    if (!s.store.setOverlayPreferences || !isLive()) return;
    const nonce = s.op.roster[uid].jn;
    const theme = settings.theme;
    const showSelf = settings.showSelf === true;
    const last = s.hud;
    if (last?.nonce === nonce && last.theme === theme && last.showSelf === showSelf && (!last.retry || steadyNow() < last.retry)) return;
    const sent = (s.hud = { nonce, theme, showSelf });
    s.store.setOverlayPreferences(s.code, nonce, theme, showSelf).catch(() => {
      // A failed cosmetic write should never interrupt the player or flood the hub.
      sent.retry = steadyNow() + 30_000;
    });
  }
  const isHere = (uid) => members(s.op, pageNow()).some((view) => view.uid === uid && view.level !== "offline");

  /** Whether the op shows that this page acts for that player, null for nobody. */
  const showsPin = (uid) => Boolean(s.op) && (own(s.op.pages, s.store.uid) ?? null) === uid;

  /**
   * Says on the hub whom this page acts for, null for nobody. Meanwhile `s.bound` is `{ uid, settled }`, `settled` once the hub has
   * taken it. Until the op shows it, what the op says about whom the page acts for is out of date.
   */
  async function bind(uid) {
    const mine = s;
    const bound = (s.bound = { uid, settled: false });
    const kept = keptNonce();
    if (uid && kept && s.op.roster[uid]?.jn === kept.nonce) keepNonce({ ...kept, seen: true, owner: uid });
    try {
      await s.store.setPage(s.code, uid);
    } catch {
      if (s !== mine) return;
      // A refusal is news only while the op is there. An op that has ended refuses everything, and the page may be told of
      // the end after the no. What it listens to cannot say which it is, so it asks the hub, and does nothing for an op that is gone.
      const over = !s.op || await s.store.ended(s.code).catch(() => false);
      if (s !== mine || over || !s.op) return;
      s.bound = null;
      // Whom it would have been for is not certain, and neither is anyone else with that nonce.
      if (uid) giveUpNonce();
      toast("The hub did not accept that change.");
      render();
      return;
    }
    if (s !== mine || s.bound !== bound) return;
    bound.settled = true;
    if (showsPin(uid)) s.bound = null;
    render();
  }

  /** A row or a link that you say is you. When they joined by this page's link the page acts for them; else it is a mark for the eye. */
  function choose(uid, by) {
    const joined = isMember(s.op, uid) && !s.op.roster[uid].brief && pageOfNonce(s.op, s.op.roster[uid].jn) === s.store.uid;
    const instead = certain();
    if ((joined || instead) && !isLive()) {
      toast("No connection. Try again when the board is live.");
      return;
    }
    s.asked = false;
    setYou(joined ? null : { uid, by });
    const kept = keptNonce();
    // Somebody else has the nonce the page goes by now: it must not come back to them.
    if (joined && kept && s.op.roster[uid].jn !== kept.nonce && membersWithNonce(s.op, kept.nonce).length) giveUpNonce();
    if (joined) bind(uid);
    // Whoever the page acts for now is not you, then.
    else if (instead) letGo();
    render();
  }

  /** The page acts for nobody any more, and not again for whoever that was. */
  function letGo() {
    if (own(s.op.pages, s.store.uid)) bind(null);
    giveUpNonce();
  }

  function notYou() {
    if (own(s.op.pages, s.store.uid) && !isLive()) {
      toast("No connection. Try again when the board is live.");
      return;
    }
    setYou(null);
    letGo();
    render();
  }

  /**
   * Whom the page acts for from now on: the first record with its nonce, as nobody can copy that before it is there to be read. Each
   * nonce is good for one, so whoever is left with it later is passed over. It goes by the op as it is shown now: without the claim
   * in it the page does nothing, whatever it remembers.
   */
  function meetNonce(isSure = false) {
    const kept = keptNonce();
    if (!kept || !isClaimed(kept.nonce)) return;
    // Never by a brief record.
    const records = membersWithNonce(s.op, kept.nonce).filter((uid) => !s.op.roster[uid].brief);
    if (!records.length) return;
    const uid = certain();
    const owner = records.includes(uid) ? uid : kept.owner;
    if (!kept.seen || owner !== kept.owner) keepNonce({ ...kept, seen: true, owner });
    if (uid && uid === owner) return;
    if (!isLive()) return;
    const known = records.includes(owner) ? [owner] : owner ? [] : records;
    if (!known.length) return;
    if (!isSure) {
      lookForPlayer();
      return;
    }
    if (known.length === 1) bind(known[0]);
    if (known.length > 1) {
      giveUpNonce();
      s.unclear = true;
    }
  }

  /** Somebody carries the page's nonce. Whoever else does may not be loaded, so everyone is, and then it is decided. */
  async function lookForPlayer() {
    if (s.meeting || steadyNow() < s.meetAgainAt) return;
    const mine = s;
    s.meeting = true;
    const op = await sure();
    if (s !== mine) return;
    s.meeting = false;
    const nonce = keptNonce()?.nonce;
    if (op && !s.bound) meetNonce(true);
    // Not decided: neither is anybody bound nor the nonce given up.
    if (!s.bound && keptNonce()?.nonce === nonce) s.meetAgainAt = steadyNow() + MEET_AGAIN_MS;
    if (op) render();
  }

  /** You are the player this page acts for. */
  function recognise() {
    if (!s.bound) meetNonce();
    if (s.bound) return;
    const uid = certain();
    // Their slow record is still to come, and says whether it is so.
    if (own(s.op.roster, own(s.op.pages, s.store.uid))?.brief) return;
    if (!uid) {
      // With the record gone they have left, and the page goes on saying that; otherwise it acts for nobody any more.
      if (s.you?.by === "pin" && isMember(s.op, s.you.uid)) setYou(null);
      return;
    }
    if (s.you?.by !== "pin" || s.you.uid !== uid) setYou({ uid, by: "pin" });
    syncOverlayPreferences(uid);
    if (s.asked && isHere(uid)) {
      s.asked = false;
      s.watch.expect(false);
      waiting.close();
    }
  }

  // ---- the op changes hands ----

  const isOwner = () => Boolean(s.store.uid) && s.store.uid === s.op.meta.by;
  const isOffered = () => Boolean(s.op.meta.offer) && s.op.meta.offer === s.store.uid && !isOwner();
  // The scripted ops share one code.
  const laterKey = () => key(`later${s.link.demo ? `.${s.link.demo}` : ""}`);

  /**
   * What a page says after a hand-over comes from whose the op was and is, and from nothing else. While it takes one itself, what
   * the op shows may still be taken back.
   */
  function followOwner() {
    if (s.taking) return;
    const page = s.store.uid;
    const { by } = s.op.meta;
    const was = s.owner;
    s.owner = by;
    if (was === null || was === by || !page) return;
    if (by === page) toast("This op is yours now.", LONG_NOTE_MS);
    if (was === page) toast(`You handed the op to ${pageName(s.op, by) ?? "another browser"}.`, LONG_NOTE_MS);
  }

  function drawHandBand() {
    const { by } = s.op.meta;
    const mine = isOffered();
    s.offerSure = mine && (s.offerSure || s.op.isWhole);
    // Withdrawn or taken: the next offer is a new one.
    if (!mine && !s.taking && recallInTab(laterKey())) rememberInTab(laterKey(), "");
    updateHandBand(mine && s.offerSure && !recallInTab(laterKey()) ? { from: pageName(s.op, by), busy: Boolean(s.taking) } : null);
  }

  /**
   * Offers the op to the page that acts for this player, once more looked at with everyone's record; null withdraws an offer.
   * `isWanted` is asked right before the offer is written: it may have been called off meanwhile.
   */
  async function offer(page, uid, isWanted) {
    if (page !== null) {
      const op = await sure();
      if (!op || !isLive()) throw Object.assign(new Error("who is here is not certain"), { reason: "unsure" });
      rememberNames(pageNow());
      const view = members(op, pageNow()).find((member) => member.uid === uid);
      if (!isOwner() || !view || takerOf(op, view, aloneNames(op.roster, s.names)) !== page) throw new Error("they cannot have it any more");
      if (!isWanted()) return;
    }
    await s.store.setOffer(s.code, page);
  }

  async function takeOp() {
    if (s.taking) return;
    if (!isLive()) {
      toast("No connection. Try again when the board is live.");
      return;
    }
    const mine = s;
    const taking = (s.taking = { settled: false, owner: s.store.uid });
    const op = await sure();
    if (s !== mine) return;
    if (!op || !isLive() || !isOffered()) {
      s.taking = null;
      if (s.op && (!op || !isLive())) toast("No connection. Try again when the board is live.");
      render();
      return;
    }
    try {
      await s.store.takeOp(s.code);
    } catch {
      if (s !== mine) return; // another op is open by now
      taking.owner = s.owner;
      toast("The hub did not accept that change.", LONG_NOTE_MS);
    }
    if (s !== mine) return;
    taking.settled = true;
    if (s.op?.meta.by === taking.owner) s.taking = null;
    render();
  }

  function takeLater() {
    rememberInTab(laterKey(), "yes");
    render();
  }

  /** The address named a member: for display only, and never instead of someone else without asking. */
  function heedLink() {
    if (!s.linkMe) return;
    const uid = s.linkMe;
    // Whether they are this page's player is in their slow record.
    if (own(s.op.roster, uid)?.brief) return;
    const says = linkSays(s.op, s.you, uid);
    if (says === "wait" || (says === "ask" && org.isOpen())) return;
    s.linkMe = null;
    if (says === "mark") setYou({ uid, by: "link" });
    if (says === "ask") switchTo.open(uid, s.op.roster[uid].handle);
  }

  /** You have no squad yet: placed by your invite, asked once, or offered a button. Only a nonce match leads to a write here. */
  function place(everyone) {
    if (!isLive()) return;
    // Whoever is not among the members shown has nothing to be placed.
    if (!everyone.some(({ uid }) => uid === meUid())) {
      s.offer = null;
      return;
    }
    const asked = `${key("asked")}${s.link.demo ? `.${s.link.demo}` : ""}`;
    const { act, unit } = placement(s.op, s.you, s.link.unit, { placed: s.placed, asked: Boolean(recallInTab(asked)) });
    const mayPick = access(meUid()).unit;
    s.offer = act === "offer" || act === "ask" || (act === "assign" && !mayPick) ? { unit } : null;
    // No question opens over another dialog: it is asked once that is closed. Nor to someone who has gone away.
    const waits = document.querySelector("dialog[open]") || everyone.find(({ uid }) => uid === meUid()).level === "offline";
    if (act === "none" || act === "offer" || (act === "ask" && waits)) return;
    if (!mayPick) {
      // Said once. They are not placed: it is done as soon as they can.
      if (!s.toldWhy) sayNoPick();
      s.toldWhy = true;
      return;
    }
    s.placed = true;
    if (act === "assign") assign(s.you.uid, movePatch(s.op, s.you.uid, unit, pageNow()));
    else if (onceInTab(asked)) pick.open(s.op);
  }

  // ---- the debrief: what this browser saw, whatever view was open ----

  // The scripted ops share one code.
  const debriefKey = () => key(`debrief${s.link.demo ? `.${s.link.demo}` : ""}`);

  /** Who showed up is counted beside it, see attendance-log.js. */
  const attendanceKey = () => key("attendance");

  /** What this tab has kept of this op, else what the browser has, if anything. The scripted ops are for one tab. */
  function loadDebrief() {
    if (s.debrief) return;
    s.debrief = readDebrief(recallInTab(debriefKey())) ?? (s.link.demo ? null : debriefCopy(s.code, pageNow()));
    if (s.debrief) s.name = cleanText(s.debrief.name);
  }

  function watchForDebrief(now) {
    loadDebrief();
    s.since ??= now;
    s.debrief = debriefStep(s.debrief ?? newDebrief(now), s.op, now);
    s.name = s.op.meta.name;
    if (steadyNow() - s.keptAt >= KEEP_MS) keepDebrief();
    debriefPanel.update();
  }

  function keepDebrief() {
    if (!s?.op || !s.debrief) return;
    s.keptAt = steadyNow();
    const count = s.attendance.text();
    if (count) rememberInTab(attendanceKey(), count);
    const text = JSON.stringify({ ...s.debrief, name: s.name });
    rememberInTab(debriefKey(), text);
    if (!s.link.demo && isKeeping) keepDebriefCopy(s.code, text, s.clock.isSure() ? pageNow() : null);
  }

  document.addEventListener("visibilitychange", () => { if (document.hidden) keepDebrief(); });
  addEventListener("pagehide", () => {
    keepDebrief();
    s?.attendance.leave();
  });

  /**
   * Takes out the status of whoever has not been heard from for a day: their program ended without leaving the op. Once for each, and
   * nobody is told what came of it. `now` is the hub's time, and should it be off here, the hub goes by its own clock and says no.
   */
  function sweep(now) {
    if (!isLive()) return;
    for (const uid of oldStatuses(s.op, now)) {
      const status = `${uid} ${s.op.roster[uid].seen}`;
      if (s.swept.has(status)) continue;
      s.swept.add(status);
      s.store.clearStatus(s.code, uid).catch(() => {});
    }
  }

  // ---- drawing ----

  // The squad in view starts open and every other block folded, so a squad's fold is remembered apart for the two.
  const inView = (id) => id === s.view.id;
  const foldName = (id) => `${inView(id) ? "fold" : "beside"}.${id}`;
  const isOpen = (id) => (recall(key(foldName(id))) ?? (inView(id) ? "open" : "closed")) === "open";

  /** The other squads of the same platoon; none in a squad op. */
  function sisters(view) {
    const { parent } = s.op.units[view.id];
    return parent ? opTree(s.op).squads.filter((squad) => squad.parent === parent && squad.id !== view.id) : [];
  }

  function rowsOf(views, me, now) {
    return views.map((view) => ({
      uid: view.uid, view, you: view === me,
      // An unknown heart rate is a flat line, whatever came before it.
      trace: tracePoints(view.hr === undefined ? [] : s.pulses[view.uid] ?? [], now),
      withYou: view !== me && Boolean(me?.live) && view.live && withYou(me, view),
      sameArea: view !== me && Boolean(me?.live) && view.live && sameArea(me, view),
      otherShard: Boolean(me?.live) && view.live && otherShard(me, view),
    }));
  }

  function drawSquad(view, everyone, me, offer, now) {
    // Only the alert recipients are needed while the board is out of sight.
    if (s.background) return everyone.filter((member) => member.unit === view.id);
    const { layout } = settings;
    // The board has you in your own panel; among the numbers you are one of the squad.
    const listed = (views) => (layout === "vitals" ? views : views.filter((member) => member !== me));
    const block = (id, name, title, views, chip) => ({
      id, name, title, views, strength: strength(views), ...rowsDrawn(listed(views)), open: isOpen(id), readiness: chip, alert: chip ? shipAlert(views, everyone, meUid()) : "",
    });
    /** Whoever needs attention comes first, and so is in it. */
    function rowsDrawn(views) {
      const sorted = sortSquad(views.map((view) => ({ view }))).map(({ view }) => view);
      return { rows: rowsOf(sorted.slice(0, ROWS_DRAWN), me, now), leftOut: Math.max(0, sorted.length - ROWS_DRAWN) };
    }
    const squadBlock = ({ id, name, title }) => {
      const views = everyone.filter((member) => member.unit === id);
      return block(id, name, title, views, readiness(views, everyone, now));
    };
    const blocks = [s.op.units[view.id], ...sisters(view)].map(squadBlock);
    const inSquad = blocks[0].views;
    const loose = everyone.filter((member) => member.unit === null);
    if (loose.some((member) => member !== me)) blocks.push(block(UNASSIGNED, "Unassigned", "", loose, null));
    updateSquad({
      me: me && { ...rowsOf([me], null, now)[0], quantum: s.stale ? null : ownQuantum(me, everyone, now) },
      phase: s.sharing.phase, offer, picking: !me && s.pickingUntil > steadyNow(), blocks, layout,
      mission: mission(inSquad, { meUid: meUid() }), ride: ride(inSquad, everyone, meUid(), now), now,
    });
    return inSquad;
  }

  function drawEchelon({ kind, id }, joining, now, everyone) {
    const summary = {
      company: () => companySummary(s.op, now, meUid(), everyone), platoon: () => platoonSummary(s.op, id, now, meUid(), everyone), fleet: () => fleetSummary(s.op, now, everyone),
    }[kind]();
    if (!s.background) updateEchelon({ kind, summary, op: s.op, me: meUid(), joining });
    return summary.views;
  }

  /** The blocks under the squad in view that are unfolded, null for the members without a squad; none in the other views. */
  function unfolded(view) {
    if (view.kind !== "squad") return [];
    return [...sisters(view).map(({ id }) => id).filter(isOpen), ...(isOpen(UNASSIGNED) ? [null] : [])];
  }

  /** The slow records to load. ORG has a line for everyone, with why they are not in game and whether the op can be handed to them. */
  const detail = (view, now) => detailInterest(s.op, view, meUid(), now, {
    openSquads: unfolded(view), person: person.uid(), everyone: org.isOpen(),
    // Whom this page says it acts for, whom the address names, and whoever may get the op: a note will name them.
    also: [own(s.op.pages, s.store.uid), ...candidates(), s.linkMe, isOwner() ? own(s.op.pages, s.op.meta.offer) : null],
  });

  /** The fast records to load: the view's, those of every unfolded block, and the ship's pilot, who may be in
   * another squad; and that of whoever's card is open. */
  function interest(view, now) {
    const uid = person.uid();
    const drawn = viewInterest(view, now);
    return isMember(s.op, uid) && !drawn.includes(uid) ? [...drawn, uid].sort() : drawn;
  }

  /** Beside the view's own, the pilots of its squads' ships: they may be in another squad, and they say when it is under fire. */
  function viewInterest(view, now) {
    if (view.kind === "fleet") return [...new Set([...vitalsInterest(s.op, view, meUid()), ...fleetInterest(s.op, now)])].sort();
    const beside = view.kind === "squad" ? sisters(view).map(({ id }) => id) : [];
    const shown = view.kind === "squad" ? [view.id, ...beside] : opTree(s.op).squads.filter(({ parent }) => view.kind === "company" || parent === view.id).map(({ id }) => id);
    const uids = vitalsInterest(s.op, view, meUid(), unfolded(view));
    return [...new Set([...uids, ...rideInterest(s.op, shown, meUid(), now)])].sort();
  }

  /**
   * The clock of this device went ahead by more than a minute: most likely it slept, and what the board shows is old by that much. So it
   * stands still at that time, where nobody looks current any more, and connects anew: then it knows what time it is.
   */
  function heedSleep() {
    const now = serverNow();
    if (s.clock.isSure() || s.isAsleep) return;
    s.isAsleep = true;
    s.frozenAt = now;
    s.stale = true;
    wake.stop();
    s.watch.reconnect().catch(() => {});
  }

  function render() {
    if (!s?.op) return;
    heedSleep();
    const now = pageNow();
    const { op, link } = s;
    const everyone = members(op, now, now, s.seats);
    if (isLive() && !link.demo) {
      s.seats = trackSeats(s.seats, everyone, now);
      const saved = JSON.stringify([...s.seats]);
      if (saved !== s.lastSeats) {
        rememberInTab(key("seats"), saved);
        s.lastSeats = saved;
      }
    }
    for (const member of everyone) member.canEditRole = access(member.uid).role;
    recognise();
    if (!s.background) {
      if (s.unclear && !org.isOpen()) {
        s.unclear = false;
        waiting.say(BOX.unclear);
      }
      heedLink();
      place(everyone);
    }
    followSharing(recordOf(op, everyone, meUid()));
    const me = everyone.find(({ uid }) => uid === meUid()) ?? null;
    const view = validView(op, link.view) ?? defaultView(op, meUid(), link.unit);
    if (view.kind !== "fleet") s.beforeFleet = view;
    s.view = view;
    const offer = !s.offer || me?.level === "offline" ? "" : s.offer.unit ? `Join ${op.units[s.offer.unit].name}` : "Pick your squad";
    const isCreator = isOwner();
    followOwner();
    rememberNames(now);
    // What the page has was true for the reason before.
    if (s.watch.setWhole(needsEveryone()) === false) s.op.isWhole = false;
    s.watch.setDetail(detail(view, now));
    s.watch.setInterest(interest(view, now));
    // Built anew from who is live, so nobody who left keeps a trace.
    s.pulses = Object.fromEntries(everyone.filter(({ live, hasVitals }) => live && hasVitals)
      .map(({ uid, hr }) => [uid, pushSample(s.pulses[uid] ?? [], hr, now)]));

    if (!s.background) {
      showScreen("board");
      $("strip").hidden = view.kind !== "squad";
      $("op-summary").hidden = view.kind === "squad";
      $("view-squad").hidden = view.kind !== "squad";
      $("view-echelon").hidden = view.kind === "squad";
    }
    const shown = view.kind === "squad" ? drawSquad(view, everyone, me, offer, now) : drawEchelon(view, Boolean(offer), now, everyone);
    note(view, isCreator);
    // Keep alerts and the record running during a visit to the org or profile.
    // Don't take over the page, its title or its focus on the next live update.
    sounds(everyone, me, shown);
    // What is kept goes by the hub's time only.
    if (s.clock.isSure()) {
      s.attendance.look(op);
      watchForDebrief(now);
      sweep(now);
    }
    if (s.background) return;
    const common = shards(shown).common;
    updateTopBar({
      name: op.meta.name, tag: op.meta.ot ?? "", code: s.code, trail: trail(op, view), up: upView(op, view), topOfOp: topView(op), topHref: address(topView(op)), companyNamed: op.meta.shape === "company" && Boolean(op.meta.name),
      shard: common, server: serverRate(everyone, me, common), ping: ownPing(me), strength: strength(shown), stale: s.refused ? "refused" : s.stale ? "lost" : "",
      own: view.kind === "squad" ? null : me,
      activeView: view.kind === "squad" ? settings.layout : view.kind === "fleet" ? "fleet" : "",
      phase: s.sharing.phase, creator: isCreator, how: !me, offer,
    });
    if (me) how.close();
    else if (view.kind !== "squad" && !isCreator) explain();
    drawHandBand();
    partyOrgs.update(s, org.isOpen());
    org.update(op, now, isCreator, s.names);
    roles.update(everyone);
    drawPerson(everyone, me, view, now);
  }

  /** Who carried which name in this op, for handing it over. Every page keeps it, as an op can change hands. */
  function rememberNames(now) {
    const next = stepNames(s.names, s.op.roster, now, !s.looked);
    s.looked = true;
    const isKnown = next === s.names;
    if (isKnown && forgetNames(next, s.op.ghosts) === next) return;
    s.names = forgetNames(isKnown ? next : mergeNames(next, readNames(recallFresh(key("names")))), s.op.ghosts);
    rememberOfOp("names", JSON.stringify(s.names));
  }

  /** Keeps this op for the home page. Written only when something about it changes. */
  function note(view, mine) {
    const { demo } = s.link;
    const op = { code: s.code, name: s.op.meta.name, shape: s.op.meta.shape, mine, at: s.openedAt, view: packView(view), ...(demo && { demo }) };
    const text = JSON.stringify(op);
    if (text === s.noted || !isKeeping) return;
    s.noted = text;
    keep(op, Boolean(demo));
  }

  function drawPerson(everyone, me, view, now) {
    const uid = person.uid();
    if (!uid) return;
    const member = everyone.find((each) => each.uid === uid);
    if (!member) {
      person.gone(!isMember(s.op, uid));
      return;
    }
    const [row] = rowsOf([member], me, now);
    person.update(personCard({ op: s.op, everyone, row, meUid: meUid(), now }), member, view.kind === "squad" ? view.id : null);
  }

  /** The platoon and company views have no panel with the steps, so whoever comes to one for the first time gets them once. */
  function explain() {
    if (s.you || s.linkMe || recall(EXPLAINED) || document.querySelector("dialog[open]")) return;
    remember(EXPLAINED, "yes");
    how.open();
  }

  /** The tones follow your own squad; for someone who only watches, the view. */
  function sounds(everyone, me, shown) {
    const squad = me ? everyone.filter(({ unit, uid }) => uid === me.uid || (unit !== null && unit === me.unit)) : shown;
    const heard = new Set(squad.map(({ uid }) => uid));
    const news = alerts(s.levels, everyone.map((view) => ({ uid: view.uid, view })));
    s.levels = news.levels;
    /** A record that flips up and down is one tone, and then none for a while. */
    const isDue = (kind) => (uid) => {
      const key = `${kind} ${uid}`;
      if (!heard.has(uid) || steadyNow() - (s.toned.get(key) ?? -Infinity) < TONE_REST_MS) return false;
      s.toned.set(key, steadyNow());
      return true;
    };
    const due = news.down.filter(isDue("down"));
    const down = everyone.filter(({ uid }) => due.includes(uid));
    const low = news.low.filter(isDue("low"));
    if (down.length) {
      announce(`${down.map(({ handle }) => handle).join(", ")} down`);
      sound.playDown();
    } else if (low.length) {
      sound.playLow();
    }
    // For whoever the page shows as you, however it came to: the voice writes nothing and is nobody else's.
    if (me?.live && me.hp !== undefined) {
      const standing = me.level !== "down" && me.level !== "dead";
      if (settings.alert && standing && lowHealthAlert(s.myHp, me.hp, settings.threshold)) sound.playVoice();
      s.myHp = me.hp;
    }
  }

  // ---- the store's news ----

  function resume() {
    s.frozenAt = null;
    s.stale = false;
    render();
  }

  /** The wait is over and there is still no op: say what it is waiting for. */
  function showWaiting() {
    showMessage(s.connected ? MESSAGES.connecting : MESSAGES.unreachable, { retry: true });
  }

  function onStatus({ offset, connected, problem }) {
    const dropped = s.connected && !connected;
    const back = !s.connected && connected;
    // The library measures it anew with each connection.
    s.clock.told(offset, back);
    if (s.clock.isSure()) s.isAsleep = false;
    s.connected = connected;
    if (problem && !s.op && !s.background) {
      clearTimeout(s.slow);
      showMessage(MESSAGES[problem], { retry: problem !== "unconfigured" });
    } else if (s.slowPassed && !s.answered) {
      showWaiting();
    }
    if (dropped && s.op) {
      // Time stands still on the page until data flows again.
      wake.stop();
      s.frozenAt ??= serverNow();
      s.stale = true;
      render();
    }
    if (problem === "refused" && s.op && !s.refused) {
      // What the hub has refused once does not come back by itself: this stays until the page is loaded anew.
      wake.stop();
      s.refused = true;
      s.frozenAt ??= serverNow();
      s.stale = true;
      render();
    }
    // Fresh data normally ends the frozen state; this covers an op where nothing has changed.
    if (back && s.stale && !s.refused) wake.back();
  }

  function onChange(raw) {
    clearTimeout(s.slow);
    s.answered = true;
    const op = cleanOp(raw);
    if (!op.exists) {
      // An op this page has seen can only be gone because it was ended.
      const ended = raw.ended || s.op || s.gone;
      s.attendance.stop(Boolean(ended));
      keepDebrief();
      forget(s.code, Boolean(s.link.demo));
      if (ended && !s.link.demo) rememberInTab(key("seats"), "");
      s.op = null;
      if ($("board-signup").open) $("board-signup").close();
      partyOrgs.reset();
      followSharing("ended");
      s.gone = Boolean(ended);
      if (ended) loadDebrief();
      // A debrief that is open stays, and the message has a button for it: it is all that is left of the op.
      org.close();
      waiting.close();
      how.close();
      pick.close();
      roles.close();
      person.close();
      switchTo.close();
      if ($("invite").open) $("invite").close();
      if (!s.background) showMessage(ended ? MESSAGES.ended : MESSAGES.missing, { retry: !ended, debrief: Boolean(ended && s.debrief) });
      return;
    }
    const first = !s.op;
    s.op = op;
    // The hub has taken the binding, and the op shows it. Until then the op may be older: a part that goes empty is held back.
    if (s.bound?.settled && showsPin(s.bound.uid)) s.bound = null;
    // This is newer than the hub's answer.
    if (s.taking?.settled) s.taking = null;
    // While disconnected, this can only be the viewer's own queued change: time stays frozen.
    if (s.stale && s.connected && !s.refused) wake.data();
    render();
    if (first && s.invite) openInvite(site, s.code, s.op);
    s.invite = false;
  }

  // ---- opening and closing ----

  /** Takes who the address says you are out of it, so that a copied address does not make others you. */
  function adopt(link) {
    s.link = link;
    if (!link.me) return;
    s.linkMe = link.me;
    history.replaceState(null, "", address(link.view));
  }

  function closePanels() {
    org.reset();
    partyOrgs.reset();
    for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  }

  return {
    /** Leave the live board running behind an org or profile. The address names the actual view, never a player. */
    background() {
      if (!s?.op && !s?.background) return null;
      if (!s.background) {
        s.background = true;
        s.pressed = null;
        // From there they may sign out or leave the org, and then the hub takes nothing more of the record.
        keepDebrief();
        s.attendance.leave();
        closePanels();
      }
      return address(s.view);
    },
    /** They have signed out or deleted their account, and the page is about to load anew: nothing of any op stays in this browser, but for what this tab has of the open one. */
    forgetAll() {
      isKeeping = false;
      dropEveryOp(s?.code ?? null);
    },
    /**
     * Before a step after which the hub takes nothing more of this player's record of the op: writes it once more. Settles when that
     * has been answered, and after two seconds at the latest; at once without an op. Never fails.
     */
    async settle() {
      if (!s?.op) return;
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(resolve, LAST_MS); });
      try {
        await Promise.race([s.attendance.leave(), late]);
      } catch {
        // The step goes on, whatever came of the record.
      } finally {
        clearTimeout(timer);
      }
    },
    /** Shows an op, or another view of the one that is open. `invite`: open the invite panel once it is there. */
    open(store, link, { invite = false } = {}) {
      const code = link.code ?? store.code;
      if (s && s.store === store && s.code === code) {
        s.background = false;
        org.putBack();
        adopt(link);
        if (s.gone) showMessage(MESSAGES.ended, { retry: false, debrief: Boolean(s.debrief) });
        else render();
        scrollTo(0, 0);
        return;
      }
      this.close();
      s = {
        store, code, link, invite, background: false,
        seats: readSeats(link.demo ? null : recallInTab(`vt.seats.${code}`)),
        op: null, view: null, beforeFleet: null, gone: false,
        you: null,         // `{ uid, by }`, see you.js
        hud: null,         // last preferences sent for this op's join link
        claimed: null,     // the nonce this page has just claimed: the op may not show that yet
        making: null,      // the claim that is under way
        slots: new Set(),  // what it has used of its slots for claims: the op may not show that yet
        pressed: null,     // the press of SHARE MY STATUS that waits for the hub
        askedUntil: 0,     // how long the page loads everyone to find who answers
        asked: false,      // SHARE MY STATUS was pressed and nobody has answered yet
        bound: null,       // the page is saying on the hub whom it acts for, `{ uid, settled }`: the hub has taken it, the op does not show it yet
        meeting: false,    // somebody carries its nonce, and it is finding out who else is in the op
        meetAgainAt: 0,    // when it may try that again after it failed
        offerSure: false,  // the op is offered to this page, and it has had everyone's record since
        unclear: false,    // the page could not tell its player from a copy, and that is still to be said
        owner: null,       // whose the op was when the page last looked, see followOwner
        taking: null,      // the op is being taken: `{ settled, owner }`, and whose it will be
        names: null,       // see names.js
        looked: false,     // the page has seen the op
        swept: new Set(),  // the old status that this page has asked the hub to remove, see sweep
        linkMe: null,      // a uid the address named, until that member is in the op
        placed: false,     // you have been put in a squad or asked for one
        toldWhy: false,    // you have been told why this page cannot put you in one
        offer: null,       // `{ unit }`: the button for getting into a squad
        sharing: newSharing(), // see sharing.js
        pickingUntil: 0,   // the rows show THIS IS ME until then
        levels: {},        // last live level per member, for the alerts
        pulses: {},        // the last minute of heart rate per live member
        myHp: undefined,   // your last known health, for your own alert
        clock: steadyTime(), // the hub's time, see timing.js
        connected: false,
        slowPassed: false, // the first wait is over
        answered: false,   // the hub has said whether there is such an op
        frozenAt: null,    // server time when the connection dropped
        stale: false,
        isAsleep: false,   // the device slept, and the hub's time is not known again yet, see heedSleep
        refused: false,    // the hub has refused a part of the op while it was showing
        toned: new Map(),  // when a member last had a tone, by kind and uid
        debrief: null,     // see debrief.js
        since: null,       // when this board first looked at the op, server time
        attendance: null,  // see attendance-log.js
        openedAt: Date.now(),
        noted: "",         // what the home page was last told about this op
        keptAt: -Infinity, // when the debrief was last kept
        name: "",          // the op's last known name, which the debrief needs after the op has ended
      };
      s.you = unpackYou(recall(key("me")));
      s.names = readNames(recall(key("names")));
      adopt(link);
      showMessage(MESSAGES.connecting, { busy: true });
      s.slow = setTimeout(() => {
        s.slowPassed = true;
        showWaiting();
      }, SLOW_MS);
      const mine = s;
      // It has something left to write when this op is closed, and another may be open by then.
      s.attendance = attendanceLog({
        store, code, kept: recallInTab(attendanceKey()), player: () => mine.you?.uid ?? null, confirm: () => mine.watch.confirm(),
        isLive: () => mine.connected && !mine.stale, now: () => mine.frozenAt ?? mine.clock.now(), debrief: () => mine.debrief, since: () => mine.since,
      });
      s.watch = store.watch(code, onChange, onStatus, () => (s?.op && isMember(s.op, meUid()) ? meUid() : null));
    },
    /** Leaves the op, if one is open, and closes every dialog: they belong to the page that was. */
    close() {
      keepDebrief();
      closePanels();
      if (!s) return;
      s.attendance.stop();
      s.watch.stop();
      clearTimeout(s.slow);
      wake.stop();
      document.body.classList.remove("stale");
      s = null;
    },
    render,
  };
}
