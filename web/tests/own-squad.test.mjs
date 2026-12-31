// Picking your own squad: it is written only on the board that you shared your status from, and everywhere else a press says what to do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claimKey, newOpPlan } from "../op.js";
import { openBoard, settle } from "./board-page.mjs";

const NONCE = "c-AAAAAAAAAAAAAAAA";
const UPDATE = "Update VerseTAK to pick your squad here.";
const SHARE = "Pick your squad on the board you shared from, or ask whoever holds the op.";
const NOT_YOURS = "That is not yours to change on this board.";

/**
 * The board of a platoon op that somebody else holds, with one player in it. `isMine`: this page made their link and acts for them;
 * `ver`: their program's version; it says which link it joined by (`jk`) from 0.2.10 on. `address`: the rest of the board's address.
 */
async function openPlatoon(t, { isMine, ver, address = "" }) {
  const op = { ...newOpPlan("platoon"), assign: {}, vitals: {} };
  const sent = [];
  let tell = null;
  const opened = await openBoard(t, `#demo=platoon${address}`, { prepare(store) {
    const page = isMine ? store.uid : "elsewhere";
    Object.assign(op.meta, { by: "other", created: Date.now() });
    Object.assign(op, { claims: { [claimKey(NONCE)]: { by: page, slot: "0" } }, pages: { [page]: "a" } });
    op.roster = { a: { handle: "KESTREL", lvl: "up", in_game: true, ver, jn: NONCE, seen: Date.now() } };
    if (ver !== "0.2.9") op.roster.a.jk = claimKey(NONCE);
    store.setAssign = async (_code, uid, patch) => { sent.push([uid, patch]); };
    const whole = () => structuredClone({ ...op, whole: true });
    store.watch = (_code, onChange, onStatus) => {
      onStatus({ offset: 0, connected: true, problem: null });
      tell = () => onChange(whole());
      queueMicrotask(tell);
      return { setInterest() {}, setDetail() {}, setWhole() {}, confirm: async () => whole(), expect() {}, stop() {} };
    };
  } });
  await settle();
  const toast = () => opened.page("toast").textContent;
  return { ...opened, op, sent, toast, look: async () => { tell(); await settle(); } };
}

test("JOIN and PICK YOUR SQUAD without the right to it write nothing, stay where they are and say what to do", async (t) => {
  const cases = {
    "a board they did not share from": [{ isMine: false, ver: "0.2.13", address: "&me=a" }, SHARE],
    "a program from before 0.2.10": [{ isMine: true, ver: "0.2.9" }, UPDATE],
  };
  for (const [name, [how, words]] of Object.entries(cases)) await t.test(name, async (each) => {
    const { page, sent, toast, location } = await openPlatoon(each, how);
    assert.equal(page("pick").open, false, "no question opens by itself that could not be answered");
    const before = location.hash;
    const press = {
      "the picker": () => {
        page("own-chip-offer").click();
        page("pick-groups").all("pick-squad")[0].click();
      },
      JOIN: () => page("platoon").all("unit-join")[0].click(),
    };
    for (const [where, click] of Object.entries(press)) {
      page("toast").textContent = "";
      click();
      await settle();
      assert.deepEqual([toast(), sent, location.hash, page("own-chip-offer").hidden], [words, [], before, false], where);
    }
  });
});

test("a squad's link says once why it did not put them in, and does it after the update", async (t) => {
  const { board, op, sent, toast, look, page } = await openPlatoon(t, { isMine: true, ver: "0.2.9", address: "&u=s2" });
  assert.deepEqual([toast(), sent, page("own-chip-offer").hidden], [UPDATE, [], false]);
  t.mock.timers.tick(20_000);
  board.render();
  assert.equal(toast(), "", "not again with every redraw");
  Object.assign(op.roster.a, { ver: "0.2.13", jk: claimKey(NONCE) });
  await look();
  assert.deepEqual(sent, [["a", { unit: "s2" }]]);
});

test("the board they shared from writes the squad and goes to it", async (t) => {
  const { page, sent, toast, location } = await openPlatoon(t, { isMine: true, ver: "0.2.13" });
  assert.equal(page("pick").open, true);
  page("pick-groups").all("pick-squad")[1].click();
  await settle();
  assert.deepEqual([sent, toast(), location.hash], [[["a", { unit: "s2" }]], "", "#demo=platoon&v=s2"]);
});

test("a list in Party that is not theirs any more goes back, and says so", async (t) => {
  const { page, sent } = await openPlatoon(t, { isMine: false, ver: "0.2.13" });
  // On the fake page a list does not stay in its row.
  const lists = [];
  const { createElement } = document;
  document.createElement = (tag) => {
    const element = createElement(tag);
    if (tag === "select") lists.push(element);
    return element;
  };
  page("org-open").click();
  await settle();
  const [list] = lists;
  list.value = "s1";
  list.fire("change");
  await settle();
  assert.deepEqual([sent, list.value, page("org-note").textContent], [[], "", NOT_YOURS]);
});
