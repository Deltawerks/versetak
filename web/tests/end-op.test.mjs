// Ending an op on the board: a click, and another one on the question. Nothing is typed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openBoard, settle } from "./board-page.mjs";

const isShown = (page, id) => !page(id).hidden;
const asks = (page) => page("org").open && isShown(page, "org-confirm");

/** The board of an op that is this page's. `ends`: how often the hub was told to end it; `answer`: what the hub makes of that. */
async function openOwn(t, hash = "#demo=squad", answer = null) {
  let connection = null;
  const opened = await openBoard(t, hash, { prepare(store) {
    const { watch, endOp } = store;
    store.ends = 0;
    store.endOp = (code) => {
      store.ends += 1;
      return answer ? answer() : endOp(code);
    };
    store.watch = (code, onChange, onStatus, ...rest) => {
      connection = (connected) => onStatus({ offset: 0, connected, problem: null });
      return watch(code, onChange, onStatus, ...rest);
    };
  } });
  // On the fake page nothing is inside anything by itself.
  opened.page("org-confirm").append(opened.page("org-cancel"), opened.page("org-really"));
  const press = async (id) => {
    opened.page(id).click();
    await settle();
  };
  return { ...opened, press, connect: (on) => connection(on), wait: async (ms) => { t.mock.timers.tick(ms); await settle(); } };
}

test("two clicks end the op, from the top bar and from ORG", async (t) => {
  for (const [name, first] of [["END OP", ["end-open"]], ["END THE OP", ["org-open", "org-end"]]]) await t.test(name, async (each) => {
    const { page, store, press, wait } = await openOwn(each);
    for (const id of first) await press(id);
    assert.deepEqual([asks(page), isShown(page, "org-end"), store.ends], [true, false, 0], "one click only asks");
    assert.equal(document.activeElement, page("org-cancel"), "Enter by habit is a no");
    await wait(500);
    await press("org-really");
    assert.deepEqual([store.ends, page("org").open, page("message-text").textContent], [1, false, "This op has ended."]);
  });
});

test("a second click within the first half second does not end it, however often; one after that does", async (t) => {
  const { page, store, press, wait } = await openOwn(t);
  await press("end-open");
  await press("org-really");
  await wait(499);
  await press("org-really");
  assert.deepEqual([store.ends, asks(page)], [0, true]);
  await wait(1);
  await press("org-really");
  assert.equal(store.ends, 1);
});

test("the half second counts anew each time the question appears", async (t) => {
  const { store, press, wait } = await openOwn(t);
  await press("end-open");
  await wait(400);
  await press("org-cancel");
  await press("org-end");
  await wait(200);
  await press("org-really");
  assert.equal(store.ends, 0);
  await wait(300);
  await press("org-really");
  assert.equal(store.ends, 1);
});

test("CANCEL, 30 seconds and closing ORG take the question away, and then nothing ends the op", async (t) => {
  const ways = {
    cancel: ({ press }) => press("org-cancel"),
    "30 seconds": async ({ page, wait }) => {
      await wait(29_000);
      assert.equal(asks(page), true);
      await wait(1000);
    },
    close: ({ page }) => page("org").close(),
  };
  for (const [name, leave] of Object.entries(ways)) await t.test(name, async (each) => {
    const board = await openOwn(each);
    const { page, store, press, wait } = board;
    await press("end-open");
    await leave(board);
    assert.deepEqual([asks(page), isShown(page, "org-end")], [false, true]);
    if (name !== "close") assert.equal(document.activeElement, page("org-end"));
    await wait(1000);
    await press("org-really");
    assert.equal(store.ends, 0);
    if (name === "close") {
      await press("org-open");
      assert.equal(asks(page), false, "nor is it there when ORG opens again");
    }
  });
});

test("whoever does not hold the op has no button, and no press ends it", async (t) => {
  const { page, store, press, wait } = await openOwn(t, "#demo=handover");
  assert.equal(isShown(page, "end-open"), false);
  await press("end-open");
  await wait(1000);
  await press("org-really");
  assert.deepEqual([asks(page), isShown(page, "org-end"), store.ends], [false, false, 0]);
});

test("without a connection there is no question, and no yes to one that is there", async (t) => {
  const { page, store, press, wait, connect } = await openOwn(t);
  await press("end-open");
  await wait(500);
  connect(false);
  await press("org-really");
  const note = "No connection. Try again when the board is live.";
  assert.deepEqual([store.ends, page("org-note").textContent], [0, note]);
  page("org").close();
  await press("end-open");
  assert.deepEqual([asks(page), page("org-note").textContent], [false, note]);
});

test("Ending… while it is under way, and a hub that fails is told; it can be tried again", async (t) => {
  let fail = null;
  const { page, store, press, wait } = await openOwn(t, "#demo=squad", () => new Promise((_, reject) => { fail = reject; }));
  await press("end-open");
  await wait(500);
  await press("org-really");
  assert.deepEqual([asks(page), page("org-end").textContent, page("org-end").disabled], [false, "Ending…", true]);
  await press("org-really");
  await press("end-open");
  assert.deepEqual([asks(page), store.ends], [false, 1], "once is enough");
  fail(new Error("refused"));
  await settle();
  assert.deepEqual([page("org-note").textContent, page("org-end").textContent, page("org-end").disabled], ["The hub did not end the op.", "End the op", false]);
  await press("org-end");
  await wait(500);
  await press("org-really");
  assert.equal(store.ends, 2);
});

test("the page: the question's words, CANCEL before YES, and no field", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const [box] = /<div id="org-confirm"[\s\S]*?<\/div>/.exec(html);
  assert.deepEqual(box.match(/>[^<>\n]+</g), [">End this op for everyone?<", ">Cancel<", ">Yes, end it<"]);
  assert.ok(!/<(input|form)/.test(box) && !/type END/i.test(html));
});
