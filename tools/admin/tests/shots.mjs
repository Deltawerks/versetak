// Takes pictures of the page with invented figures, in a headless Edge.
// usage: node tools\admin\tests\shots.mjs <folder for the pictures> [only names that begin with this]
// Anything the browser reports as an error is printed as a "page problem", and the exit code is then 1.
// A picture whose name begins with "who-" shows the whole page, not only the first screen.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdmin } from "../server.mjs";
import { SETTINGS, TOKEN, startStandIn } from "./stand-in.mjs";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const MB = 1024 ** 2;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const [folder, only = ""] = process.argv.slice(2);
if (!folder) throw new Error("Say which folder the pictures go to.");
mkdirSync(folder, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const now = Date.now();
const boardsAt = (minute) => {
  const hour = new Date(minute).getHours();
  const evening = Math.max(0, 5 - Math.abs(hour - 20));
  return Math.round(evening * (1 + (Math.floor(minute / (24 * HOUR)) % 4))) + (now - minute < 3 * HOUR ? 4 : 0);
};
const names = ["ALPHA", "BRAVO", "CHARLIE", "DELTA", "ECHO", "FOXTROT", "GOLF", "HOTEL", "INDIA", "JULIET", "KILO", "LIMA"];
const op = (name, shape, hoursAgo, count) => ({
  meta: { name, shape, created: now - hoursAgo * HOUR },
  roster: Object.fromEntries(names.slice(0, count).map((n, i) => [`${name}${i}`,
    { handle: `SIM ${n}`, ver: i % 4 ? "0.2.5" : "0.2.4", seen: now }])),
});
const world = {
  bytesAt: (minute) => Math.round(boardsAt(minute) * 0.42 * MB),
  boardsAt,
  storedBytes: 4876,
  ops: {
    AAAAAAAAAAA1: op("Sim cargo run", "squad", 1.2, 4),
    BBBBBBBBBBB2: op("Sim siege of the long-named outpost", "company", 3.5, 12),
    CCCCCCCCCCC3: op("Sim patrol", "platoon", 27, 7),
    DDDDDDDDDDD4: { meta: { name: "Sim idle", shape: "squad" } },
  },
};

// Two weeks of evenings: every player's program and board, an overlay and a watcher now and then.
const codes = Object.keys(world.ops);
const log = {};
const session = (k, op, evening, i, minutes, mb, more) => {
  const t1 = Math.min(now, evening + (i * 7 + minutes) * MINUTE);
  log[`s${Object.keys(log).length}`] = { k, op, v: k === "p" ? "0.2.6" : "web", t0: evening + i * 7 * MINUTE, t1, rx: Math.round(mb * MB), ...more };
};
for (let ago = 0; ago < 14; ago += 1) {
  // Evenings at 19:00, when the hub sends the most; a record must not claim more than the hub sent.
  const evening = ago === 0 ? now - 3 * HOUR : new Date(now - ago * 24 * HOUR).setHours(19, 0, 0, 0);
  names.slice(0, 12 - (ago % 5)).forEach((name, i) => {
    const callsign = i === 5 ? "SIM FOXTROT OF THE VERY LONG CALLSIGN 40" : `SIM ${name}`;
    session("p", codes[i % 3], evening, i, 95 - i * 4, 0.6 + i / 9, { u: `u${i}`, n: callsign, tx: MB });
    if (i % 3 !== 2) session(i % 4 ? "b" : "o", codes[i % 3], evening, i + 1, 80 - i * 3, 21 - i * 1.7, { u: `b${i}`, m: `u${i}` });
  });
  session("b", codes[1], evening, 2, 40, 9, { u: "w" });
}

// Anyone can file a record like this one. It is listed and not counted.
log.junk = { u: "x", k: "p", op: codes[1], n: "SIM JUNK", v: "0.2.6", t0: now - 20 * MINUTE, t1: now, rx: 1e12, tx: 0 };

const standIn = await startStandIn({ ...world, log });
const emptyLog = await startStandIn({ ...world, log: null });
const noLog = await startStandIn(world);
const listen = async (options) => {
  const server = createAdmin({ settings: SETTINGS, project: "example", getToken: async () => TOKEN, ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, address: `http://127.0.0.1:${server.address().port}/` };
};
const good = await listen({ monitoringUrl: standIn.address, databaseUrl: standIn.address });
const empty = await listen({ monitoringUrl: emptyLog.address, databaseUrl: emptyLog.address });
const refused = await listen({ monitoringUrl: noLog.address, databaseUrl: noLog.address });
const dark = await listen({ monitoringUrl: "http://127.0.0.1:1", databaseUrl: "http://127.0.0.1:1" });

const profile = mkdtempSync(join(tmpdir(), "vt-admin-shots-"));
const port = 9800 + Math.floor(Math.random() * 100);
const edge = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu", "about:blank"], { stdio: "ignore" });
const gone = new Promise((resolve) => edge.once("exit", resolve));

try {
  let page;
  for (let i = 0; i < 60 && !page; i += 1) {
    await sleep(250);
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
    page = list.find((target) => target.type === "page");
  }
  if (!page) throw new Error("Edge did not start.");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map();
  let blocking = false;
  const isProblem = ({ method, params }) => method === "Runtime.exceptionThrown"
    || (method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(params.type))
    // A request that this script blocks is reported too, and is meant.
    || (method === "Log.entryAdded" && params.entry.level === "error" && !(blocking && params.entry.source === "network"));
  let id = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) waiting.get(message.id)(message.result ?? message);
    else if (isProblem(message)) {
      process.exitCode = 1;
      console.log("page problem:", JSON.stringify(message.params).slice(0, 400));
    }
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    id += 1;
    waiting.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
  for (const domain of ["Page", "Runtime", "Log", "Network"]) await send(`${domain}.enable`);

  for (const [name, address, width, height, act, blocked = [], startWidth = width] of [
    ["live-1920x1080", good.address, 1920, 1080],
    ["open-1920x1080", good.address, 1920, 1080, "document.querySelector('summary').click()"],
    ["live-1280x720", good.address, 1280, 720],
    ["unreachable-1920x1080", dark.address, 1920, 1080],
    ["unreachable-1280x720", dark.address, 1280, 720],
    ["live-640x900", good.address, 640, 900],
    ["tool-stopped-1280x720", good.address, 1280, 720, "", ["*.json*"]],
    ["who-filled-1920x1080", good.address, 1920, 1080],
    ["who-filled-1280x720", good.address, 1280, 720],
    ["who-link-1920x1080", good.address, 1920, 1080, "document.querySelector('a[href=\"#who\"]').click()"],
    // The figures come while the window is too narrow for a chart, and then it grows.
    ["who-grown-1920x1080", good.address, 1920, 1080, "", [], 60],
    ["who-grown-from-160-1920x1080", good.address, 1920, 1080, "", [], 160],
    ["who-month-1920x1080", good.address, 1920, 1080, "document.querySelector('[data-span=month]').click()"],
    ["who-empty-1920x1080", empty.address, 1920, 1080],
    ["who-refused-1920x1080", refused.address, 1920, 1080],
    ["who-month-640x900", good.address, 640, 900, "document.querySelector('[data-span=month]').click()"],
  ].filter(([name]) => name.startsWith(only))) {
    const resize = (to) => send("Emulation.setDeviceMetricsOverride", { width: to, height, deviceScaleFactor: 1, mobile: false });
    await resize(startWidth);
    blocking = blocked.length > 0;
    await send("Network.setBlockedURLs", { urls: blocked });
    await send("Page.navigate", { url: address });
    await sleep(300);
    for (let i = 0; i < 40; i += 1) {
      if (await run("/^Last read|does not answer/.test(document.getElementById('status')?.textContent)")) break;
      await sleep(250);
    }
    if (startWidth !== width) {
      await sleep(300);
      await resize(width);
    }
    if (act) await run(act);
    await sleep(300);
    console.log(name, await run("JSON.stringify({ page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight], blockAt: Math.round(document.getElementById('who').getBoundingClientRect().top), charts: document.querySelectorAll('.chart svg').length, cut: [...document.querySelectorAll('.tile, .tile p, .tile td:not(.cut)')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.id || e.textContent) })"));
    const { cssContentSize } = await send("Page.getLayoutMetrics");
    const whole = name.startsWith("who-") ? { clip: { ...cssContentSize, scale: 1 } } : {};
    const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, ...whole });
    writeFileSync(join(folder, `${name}.png`), Buffer.from(data, "base64"));
  }
  await send("Browser.close");
} finally {
  await Promise.race([gone, sleep(3000)]);
  edge.kill();
  for (const { server } of [good, empty, refused, dark]) {
    server.close();
    server.closeAllConnections();
  }
  await Promise.all([standIn, emptyLog, noLog].map((other) => other.stop()));
  await sleep(500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
