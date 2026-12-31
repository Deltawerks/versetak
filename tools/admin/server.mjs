// VerseTAK's hub admin page: a small server for this PC only. Start it with tools\Start-Admin.ps1.
// It writes no files and prints nothing about players or ops.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createAsk, createSignIn } from "./sign-in.mjs";
import { createGoogle } from "./google.mjs";
import { createHub } from "./hub.mjs";
import { createLog } from "./log.mjs";
import { createState } from "./state.mjs";
import { SPANS } from "./usage.mjs";

const HOME = new URL("./", import.meta.url);
const BOARD_URL = "https://versetak-app.web.app/";

const PAGE = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/admin.css": ["admin.css", "text/css; charset=utf-8"],
  "/admin.js": ["admin.js", "text/javascript; charset=utf-8"],
  "/charts.js": ["charts.js", "text/javascript; charset=utf-8"],
};

const HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  // Start-Admin.ps1 knows a running tool by this.
  "X-VerseTAK-Admin": "1",
};

function readJson(url) {
  try {
    return JSON.parse(readFileSync(url, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    // The parser's own message can quote the file, and hub.json holds a key.
    return null;
  }
}

/** The hub's address from hub.json, and nothing else of that file; null if it is not a hub's. */
export function readDatabaseUrl(file) {
  const address = readJson(file)?.database_url;
  if (typeof address !== "string" || !URL.canParse(address)) return null;
  const { protocol, hostname, origin } = new URL(address);
  // The sign-in token is sent there.
  const isHub = /\.(firebaseio\.com|firebasedatabase\.app)$/.test(hostname);
  return protocol === "https:" && isHub ? origin : null;
}

export function readProject(file) {
  const project = readJson(file)?.projects?.default;
  return typeof project === "string" ? project : null;
}

export function readSettings(file) {
  const settings = readJson(file);
  if (!settings) throw new Error("admin.config.json cannot be read.");
  const numbers = ["port", "budgetUsd", "freeDownloadBytesPerDay", "freeStoredBytes",
    "usdPerDownloadGb", "usdPerStoredGbMonth"];
  const wrong = numbers.find((name) => !(Number.isFinite(settings[name]) && settings[name] >= 0));
  if (wrong) throw new Error(`admin.config.json: ${wrong} has to be a number.`);
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: settings.billingTimeZone ?? "" });
  } catch {
    throw new Error("admin.config.json: billingTimeZone is not a time zone.");
  }
  return settings;
}

/** The server, not yet listening. Everything it talks to comes from outside, for the tests. */
export function createAdmin({ settings, project, databaseUrl, monitoringUrl, getToken, now, log, timeoutMs }) {
  const signIn = createSignIn({ getToken, now });
  const google = createGoogle({
    ask: createAsk({ signIn, who: "Google", timeoutMs }),
    baseUrl: monitoringUrl, project, timeZone: settings.billingTimeZone,
  });
  const askHub = createAsk({ signIn, who: "The hub", timeoutMs });
  const hub = createHub({ ask: askHub, baseUrl: databaseUrl });
  const readLog = createLog({ ask: askHub, baseUrl: databaseUrl });
  const { state, who } = createState({ google, hub, readLog, settings: { boardUrl: BOARD_URL, ...settings }, now, log });

  const server = createServer(async (request, response) => {
    const answer = (status, type, body, more = {}) => {
      response.writeHead(status, { ...HEADERS, "Content-Type": type, ...more });
      response.end(body);
    };
    const plain = "text/plain; charset=utf-8";
    try {
      // Another site's name that points at 127.0.0.1 must not get the figures.
      const { port } = server.address();
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host)) {
        return answer(403, plain, "This page is only for this PC.");
      }
      if (request.method !== "GET") return answer(405, plain, "Only GET.", { Allow: "GET" });
      const [path, query] = request.url.split("?");
      const json = async (work) => answer(200, "application/json; charset=utf-8", JSON.stringify(await work));
      if (path === "/state.json") return await json(state());
      if (path === "/log.json") {
        // A header of our own, which a page of another site cannot send here: reading the log costs downloads.
        const span = new URLSearchParams(query).get("span") ?? "";
        return Object.hasOwn(SPANS, span) ? await json(who(span, request.headers["x-read-now"] === "yes")) : answer(400, plain, "No such span.");
      }
      if (!Object.hasOwn(PAGE, path)) return answer(404, plain, "Nothing here.");
      const [file, type] = PAGE[path];
      return answer(200, type, readFileSync(new URL(`page/${file}`, HOME)));
    } catch {
      return answer(500, plain, "The tool made a mistake.");
    }
  });
  return server;
}

function main() {
  let settings;
  try {
    settings = readSettings(new URL("admin.config.json", HOME));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  const clock = () => new Date().toLocaleTimeString();
  const server = createAdmin({
    settings,
    project: readProject(new URL("../../.firebaserc", HOME)),
    databaseUrl: readDatabaseUrl(new URL("../../crates/vt-hub/hub.json", HOME)),
    monitoringUrl: "https://monitoring.googleapis.com",
    log: (line) => console.log(`${clock()}  ${line}`),
  });
  server.on("error", (error) => {
    console.error(error.code === "EADDRINUSE"
      ? `Port ${settings.port} is taken by another program.`
      : "The server could not start.");
    process.exitCode = 1;
  });
  server.listen(settings.port, "127.0.0.1", () => {
    console.log(`VerseTAK hub admin: http://127.0.0.1:${settings.port}  (Ctrl+C stops it)`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
