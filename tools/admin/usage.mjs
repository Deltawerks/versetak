// The sums: hours into billing days, days into dollars, downloads into what one open board takes.
// A GB is 1024 MB here, as in the free amounts of admin.config.json.

export const HOUR = 60 * 60 * 1000;
export const GB = 1024 ** 3;

export const hourOf = (ms) => Math.floor(ms / HOUR) * HOUR;

const formats = new Map();
function partsIn(ms, timeZone) {
  if (!formats.has(timeZone)) {
    formats.set(timeZone, new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
    }));
  }
  return Object.fromEntries(formats.get(timeZone).formatToParts(ms).map((p) => [p.type, p.value]));
}

/** The day a moment is billed on, as 2026-12-24. */
export function dayOf(ms, timeZone) {
  const { year, month, day } = partsIn(ms, timeZone);
  return `${year}-${month}-${day}`;
}

/** When the billing month of a moment began. Midnight falls on a whole hour in the zones used. */
export function monthStart(ms, timeZone) {
  const month = dayOf(ms, timeZone).slice(0, 7);
  // No zone is further than 14 hours from UTC, so the first hour of the month is in this window.
  const from = Date.parse(`${month}-01T00:00:00Z`) - 14 * HOUR;
  for (let hour = from; ; hour += HOUR) {
    if (dayOf(hour, timeZone).startsWith(month)) return hour;
  }
}

function dayStart(ms, timeZone) {
  const day = dayOf(ms, timeZone);
  let start = hourOf(ms);
  while (dayOf(start - HOUR, timeZone) === day) start -= HOUR;
  return start;
}

/** The spans of the usage log, each as the moment it began. They are made of whole billing days. */
export const SPANS = {
  today: dayStart,
  /** Today and the six days before it. */
  week(ms, timeZone) {
    let start = dayStart(ms, timeZone);
    for (let day = 0; day < 6; day += 1) start = dayStart(start - HOUR, timeZone);
    return start;
  },
  month: monthStart,
};

/** Every day of the month so far, with its downloads and what they cost above the free amount. */
export const daysOfMonth = (bytesByHour, now, settings) =>
  daysSince(monthStart(now, settings.billingTimeZone), bytesByHour, now, settings);

/** The same for the days since `start`, the first moment of a billing day. */
export function daysSince(start, bytesByHour, now, settings) {
  const zone = settings.billingTimeZone;
  const days = new Map();
  for (let hour = start; hour <= now; hour += HOUR) {
    const day = dayOf(hour, zone);
    days.set(day, (days.get(day) ?? 0) + (bytesByHour.get(hour) ?? 0));
  }
  return [...days].map(([day, bytes]) => ({ day, bytes, usd: downloadUsd(bytes, settings) }));
}

/** What one day's downloads cost. */
export const downloadUsd = (bytes, settings) =>
  Math.max(0, bytes - settings.freeDownloadBytesPerDay) / GB * settings.usdPerDownloadGb;

/** What a month of storing this much costs. */
export const storedUsd = (bytes, settings) =>
  Math.max(0, bytes - settings.freeStoredBytes) / GB * settings.usdPerStoredGbMonth;

/** What one board open for one hour takes, from the hours that began at `since` or later. */
export function perBoardHour(bytesByHour, boardMinutesByHour, since, settings) {
  const sum = (byHour) =>
    [...byHour].reduce((total, [hour, value]) => (hour >= since ? total + value : total), 0);
  const boardHours = sum(boardMinutesByHour) / 60;
  if (boardHours === 0) return { boardHours, bytes: null, usd: null };
  const bytes = sum(bytesByHour) / boardHours;
  return { boardHours, bytes, usd: bytes / GB * settings.usdPerDownloadGb };
}
