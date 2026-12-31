import { test } from "node:test";
import assert from "node:assert/strict";
import { claimKey, cleanOp, members, newOpPlan } from "../op.js";
import { ANSWER_MS, JOIN_MS, NEWS, NOTICES, askToLeave, askToShare, newSharing, recordOf, stepSharing } from "../sharing.js";

const T0 = 1_800_000_000_000;

/** A page that looks at the op when told to. `look` gives the phase, and what is news. */
function page(uid = "me") {
  let state = newSharing();
  return {
    look(record, secs, { connected = true, as = uid } = {}) {
      const result = stepSharing(state, { uid: as, record, connected, now: T0 + secs * 1000 });
      state = result.state;
      return [state.phase, result.news];
    },
    leave(secs) { state = askToLeave(state, T0 + secs * 1000); },
    share(secs) { state = askToShare(state, T0 + secs * 1000); },
  };
}

test("asked to leave, and left", () => {
  const { look, leave } = page();
  assert.deepEqual(look("live", 0), ["sharing", null]);
  leave(1);
  assert.deepEqual(look("live", 2), ["leaving", null]);
  assert.deepEqual(look("gone", 3), ["left", "left"]);
  assert.deepEqual(look("gone", 60), ["left", null], "told once, and no late note");
});

test("no answer: one note after ten seconds, and a later leave still counts", () => {
  const { look, leave } = page();
  look("live", 0);
  leave(0);
  assert.deepEqual(look("live", ANSWER_MS / 1000 - 0.001), ["leaving", null]);
  assert.deepEqual(look("live", ANSWER_MS / 1000), ["sharing", "no answer"]);
  assert.deepEqual(look("live", 11), ["sharing", null]);
  assert.deepEqual(look("gone", 90), ["left", "left"]);
});

test("without a connection nobody says that the program did not answer", () => {
  const { look, leave } = page();
  look("live", 0);
  leave(0);
  assert.deepEqual(look("live", 5, { connected: false }), ["leaving", null]);
  assert.deepEqual(look("live", 10, { connected: false }), ["sharing", "no connection"]);
  assert.deepEqual(look("gone", 30), ["left", "left"]);
  assert.match(NEWS["no connection"], /not confirmed yet\.$/);
});

test("leaving from the program's own icon is leaving too", () => {
  const { look } = page();
  look("live", 0);
  assert.deepEqual(look("gone", 5), ["left", "left"]);
  assert.deepEqual(page().look("gone", 0), ["left", null], "found so after a reload: nothing has just happened");
});

test("came back, by the button or without it", () => {
  const { look, share } = page();
  look("live", 0);
  look("gone", 1);
  share(2);
  assert.deepEqual(look("gone", 3), ["waiting", null]);
  assert.deepEqual(look("live", 6), ["sharing", null]);
  assert.deepEqual(look("gone", 7), ["left", "left"], "and not waiting any more");
  assert.deepEqual(look("live", 8), ["sharing", null]);
});

test("waiting for the program lasts seconds, not for good", () => {
  const { look, share } = page();
  assert.deepEqual(look("none", 0, { as: null }), ["watching", null]);
  share(0);
  assert.deepEqual(look("none", JOIN_MS / 1000 - 1, { as: null }), ["waiting", null]);
  assert.deepEqual(look("none", JOIN_MS / 1000, { as: null }), ["watching", null]);
});

test("a record nobody refreshes has stopped; it is neither waited for nor left", () => {
  const { look } = page();
  look("live", 0);
  assert.deepEqual(look("stale", 30), ["stopped", null]);
  assert.deepEqual(look("live", 40), ["sharing", null]);
});

test("the op ended: no wait is left over", () => {
  const { look, leave } = page();
  look("live", 0);
  leave(0);
  assert.deepEqual(look("ended", 3), ["watching", null]);
  assert.deepEqual(look("ended", 30), ["watching", null]);
});

test("someone else as you: the leave of the one before is not theirs", () => {
  const { look, leave } = page();
  look("live", 0);
  leave(0);
  assert.deepEqual(look("live", 1, { as: "other" }), ["sharing", null]);
  assert.deepEqual(look("live", 20, { as: "other" }), ["sharing", null]);
  assert.deepEqual(look("gone", 21), ["left", null]);
});

test("recordOf", () => {
  const record = (secs, extra) => ({ handle: "KESTREL", lvl: "up", in_game: true, seen: T0 - secs * 1000, ...extra });
  const op = cleanOp({
    ...newOpPlan("squad"),
    pages: { page: "now" }, claims: { [claimKey("c-aaaaaaaaaaaaaaaa")]: { by: "page", slot: "0" }, [claimKey("c-bbbbbbbbbbbbbbbb")]: { by: "page", slot: "1" } },
    roster: { old: record(200, { jn: "c-aaaaaaaaaaaaaaaa" }), now: record(1, { id: "new", jn: "c-bbbbbbbbbbbbbbbb" }), menu: record(1, { handle: "A", in_game: false }), off: record(200, { handle: "B" }), away: record(900, { handle: "C" }) },
  });
  const say = (uid) => recordOf(op, members(op, T0), uid);
  assert.deepEqual([null, "old", "now", "menu", "off", "away", "nobody", "constructor"].map(say),
    ["none", "replaced", "live", "live", "stale", "stale", "gone", "gone"]);
  assert.deepEqual(page("old").look("replaced", 0), ["watching", null]);
});

test("the notices", () => {
  assert.equal(NOTICES.left, "You left this op. Press SHARE MY STATUS to come back.");
  assert.equal(NOTICES.stopped, "VerseTAK on your PC has stopped answering.");
});
