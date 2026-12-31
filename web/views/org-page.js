// An org's page: who is in it, its invite link and its ops, and what each of them may do there. For somebody with an invite link who
// is not in it yet, the way in. The board's Party panel, which organises an op, is org.js.
import { awards } from "../awards.js";
import { SHAPES, formatCode, own } from "../op.js";
import { KEPT_OPS, RUNNING_MS, byName, leads, may, orgHash, roster } from "../orgs.js";
import { ANSWER_LIMIT_MS, turns } from "../timing.js";
import { $, make, makeButton, makeText, setText, syncList, wireCopy } from "./dom.js";
import { contractProgress, contractTone, countText, dayText, leadWords, roleWords, spanText } from "./record-text.js";
import { REFUSED, UNREACHABLE, createQuestion } from "./steps.js";

const SAYS = {
  unreachable: UNREACHABLE,
  offline: "Orgs are not part of the demo.",
  invite: "This invite link no longer works. Ask an officer for a new one.",
  ten: "You are in ten orgs. Leave one first.",
};
const says = (reason) => (Object.hasOwn(SAYS, reason) ? SAYS[reason] : REFUSED);
const NO_SQUAD = "No squad";
const NO_CONTRACTS = "The squads' contracts could not be loaded.";
/** How long an op's contracts may hold back who was in it. */
const CONTRACTS_MS = 3000;

/** What `asked` gives, null when it fails or takes longer than this. */
async function orNull(asked, limitMs) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, limitMs, null); });
  try {
    return await Promise.race([asked, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Who was in an op, `[{ name, people }]` by unit and in it whoever led first; those who had none come last. */
function byUnit(people) {
  const rank = ({ l }) => SHAPES.indexOf(l);
  const units = new Map();
  for (const person of byName(Object.entries(people).map(([uid, line]) => ({ uid, ...line })))) units.set(person.u ?? "", [...(units.get(person.u ?? "") ?? []), person]);
  const names = [...units.keys()].sort((a, b) => (!a - !b) || (a < b ? -1 : 1));
  return names.map((name) => ({ name: name || NO_SQUAD, people: units.get(name).sort((a, b) => rank(b) - rank(a)) }));
}

/**
 * `on`: site (its address), met(store) after contact with the hub, toAccount(org, key): to the account and back to the invite,
 * toOrg(org): to the org's address without a key, startOp(org): to the form for a new op, with this org chosen,
 * leave(): there is nothing more to see here, settle(): a promise that the board behind the page has written what only a member can,
 * which never fails and does not take long.
 */
export function createOrgPage(on) {
  const page = $("org-page");
  let store = null; // while the page is open
  let org = null; // its id, null when the address has none
  let key = null; // of the invite link that led here
  let phase = "wait"; // "wait" for the hub, "failed", "offline" in the demo, or "on"
  let news; // the org as it was last told: undefined until then, null when there is none
  let wasIn = false; // they were in it while they looked
  let needsAccount = false;
  let busy = false; // one step at a time, and nothing is redrawn under it
  let isLate = false; // the hub has not told the org in time; it still may
  let lateTimer = null;
  let stop = () => {};
  const rows = new Map();
  const removed = new Map();
  const ops = new Map();

  const complain = (text) => setText($("org-page-error"), text);
  let asked = null; // the question that is there: `{ back, uid, op }`, the button it came from and whom or which op it is about, if any
  const question = createQuestion("org-page", {
    said: () => (busy ? null : true),
    closed() {
      asked = null;
      // Out of the row it stood in, which may go at any time.
      putBefore($("org-page-ask"), $("org-page-error"));
    },
  });
  const myRole = () => own(news?.members ?? {}, store.me()?.uid)?.r;
  const link = () => `${on.site}${orgHash(org, news?.key)}`;

  // ---- where the question stands ----

  const putBefore = (form, next) => next.parentElement.insertBefore(form, next);
  const putAfter = (form, element) => element.parentElement.insertBefore(form, element.nextSibling);
  /** Under the row of its button, or under the line its button stands in. */
  function putByButton(form, button) {
    const row = button.closest(".org-page-row");
    if (row) row.append(form);
    else putAfter(form, button.closest(".account-line") ?? button);
  }

  /** Before the roster is drawn: whoever the question is about has left, and it can still be answered. It stays, under the roster. */
  function keepQuestion(members) {
    if (!asked?.uid || Object.hasOwn(members, asked.uid)) return;
    const form = $("org-page-ask");
    const focused = form.contains(document.activeElement) ? document.activeElement : null;
    putAfter(form, $("org-page-roster"));
    focused?.focus();
  }

  /** After it is drawn: a question goes with its button, when this player may not take that step any more. */
  function dropQuestion(members) {
    if (!asked || (asked.uid && !Object.hasOwn(members, asked.uid))) return;
    if (!asked.back.hidden && (asked.back !== $("org-page-new-link") || !$("org-page-invite").hidden)) return;
    const { back, uid, op } = asked;
    const wasThere = $("org-page-ask").contains(document.activeElement);
    question.close();
    // Only for somebody who was at the question: nobody is taken away from what they do elsewhere.
    if (wasThere) focusNear(back, uid, op);
  }

  /** On the button a question came from; when it has gone, on another one of that row, and without any on the roster's heading.
   * `op`: the op whose record the question was about: then on that op's line, or on the heading of the ops when it has gone. */
  function focusNear(button, uid, op) {
    if (!uid && !button.hidden && (button !== $("org-page-new-link") || !$("org-page-invite").hidden)) {
      button.focus();
      return;
    }
    if (op) {
      (Object.hasOwn(news.ops, op) ? ops.get(op).open : $("org-page-ops-title")).focus();
      return;
    }
    const row = rows.get(uid);
    const there = row ? [row.change, row.hand, row.remove].filter(({ hidden }) => !hidden) : [];
    (there.includes(button) ? button : there[0] ?? $("org-page-roster-title")).focus();
  }

  // ---- drawing ----

  /** Beside a name: a button that is about that person. */
  function setAction(button, text, name, isAllowed) {
    button.hidden = !isAllowed;
    setText(button, text);
    button.setAttribute("aria-label", `${text}: ${name}`);
  }

  function createRow(uid) {
    const root = make("li", "org-page-row");
    const name = make("span", "org-page-callsign", root);
    const role = make("span", "org-page-role", root);
    const count = make("span", "org-page-turnout", root);
    const actions = make("span", "account-line", root);
    /** A press with their line as it is now. The row stays while a step runs, also when they or the org are gone: then it does nothing. */
    const press = (step) => () => {
      const line = own(news?.members ?? {}, uid);
      if (line) step(line);
    };
    const change = makeButton("btn small", actions, press(({ r, n }) => {
      if (r === "officer") ask({
        text: `Make ${n} a member again? The invite link is replaced, so the old one stops working.`, label: "Yes, make a member", back: change, uid, step: () => store.setRole(org, uid, "member"),
      });
      else act(() => store.setRole(org, uid, "officer"));
    }));
    const hand = makeButton("btn small", actions, press(({ n }) => ask({
      text: `Hand ${news.profile.n} over to ${n}? You become an officer.`, label: "Yes, hand it over", back: hand, uid, step: () => store.handOrg(org, uid),
    })));
    const remove = makeButton("quiet org-page-remove", actions, press(({ n }) => ask({
      text: `Remove ${n} from ${news.profile.n}? The invite link is replaced, so the old one will not bring them back.`, label: "Yes, remove", danger: true, back: remove, uid,
      step: () => store.removeMember(org, uid, n),
    })));
    return { root, name, role, count, change, hand, remove };
  }

  function createRemoved(uid) {
    const root = make("li", "org-page-row");
    const name = make("span", "org-page-callsign", root);
    const back = makeButton("btn small", root, () => act(() => store.allowBack(org, uid)));
    return { root, name, back };
  }

  /** An op: a line that opens its awards, who was in it and what its squads worked. They are asked for then, and again each time it is opened. */
  function createOp(code) {
    const root = make("li", "org-page-op");
    const open = makeButton("org-page-op-open", root, toggle);
    const part = (name) => make("span", `org-page-op-${name}`, open);
    const row = { root, open, day: part("day"), name: part("name"), shape: part("shape"), about: part("about") };
    const box = make("div", "org-page-people", root);
    // In the box once the rest of the op is.
    row.drop = makeButton("btn org-page-drop", null, () => askToDelete(code, row.drop));
    const turn = turns();
    function show(isOpen) {
      box.hidden = !isOpen;
      open.setAttribute("aria-expanded", String(isOpen));
    }
    show(false);

    async function toggle() {
      const isLatest = turn();
      // It stands in the box, which is about to be emptied.
      if (asked?.back === row.drop) question.close();
      show(box.hidden);
      if (box.hidden) return;
      box.replaceChildren();
      setText(box, "Loading…");
      try {
        const [people, tasks] = await Promise.all([store.orgPeople(org, code), orNull(store.orgTasks(org, code), CONTRACTS_MS)]);
        if (!isLatest() || box.hidden) return;
        row.drop.hidden = !mayDelete(code);
        box.replaceChildren(...debriefOf(byUnit(people), tasks), row.drop);
      } catch (error) {
        if (isLatest() && !box.hidden) setText(box, says(error?.reason));
      }
    }
    return row;
  }

  /** What an opened op shows, from the top. `tasks`: null when they did not come. */
  function debriefOf(units, tasks) {
    const everyone = units.flatMap(({ people }) => people);
    const won = awards(everyone, tasks ?? []);
    const counted = everyone.some(({ d, b, k }) => d || b || k);
    const parts = [];
    if (won.length) {
      const list = addList(parts, "Awards", "org-page-awards");
      for (const { title, text } of won) {
        const row = make("li", "", list);
        makeText("span", "", row, title);
        makeText("strong", "", row, text);
      }
    }
    for (const unit of units) parts.push(unitOf(unit, counted));
    if (!tasks) parts.push(makeText("p", "", null, NO_CONTRACTS));
    else if (tasks.length) {
      const list = addList(parts, "Contracts", "org-page-contracts");
      const squads = new Map();
      for (const task of tasks) {
        if (!squads.has(task.u)) {
          const squad = make("li", "", list);
          makeText("h4", "", squad, task.u);
          squads.set(task.u, make("ul", "", squad));
        }
        const row = make("li", "org-page-contract", squads.get(task.u));
        makeText("span", "", row, task.t);
        makeText("span", contractTone(task), row, contractProgress(task));
      }
    }
    return parts;
  }

  function addList(parts, title, className) {
    const part = make("section", className);
    parts.push(part);
    makeText("h3", "legend", part, title);
    return make("ul", "", part);
  }

  function unitOf({ name, people }, counted) {
    const unit = make("section", "org-page-unit");
    makeText("h3", "legend", unit, name);
    const table = make("table", "", unit);
    table.setAttribute("aria-label", name);
    const head = make("tr", "", make("thead", "", table));
    for (const label of ["Crew", ...(counted ? ["Down", "Back up", "Died"] : []), "Time"]) {
      makeText("th", "", head, label).scope = "col";
    }
    const body = make("tbody", "", table);
    for (const { n, r, l, t, d = 0, b = 0, k = 0 } of people) {
      const row = make("tr", "org-page-person", body);
      const who = make("th", "", row);
      who.scope = "row";
      const crew = make("div", "org-page-crew", who);
      makeText("span", "", crew, n);
      makeText("span", "", crew, [roleWords(r), leadWords(l)].filter(Boolean).join(" · "));
      if (counted) {
        makeText("td", d ? "downs" : "", row, String(d));
        makeText("td", b ? "recoveries" : "", row, String(b));
        makeText("td", k ? "deaths" : "", row, String(k));
      }
      makeText("td", "", row, spanText(t * 60_000));
    }
    return unit;
  }

  /** The newest first. */
  const opsInOrder = () => Object.entries(news.ops).map(([id, line]) => ({ id, ...line })).sort((a, b) => b.t0 - a.t0 || (a.id < b.id ? 1 : -1));

  function drawOps(role) {
    const list = opsInOrder();
    leaveOp();
    $("org-page-no-ops").hidden = list.length > 0;
    syncList($("org-page-ops"), ops, list, createOp, (row, { id, n, s, c, t0, t1 }) => {
      setText(row.day, dayText(t0, Date.now()));
      setText(row.name, n || formatCode(id));
      setText(row.shape, s);
      setText(row.about, `${countText(c, "person", "people")} · ${spanText(t1 - t0)}`);
      setAction(row.drop, "Delete this record", n || formatCode(id), mayDelete(id));
    });
    $("org-page-drop").hidden = !may(role, "history") || !oldOps().length;
  }

  /** Whether the hub has it still, and nobody has written to it lately. */
  const canDrop = (id) => Boolean(own(news?.ops ?? {}, id)) && store.now() - news.ops[id].t1 >= RUNNING_MS;
  const mayDelete = (id) => may(myRole(), "history") && canDrop(id);
  /** Those past the number that is kept, the oldest first. */
  const oldOps = () => opsInOrder().slice(KEPT_OPS).map(({ id }) => id).reverse().filter(canDrop);

  function askToDrop() {
    if (!news) return;
    const oldest = oldOps();
    if (!oldest.length) return;
    const text = oldest.length === 1 ? "Drop the oldest op record? This cannot be undone." : `Drop the ${oldest.length} oldest op records? This cannot be undone.`;
    ask({ text, label: oldest.length === 1 ? "Yes, drop it" : "Yes, drop them", danger: true, back: $("org-page-drop"), step: () => store.dropOrgOps(org, oldest.filter(canDrop)) });
  }

  function askToDelete(id, back) {
    if (!mayDelete(id)) return;
    ask({
      text: "Delete this op's record? This cannot be undone.", label: "Yes, delete it", danger: true, back, op: id, step: () => store.dropOrgOps(org, [id].filter(canDrop)),
      done() {
        const at = document.activeElement;
        draw();
        // The yes has gone with its question, and the op with its record. Whoever went elsewhere meanwhile stays there.
        if (!at || at === document.body || $("org-page-ask").contains(at)) $("org-page-ops-title").focus();
      },
      // The message is at the foot of the page, and the op may be far above it.
      failed: () => $("org-page-error").scrollIntoView({ block: "center" }),
    });
  }

  /** Before the ops are drawn: a question about one that has gone goes too, and not with the row it stands in. */
  function leaveOp() {
    if (!asked?.op || Object.hasOwn(news.ops, asked.op)) return;
    asked.back.hidden = true;
    dropQuestion(news.members);
  }

  /** Nothing of an org stays in the page for somebody who may not see it any more, or for the next one. */
  function clear() {
    for (const [id, cache] of [["org-page-roster", rows], ["org-page-removed-list", removed], ["org-page-ops", ops]]) {
      cache.clear();
      $(id).replaceChildren();
    }
  }

  function drawIn(role) {
    setText($("org-page-role"), `Your role · ${role}`);
    const { members, out, turnout } = news;
    const everyone = roster(members);
    const held = Object.keys(news.ops).length;
    setText($("org-page-count"), [countText(everyone.length, "member", "members"), held && countText(held, "op", "ops")].filter(Boolean).join(" · "));
    $("org-page-invite").hidden = !may(role, "invite") || !news.key;
    setText($("org-page-link"), news.key ? link() : "");
    keepQuestion(members);
    syncList($("org-page-roster"), rows, everyone, createRow, (row, { uid, r, n }) => {
      const there = Object.keys(own(turnout, uid) ?? {}).length;
      setText(row.name, n);
      setText(row.role, r);
      setText(row.count, there ? countText(there, "op", "ops") : "");
      setAction(row.change, r === "officer" ? "Make member" : "Make officer", n, may(role, "role", r));
      // The hub would let the owner hand it to anybody in it. The page offers it for an officer: a member is made one first.
      setAction(row.hand, "Hand over", n, r === "officer" && may(role, "hand", r));
      setAction(row.remove, "Remove", n, may(role, "remove", r));
    });
    $("org-page-no-officer").hidden = role !== "owner" || everyone.some(({ r }) => r === "officer");
    const gone = byName(Object.entries(out).filter(([uid]) => !Object.hasOwn(members, uid)).map(([uid, n]) => ({ uid, n })));
    $("org-page-removed").hidden = !may(role, "allow") || !gone.length;
    syncList($("org-page-removed-list"), removed, gone, createRemoved, (row, { n }) => {
      setText(row.name, n);
      setAction(row.back, "Allow back", n, true);
    });
    drawOps(role);
    $("org-page-start").hidden = !leads(role);
    $("org-page-leave").hidden = role === "owner";
    $("org-page-delete").hidden = !may(role, "delete");
    dropQuestion(members);
  }

  function draw() {
    if (busy) return;
    const isHeard = phase === "on" && news !== undefined;
    const role = isHeard ? myRole() : undefined;
    const isInvited = isHeard && !role && Boolean(news && key) && !wasIn;
    const isKnown = Boolean(role) || isInvited;
    const failed = phase === "failed" || (phase === "on" && !isHeard && isLate);
    const isOut = isHeard && !isKnown;
    $("org-page-wait").hidden = isKnown || isOut;
    $("org-page-out").hidden = !isOut;
    setText($("org-page-wait-text"), failed ? UNREACHABLE : phase === "offline" ? SAYS.offline : "Connecting…");
    $("org-page-retry").hidden = !failed;
    $("org-page-head").hidden = !isKnown;
    $("org-page-join").hidden = !isInvited;
    $("org-page-in").hidden = !role;
    $("org-page-summary").hidden = !role;
    if (!role) {
      question.close();
      clear();
    }
    if (!isKnown) return;
    setText($("org-page-tag"), `[${news.profile.tag}]`);
    setText($("org-page-name"), news.profile.n);
    setText($("org-page-join-text"), `Join ${news.profile.n}?`);
    $("org-page-need").hidden = !needsAccount;
    $("org-page-join-yes").hidden = needsAccount;
    if (role) drawIn(role);
  }

  // ---- the steps ----

  /** One step with the store. `done`: where it leads, when that is away from here. */
  async function act(step, { done = draw, failed = () => {} } = {}) {
    if (busy) return;
    const mine = stop;
    busy = true;
    page.classList.add("busy");
    complain("");
    let reason = null;
    try {
      await step();
    } catch (error) {
      reason = error?.reason ?? "refused";
    }
    // Whoever has left the page meanwhile is not told of it, nor taken anywhere.
    if (stop !== mine) return;
    rest();
    if (reason === null) {
      done();
      return;
    }
    complain(says(reason));
    failed(reason);
    draw();
  }
  function rest() {
    busy = false;
    page.classList.remove("busy");
  }

  /** `back`: the button it comes from; `uid`: whose row that is in, if it is in one; `op`: the op whose record it is about, if it is one. */
  function ask({ step, done, failed, uid = null, op = null, ...what }) {
    if (busy) return;
    complain("");
    const { back } = what;
    question.open({ ...what, back: { focus: () => focusNear(back, uid, op) }, yes: () => act(step, { done, failed }), put: (form) => putByButton(form, back) });
    asked = { back, uid, op };
  }

  /** The page may be at another org by the time the board has written. */
  async function leaveThis() {
    const [from, left] = [store, org];
    await on.settle();
    await from.leaveOrg(left);
  }

  function join() {
    act(() => store.joinOrg(org, key), {
      // Its members are told to whoever was a member when they asked: the page asks again.
      done: () => on.toOrg(org),
      failed(reason) {
        if (reason !== "account") return;
        complain("");
        needsAccount = true;
      },
    });
  }

  // ---- whose org it is ----

  function end() {
    clearTimeout(lateTimer);
    stop();
    stop = () => {};
  }

  async function reach() {
    end();
    const mine = (stop = () => {});
    phase = "wait";
    news = undefined;
    isLate = false;
    draw();
    try {
      const me = await store.ready();
      if (stop !== mine) return;
      on.met(store);
      needsAccount = !me?.signedUp;
      phase = "on";
      if (org) follow();
      else news = null;
    } catch (error) {
      if (stop !== mine) return;
      phase = error?.reason === "offline" ? "offline" : "failed";
    }
    draw();
  }

  function follow() {
    let isOver = false;
    const off = store.watchOrg(org, (told) => {
      if (isOver) return;
      clearTimeout(lateTimer);
      news = told;
      if (myRole()) wasIn = true;
      draw();
    }, () => {
      if (isOver) return;
      clearTimeout(lateTimer);
      phase = "failed";
      draw();
    });
    stop = () => {
      isOver = true;
      off();
    };
    // Contact with the hub is made without its database, so that may still not answer: then the page says so, and goes on listening.
    lateTimer = setTimeout(() => {
      isLate = true;
      draw();
    }, ANSWER_LIMIT_MS);
  }

  // ---- wiring ----

  $("org-page-retry").addEventListener("click", reach);
  $("org-page-join-yes").addEventListener("click", join);
  $("org-page-to-account").addEventListener("click", on.leave);
  $("org-page-account").addEventListener("click", () => on.toAccount(org, key));
  wireCopy($("org-page-copy"), link);
  $("org-page-new-link").addEventListener("click", () => ask({
    text: "The old link stops working. Make a new one?", label: "Yes, make a new one", back: $("org-page-new-link"), step: () => store.newInvite(org),
  }));
  $("org-page-drop").addEventListener("click", askToDrop);
  $("org-page-start").addEventListener("click", () => { if (!busy) on.startOp(org); });
  $("org-page-leave").addEventListener("click", () => news && ask({
    text: `Leave ${news.profile.n}?`, label: "Yes, leave", danger: true, back: $("org-page-leave"), step: leaveThis, done: on.leave,
  }));
  $("org-page-delete").addEventListener("click", () => news && ask({
    text: `Delete ${news.profile.n} for everyone? Its roster and its op records go with it.`, label: "Yes, delete it", danger: true, back: $("org-page-delete"),
    step: () => store.deleteOrg(org), done: on.leave,
  }));

  return {
    /** To be called with the page's screen already showing. `where`: the org's id and the key of an invite link, null for none. */
    show(from, where) {
      ({ org, key } = where);
      store = from;
      wasIn = false;
      needsAccount = false;
      rest();
      complain("");
      scrollTo(0, 0);
      reach();
    },
    close() {
      question.close();
      end();
    },
  };
}
