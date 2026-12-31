import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLES } from "../logic.js";
import { createRolePanel } from "../views/role.js";
import { assignmentAccess } from "../you.js";
import { claimKey, cleanOp, newOpPlan } from "../op.js";
import { afterWrites } from "./hub-rules.mjs";

test("only a paired player or that player's squad leader can set their role, including through ORG", () => {
  const code = "ABCDEF123456";
  const jn = "c-1234567890ABCDEF";
  const jk = claimKey(jn);
  const caller = { uid: "page" };
  function opFor(shape) {
    const op = newOpPlan(shape);
    op.meta.by = "owner";
    op.roster = { a: { handle: "A", jn, jk }, b: { handle: "B" } };
    op.claims = { [jk]: { by: "page", slot: "0" } };
    op.pages = { page: "a", impostor: "a" };
    op.assign = { a: { lead: "squad" }, b: { role: "pilot" } };
    return op;
  }
  const allowed = (op, writes, uid = caller.uid) => Boolean(afterWrites({ ops: { [code]: op } },
    Object.fromEntries(Object.entries(writes).map(([path, value]) => ["ops/" + code + "/" + path, value])), { uid }).tree);
  const check = (op, who, yes, page = caller.uid) => {
    assert.equal(assignmentAccess(cleanOp(op), page, who).role, yes, "board for " + page + " editing " + who);
    assert.equal(allowed(op, { ["assign/" + who + "/role"]: "medic" }, page), yes, "hub for " + page + " editing " + who);
  };
  const squad = opFor("squad");
  check(squad, "b", true);
  check(squad, "b", false, "owner");
  check(squad, "b", false, "impostor");
  check(squad, "a", false, "impostor");
  assert.ok(allowed(squad, { "assign/a/lead": null, "assign/b/lead": "squad" }, "owner"));
  assert.ok(!allowed(squad, { "assign/a/lead": null, "assign/b/lead": "squad" }));
  assert.ok(!allowed(squad, { "assign/b": null }, "owner"));
  delete squad.roster.a.jk;
  check(squad, "b", false);
  check(squad, "a", false);
  const op = opFor("platoon");
  check(op, "b", false); // two unassigned members are not a squad
  op.assign.a.unit = "s1";
  op.assign.b.unit = "s2";
  check(op, "b", false);
  assert.ok(!allowed(op, { "assign/a/unit": "s2" }));
  assert.ok(allowed(op, { "assign/a/unit": "s2", "assign/a/lead": null }));
  assert.ok(!allowed(op, { "assign/b/unit": "s1", "assign/b/role": "engineer" }));
  op.assign.b.unit = "s1";
  check(op, "b", true);
  for (const lead of ["company", "platoon", null]) {
    op.assign.a.lead = lead;
    check(op, "a", true);
    check(op, "b", false);
    assert.ok(!allowed(op, { "assign/a/lead": "squad" }));
    assert.ok(!allowed(op, { "assign/b/role": null }));
    assert.ok(!allowed(op, { "assign/b": { unit: "s1" } }));
    assert.ok(!allowed(op, { "assign/b": null }));
  }
});

/** An element that knows only what the role menu uses. `fire` calls its listeners; `target` is the element unless told. */
function fakeElement(found = []) {
  const listeners = {};
  const element = {
    dataset: {}, children: [], textContent: "", title: "", open: false,
    append: (...items) => element.children.push(...items),
    replaceChildren: (...items) => { element.children = items; },
    attributes: {}, setAttribute(name, value) { element.attributes[name] = value; },
    focus: () => { globalThis.document.activeElement = element; },
    querySelectorAll: () => found,
    addEventListener: (type, listener) => (listeners[type] ??= []).push(listener),
    fire: (type, event = {}) => { for (const listener of listeners[type] ?? []) listener({ target: element, ...event }); },
    showModal: () => { element.open = true; },
    close: () => { element.open = false; },
  };
  return element;
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

/** The menu, just opened for a medic, on a clock of its own. `person`: what is different about them. */
function openMenu(t, person = {}, shape = "company", write = () => {}) {
  const closeButton = fakeElement();
  const byId = { role: fakeElement([closeButton]), "role-grid": fakeElement(), "role-who": fakeElement() };
  for (const id of ["role-lead", "role-lead-icon", "role-lead-text", "role-lead-note"]) byId[id] = fakeElement();
  globalThis.document = { getElementById: (id) => byId[id], createElement: () => fakeElement(), createElementNS: () => fakeElement() };
  t.after(() => { delete globalThis.document; });
  let clock = 5000;
  const stored = [];
  const rights = { role: true, lead: true };
  const panel = createRolePanel({ access: () => rights, pick: (uid, patch) => stored.push([uid, patch]), lead: (uid, lead) => { stored.push([uid, lead]); return write(); } }, { now: () => clock });
  const view = { uid: "u1", handle: "KESTREL", role: "medic", unit: "s1", lead: null, ...person };
  const open = () => panel.open(view, shape);
  open();
  return {
    dialog: byId.role, closeButton, stored, open, leadButton: byId["role-lead"], words: byId["role-lead-text"], note: byId["role-lead-note"],
    rights, become: (change) => panel.update([{ ...view, ...change }]),
    pass: (ms) => { clock += ms; },
    // A browser counts the presses of a mouse or a finger in `detail`, and gives 0 for a key.
    click: (role, detail = 1) => byId["role-grid"].children[ROLES.indexOf(role)].fire("click", { detail }),
    clickOutside() {
      byId.role.fire("pointerdown");
      byId.role.fire("click", { detail: 1 });
    },
  };
}

test("an open role menu loses its controls as soon as the player loses permission", (t) => {
  const menu = openMenu(t);
  menu.rights.lead = false;
  menu.become({});
  assert.equal(menu.leadButton.hidden, true);
  menu.leadButton.fire("click", { detail: 0 });
  menu.rights.role = false;
  menu.become({});
  assert.equal(menu.dialog.open, false);
  menu.click("pilot", 0);
  assert.deepEqual(menu.stored, []);
});

test("the second click of a double-click neither picks a role nor closes the menu", (t) => {
  const menu = openMenu(t);
  menu.pass(100);
  menu.click("pilot", 2);
  menu.click("pilot", 1);
  menu.click("medic");
  menu.clickOutside();
  assert.deepEqual([menu.stored, menu.dialog.open], [[], true]);
  menu.pass(299);
  menu.click("pilot");
  assert.deepEqual([menu.stored, menu.dialog.open], [[], true]);
  menu.pass(1);
  menu.click("pilot");
  assert.deepEqual([menu.stored, menu.dialog.open], [[["u1", { role: "pilot" }]], false]);
});

test("a click outside closes the menu after that moment, and each opening has its own", (t) => {
  const menu = openMenu(t);
  menu.pass(400);
  menu.clickOutside();
  assert.equal(menu.dialog.open, false);
  menu.open();
  menu.pass(100);
  menu.clickOutside();
  assert.equal(menu.dialog.open, true);
  assert.deepEqual(menu.stored, []);
});

test("a key on a role and the close button work at once", (t) => {
  const menu = openMenu(t);
  menu.pass(100);
  menu.click("pilot", 0);
  assert.deepEqual([menu.stored, menu.dialog.open], [[["u1", { role: "pilot" }]], false]);
  menu.open();
  menu.closeButton.fire("click", { detail: 1 });
  assert.equal(menu.dialog.open, false);
});

test("the leader button gives the lead and takes it away, and the menu stays open", async (t) => {
  const menu = openMenu(t);
  assert.deepEqual([menu.leadButton.hidden, menu.note.hidden, menu.words.textContent], [false, true, "Squad leader"]);
  assert.equal(menu.leadButton.attributes["aria-pressed"], "false");
  menu.pass(100);
  menu.leadButton.fire("click", { detail: 2 });
  assert.deepEqual(menu.stored, [], "the rest of a double-click");
  menu.leadButton.fire("click", { detail: 0 });
  assert.deepEqual([menu.stored, menu.dialog.open], [[["u1", "squad"]], true]);
  menu.become({ lead: "squad" });
  assert.equal(menu.leadButton.attributes["aria-pressed"], "true");
  await settled();
  menu.pass(400);
  menu.leadButton.fire("click", { detail: 1 });
  assert.deepEqual([menu.stored.at(-1), menu.dialog.open], [["u1", null], true]);
});

test("a platoon leader has a line instead of the button, and someone without a squad neither", (t) => {
  const menu = openMenu(t, { lead: "platoon" });
  assert.deepEqual([menu.leadButton.hidden, menu.note.hidden, menu.note.textContent], [true, false, "Platoon leader · change it in PARTY"]);
  menu.become({ unit: null, lead: null });
  assert.deepEqual([menu.leadButton.hidden, menu.note.hidden], [true, true]);
  menu.become({});
  menu.leadButton.focus();
  menu.become({ lead: "company" });
  assert.notEqual(globalThis.document.activeElement, menu.leadButton, "the focus does not stay on a button that is gone");
});

test("a second press on the leader button waits for the first write and 400 ms more, so a double-click gives the lead once", async (t) => {
  let done;
  const menu = openMenu(t, {}, "company", () => new Promise((resolve) => { done = resolve; }));
  const press = (detail) => menu.leadButton.fire("click", { detail });
  menu.pass(1000);
  press(1);
  menu.become({ lead: "squad" });
  press(2);
  menu.pass(5000);
  press(1);
  press(0);
  assert.deepEqual(menu.stored, [["u1", "squad"]], "the write has not settled");
  done();
  await settled();
  menu.pass(399);
  press(1);
  press(0);
  assert.equal(menu.stored.length, 1, "nor the moment after it");
  menu.pass(1);
  press(1);
  assert.deepEqual(menu.stored.at(-1), ["u1", null]);
});

test("a write that never settles does not hold the button in the next menu", (t) => {
  const menu = openMenu(t, {}, "company", () => new Promise(() => {}));
  menu.pass(400);
  menu.leadButton.fire("click", { detail: 1 });
  menu.dialog.close();
  menu.open();
  menu.pass(400);
  menu.leadButton.fire("click", { detail: 1 });
  assert.equal(menu.stored.length, 2);
});
