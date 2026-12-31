// The party is temporary. The org belongs to the signed-in account and may be unrelated to this op.
import { own } from "../op.js";
import { isAtLeast } from "../logic.js";
import { aloneNames } from "../names.js";
import { may, orgHash } from "../orgs.js";
import { pageOfNonce, pinned } from "../you.js";
import { $, makeText, setText, wireDialog } from "./dom.js";

// A callsign or the board's chosen YOU row can never address an invite.
export function pairedPage(op, uid) {
  const row = own(op.roster, uid);
  const page = pageOfNonce(op, row?.jn);
  return page && row.jk && own(op.claims, row.jk) === page && pinned(op, page) === uid ? page : null;
}

// Before 0.2.10 the tray did not attest its board link on the roster.
export const needsUpdate = (row) => Boolean(row?.ver && !isAtLeast(row.ver, "0.2.10"));

const NAME_HELP = "More than one player has carried this name here, or it has unusual letters. Send the link privately to the person you mean.";

/**
 * `confirm()`: a promise of the op with everyone's full record as the hub has it now, null when that cannot be had; the board goes on
 * from it. Whom an invite goes to is decided on that and on nothing less, as when an op is handed over.
 */
export function createPartyOrgs({ site, redraw, confirm }) {
  const picker = $("party-org");
  const chooser = $("my-orgs");
  wireDialog(chooser);
  $("board-choose").addEventListener("click", () => {
    if (!state || orgs.length < 2) return;
    const list = $("my-org-list");
    list.replaceChildren();
    for (const item of orgs) {
      const orgLink = makeText("a", "btn", list, `${label(item)} · ${item.r}`);
      orgLink.setAttribute("href", orgHash(item.org));
      orgLink.addEventListener("click", () => chooser.close());
    }
    chooser.showModal();
  });
  const note = (message) => setText($("party-note"), message);
  const label = (item) => `[${item.tag}] ${item.n}`;
  let state = null;
  let orgs = [];
  let selected = null;
  let roster = null;
  let open = false;
  let guest = null;
  let stopRoster, stopInbox;
  let request;
  let incoming = [];
  let offer = null;
  let player = null;
  const sent = new Set();
  const busy = new Set();
  let known = null; // whose name is their own, and the roster and the memory of names that it was worked out for

  /**
   * The board knows a player only by the callsign their program reports, and a program can report any. So an invite goes straight to a
   * browser only under a plain callsign that nobody else has carried in this op, the same as an op is handed over: see names.js.
   */
  function isAlone(uid) {
    const { op, names } = state;
    if (known?.roster !== op.roster || known.names !== names) known = { roster: op.roster, names, alone: aloneNames(op.roster, names) };
    return known.alone.isAlone(uid);
  }

  function reset() {
    request = state = selected = roster = player = offer = known = null;
    stopRoster?.();
    stopInbox?.();
    stopRoster = stopInbox = null;
    open = false;
    guest = null;
    orgs = [];
    incoming = [];
    sent.clear();
    busy.clear();
    picker.replaceChildren();
    if (chooser.open) chooser.close();
    $("my-org-list").replaceChildren();
    $("board-choose").hidden = true;
    $("board-orgs").hidden = false;
    $("board-orgs").setAttribute("href", "#account");
    setText($("board-orgs"), "My orgs");
    $("board-account").hidden = $("party-tools").hidden = $("party-inbox").hidden = true;
    $("party-review").removeAttribute("href");
    $("party-link").value = "";
    $("party-link").hidden = true;
    $("org-people").classList.remove("inviting");
  }

  function drawInbox() {
    const next = incoming.find((row) => row.player === player && !orgs.some(({ org }) => row.org === org));
    if (next === offer) return;
    offer = next;
    $("party-inbox").hidden = !offer;
    if (!offer) {
      $("party-review").removeAttribute("href");
      return;
    }
    setText($("party-offer"), `Org invite · ${label(offer)}`);
    $("party-review").setAttribute("href", orgHash(offer.org, offer.key));
  }

  $("party-dismiss").addEventListener("click", async () => {
    if (!state || !offer) return;
    const item = offer;
    try {
      await state.store.dismissPartyInvite(state.code, item.org);
    } catch {
      if (offer === item) setText($("party-offer"), `${label(item)} · Could not dismiss. Try again.`);
    }
  });

  function choose() {
    stopRoster?.();
    stopRoster = roster = null;
    const target = selected = orgs.find(({ org }) => org === picker.value);
    $("party-link").value = "";
    $("party-link").hidden = true;
    const link = $("party-open");
    link.hidden = guest;
    setText(link, target ? "Open org" : "My profile");
    link.setAttribute("href", target ? orgHash(target.org) : "#account");
    $("org-people").classList.remove("inviting");
    if (!target) {
      if (guest) {
        note("Guests can receive org invites. Create an account or sign in to join an org.");
        return;
      }
      note(orgs.some(({ r }) => may(r, "invite")) ? "Choose an org to invite party members." :
        orgs.length ? "Org owners and officers can invite members." : "Make an org from your profile to invite party members.");
      return;
    }
    note("Checking the org roster…");
    const unavailable = () => {
      if (target !== selected) return;
      roster = null;
      $("org-people").classList.remove("inviting");
      note("Cannot access this org’s roster. Reopen Party to retry.");
      redraw();
    };
    stopRoster = state.store.leadMembers(target.org, (members) => {
      if (target !== selected) return;
      if (!members) return unavailable();
      const first = !roster;
      roster = members;
      $("org-people").classList.add("inviting");
      if (first) note("Guests can receive invites. For direct delivery, have them press SHARE MY STATUS in PARTY on their board. Otherwise send the link privately.");
      redraw();
    }, unavailable);
  }
  picker.addEventListener("change", () => { choose(); redraw(); });

  async function refresh() {
    const mine = request = {};
    const { store, op } = state;
    let failed = false;
    let list = [];
    try {
      if (store.me()?.signedUp) list = await store.orgsIn({ sweep: false });
    } catch { failed = true; }
    if (request !== mine) return;
    // On coming back to the tab: the open panel keeps the org, its roster and the link. The next return looks again.
    if (failed && open && !picker.hidden) return;
    orgs = list;
    const single = list.length === 1 ? list[0] : null;
    const link = $("board-orgs");
    link.hidden = guest || list.length > 1;
    $("board-choose").hidden = guest || list.length <= 1;
    link.setAttribute("href", single ? orgHash(single.org) : "#account");
    setText(link, single ? `My org · ${single.tag}` : "My orgs");
    link.title = single ? label(single) : "View or create orgs on my profile";
    drawInbox();
    if (!open) return;
    const options = orgs.filter(({ r }) => may(r, "invite"));
    const preferred = [picker.value, op.meta.org].find((id) => options.some(({ org }) => org === id));
    picker.replaceChildren();
    if (options.length > 1) makeText("option", "", picker, "Choose an org").value = "";
    for (const row of options) makeText("option", "", picker, label(row)).value = row.org;
    picker.value = preferred || (options.length === 1 ? options[0].org : "");
    picker.hidden = $("party-label").hidden = !options.length;
    // Nothing is taken from under them when only their orgs were looked up again, as on coming back to the tab.
    if (!selected || !roster || selected.org !== picker.value) choose();
    if (failed) note("Could not load your orgs. Reopen Party to retry.");
    redraw();
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state) refresh();
  });

  function update(current, shown) {
    if (!current.store.watchPartyInvites) return; // Offline demo.
    const isGuest = !current.store.me()?.signedUp;
    const start = !state || guest !== isGuest;
    state = current;
    const { op, store, code } = current;
    if (start) {
      guest = isGuest;
      for (const id of ["board-create", "board-sign-in", "party-create", "party-sign-in"]) $(id).hidden = !guest;
      $("board-profile").hidden = guest;
      $("board-orgs").hidden = guest;
      $("board-choose").hidden = true;
      $("party-open").hidden = guest;
    }
    $("board-account").hidden = false;
    const pin = pinned(op, store.uid);
    if (pin !== player) {
      stopInbox?.();
      stopInbox = null;
      player = pin;
      incoming = [];
      drawInbox();
      if (pin) stopInbox = store.watchPartyInvites(code, (list) => {
        if (state !== current || player !== pin) return;
        incoming = list;
        drawInbox();
      });
    }
    if (shown) {
      const paired = player && pairedPage(op, player) === store.uid;
      const needsPair = !player && !state.bound;
      $("party-pair").hidden = !needsPair;
      $("party-pair").disabled = !state.connected || state.stale || Boolean(state.pressed) || !op.isWhole;
      $("party-pair-note").hidden = Boolean(paired) || !op.isWhole;
      setText($("party-pair-note"), needsPair
        ? "To receive org invites, open this op on your gaming PC and press SHARE MY STATUS there, even if you’re already in the party. When VerseTAK asks, press Join, or Yes if you’re already sharing."
        : "To get org invites here, update VerseTAK to 0.2.10 or newer. If you don’t hold the op, you need it to send them too.");
    }
    if (open !== shown) {
      open = shown;
      $("party-tools").hidden = !open;
      if (open) {
        picker.hidden = $("party-label").hidden = true;
        note("Loading your orgs…");
      } else {
        stopRoster?.();
        stopRoster = selected = roster = null;
        $("party-link").value = "";
        $("party-link").hidden = true;
        $("org-people").classList.remove("inviting");
        sent.clear();
      }
    } else if (!start) return;
    if (start || open) refresh();
  }

  function action(uid) {
    if (!roster || !selected || !state?.op || !open || uid === player || !own(state.op.roster, uid)) return null;
    const { op, store } = state;
    const page = pairedPage(op, uid);
    const canSend = op.meta.by === store.uid || (player && pairedPage(op, player) === store.uid);
    const twin = Boolean(page) && !isAlone(uid);
    const direct = page && canSend && !twin;
    const old = needsUpdate(op.roster[uid]);
    const why = !canSend ? (player ? "Update first" : "Share first") : twin ? "Check name" : old ? "Old version" : "Not shared yet";
    // A player this board acts for is sharing already: only an old program keeps them from sending.
    const help = !canSend ? (player ? "Update VerseTAK to 0.2.10 or newer to send an invite straight to a player."
      : "Press SHARE MY STATUS here in PARTY to send an invite straight to a player.")
      : twin ? NAME_HELP
      : old ? "They need VerseTAK 0.2.10 or newer. Ask them to update."
      : "They have not pressed SHARE MY STATUS on their board yet. Send them the link, or ask them to press it in PARTY.";
    const id = [selected.org, uid, page].join("/");
    const status = page && own(roster, page) ? "Member" : busy.has(id) ? "Working…" : sent.has(id) ? "Sent" : "";
    return { id, page: direct ? page : null, status, why, help };
  }

  function drawButton(button, view) {
    const act = action(view.uid);
    button.hidden = !act;
    if (!act) return;
    const text = act.status || (act.page ? "Invite" : "Copy link");
    button.disabled = Boolean(act.status) || !state.connected || state.stale || !state.op.isWhole;
    const hint = act.page || act.status ? "" : act.why;
    if (button.dataset.hint !== hint || !hint) {
      button.dataset.hint = hint;
      setText(button, text);
      if (hint) makeText("span", "party-reason", button, hint);
    }
    button.title = hint ? act.help : "";
    button.setAttribute("aria-label", [text, view.handle, label(selected), hint].filter(Boolean).join(" · "));
  }

  async function send(uid) {
    const act = action(uid);
    if (!act || act.status || !state.connected || state.stale || !state.op.isWhole) return;
    const { store, code, op } = state;
    const target = selected;
    const name = op.roster[uid].handle;
    const { id, page } = act;
    const here = state;
    const isChosen = () => here === state && selected?.org === target.org;
    busy.add(id);
    $("party-link").hidden = true;
    redraw();
    try {
      if (page) {
        // Once more with everyone's full record: somebody may have taken a name alike since the button was drawn.
        const whole = await confirm();
        if (!isChosen()) return;
        if (!whole) {
          note("Not sent. The board could not check who is in the party. Try again.");
          return;
        }
        if (action(uid)?.page !== page) {
          note(`Not sent. The board is no longer sure which player ${name} is. Use Copy link and send it privately.`);
          return;
        }
        await store.inviteFromParty(code, page, uid, target);
        if (here !== state) return;
        sent.add(id);
        if (!isChosen()) return;
        note(`Sent a private invite to ${name} for ${label(target)}.`);
      } else {
        const key = await store.inviteKey(target.org);
        if (!isChosen()) return;
        const link = site + orgHash(target.org, key);
        try {
          await navigator.clipboard.writeText(link);
          if (isChosen()) note(`Link copied. Send it privately to ${name}.`);
        } catch {
          if (!isChosen()) return;
          $("party-link").value = link;
          $("party-link").hidden = false;
          $("party-link").select();
          note(`Copy this link and send it privately to ${name}.`);
        }
      }
    } catch {
      if (isChosen()) note("Invite unavailable. Check your org permissions and the player’s connection.");
    } finally {
      if (here === state) { busy.delete(id); redraw(); }
    }
  }

  return { reset, update, send, drawButton };
}
