// The app as a whole on the fake page, for a browser that never asks the hub anything: the old copies of debriefs still go, by the PC's clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { keysFrom, remember } from "../memory.js";
import { fakePage } from "./fake-dom.mjs";

test("without contact with the hub the old debriefs go after half a minute", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  fakePage(t);
  globalThis.location = { hash: "", href: "https://example.test/" };
  t.after(() => { delete globalThis.location; });
  const debrief = (hours) => JSON.stringify({ startedAt: 1, at: Date.now() - hours * 60 * 60_000, members: {}, contracts: {}, events: [] });
  remember("vt.debrief-copy.K7QM2XPA9RT1", debrief(1));
  remember("vt.debrief-copy.K7QM2XPA9RT2", debrief(25));
  await import("../app.js");
  t.mock.timers.tick(29_000);
  assert.equal(keysFrom("vt.debrief-copy.").length, 2, "the PC's clock is not taken at its word at once");
  t.mock.timers.tick(1000);
  assert.deepEqual(keysFrom("vt.debrief-copy."), ["vt.debrief-copy.K7QM2XPA9RT1"]);
});
