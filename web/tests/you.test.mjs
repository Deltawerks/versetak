import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanOp, newOpPlan } from "../op.js";
import { isMember, linkSays, packYou, placement, unpackYou } from "../you.js";

const member = (handle) => ({ handle, lvl: "up", seen: 1_800_000_000_000 });
const op = (shape = "platoon", assign = {}) =>
  cleanOp({ ...newOpPlan(shape), assign, roster: { u1: member("KESTREL"), u2: member("MAGPIE") } });
const FRESH = { placed: false, asked: false };
const nothing = { act: "none", unit: null };

test("you is remembered with how it was learned; anything else is nobody", () => {
  for (const by of ["pin", "link", "row"]) assert.deepEqual(unpackYou(packYou({ uid: "u-1_x", by })), { uid: "u-1_x", by });
  assert.equal(packYou(null), null);
  for (const wrong of [null, undefined, "", "u1", "guess:u1", "nonce:u1", "pin:", "pin:a/b"]) assert.equal(unpackYou(wrong), null, String(wrong));
});

/** What to do, by whether this page has placed you already and whether this tab has asked. */
const step = (you, unit, placed, asked) => placement(op(), you, unit, { placed, asked });

test("only the certain you is placed without a press", () => {
  assert.deepEqual(step({ uid: "u1", by: "pin" }, "s2", false, false), { act: "assign", unit: "s2" });
  assert.deepEqual(step({ uid: "u1", by: "pin" }, "s2", false, true), { act: "assign", unit: "s2" });
  for (const by of ["link", "row"]) assert.deepEqual(step({ uid: "u1", by }, "s2", false, false), { act: "offer", unit: "s2" }, by);
});

test("whoever is in no squad is asked once, by itself only the certain you", () => {
  for (const by of ["pin", "link", "row"]) {
    assert.deepEqual(step({ uid: "u1", by }, null, false, false), { act: by === "pin" ? "ask" : "offer", unit: null }, by);
    assert.deepEqual(step({ uid: "u1", by }, null, false, true), { act: "offer", unit: null }, `${by}: this tab has asked`);
    assert.deepEqual(step({ uid: "u1", by }, "s2", true, false), { act: "offer", unit: "s2" }, `${by}: just placed, the answer is on its way`);
  }
  assert.deepEqual(step({ uid: "u1", by: "pin" }, "s9", false, false), { act: "ask", unit: null }, "a squad this op does not have");
});

test("nothing is offered to nobody, to someone with a squad, or in a squad op", () => {
  assert.deepEqual(placement(op(), null, "s2", FRESH), nothing, "NOT YOU?");
  assert.deepEqual(placement(op("platoon", { u1: { unit: "s1" } }), { uid: "u1", by: "pin" }, "s2", FRESH), nothing);
  assert.deepEqual(placement(op("squad"), { uid: "u1", by: "pin" }, "s1", FRESH), nothing);
  assert.deepEqual(placement(op(), { uid: "gone", by: "pin" }, "s2", FRESH), nothing);
});

test("a uid that is a word of the language finds nobody", () => {
  for (const uid of ["constructor", "toString", "__proto__"]) {
    assert.equal(isMember(op(), uid), false, uid);
    assert.equal(linkSays(op(), null, uid), "wait", uid);
    assert.deepEqual(placement(op(), { uid, by: "pin" }, "s2", FRESH), nothing, uid);
  }
});

test("a link marks you only when nobody else is marked, and asks otherwise", () => {
  assert.equal(linkSays(op(), null, "u1"), "mark");
  assert.equal(linkSays(op(), { uid: "u1", by: "pin" }, "u1"), "same");
  assert.equal(linkSays(op(), { uid: "u2", by: "pin" }, "u1"), "ask");
  assert.equal(linkSays(op(), { uid: "u2", by: "row" }, "u1"), "ask");
  assert.equal(linkSays(op(), { uid: "u2", by: "link" }, "nobody"), "wait");
});
