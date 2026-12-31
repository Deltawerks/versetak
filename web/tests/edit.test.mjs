import { test } from "node:test";
import assert from "node:assert/strict";
import { createField, createHeld } from "../edit.js";

/** A `later` that runs only when told to. */
function clock() {
  const waiting = [];
  return { later: (fn) => waiting.push(fn), run: () => waiting.splice(0).forEach((fn) => fn()) };
}

test("held: the new value shows until the op has it, then the op's", async () => {
  const { later } = clock();
  const held = createHeld(() => {}, later);
  assert.equal(held.show("s1"), "s1");
  const saving = held.hold("s2", Promise.resolve());
  assert.equal(held.show("s1"), "s2", "a redraw from the old op does not take it back");
  assert.equal(await saving, true);
  assert.equal(held.show("s1"), "s2", "the op may arrive after the answer");
  assert.equal(held.show("s2"), "s2");
  assert.equal(held.show("s3"), "s3", "someone else's later change shows");
});

test("held: a refused change goes back at once, and one that somebody overwrote after a moment", async () => {
  const { later, run } = clock();
  let redraws = 0;
  const held = createHeld(() => { redraws += 1; }, later);
  assert.equal(await held.hold("s2", Promise.reject(new Error("no"))), false);
  assert.deepEqual([held.show("s1"), redraws], ["s1", 1]);
  await held.hold("s3", Promise.resolve());
  run();
  assert.deepEqual([held.show("s1"), redraws], ["s1", 2]);
});

test("held: an older change that ends does not release a newer one", async () => {
  const { later, run } = clock();
  const held = createHeld(() => {}, later);
  const first = held.hold("a", Promise.reject(new Error("no")));
  held.hold("b", new Promise(() => {}));
  await first;
  run();
  assert.equal(held.show("old"), "b");
});

test("held: going back to the old value before the answer is a change of its own", async () => {
  const { later } = clock();
  const held = createHeld(() => {}, later);
  held.hold("medic", new Promise(() => {}));
  held.hold("sniper", new Promise(() => {}));
  assert.equal(held.show("sniper"), "sniper", "the op still has the first value");
  assert.equal(held.show("medic"), "sniper", "the first change arrives and does not show");
});

const upper = (value) => value.trim().toUpperCase();
const field = (more) => createField({ clean: upper, later: () => {}, ...more });

test("field: only what was changed here is saved, as it will be stored", () => {
  const name = field();
  assert.equal(name.update("ALPHA", ""), "ALPHA");
  name.edit();
  assert.equal(name.commit("ALPHA"), null, "untouched");
  name.edit();
  assert.equal(name.commit(" alpha "), null, "the same once it is clean");
  name.edit();
  assert.equal(name.commit("shield wall"), "SHIELD WALL");
  assert.equal(name.commit("x"), null, "nobody was in it");
});

test("field: an emptied name goes back, an emptied title is saved", () => {
  const [name, title] = [field(), field({ optional: true })];
  for (const one of [name, title]) {
    one.update("ALPHA", "");
    one.edit();
  }
  assert.equal(name.commit("  "), null);
  assert.equal(name.shown(), "ALPHA");
  assert.equal(title.commit(""), "");
});

test("field: someone else's rename shows in an untouched field and never takes an edit away", () => {
  const name = field();
  name.update("ALPHA", "");
  name.edit();
  assert.equal(name.update("BRAVO", "ALPHA"), "BRAVO");
  assert.equal(name.commit("BRAVO"), null, "the old name is not written back");
  name.edit();
  assert.equal(name.update("CHARLIE", "hal"), "hal");
  assert.equal(name.isEdited("hal"), true);
  assert.equal(name.leave(), "CHARLIE");
  assert.equal(name.isEdited("CHARLIE"), false);
});

/** A text or a list as the page drives it: `writes` holds what was sent, `text` what it says; `answer` is the hub's. */
function typing(saved, { answer = () => Promise.resolve(), ...more } = {}) {
  const name = field(more);
  const box = { text: name.update(saved, ""), writes: [] };
  return Object.assign(box, {
    type(text) {
      name.edit();
      box.text = text;
    },
    commit() {
      const value = name.commit(box.text);
      if (value !== null) {
        box.writes.push(value);
        box.saved = name.hold(value, answer());
      }
      box.text = name.shown();
    },
    blur() { box.text = name.leave(); },
    esc() { if (name.isEdited(box.text)) box.text = name.leave(); },
    draw() { box.text = name.shown(); },
    op(value) { box.text = name.update(value, box.text); },
    offered: () => name.unsaved(box.text) !== null,
  });
}

test("typed, then Enter or the tick: one write, however often it is pressed", () => {
  const box = typing("ALPHA");
  assert.equal(box.offered(), false, "nothing to save yet");
  box.type("shield");
  assert.equal(box.offered(), true, "the tick shows");
  for (let i = 0; i < 90; i += 1) box.commit();
  assert.deepEqual([box.writes, box.text, box.offered()], [["SHIELD"], "SHIELD", false]);
  box.blur();
  assert.deepEqual([box.writes, box.text], [["SHIELD"], "SHIELD"]);
});

test("typed, then left in any other way, or Esc: no write, and the saved value is back", () => {
  for (const way of ["blur", "esc"]) {
    const box = typing("ALPHA");
    box.type("half ty");
    box[way]();
    assert.deepEqual([box.writes, box.text, box.offered()], [[], "ALPHA", false], way);
    box.commit();
    assert.deepEqual(box.writes, [], `${way}: nothing is left to save`);
  }
});

test("a rename by someone else while the field is edited: the edit stays; a commit writes it, leaving shows theirs", () => {
  const [kept, left] = [typing("ALPHA"), typing("ALPHA")];
  for (const box of [kept, left]) {
    box.type("shield");
    box.op("BRAVO");
    assert.equal(box.text, "shield");
  }
  kept.commit();
  assert.deepEqual([kept.writes, kept.text], [["SHIELD"], "SHIELD"]);
  left.blur();
  assert.deepEqual([left.writes, left.text], [[], "BRAVO"]);
});

test("a field that was never touched follows the op and writes nothing", () => {
  const box = typing("ALPHA");
  box.op("BRAVO");
  box.commit();
  box.blur();
  assert.deepEqual([box.writes, box.text], [[], "BRAVO"]);
});

test("an emptied name is not offered for saving and goes back; an emptied title can be committed", () => {
  const [name, title] = [typing("ALPHA"), typing("RIFLES", { optional: true })];
  for (const box of [name, title]) {
    box.type(" ");
  }
  assert.deepEqual([name.offered(), title.offered()], [false, true]);
  name.commit();
  title.commit();
  assert.deepEqual([name.writes, name.text, title.writes, title.text], [[], "ALPHA", [""], ""]);
});

test("field: nothing pending shows in the next op", () => {
  const name = field();
  name.update("ALPHA", "");
  name.hold("PENDING", new Promise(() => {}));
  name.drop();
  assert.equal(name.update("ALPHA", "PENDING"), "ALPHA");
});

test("field: sniper, medic, sniper before the op has answered saves both changes", () => {
  const role = createField({ optional: true, later: () => {} });
  role.update("sniper", "");
  role.edit();
  assert.equal(role.commit("medic"), "medic");
  role.hold("medic", new Promise(() => {}));
  role.edit();
  assert.equal(role.commit("sniper"), "sniper");
});

test("someone else renames the unit; typing the name the edit began with is a change", () => {
  const box = typing("ALPHA");
  box.type("alph");
  box.op("BRAVO");
  box.type("alpha");
  assert.equal(box.offered(), true);
  box.commit();
  assert.deepEqual(box.writes, ["ALPHA"]);
});

test("an edit typed back to the saved name is no edit: the next rename shows", () => {
  const box = typing("ALPHA");
  box.type("ALPH");
  box.type("ALPHA");
  box.op("BRAVO");
  assert.deepEqual([box.text, box.offered()], ["BRAVO", false]);
});

/** A list: its values are stored as they are, and "" (no lead, unassigned) is one of them. */
const list = (saved, more) => typing(saved, { clean: (value) => value, optional: true, ...more });

test("list: keys, then Enter: one write of the last step only", () => {
  const box = list("");
  box.type("platoon");
  box.type("company");
  assert.deepEqual([box.writes, box.offered()], [[], true], "a step writes nothing, and the hint shows");
  box.commit();
  box.commit();
  box.blur();
  assert.deepEqual([box.writes, box.text], [["company"], "company"]);
});

test("list: keys, then Tab, or the member leaves: no write, and the saved value is back", () => {
  // Both reach the page as a loss of focus, the second while the row is being removed.
  const box = list("");
  box.type("company");
  box.op(""); // a redraw in between keeps the step
  assert.equal(box.text, "company");
  box.blur();
  assert.deepEqual([box.writes, box.text, box.offered()], [[], "", false]);
});

test("list: a pick is written at once, once", () => {
  const box = list("sniper");
  box.type("medic");
  box.commit();
  box.blur();
  assert.deepEqual([box.writes, box.text], [["medic"], "medic"]);
});

test("list: a refused choice goes back to what the op says", async () => {
  const box = list("", { answer: () => Promise.reject(new Error("refused")) });
  box.type("company");
  box.commit();
  assert.equal(await box.saved, false);
  box.draw();
  assert.deepEqual([box.writes, box.text], [["company"], ""]);
});
