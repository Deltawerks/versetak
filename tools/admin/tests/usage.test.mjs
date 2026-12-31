import { test } from "node:test";
import assert from "node:assert/strict";
import { GB, HOUR, dayOf, daysOfMonth, monthStart, perBoardHour, storedUsd } from "../usage.mjs";
import { SETTINGS } from "./stand-in.mjs";

const PACIFIC = "America/Los_Angeles";
const at = (text) => Date.parse(text);

test("a day begins and ends at midnight in Pacific time", () => {
  assert.equal(dayOf(at("2026-12-24T07:59:59Z"), PACIFIC), "2026-12-23");
  assert.equal(dayOf(at("2026-12-24T08:00:00Z"), PACIFIC), "2026-12-24");
  assert.equal(dayOf(at("2026-07-01T07:00:00Z"), PACIFIC), "2026-07-01", "summer time");
});

test("the month begins at Pacific midnight, in winter, in summer and at the turn of the year", () => {
  assert.equal(monthStart(at("2026-12-24T12:00:00Z"), PACIFIC), at("2026-12-01T08:00:00Z"));
  assert.equal(monthStart(at("2026-07-15T12:00:00Z"), PACIFIC), at("2026-07-01T07:00:00Z"));
  assert.equal(monthStart(at("2027-01-01T07:00:00Z"), PACIFIC), at("2026-12-01T08:00:00Z"));
  assert.equal(monthStart(at("2026-12-24T12:00:00Z"), "Asia/Tokyo"), at("2026-11-30T15:00:00Z"));
});

test("a day of 25 hours is one day", () => {
  // Summer time ends on 1 November 2026.
  const bytes = new Map();
  for (let hour = at("2026-11-01T07:00:00Z"); hour < at("2026-11-02T08:00:00Z"); hour += HOUR) bytes.set(hour, 1);
  const days = daysOfMonth(bytes, at("2026-11-02T20:00:00Z"), SETTINGS);
  assert.deepEqual(days.map(({ day, bytes: sum }) => [day, sum]), [["2026-11-01", 25], ["2026-11-02", 0]]);
});

test("each day has its own free amount", () => {
  const free = SETTINGS.freeDownloadBytesPerDay;
  const bytes = new Map([
    [at("2026-12-01T20:00:00Z"), free],
    [at("2026-12-02T20:00:00Z"), free + GB / 2],
    [at("2026-12-02T21:00:00Z"), GB / 2],
    [at("2026-11-30T20:00:00Z"), 9 * GB],
  ]);
  const days = daysOfMonth(bytes, at("2026-12-03T20:00:00Z"), SETTINGS);
  assert.deepEqual(days.map((day) => day.usd), [0, 1, 0]);
});

test("storage costs above the free GB", () => {
  assert.equal(storedUsd(4876, SETTINGS), 0);
  assert.equal(storedUsd(3 * GB, SETTINGS), 10);
});

test("one board for one hour is the downloads divided by the board-hours", () => {
  const bytes = new Map([[0, 5 * GB], [HOUR, GB], [2 * HOUR, GB]]);
  const minutes = new Map([[0, 600], [HOUR, 60], [2 * HOUR, 180]]);
  assert.deepEqual(perBoardHour(bytes, minutes, HOUR, SETTINGS), { boardHours: 4, bytes: GB / 2, usd: 0.5 });
  assert.deepEqual(perBoardHour(bytes, new Map(), HOUR, SETTINGS), { boardHours: 0, bytes: null, usd: null });
});
