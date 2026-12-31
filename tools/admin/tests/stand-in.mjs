// A stand-in for Google's monitoring service and the hub, on 127.0.0.1, with invented figures.
import { createServer } from "node:http";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
export const TOKEN = "stand-in-token";

export const SETTINGS = {
  port: 0,
  budgetUsd: 20,
  freeDownloadBytesPerDay: 377487360,
  freeStoredBytes: 1073741824,
  usdPerDownloadGb: 1,
  usdPerStoredGbMonth: 5,
  billingTimeZone: "America/Los_Angeles",
};

/** Cuts the time into periods backwards from the end, as the monitoring service does. */
function align(world, query) {
  const start = Date.parse(query.get("interval.startTime"));
  const end = Date.parse(query.get("interval.endTime"));
  const period = Number.parseInt(query.get("aggregation.alignmentPeriod"), 10) * 1000;
  const aligner = query.get("aggregation.perSeriesAligner");
  const metric = /firebasedatabase\.googleapis\.com\/([a-z_/]+)/.exec(query.get("filter"))[1];
  const valueAt = {
    "network/sent_bytes_count": world.bytesAt,
    "network/active_connections": world.boardsAt,
    "storage/total_bytes": (minute) => (minute % (6 * HOUR) === 0 ? world.storedBytes : null),
  }[metric];
  const points = [];
  for (let to = end; to > start; to -= period) {
    const values = [];
    for (let minute = Math.ceil((to - period + 1) / MINUTE) * MINUTE; minute <= to; minute += MINUTE) {
      const value = valueAt(minute);
      if (value) values.push(value);
    }
    if (values.length === 0) continue;
    const value = aligner === "ALIGN_MAX" ? Math.max(...values) : values.reduce((a, b) => a + b);
    const endTime = new Date(to).toISOString();
    points.push({
      interval: { startTime: metric.endsWith("_count") ? new Date(to - period).toISOString() : endTime, endTime },
      value: { int64Value: String(value) },
    });
  }
  return points.length ? { timeSeries: [{ points }], unit: "By" } : { unit: "By" };
}

/** `world`: bytesAt(minute), boardsAt(minute), storedBytes, ops, log (left out: a hub whose rules have none), and `refuse(path, token)`, a status or 0. */
export async function startStandIn(world) {
  const asked = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    asked.push({ method: request.method, path: url.pathname, query: url.search, token: request.headers.authorization });
    const answer = (status, body) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const status = world.refuse?.(url.pathname, request.headers.authorization);
    if (status) return answer(status, { error: "a long text from the other side" });
    if (url.pathname.startsWith("/v3/projects/")) return answer(200, align(world, url.searchParams));
    if (url.pathname === "/log.json") {
      if (world.log === undefined) return answer(400, { error: "Index not defined, a long text" });
      if (url.searchParams.get("orderBy") !== '"t1"') return answer(400, { error: "orderBy" });
      const from = Number(url.searchParams.get("startAt"));
      const newest = Number(url.searchParams.get("limitToLast"));
      const found = Object.entries(world.log ?? {}).filter(([, record]) => record.t1 >= from && record.t1 <= Number(url.searchParams.get("endAt") ?? Infinity)).sort(([, a], [, b]) => a.t1 - b.t1).slice(-newest);
      return answer(200, found.length ? Object.fromEntries(found) : null);
    }
    let value = { ops: world.ops };
    for (const key of url.pathname.replace(/\.json$/, "").split("/").filter(Boolean)) value = value?.[key] ?? null;
    if (url.searchParams.get("shallow") === "true" && value !== null && typeof value === "object") {
      value = Object.fromEntries(Object.keys(value).map((key) => [key, true]));
    }
    return answer(200, value);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    asked,
    address: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}
