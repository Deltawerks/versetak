// Puts the page's figures together. A part that could not be read is { trouble: "one line" }, and
// the others are still there.
import { asTrouble } from "./trouble.mjs";
import { CHART_HOURS } from "./google.mjs";
import { PAGE_OF_RECORDS, RECORDS_AT_MOST, whoUsed } from "./log.mjs";
import { HOUR, SPANS, dayOf, daysSince, daysOfMonth, hourOf, monthStart, perBoardHour, storedUsd } from "./usage.mjs";

const NOT_MORE_OFTEN_THAN_MS = 30 * 1000;
/** A long log is a large download each time, and the hub has only so much of that in a month. */
const LONG_LOG_MS = 10 * 60 * 1000;
const FULL_LOG_MS = 60 * 60 * 1000;

const lastHours = (now, count) =>
  Array.from({ length: count }, (_, i) => hourOf(now) - (count - 1 - i) * HOUR);

export function figures({ now, settings, downloads, boards, stored, hub }) {
  const zone = settings.billingTimeZone;
  const today = dayOf(now, zone);
  const chart = lastHours(now, CHART_HOURS);
  const page = {
    at: now,
    settings: {
      budgetUsd: settings.budgetUsd,
      freeDownloadBytesPerDay: settings.freeDownloadBytesPerDay,
      usdPerDownloadGb: settings.usdPerDownloadGb,
    },
    boardUrl: settings.boardUrl,
    downloads, boards, stored, hub,
  };
  if (!downloads.trouble) {
    const days = daysOfMonth(downloads, now, settings);
    const downloadsUsd = days.reduce((sum, day) => sum + day.usd, 0);
    const storing = Number.isFinite(stored?.bytes) ? storedUsd(stored.bytes, settings) : 0;
    page.downloads = {
      today: days.at(-1).bytes,
      month: days.reduce((sum, day) => sum + day.bytes, 0),
      usd: downloadsUsd + storing,
      days,
      hours: chart.map((start) => ({ start, value: downloads.get(start) ?? 0 })),
    };
  }
  if (!boards.trouble) {
    const todays = [...boards.peaks].filter(([hour]) => dayOf(hour, zone) === today);
    page.boards = {
      now: boards.now,
      peak: Math.max(boards.now, 0, ...todays.map(([, peak]) => peak)),
      hours: chart.map((start) => ({ start, value: boards.peaks.get(start) ?? 0 })),
    };
  }
  const missing = downloads.trouble ?? boards.trouble;
  page.perBoard = missing ? { trouble: missing } : {
    day: perBoardHour(downloads, boards.minutes, hourOf(now) - 23 * HOUR, settings),
    month: perBoardHour(downloads, boards.minutes, monthStart(now, zone), settings),
  };
  return page;
}

/**
 * Returns `state()`, the figures, and `who(span, isAsked)`, the usage log's part of the page. Both are read
 * again when the last ones are older than 30 seconds, but a long log after ten minutes and one that is at its
 * limit after an hour, unless the owner has asked for it (`isAsked`).
 */
export function createState({ google, hub, readLog, settings, now = Date.now, log = () => {} }) {
  const said = new Map();
  let last = null;
  let held = null;

  async function part(name, work) {
    try {
      const result = await work();
      if (said.delete(name)) log(`${name}: works again`);
      return result;
    } catch (error) {
      const trouble = asTrouble(error);
      if (said.get(name) !== trouble.kind) log(`${name}: ${trouble.message}`);
      said.set(name, trouble.kind);
      return { trouble: trouble.message };
    }
  }

  async function read(at) {
    const [downloads, boards, stored, players] = await Promise.all([
      part("Downloads", () => google.downloads(at)),
      part("Open boards", () => google.boards(at)),
      part("Stored", async () => ({ bytes: await google.stored(at) })),
      part("Who is sharing", () => hub(at)),
    ]);
    return { downloads, page: figures({ now: at, settings, downloads, boards, stored, hub: players }) };
  }

  const isOld = (reading, at) => !reading || at - reading.at >= (reading.restMs ?? NOT_MORE_OFTEN_THAN_MS);

  function latest() {
    const at = now();
    if (isOld(last, at)) last = { at, read: read(at) };
    return last.read;
  }

  async function who(span, isAsked = false) {
    const at = now();
    const from = SPANS[span](at, settings.billingTimeZone);
    // A longer span that was just read holds the shorter ones too.
    // One at its limit has the newest records there are, whatever the span.
    const isDue = isOld(held, at) || (isAsked && at - held.at >= NOT_MORE_OFTEN_THAN_MS);
    if (isDue || (held.from > from && !held.isFull)) {
      held = { at, from, read: part("Usage log", async () => ({ log: await readLog(from) })) };
    }
    const mine = held;
    const [{ trouble, log: found }, { downloads, page }] = await Promise.all([mine.read, latest()]);
    if (trouble) return { span, trouble };
    if (!found) return { span, absent: "The usage log is not on this hub yet." };
    mine.isFull = found.records.length >= RECORDS_AT_MOST;
    if (found.records.length >= PAGE_OF_RECORDS) mine.restMs = mine.isFull ? FULL_LOG_MS : LONG_LOG_MS;
    const google = downloads.trouble ? null
      : daysSince(from, downloads, at, settings).reduce(
        (sum, day) => ({ ...sum, bytes: sum.bytes + day.bytes, usd: sum.usd + day.usd }), { bytes: 0, usd: 0, hours: downloads });
    const opNames = new Map((page.hub.live ?? []).map((op) => [op.code, op.name]));
    return { span, from, ...(mine.isFull && { readAt: mine.at }), cut: found.cutAt >= from, ...whoUsed(found.records, { from, google, opNames }) };
  }

  return { state: async () => (await latest()).page, who };
}
