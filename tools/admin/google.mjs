// Reads the hub's usage from Google's monitoring service.
import { HOUR, SPANS, hourOf, monthStart } from "./usage.mjs";
import { Trouble } from "./trouble.mjs";

const MINUTE = 60 * 1000;
const METRICS = "firebasedatabase.googleapis.com/";
/** Google's figures come a few minutes late. An older reading than this is not "now". */
const NOW_WITHIN_MS = 10 * MINUTE;
export const CHART_HOURS = 48;

/** The points of an answer as { end, value }, every series of it. */
export function pointsOf(answer) {
  const points = (answer.timeSeries ?? []).flatMap((series) => series.points ?? []).map((point) => ({
    end: Date.parse(point.interval?.endTime),
    value: Number(point.value?.int64Value ?? point.value?.doubleValue),
  }));
  if (points.some(({ end, value }) => !Number.isFinite(end) || !Number.isFinite(value))) {
    throw new Trouble("odd");
  }
  return points;
}

/** Adds points up by the hour they lie in. A point stands for the time before its end. */
export function byHour(points, join = (a, b) => a + b) {
  const hours = new Map();
  for (const { end, value } of points) {
    const hour = hourOf(end - 1);
    hours.set(hour, hours.has(hour) ? join(hours.get(hour), value) : value);
  }
  return hours;
}

const larger = (a, b) => Math.max(a, b);

export function createGoogle({ ask, baseUrl, project, timeZone }) {
  async function points(metric, aligner, start, end, periodMs) {
    if (!project) throw new Trouble("no-project");
    const found = [];
    let pageToken = "";
    do {
      const query = new URLSearchParams({
        filter: `metric.type="${METRICS}${metric}"`,
        "interval.startTime": new Date(start).toISOString(),
        "interval.endTime": new Date(end).toISOString(),
        "aggregation.alignmentPeriod": `${periodMs / 1000}s`,
        "aggregation.perSeriesAligner": aligner,
      });
      if (pageToken) query.set("pageToken", pageToken);
      const answer = await ask(`${baseUrl}/v3/projects/${encodeURIComponent(project)}/timeSeries?${query}`);
      found.push(...pointsOf(answer ?? {}));
      pageToken = answer?.nextPageToken ?? "";
    } while (pageToken);
    return found;
  }

  // Google cuts the time into periods backwards from the end asked for. Whole hours are therefore
  // asked for up to the last full hour, and the hour that is running in a request of its own.
  const times = (now) => {
    const minute = Math.floor(now / MINUTE) * MINUTE;
    const hour = hourOf(now);
    const from = Math.min(monthStart(now, timeZone), SPANS.week(now, timeZone), hour - (CHART_HOURS - 1) * HOUR);
    return { minute, hour, from };
  };

  return {
    /** Bytes sent, by hour: this month, and at least seven days and the hours of the chart. */
    async downloads(now) {
      const { minute, hour, from } = times(now);
      const [whole, running] = await Promise.all([
        points("network/sent_bytes_count", "ALIGN_SUM", from, hour, HOUR),
        minute > hour
          ? points("network/sent_bytes_count", "ALIGN_SUM", hour, minute, minute - hour)
          : [],
      ]);
      return byHour([...whole, ...running]);
    },

    /** Open boards: now, the most in each hour, and board-minutes in each hour. */
    async boards(now) {
      const { minute, hour, from } = times(now);
      const metric = "network/active_connections";
      const recentFrom = Math.min(hour, minute - NOW_WITHIN_MS);
      const [most, sums, recent] = await Promise.all([
        points(metric, "ALIGN_MAX", from, hour, HOUR),
        // Google counts the connections once a minute, so an hour's counts add up to board-minutes.
        points(metric, "ALIGN_SUM", from, hour, HOUR),
        points(metric, "ALIGN_MAX", recentFrom, minute, MINUTE),
      ]);
      const running = recent.filter(({ end }) => end > hour);
      const peaks = byHour([...most, ...running], larger);
      const minutes = byHour([...sums, ...running]);
      for (const [at, sum] of minutes) minutes.set(at, Math.min(sum, 60 * (peaks.get(at) ?? 0)));
      const last = recent.reduce((a, b) => (a && a.end >= b.end ? a : b), null);
      const fresh = last && last.end > minute - NOW_WITHIN_MS;
      return { now: fresh ? last.value : 0, peaks, minutes };
    },

    /** The database's size at its last reading, or null when there is none. */
    async stored(now) {
      const { minute, from } = times(now);
      const found = await points("storage/total_bytes", "ALIGN_MAX", from, minute, HOUR);
      return found.reduce((a, b) => (a && a.end >= b.end ? a : b), null)?.value ?? null;
    },
  };
}
