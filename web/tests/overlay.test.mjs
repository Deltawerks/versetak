// The overlay view: which lines it has, what it asks the hub for, and that nothing else of the site shows with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { demoStore } from "../demo-store.js";
import { DEMO_ME } from "../demo.js";
import { cleanOp, newOpPlan, opHash, parseOpHash } from "../op.js";
import { overlay } from "../overlay.js";
import { openBoard, settle } from "./board-page.mjs";
import { fakePage, shown } from "./fake-dom.mjs";
import { afterWrites } from "./hub-rules.mjs";

const NOW = 1_800_000_000_000;
const slow = (handle, extra = {}) => ({ handle, lvl: "up", hb: 5, in_game: true, seen: NOW - 1000, ...extra });
const raw = (shape, people) => ({
  ...newOpPlan(shape),
  roster: Object.fromEntries(Object.entries(people).map(([uid, { unit, ...record }]) => [uid, slow(uid.toUpperCase(), record)])),
  assign: Object.fromEntries(Object.entries(people).filter(([, { unit }]) => unit).map(([uid, { unit }]) => [uid, { unit }])),
});
const at = (shape, people, me = "me", now = NOW) => overlay(cleanOp(raw(shape, people)), me, now);
/** The lines as they read, with a bar as `[]`. */
const read = ({ lines }) => lines.map(({ text, state, bar }) => [text, state, bar !== null && "[]"].filter(Boolean).join(" "));
const levels = ({ lines }) => lines.map(({ level }) => level);
const crowd = (count, record = () => ({})) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${String(i).padStart(2, "0")}`, record(i)]));

test("the squad without the player, in the order of the board: who needs help first, then by callsign", () => {
  const people = {
    zulu: {}, me: {}, alpha: {}, gone: { seen: NOW - 200_000 }, menu: { in_game: false }, dead: { lvl: "dead" },
    low: { lvl: "low" }, crit: { lvl: "crit" }, down: { lvl: "down", st_at: NOW - 42_000 }, nodata: { lvl: "unknown" },
  };
  const view = at("squad", people);
  assert.deepEqual(read(view), ["DOWN DOWN 0:42", "CRIT []", "LOW []", "ALPHA []", "NODATA", "ZULU []", "DEAD DEAD", "MENU", "GONE"]);
  assert.deepEqual(levels(view), ["down", "critical", "low", "up", "unknown", "up", "dead", "notingame", "offline"]);
});

test("in a platoon and a company it is the player's own squad and nobody else", () => {
  const people = { me: { unit: "s2" }, a: { unit: "s2" }, b: { unit: "s1" }, c: {} };
  for (const shape of ["platoon", "company"]) {
    assert.deepEqual(read(at(shape, people)), ["A []"]);
    assert.deepEqual(at(shape, people).interest, ["a", "me"]);
  }
});

test("location is yours even with YOU off, and QT counts down only during your jump", () => {
  const qt = { n: "drive", state: "traveling", eta: NOW + 34000 };
  const me = { place: ["Nyx System", "Nyx", "Levski"], qt };
  const here = (change = {}, now = NOW, options) => overlay(cleanOp(raw("squad", {
    me: { ...me, ...change }, other: { place: ["Elsewhere"], qt },
  })), "me", now, options).location;
  assert.deepEqual(here(), { place: "Nyx › Levski", qt: "QT 0:34" });
  assert.equal(here({}, NOW + 1000, { showSelf: true }).qt, "QT 0:33");
  assert.deepEqual(here({ place: [] }), { place: "In transit", qt: "QT 0:34" });
  for (const drive of [undefined, { ...qt, state: "aligning" }, { ...qt, state: "cooldown" }, { ...qt, eta: NOW }, { ...qt, eta: null }]) {
    assert.deepEqual(here({ qt: drive }), { place: "Nyx › Levski", qt: "" });
  }
  assert.equal(here({ in_game: false }), undefined);
  assert.equal(here({}, NOW, { lost: true }), undefined);
  assert.equal(here({ seen: NOW - 200000 }), undefined);
  assert.equal(here({ place: [], qt: undefined }), undefined);
});

test("network bar uses your shard and ping without showing yourself, stale values or another squad's data", () => {
  const data = raw("squad", { me: { shard: "s-1" }, a: { shard: "s-1" }, b: { shard: "s-2" } });
  const sample = (mine, mate, lost = false) => {
    const vitals = { me: { seen: NOW, ...mine }, a: { seen: NOW, ...mate }, b: { seen: NOW, sv: 60, ping: 5 } };
    return overlay(cleanOp({ ...data, vitals }), "me", NOW, { lost }).network;
  };
  assert.deepEqual(sample({ sv: 25, ping: 70 }, { sv: 30 }), { server: 25, ping: 70 });
  assert.deepEqual(sample({ sv: 0, ping: 0 }), { server: 0, ping: 0 });
  assert.deepEqual(sample({}, { sv: 30, ping: 20 }), { server: 30, ping: null });
  assert.deepEqual(sample({ ping: 90 }), { server: null, ping: 90 });
  assert.deepEqual(sample({ seen: NOW - 26000, sv: 25, ping: 70 }), { server: null, ping: null });
  assert.equal(sample({ sv: 25, ping: 70 }, {}, true), undefined);
  data.roster.me.in_game = false;
  assert.equal(sample({ sv: 25, ping: 70 }), undefined);
});

test("the time someone is down counts, and is left out when nobody knows it", () => {
  const people = { me: {}, a: { lvl: "down", st_at: NOW - 59_000 } };
  assert.deepEqual([0, 1000, 11_000].map((later) => read(at("squad", people, "me", NOW + later))), [["A DOWN 0:59"], ["A DOWN 1:00"], ["A DOWN 1:10"]]);
  assert.deepEqual(read(at("squad", { me: {}, a: { lvl: "down" } })), ["A DOWN"]);
});

test("up to twelve lines; with more squadmates the last one says how many more, and how many of them are down", () => {
  const rows = (count, record) => read(at("squad", { me: {}, ...crowd(count, record) }));
  assert.equal(rows(12).length, 12);
  assert.equal(rows(12).at(-1), "P11 []");
  assert.equal(rows(14).length, 12);
  assert.deepEqual(rows(14).slice(-2), ["P10 []", "+3 MORE"]);
  const down = (count) => (i) => (i < count ? { lvl: "down" } : {});
  assert.equal(rows(14, down(11)).at(-1), "+3 MORE", "those who are down are in sight");
  assert.equal(rows(14, down(12)).at(-1), "+3 MORE · 1 DOWN");
  const last = (record) => levels(at("squad", { me: {}, ...crowd(14, record) })).at(-1);
  assert.deepEqual([last(down(11)), last(down(12))], ["", "alarm"]);
});

test("without a connection there is room for one line of people less", () => {
  const lines = (count) => read(overlay(cleanOp(raw("squad", { me: {}, ...crowd(count) })), "me", NOW, { lost: true }));
  assert.deepEqual([lines(11).length, lines(11).at(-1)], [12, "P10 []"]);
  assert.deepEqual([lines(12).length, lines(12)[0], ...lines(12).slice(-2)], [12, "NO CONNECTION", "P09 []", "+2 MORE"]);
  assert.deepEqual(read(overlay(null, "me", NOW, { lost: true })), ["NO CONNECTION"]);
  assert.deepEqual(read(overlay(cleanOp(raw("platoon", { me: {} })), "me", NOW, { lost: true })), ["NO CONNECTION", "PICK YOUR SQUAD ON THE BOARD"]);
});

test("the bar: the exact health, until that is there a fifth for each step of the slow record, and none without either", () => {
  const bar = (record, hp) => {
    const op = { ...raw("squad", { me: {}, a: record }), ...(hp !== undefined && { vitals: { a: { hp, seen: NOW } } }) };
    return overlay(cleanOp(op), "me", NOW).lines[0].bar;
  };
  for (const lvl of ["up", "low", "crit"]) {
    assert.equal(bar({ lvl, hb: 3 }, 47), 47);
    assert.equal(bar({ lvl, hb: 3 }), 60);
    assert.equal(bar({ lvl, hb: 0 }), 0);
    assert.equal(bar({ lvl, hb: undefined }), null);
  }
  for (const lvl of ["unknown", "down", "dead"]) assert.equal(bar({ lvl, hb: 3 }, 47), null, lvl);
});

test("a player without a squad is told where to pick one, and nothing is loaded", () => {
  for (const shape of ["platoon", "company"]) {
    const view = at(shape, { me: {}, a: { unit: "s1" }, b: {} });
    assert.deepEqual([read(view), view.interest], [["PICK YOUR SQUAD ON THE BOARD"], []]);
  }
  assert.deepEqual(read(at("squad", { me: {}, a: {} })), ["A []"], "a squad op has the one squad");
});

test("nothing for a player who is not in the op, for nobody, and for a word of the language", () => {
  for (const me of ["other", null, "constructor"]) assert.deepEqual(at("squad", { me: {}, a: {} }, me), { lines: [], interest: [] });
  assert.deepEqual(at("squad", { me: {} }).lines, [], "nor for someone who is alone");
});

test("the address asks for it with v=ov, and nothing on the site makes such an address", () => {
  const link = parseOpHash("#r=K7QM2XPA9RTD&me=uid1&v=ov");
  assert.deepEqual([link.code, link.me, link.view], ["K7QM2XPA9RTD", "uid1", { kind: "overlay" }]);
  assert.equal(opHash(link), "#r=K7QM2XPA9RTD&me=uid1");
  const site = new URL("../", import.meta.url);
  const sources = ["index.html", ...["", "views/"].flatMap((folder) => readdirSync(new URL(`./${folder}`, site)).filter((name) => name.endsWith(".js") && name !== "config.js").map((name) => folder + name))];
  for (const name of sources) {
    const code = readFileSync(new URL(name, site), "utf8").split(/\r?\n/).filter((line) => !line.startsWith("//")).join("\n");
    assert.ok(!code.includes("v=ov"), name);
  }
});

/** The view on the fake page, with a store that notes what is asked of it. */
async function open(t, hash, { edit } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  // Before the page goes: what is set up last is not taken down first.
  let view = null;
  t.after(() => view?.close());
  const page = fakePage(t);
  const { createOverlay } = await import("../views/overlay.js");
  const link = parseOpHash(hash);
  const store = demoStore(link.demo);
  if (edit) await edit(store);
  const asked = [];
  const written = [];
  const spy = new Proxy(store, { get(target, name) {
    if (name === "watchSquad") {
      return (...rest) => {
        const watching = target.watchSquad(...rest);
        return { ...watching, setInterest(uids) { asked.push(uids); watching.setInterest(uids); } };
      };
    }
    if (typeof target[name] === "function") return (...rest) => { written.push(name); return target[name](...rest); };
    return target[name];
  } });
  view = createOverlay();
  view.open(spy, link);
  await settle();
  const says = () => page("overlay").children.map((line) => shown(line).map((part) => part.split(" | ")[1]).filter((text) => text && !text.includes("=")).join(" "));
  return { page, store, view, asked, written, says };
}
const SQUADMATES = ["cobalt", "driftwood", "halyard", "kestrel", "kestrel-before", "lodestar", "magpie", "palisade", "tungsten"].map((name) => `demo-${name}`);

test("only the squad's fast records are asked for, and nothing is written", async (t) => {
  for (const shape of ["squad", "platoon", "company"]) {
    await t.test(shape, async (each) => {
      const { asked, written } = await open(each, `#demo=${shape}&me=${DEMO_ME}&v=ov`);
      each.mock.timers.tick(30_000);
      await settle();
      assert.ok(asked.length > 1);
      for (const uids of asked) assert.deepEqual(uids, [...SQUADMATES, DEMO_ME].sort());
      assert.deepEqual(written, []);
    });
  }
});

test("drawn: names, a bar only for those who have one, and a clock that runs", async (t) => {
  const { page, says } = await open(t, `#demo=squad&me=${DEMO_ME}&v=ov`);
  t.mock.timers.tick(25_000);
  await settle();
  const names = page("overlay").children.map((line) => line.all("overlay-text")[0].textContent);
  assert.equal(names[0], "MAGPIE");
  assert.ok(!names.includes("VANGUARD"), "the player");
  assert.equal(says()[0], "MAGPIE DOWN 0:05");
  const bars = Object.fromEntries(page("overlay").children.map((line, i) => [names[i], !line.all("hp")[0].hidden]));
  assert.deepEqual([bars.MAGPIE, bars.DRIFTWOOD, bars.LODESTAR, bars.HALYARD], [false, false, false, true]);
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(says()[0], "MAGPIE DOWN 0:07");
  assert.deepEqual(page("overlay").all("btn"), []);
});

test("your own optional row stays first under your plain name, reserves a slot and keeps the warning and overflow count", () => {
  const data = raw("squad", { me: {}, ...crowd(14) });
  const op = cleanOp({ ...data, vitals: { me: { seen: NOW, hp: 83 } } });
  const view = overlay(op, "me", NOW, { showSelf: true });
  assert.equal(view.lines.length, 12);
  assert.equal(view.lines[0].text, "ME");
  assert.equal(view.lines[0].self, true);
  assert.equal(view.lines[0].hp, 83);
  assert.equal(view.lines.filter(({ id }) => id === "me").length, 1);
  assert.equal(view.lines.at(-1).text, "+4 MORE");
  assert.deepEqual(view.interest, overlay(op, "me", NOW).interest);
  const lost = read(overlay(op, "me", NOW, { showSelf: true, lost: true }));
  assert.deepEqual([lost.length, lost[0], lost[1], lost.at(-1)], [12, "NO CONNECTION", "ME []", "+5 MORE"]);
  const solo = cleanOp(raw("squad", { me: { lvl: "down", st_at: NOW - 30_000 } }));
  assert.deepEqual(read(overlay(solo, "me", NOW, { showSelf: true })), ["ME DOWN 0:30"]);
  assert.deepEqual(read(overlay(solo, "me", NOW)), []);
  const loose = overlay(cleanOp(raw("platoon", { me: {} })), "me", NOW, { showSelf: true });
  assert.deepEqual(read(loose), ["ME []", "PICK YOUR SQUAD ON THE BOARD"]);
  assert.deepEqual(loose.interest, ["me"]);
});

test("only the paired browser may toggle its own overlay row, with a boolean", () => {
  const code = "ABCDEF123456", key = "a".repeat(32);
  const tree = { ops: { [code]: { meta: { by: "leader" }, claims: { [key]: { by: "me" } } } } };
  const write = (uid, value) => afterWrites(tree, { [`ops/${code}/hudSelf/${key}`]: value }, { uid });
  assert.ok(write("me", true).tree);
  assert.ok(write("me", false).tree);
  assert.ok(write("me", "true").refused);
  assert.ok(write("leader", true).refused);
  assert.ok(write("other", null).refused);
});

test("the linked board sends preferences once per change and never for a player marked only by address", async (t) => {
  const sent = [];
  const { board, store, settings } = await openBoard(t, `#demo=squad&me=${DEMO_ME}`, {
    prepare(store) { store.setOverlayPreferences = async (...args) => { sent.push(args); }; },
  });
  board.render();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][2], "signal");
  settings.theme = "ember";
  board.render();
  board.render();
  settings.showSelf = true;
  board.render();
  board.render();
  assert.deepEqual(sent, [[store.code, sent[0][1], "signal", false], [store.code, sent[0][1], "ember", false], [store.code, sent[0][1], "ember", true]]);
  await store.setPage(store.code, null);
  await settle();
  settings.theme = "night";
  board.render();
  assert.equal(sent.length, 3);
});

test("HUD follows just its join link, switches subscriptions, and never calls a rounded fifth exact health", async (t) => {
  const subscriptions = [];
  let send;
  const { page, view } = await open(t, "#demo=squad&me=me&v=ov", { edit(store) {
    store.watchSquad = (_code, _uid, change) => {
      send = change;
      return { stop() {}, setInterest() {} };
    };
    store.watchOverlayPreferences = (_code, nonce, tell) => {
      const sub = { nonce, tell, stopped: false };
      subscriptions.push(sub);
      return () => { sub.stopped = true; };
    };
  } });
  const a = "c-" + "a".repeat(16), b = "c-" + "b".repeat(16);
  const draw = (jn, hp, lvl = "up") => {
    send({ ...raw("squad", { me: { jn }, mate: { jn: b, hb: 5, lvl } }), vitals: { mate: { seen: NOW, hp } } });
    const row = page("overlay").children[0];
    const percent = row.all("overlay-percent")[0];
    return [percent.textContent, percent.hidden, row.all("hp")[0].hidden];
  };
  assert.deepEqual(draw(a, 81), ["81%", false, false]);
  assert.deepEqual(subscriptions.map((sub) => sub.nonce), [a]);
  subscriptions[0].tell("nova", true);
  assert.equal(page("overlay").children[0].all("overlay-text")[0].textContent, "ME");
  assert.ok(page("overlay").children[0].classList.contains("overlay-self"));
  subscriptions[0].tell("nova", false);
  assert.equal(page("overlay").children.length, 1);
  assert.equal(document.documentElement.dataset.theme, "nova");
  assert.deepEqual(draw(a, 0, "crit"), ["0%", false, false]);
  assert.deepEqual(draw(a, 100), ["100%", false, false]);
  assert.deepEqual(draw(a, undefined), ["--", false, false]);
  assert.deepEqual(draw(a, 70, "down"), ["", true, true]);
  assert.equal(subscriptions.length, 1);
  draw(b, 42);
  assert.ok(subscriptions[0].stopped);
  subscriptions[0].tell("ice", true);
  assert.equal(page("overlay").children.length, 1);
  assert.equal(subscriptions[1].nonce, b);
  subscriptions[1].tell("ember");
  assert.equal(document.documentElement.dataset.theme, "ember");
  subscriptions[1].tell("invalid");
  assert.equal(document.documentElement.dataset.theme, "signal");
  view.close();
  assert.ok(subscriptions[1].stopped);
});

/** A demo store whose connection the test holds: `status()` tells the page of it, and while `mute` is set the hub says nothing. */
function held(line = {}) {
  return { line, edit(store) {
    const { watchSquad } = store;
    store.watchSquad = (code, meUid, onChange, onStatus) => {
      line.status = (news) => onStatus({ offset: 0, connected: true, problem: null, ...news });
      return watchSquad(code, meUid, (op) => { if (!line.mute) onChange(op); }, (status) => { if (!line.mute) onStatus(status); });
    };
  } };
}
const passes = async (t, seconds, view) => {
  t.mock.timers.tick(seconds * 1000);
  await settle();
  view.render();
};
const levelsOf = (page) => page("overlay").children.map((line) => line.dataset.level);

test("without a connection the first line says so, nobody goes away for it, and who is down is so for longer and longer", async (t) => {
  const { line, edit } = held();
  const { page, view, says } = await open(t, `#demo=squad&me=${DEMO_ME}&v=ov`, { edit });
  await passes(t, 25, view);
  const before = levelsOf(page);
  assert.equal(says()[0], "MAGPIE DOWN 0:05");
  line.mute = true;
  line.status({ connected: false });
  assert.deepEqual([says()[0], says()[1], levelsOf(page)[0]], ["NO CONNECTION", "MAGPIE DOWN 0:05", "warning"]);
  assert.ok(page("overlay").classList.contains("lost"));
  await passes(t, 60, view);
  assert.deepEqual(levelsOf(page).slice(1), before);
  assert.equal(says()[1], "MAGPIE DOWN 1:05");
  await passes(t, 1200, view);
  assert.deepEqual(levelsOf(page).slice(1), before, "nor are they hidden after ten minutes");
  assert.equal(says()[1], "MAGPIE DOWN 21:05");
  // Back: the old lines stay until the hub has told the new ones.
  line.status({ connected: true });
  assert.equal(says()[0], "NO CONNECTION");
  line.mute = false;
  await passes(t, 1, view);
  await passes(t, 1, view);
  assert.ok(!says().includes("NO CONNECTION"));
  assert.ok(!page("overlay").classList.contains("lost"));
  assert.ok(levelsOf(page).includes("up"));
});

test("a dead line that is noticed late: everyone as they were when the hub was last heard", async (t) => {
  const { line, edit } = held();
  const { page, view, says } = await open(t, `#demo=squad&me=${DEMO_ME}&v=ov`, { edit });
  await passes(t, 25, view);
  const before = levelsOf(page);
  line.mute = true;
  await passes(t, 40, view);
  line.status({ connected: false });
  assert.deepEqual(levelsOf(page), ["warning", ...before]);
  assert.equal(says()[1], "MAGPIE DOWN 0:45");
});

test("back again with nothing new to tell, the line goes too", async (t) => {
  const { line, edit } = held();
  const { view, says } = await open(t, `#demo=squad&me=${DEMO_ME}&v=ov`, { edit });
  line.mute = true;
  line.status({ connected: false });
  line.status({ connected: true });
  await passes(t, 2, view);
  assert.equal(says()[0], "NO CONNECTION");
  await passes(t, 2, view);
  assert.ok(!says().includes("NO CONNECTION"));
});

test("a sign-in or a reading that was refused, and a hub that does not answer", async (t) => {
  for (const problem of ["unreachable", "unconfigured", "refused"]) {
    await t.test(problem, async (each) => {
      const { line, edit } = held({ mute: true });
      const { view, says } = await open(each, `#demo=squad&me=${DEMO_ME}&v=ov`, { edit });
      line.status({ connected: false, problem });
      assert.deepEqual(says(), ["NO CONNECTION"]);
      await passes(each, 60, view);
      assert.deepEqual(says(), ["NO CONNECTION"]);
      if (problem === "refused") {
        line.status({ connected: true, problem });
        await passes(each, 10, view);
        assert.deepEqual(says(), ["NO CONNECTION"], "what was refused does not come back with the connection");
        return;
      }
      // A later try succeeds.
      line.mute = false;
      line.status({ connected: false });
      line.status({});
      await passes(each, 1, view);
      await passes(each, 1, view);
      assert.ok(says().length > 1 && !says().includes("NO CONNECTION"));
    });
  }
  await t.test("no answer", async (each) => {
    const { view, says } = await open(each, `#demo=squad&me=${DEMO_ME}&v=ov`, held({ mute: true }));
    await passes(each, 9, view);
    assert.deepEqual(says(), [], "the first moments are no lost connection");
    await passes(each, 2, view);
    assert.deepEqual(says(), ["NO CONNECTION"]);
  });
});

test("an op that has ended leaves nothing, whatever becomes of the connection", async (t) => {
  const { line, edit } = held();
  const { store, says } = await open(t, `#demo=squad&me=${DEMO_ME}&v=ov`, { edit });
  await store.endOp(store.code);
  await settle();
  line.status({ connected: false });
  assert.deepEqual(says(), []);
});

test("an op that ends leaves nothing", async (t) => {
  const { page, store } = await open(t, `#demo=squad&me=${DEMO_ME}&v=ov`);
  assert.ok(page("overlay").children.length > 0);
  await store.endOp(store.code);
  await settle();
  assert.equal(page("overlay").children.length, 0);
});

test("an address without the player or the op shows nothing and asks for nothing", async (t) => {
  for (const hash of ["#demo=squad&v=ov", "#demo=squad&me=nobody&v=ov"]) {
    await t.test(hash, async (each) => {
      const { page, asked } = await open(each, hash);
      assert.equal(page("overlay").children.length, 0);
      assert.ok(asked.every((uids) => !uids.length));
    });
  }
});

test("the whole site at that address: no other screen, no dialog and the title as it was; and back to the board", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const page = fakePage(t);
  const listeners = {};
  const location = { hash: `#demo=platoon&me=${DEMO_ME}&v=ov`, href: "https://example.test/" };
  Object.assign(globalThis, {
    location, history: { replaceState: (_state, _title, next) => { location.hash = next; } },
    addEventListener: (type, listener) => { (listeners[type] ??= []).push(listener); },
  });
  t.after(() => { delete globalThis.location; delete globalThis.history; });
  document.title = "as it was";
  await import("../app.js");
  await settle();
  const seen = () => ["landing", "message", "board", "overlay"].filter((id) => !page(id).hidden);
  const dialogs = () => document.querySelectorAll("dialog[open]").length;
  assert.deepEqual([seen(), dialogs(), document.title, document.documentElement.dataset.screen], [["overlay"], 0, "as it was", "overlay"]);
  assert.equal(page("overlay").children.length, 8);
  location.hash = `#demo=platoon&me=${DEMO_ME}`;
  for (const listener of listeners.hashchange) listener();
  await settle();
  assert.deepEqual([seen(), page("overlay").children.length], [["board"], 0]);
  // For the damaged address the window stays empty too.
  location.hash = "#r=nope&v=ov";
  for (const listener of listeners.hashchange) listener();
  assert.deepEqual([seen(), page("overlay").children.length], [["overlay"], 0]);
});

test("whoever leads the squad carries the board's star, on your own row too, and nobody else does", () => {
  const data = raw("squad", { me: {}, alpha: {}, bravo: {} });
  const led = (uid) => cleanOp({ ...data, assign: { ...data.assign, [uid]: { ...data.assign[uid], lead: "squad" } } });
  const stars = (op, options) => overlay(op, "me", NOW, options).lines.map(({ text, lead }) => [text, lead ?? null]);
  assert.deepEqual(stars(led("bravo")), [["ALPHA", null], ["BRAVO", "squad"]]);
  assert.deepEqual(stars(led("me"), { showSelf: true }), [["ME", "squad"], ["ALPHA", null], ["BRAVO", null]]);
  assert.equal(overlay(led("bravo"), "me", NOW).lines[1].leadText, "Leader");
});
