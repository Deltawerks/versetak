import test from "node:test";
import assert from "node:assert/strict";
import { createSound } from "../sound.js";

function setup(t, missing = []) {
  const played = [], requests = [];
  const settings = { tones: true, alert: false };
  class Source {
    constructor(_, { buffer, type }) { this.name = buffer ?? type; }
    frequency = { linearRampToValueAtTime() {} };
    gain = this.frequency;
    connect(node) { return node; }
    start() { played.push(this.name); }
    stop() {}
  }
  class Context {
    state = "running";
    currentTime = 0;
    async decodeAudioData(bytes) { return bytes; }
    async resume() {}
  }
  const bindings = { AudioContext: Context, GainNode: Source, OscillatorNode: Source, AudioBufferSourceNode: Source, addEventListener() {} };
  Object.assign(globalThis, bindings);
  const heard = {};
  globalThis.addEventListener = (type, listener) => { heard[type] = listener; };
  t.after(() => { for (const key of Object.keys(bindings)) delete globalThis[key]; });
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(url);
    return { ok: !missing.includes(url), arrayBuffer: async () => url };
  });
  return { settings, played, requests, heard, sound: createSound(settings, () => {}) };
}

const bricks = "sounds/bricks.mp3";
const wilhelm = "sounds/wilhelm.mp3";
const loaded = () => new Promise((resolve) => setImmediate(resolve));

test("each DOWN round uses all three sounds once, without a repeat across rounds", async (t) => {
  const { sound, played, requests } = setup(t);
  sound.playDown();
  assert.deepEqual(played, [], "silent until armed");
  sound.start();
  sound.start();
  await loaded();
  assert.deepEqual(requests.sort(), [bricks, wilhelm]);
  for (let i = 0; i < 12; i++) {
    const last = played.at(-1);
    for (let j = 0; j < 3; j++) sound.playDown();
    assert.notEqual(played.at(-3), last);
    assert.deepEqual(played.slice(-3).sort(), [bricks, wilhelm, "triangle"]);
  }
});

test("DOWN works immediately during loading and ignores unavailable recordings", async (t) => {
  const { sound, played, settings } = setup(t, [wilhelm]);
  sound.start();
  sound.playDown();
  assert.deepEqual(played, ["triangle"]);
  await loaded();
  sound.playDown();
  sound.playDown();
  sound.playLow();
  settings.tones = false;
  sound.playDown();
  sound.playLow();
  assert.deepEqual(played, ["triangle", bricks, "triangle", "sine"]);
});

test("an offline squad keeps the arcade tone even after both downloads fail", async (t) => {
  const { sound, played } = setup(t, [bricks, wilhelm]);
  sound.start();
  await loaded();
  sound.playDown();
  sound.playDown();
  assert.deepEqual(played, ["triangle", "triangle"]);
});

test("a DOWN and a tap ask again for recordings that did not load, never twice at once and not once they are there", async (t) => {
  const again = { "a DOWN": ({ sound }) => sound.playDown(), "a tap": ({ heard }) => heard.pointerup(), "a key": ({ heard }) => heard.keydown() };
  for (const [name, act] of Object.entries(again)) await t.test(name, async (each) => {
    const missing = [bricks, wilhelm];
    const all = setup(each, missing);
    const { sound, played, requests, settings } = all;
    sound.start();
    act(all);
    act(all);
    assert.equal(requests.length, 2, "one download is under way");
    await loaded();
    missing.length = 0;
    settings.tones = false;
    act(all);
    assert.equal(requests.length, 2, "not while the tones are off");
    settings.tones = true;
    act(all);
    act(all);
    assert.equal(requests.length, 4);
    await loaded();
    played.length = 0;
    for (let i = 0; i < 9; i += 1) {
      act(all);
      sound.playDown();
    }
    await loaded();
    assert.equal(requests.length, 4, "nothing is left to ask for");
    assert.deepEqual([...new Set(played)].sort(), [bricks, wilhelm, "triangle"]);
  });
});

test("recordings that did not load are asked for again when the sound is started or tested, and only those", async (t) => {
  for (const again of ["start", "testDown"]) await t.test(again, async (each) => {
    const missing = [bricks, wilhelm];
    const { sound, played, requests } = setup(each, missing);
    sound.start();
    await loaded();
    for (let i = 0; i < 3; i += 1) {
      missing.pop();
      await sound[again]();
      await loaded();
    }
    assert.deepEqual([bricks, wilhelm].map((name) => requests.filter((url) => url === name).length), [3, 2]);
    played.length = 0;
    for (let i = 0; i < 9; i += 1) sound.playDown();
    assert.deepEqual([...new Set(played)].sort(), [bricks, wilhelm, "triangle"]);
  });
});
