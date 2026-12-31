import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { byHour, createGoogle, pointsOf } from "../google.mjs";

const sample = (name) => JSON.parse(readFileSync(new URL(`fixtures/sample-${name}.json`, import.meta.url), "utf8"));
const at = (text) => Date.parse(text);

test("Google's own answers are read whole", () => {
  const sent = pointsOf(sample("sent-bytes"));
  assert.equal(sent.length, 28);
  assert.equal(sent.reduce((sum, point) => sum + point.value, 0), 117570701);
  assert.equal(Math.max(...pointsOf(sample("connections")).map((point) => point.value)), 8);
  assert.deepEqual(pointsOf(sample("storage"))[0], { end: at("2026-12-24T15:48:49Z"), value: 4520 });
  assert.deepEqual(pointsOf({ unit: "By" }), [], "no traffic at all");
});

test("a point belongs to the hour before its end", () => {
  const hours = byHour([
    { end: at("2026-12-24T10:00:00Z"), value: 1 },
    { end: at("2026-12-24T10:20:00Z"), value: 2 },
    { end: at("2026-12-24T10:30:00Z"), value: 4 },
  ]);
  assert.deepEqual([...hours], [[at("2026-12-24T09:00:00Z"), 1], [at("2026-12-24T10:00:00Z"), 6]]);
});

test("the pages of a long answer are put together", async () => {
  const tokens = [];
  const google = createGoogle({
    baseUrl: "http://127.0.0.1", project: "p", timeZone: "UTC",
    ask: async (url) => {
      const token = new URL(url).searchParams.get("pageToken");
      tokens.push(token);
      const endTime = token ? "2026-12-24T06:00:00Z" : "2026-12-24T12:00:00Z";
      return {
        timeSeries: [{ points: [{ interval: { endTime }, value: { int64Value: token ? "7" : "9" } }] }],
        ...(token ? {} : { nextPageToken: "two" }),
      };
    },
  });
  assert.equal(await google.stored(at("2026-12-24T13:00:00Z")), 9, "the latest reading counts");
  assert.deepEqual(tokens, [null, "two"]);
});

test("an answer in another shape is a plain trouble", () => {
  assert.throws(() => pointsOf({ timeSeries: [{ points: [{ value: {} }] }] }), { kind: "odd" });
});
