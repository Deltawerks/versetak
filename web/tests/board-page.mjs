// The board itself on the fake page, for the tests of what a press does there. Not a test itself.
import { demoStore } from "../demo-store.js";
import { parseOpHash } from "../op.js";
import { fakePage } from "./fake-dom.mjs";

/** Lets what is ready run. */
export const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

/** Opens the board at this address with the demo's op, as a page that has just been loaded in the same tab. `prepare(store)` may change the store first; `alert()` is the low-health voice, which is off without it. */
export async function openBoard(t, hash, { prepare = () => {}, alert = null } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  // Before the page goes: what is set up last is not taken down first.
  const boards = [];
  t.after(() => {
    for (const board of boards) board.close();
    // The views keep the ids of their timers, and the clock of the next test would take one of its own for an old id.
    t.mock.timers.tick(60_000);
  });
  const page = fakePage(t);
  const location = { hash };
  globalThis.location = location;
  globalThis.history = { replaceState: (_state, _title, next) => { location.hash = next; } };
  t.after(() => { delete globalThis.location; delete globalThis.history; });
  const { createBoard } = await import("../board.js");
  const writes = [];
  const asked = []; // the fast records asked for, the latest last
  let store = null;
  const settings = { layout: "board", alert: Boolean(alert), tones: false, threshold: 40, theme: "signal" };
  const load = async () => {
    const link = parseOpHash(location.hash);
    store = demoStore(link.demo);
    prepare(store);
    const { setAssign } = store;
    store.setAssign = (code, uid, patch) => {
      writes.push([uid, patch]);
      return setAssign(code, uid, patch);
    };
    const { watch } = store;
    store.watch = (...rest) => {
      const watching = watch(...rest);
      return { ...watching, setInterest(uids) {
        asked.push(uids);
        watching.setInterest(uids);
      } };
    };
    const nothing = () => {};
    const board = createBoard({
      settings, sound: { playDown: nothing, playLow: nothing, playVoice: alert ?? nothing },
      openSettings: nothing, site: "https://example.test", leave: nothing, keep: nothing, forget: nothing,
      setLayout(name) { settings.layout = name; board.render(); },
    });
    board.open(store, link);
    await settle();
    boards.push(board);
    return board;
  };
  const board = await load();
  const press = (key, more = {}) => globalThis.document.fire("keydown", { key, ...more });
  return { page, location, writes, asked, store, board, load, press, settings };
}
