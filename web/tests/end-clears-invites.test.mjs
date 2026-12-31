// Ending an op takes the party's invites with it: once the op is gone, its owner could not remove them any more.
import { test } from "node:test";
import assert from "node:assert/strict";
import { endWrites } from "../store-rules.js";
import { afterWrites } from "./hub-rules.mjs";

const CODE = "ABCDEF123456";
const OTHER = "ABCDEF654321";
const ORG = "nightOwls0000001";
const owner = { uid: "chief" };
const invites = () => ({ guest: { [ORG]: { player: "bob", key: "X".repeat(24), n: "Night Owls", tag: "OWLS" } } });
const hub = (partyInvites) => ({ ops: { [CODE]: { meta: { by: "chief" } } }, ...(partyInvites && { partyInvites }) });
/** An end that says nothing about the invites. */
const bareEnd = { [`ops/${CODE}`]: null, [`ended/${CODE}`]: true };

test("the board's own end of an op is taken with invites and without, and leaves none", () => {
  for (const before of [hub(), hub({ [CODE]: invites() })]) {
    const { tree, refused } = afterWrites(before, endWrites(CODE), owner);
    assert.ok(tree, refused);
    assert.equal(tree.ended[CODE], true);
    assert.ok(!tree.ops?.[CODE]);
    assert.ok(!tree.partyInvites?.[CODE]);
  }
});

test("an op cannot be ended while invites of its party are left", () => {
  assert.ok(afterWrites(hub({ [CODE]: invites() }), bareEnd, owner).refused);
  const { [`partyInvites/${CODE}`]: _, ...rest } = endWrites(CODE);
  assert.deepEqual(rest, bareEnd, "the invites are all that is missing");
});

test("an end without a word about invites is taken when there are none, whatever other ops have", () => {
  assert.ok(afterWrites(hub(), bareEnd, owner).tree);
  const { tree } = afterWrites(hub({ [OTHER]: invites() }), bareEnd, owner);
  assert.deepEqual(tree.partyInvites, { [OTHER]: invites() });
});
