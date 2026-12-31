// The awards of an op: who gets one, how several are named, and when there is none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { awards } from "../awards.js";

const person = (n, counts = {}, t = 60) => ({ n, t, ...counts });
const task = (u, n, c) => ({ u, t: `${u} contract ${n}`, n, ...(c && { c }) });
/** The text of one award, undefined when it is not there. */
const textOf = (title, people, tasks = []) => awards(people, tasks).find((award) => award.title === title)?.text;

test("all four awards, in their order", () => {
  const people = [person("SNUFFY", { d: 1, b: 3, s: 20 }), person("KESTREL", { d: 2, k: 1, b: 1, s: 250 }), person("MOROZ")];
  assert.deepEqual(awards(people, [task("ALPHA", 4), task("BRAVO", 3), task("BRAVO", 2, true)]), [
    { title: "Got picked up most", text: "SNUFFY (3 times)" }, { title: "Longest down", text: "KESTREL (4:10)" },
    { title: "Never went down", text: "MOROZ" }, { title: "Most objectives", text: "BRAVO (5)" },
  ]);
});

test("no award without anybody, or where nothing happened", () => {
  assert.deepEqual(awards([], []), []);
  assert.deepEqual(awards([person("MOROZ"), person("VEX", { d: 0, k: 0, b: 0, s: 0 })], [task("ALPHA", 0), task("BRAVO", 0, true)]), []);
});

test("picked up once is one time", () => {
  assert.equal(textOf("Got picked up most", [person("SNUFFY", { b: 1 })]), "SNUFFY (1 time)");
});

test("the time down is written as in the board's debrief, also past an hour", () => {
  assert.equal(textOf("Longest down", [person("KESTREL", { s: 7 })]), "KESTREL (0:07)");
  assert.equal(textOf("Longest down", [person("KESTREL", { s: 3723 })]), "KESTREL (1:02:03)");
});

test("all with the same number are named in the order of the list, three at most", () => {
  const five = ["MOROZ", "ROVER", "VEX", "ABEL", "WREN"];
  const same = (count, counts) => five.slice(0, count).map((n) => person(n, counts));
  assert.equal(textOf("Got picked up most", [person("NOMAD", { b: 1 }), ...same(2, { b: 2 })]), "MOROZ, ROVER (2 times)");
  assert.equal(textOf("Got picked up most", same(3, { b: 2 })), "MOROZ, ROVER, VEX (2 times)");
  assert.equal(textOf("Longest down", same(5, { s: 250 })), "MOROZ, ROVER, VEX +2 (4:10)");
  assert.equal(textOf("Never went down", [person("NOMAD", { d: 1 }), ...same(4)]), "MOROZ, ROVER, VEX +1");
  assert.equal(textOf("Most objectives", [], five.map((name) => task(name, 5))), "MOROZ, ROVER, VEX +2 (5)");
});

test("never went down: there for five minutes, neither down nor dead, and only when somebody else was", () => {
  const people = [person("SHORT", {}, 4), person("ENOUGH", {}, 5), person("DOWN", { d: 1 }), person("DEAD", { k: 1 })];
  assert.equal(textOf("Never went down", people), "ENOUGH");
  assert.equal(textOf("Never went down", [person("ENOUGH"), person("DEAD", { k: 1 }, 1)]), "ENOUGH");
  assert.equal(textOf("Never went down", [person("ENOUGH"), person("MOROZ")]), undefined);
  assert.equal(textOf("Never went down", [person("DOWN", { d: 1 }), person("SHORT", {}, 4)]), undefined);
});

test("a squad may have any name", () => {
  assert.equal(textOf("Most objectives", [], [task("__proto__", 2), task("ALPHA", 1), task("constructor", 2)]), "__proto__, constructor (2)");
});
