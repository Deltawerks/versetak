import { test } from "node:test";
import assert from "node:assert/strict";
import { launch } from "../views/launch.js";

/** A page that only knows frames. `throws`: what a browser does that does not know the link type. */
function fakePage(t, throws = false) {
  const frames = [];
  globalThis.document = {
    createElement(tag) {
      const frame = { tag, went: null, remove: () => frames.splice(frames.indexOf(frame), 1) };
      frame.contentWindow = { location: { set href(link) {
        if (throws) throw new Error("unknown protocol");
        frame.went = link;
      } } };
      return frame;
    },
    body: { append: (frame) => frames.push(frame) },
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => { delete globalThis.document; });
  return frames;
}

test("a link is opened in a hidden frame of its own, which goes after a minute", (t) => {
  const frames = fakePage(t);
  assert.equal(launch("versetak://leave"), true);
  assert.deepEqual(frames.map(({ tag, hidden, went }) => [tag, hidden, went]), [["iframe", true, "versetak://leave"]]);
  t.mock.timers.tick(30_000);
  launch("versetak://join/X");
  assert.deepEqual(frames.map(({ went }) => went), ["versetak://join/X"], "one frame at a time");
  t.mock.timers.tick(59_999);
  assert.equal(frames.length, 1, "the first one's time does not count for the second");
  t.mock.timers.tick(1);
  assert.equal(frames.length, 0);
});

test("a browser that does not know the link type is told apart, and nothing stays behind", (t) => {
  const frames = fakePage(t, true);
  assert.equal(launch("versetak://leave"), false);
  assert.equal(frames.length, 0);
});
