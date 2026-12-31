import { test } from "node:test";
import assert from "node:assert/strict";
import { whereOf } from "../views/member.js";

const person = (extra) => ({
  level: "up", live: true, loco: "on_foot", ship: "", where: { text: "microTech › New Babbage", owner: "" }, ...extra,
});

test("same area does not hide a crew seat, an estimate, or a ground vehicle", () => {
  const read = (info) => whereOf({ view: person({ loco: "seated", ...info }), sameArea: true });
  assert.equal(read({ veh: "spaceship" }).second, "Ship unconfirmed");
  assert.equal(read({ veh: "ground" }).kind, "GROUND VEHICLE");
  const view = person({ ship: "Anvil Liberator : P", estimate: "landed", where: { text: "LIKELY ABOARD Anvil Liberator", owner: "P" } });
  assert.equal(whereOf({ view, withYou: true }).second, view.where.text);
  assert.equal(whereOf({ view, otherShard: true }).kind, "OTHER SHARD");
});

test("the where cell: WITH YOU for your ship, SAME AREA for no more than the same place", () => {
  const atShip = person({ ship: "Aegis Sabre : A", where: { text: "AT Aegis Sabre", owner: "A" } });
  const read = (row) => {
    const { kind, text, second, tip, secondTip } = whereOf(row);
    return [kind, text, second, tip, secondTip];
  };
  const area = "Same named place as you. The game does not say whether you are in the same room.";
  assert.deepEqual(read({ view: atShip, withYou: true }), ["WITH YOU", "", "AT Aegis Sabre", "WITH YOU · AT Aegis Sabre · Owner A", undefined]);
  assert.deepEqual(read({ view: person(), sameArea: true }), ["SAME AREA", "", "microTech › New Babbage", area, "microTech › New Babbage"]);
  assert.deepEqual(read({ view: atShip, sameArea: true }), ["SAME AREA", "", "AT Aegis Sabre", area, "AT Aegis Sabre · Owner A"]);
  assert.equal(whereOf({ view: person() }).kind, undefined);
});
