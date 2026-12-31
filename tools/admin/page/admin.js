// Shows the figures of /state.json and asks for new ones every minute.
import { drawBoards, drawDays, drawHours } from "./charts.js";

const EVERY_MS = 60 * 1000;
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const byId = (id) => document.getElementById(id);

function el(name, className, ...children) {
  const node = document.createElement(name);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

const trouble = (line) => el("p", "trouble", line);
const fill = (id, ...nodes) => byId(id).querySelector(".fill").replaceChildren(...nodes);
const usd = (value) => `$${value.toFixed(2)}`;
const count = (number) => number.toLocaleString("en-US");

function value(number, unit) {
  return el("p", "val", String(number), ...(unit ? [el("small", "", unit)] : []));
}

function size(bytes) {
  const [amount, unit] = bytes >= GB ? [bytes / GB, "GB"]
    : bytes >= MB ? [bytes / MB, "MB"] : [bytes / 1024, "KB"];
  return [amount.toFixed(unit === "GB" ? 2 : 1), unit];
}

function meter(share) {
  const bar = el("div", `bar${share >= 1 ? " crit" : share >= 0.75 ? " warn" : ""}`, el("i"));
  bar.firstChild.style.width = `${Math.min(1, share) * 100}%`;
  return bar;
}

const share = (part, whole) => (whole > 0 ? part / whole : part > 0 ? 1 : 0);
const percent = (part, whole) => `${Math.round(share(part, whole) * 100)}%`;

function showFigures({ boards, downloads, stored, hub, settings }) {
  if (boards.trouble) fill("boards", trouble(boards.trouble));
  else fill("boards", value(boards.now), el("p", "sub", `Most today: ${boards.peak}`));

  if (hub.trouble) {
    fill("sharing", trouble(hub.trouble));
    fill("ops", trouble(hub.trouble));
  } else {
    fill("sharing", value(hub.sharing), el("p", "sub", hub.sharing === 1 ? "player in any op" : "players in any op"));
    fill("ops", value(hub.live.length), el("p", "sub", "with somebody sharing"));
  }

  if (downloads.trouble) {
    fill("today", trouble(downloads.trouble));
    fill("month", trouble(downloads.trouble));
  } else {
    const free = settings.freeDownloadBytesPerDay;
    byId("free").textContent = `Free up to ${Math.round(free / MB)} MB a day, paid above`;
    fill("today", value((downloads.today / MB).toFixed(1), "MB"),
      meter(share(downloads.today, free)),
      el("p", "sub", `${percent(downloads.today, free)} of the free ${Math.round(free / MB)} MB`));
    fill("month", value((downloads.month / GB).toFixed(2), "GB"),
      meter(share(downloads.usd, settings.budgetUsd)),
      el("p", "sub", `About ${usd(downloads.usd)} of ${usd(settings.budgetUsd)}`));
  }

  if (stored.trouble) fill("stored", trouble(stored.trouble));
  else if (stored.bytes === null) fill("stored", value("–"), el("p", "sub", "No reading yet"));
  else fill("stored", value(...size(stored.bytes)), el("p", "sub", "in the database"));
}

let drawn = null;

function showCharts() {
  if (!drawn) return;
  const { boards, downloads, settings } = drawn;
  const draw = (id, part, work) => {
    if (part.trouble) byId(id).replaceChildren(trouble(part.trouble));
    else work(byId(id));
  };
  draw("chart-boards", boards, (box) => drawBoards(box, boards.hours));
  draw("chart-hours", downloads, (box) => drawHours(box, downloads.hours));
  draw("chart-days", downloads, (box) =>
    drawDays(box, downloads.days, settings.freeDownloadBytesPerDay, settings.usdPerDownloadGb));
}

function showCost({ perBoard, downloads, stored }) {
  const notes = [el("p", "sub", "Estimated from usage. The bill itself is in Google Cloud.")];
  if (!downloads.trouble && stored.trouble) {
    notes.push(el("p", "sub", "This month's cost is without storage, which could not be read."));
  }
  if (perBoard.trouble) return fill("cost", trouble(perBoard.trouble), ...notes);
  const row = (name, { bytes, usd: price, boardHours }) => el("tr", "",
    el("td", "", name),
    el("td", "", bytes === null ? "–" : `${(bytes / MB).toFixed(1)} MB`),
    el("td", "", price === null ? "–" : `$${price.toFixed(price < 0.1 ? 3 : 2)}`),
    el("td", "", boardHours.toFixed(1)));
  const heads = ["", "Downloads", "Cost past the free MB", "Board-hours seen"];
  return fill("cost", el("table", "",
    el("thead", "", el("tr", "", ...heads.map((head) => el("th", "", head)))),
    el("tbody", "", row("Last 24 hours", perBoard.day), row("This month", perBoard.month))), ...notes);
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayAndClock = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const sinceText = (ms, now) =>
  (new Date(ms).toDateString() === new Date(now).toDateString() ? clock : dayAndClock).format(ms);

function duration(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Without an exact start, the tool only knows that they were there when it first looked. */
function sharingFor({ since, exact }, now) {
  if (exact) return duration(now - since);
  return now - since < 60000 ? "not known yet" : `over ${duration(now - since)}`;
}

const opened = new Set();

function opTile(op, now, boardUrl) {
  const line = el("span", "line");
  if (op.shape) line.append(el("span", "chip", op.shape));
  line.append(el("span", "", el("b", "", String(op.players.length)), " sharing"));
  if (op.created) line.append(el("span", "", `since ${sinceText(op.created, now)}`));

  const rows = op.players.map((player) => el("tr", "",
    el("td", "", player.callsign),
    el("td", "", player.version || "–"),
    el("td", "", sharingFor(player, now))));
  const link = el("a", "btn", "Open board");
  link.href = `${boardUrl}#r=${op.code}`;
  link.target = "_blank";
  link.rel = "noopener noreferrer";

  const tile = el("details", "",
    el("summary", "", el("span", "nm", op.name || "Op without a name"), line),
    el("div", "players", el("table", "",
      el("thead", "", el("tr", "", ...["Callsign", "Version", "Sharing for"].map((head) => el("th", "", head)))),
      el("tbody", "", ...rows)), link));
  tile.open = opened.has(op.code);
  tile.addEventListener("toggle", () => {
    if (tile.open) opened.add(op.code);
    else if (tile.isConnected) opened.delete(op.code);
  });
  return tile;
}

function showOps({ at, hub, boardUrl }) {
  byId("idle").textContent = "";
  if (hub.trouble) return fill("live", trouble(hub.trouble));
  byId("idle").textContent = `// ${hub.idle} more with nobody sharing`;
  const notes = hub.notRead > 0
    ? [el("p", "sub", `Stopped after ${count(hub.live.length + hub.idle)} ops: ${count(hub.notRead)} more were not looked at, so more players may be sharing.`)] : [];
  if (hub.live.length === 0) return fill("live", el("p", "sub", notes.length ? "Nobody is sharing in these ops." : "Nobody is sharing right now."), ...notes);
  // The keyboard's place is kept when the tiles are made anew.
  const tiles = [...byId("live").querySelectorAll("summary")];
  const place = tiles.indexOf(document.activeElement);
  fill("live", ...notes, ...hub.live.map((op) => opTile(op, at, boardUrl)));
  return byId("live").querySelectorAll("summary")[place]?.focus();
}

const WATCHERS = "Watchers (no callsign)";
const megabytes = (bytes) => `${(bytes / MB).toFixed(1)} MB`;
const table = (className, heads, rows) => el("table", className,
  el("thead", "", el("tr", "", ...heads.map((head) => el("th", "", head)))),
  el("tbody", "", ...rows.map((cells) => el("tr", "", ...cells.map((cell) => (cell instanceof Node ? cell : el("td", "", cell)))))));
const small = (part, unit, words) => (part > 0 && part < unit ? `under ${words(unit)}` : words(part));

/** A cell that may be cut off shows all of its text on pointing at it. */
function longCell(words) {
  const cell = el("td", "cut", words);
  cell.title = words;
  return cell;
}

function sessionList(sessions) {
  const box = el("div", "log", table("",
    ["Started", "Lasted", "What", "Callsign", "Op", "Version", "Downloads"],
    sessions.map(({ start, ms, kind, callsign, claimed, op, version, bytes, counted }) =>
      [dayAndClock.format(start), duration(ms), kind, longCell(callsign === null ? "watcher" : claimed ? `${callsign} (claimed)` : callsign), longCell(op), version,
        counted === false ? "not counted" : megabytes(bytes)])));
  box.tabIndex = 0;
  box.setAttribute("role", "region");
  box.setAttribute("aria-label", "Sessions");
  return box;
}

let span = "today";
let shownSpan = "";

function showWho(log) {
  const old = byId("who").querySelector(".log");
  const place = shownSpan === log.span && old ? { top: old.scrollTop, left: old.scrollLeft, focused: old === document.activeElement } : null;
  shownSpan = log.span;
  byId("who-span").textContent = log.from ? `// since ${dayAndClock.format(log.from)}` : "";
  if (log.trouble) return fill("who", trouble(log.trouble));
  if (log.absent) return fill("who", el("p", "sub", log.absent));

  const line = (name, { sharingMs, boardMs, bytes, claimedBytes = 0, share: part, usd: price }) => [
    name,
    sharingMs ? duration(sharingMs) : "–",
    boardMs ? duration(boardMs) : "–",
    claimedBytes ? `${megabytes(bytes)} (${megabytes(claimedBytes)} claimed)` : megabytes(bytes),
    part === null ? "–" : small(part, 0.01, (value) => `${Math.round(value * 100)}%`),
    price === null ? "–" : small(price, 0.01, usd),
  ];
  const lines = log.people.map((person) => line(person.callsign ?? WATCHERS, person));
  if (log.rest) lines.push(line("Not in the log", log.rest));
  const note = log.rest
    ? "Not in the log: programs older than 0.2.6, this page's own reads, and the connection's overhead."
    : "The shares and the cost are missing because Google's figures could not be read.";
  const used = [
    table("who", ["Callsign", "Sharing", "Board open (claimed)", "Downloads", "Share of all", "Share of the cost"], lines),
    el("p", "sub", note),
    el("p", "sub", "Claimed: a board says itself which player it belongs to, and nothing proves it."),
  ];
  if (log.cut) {
    used.push(el("p", "sub", "Only the newest 20,000 records were read, so earlier use is missing here."));
  }
  if (log.readAt) {
    const again = el("button", "btn", "Read it now");
    again.type = "button";
    again.addEventListener("click", () => {
      again.disabled = true;
      refreshWho(true);
    });
    used.push(el("p", "sub", `The log is at its limit, so it is read only once an hour. Last read ${clock.format(log.readAt)}. `, again));
  }
  if (log.crowd.records > 0) {
    const { records, writers } = log.crowd;
    used.push(el("p", "sub", `${count(records)} ${records === 1 ? "record" : "records"} of ${count(writers)} ${writers === 1 ? "writer" : "writers"} left out: only the newest 200 of each are counted.`));
  }
  if (log.tooMuch) {
    used.push(el("p", "sub", "The log claims more than the hub sent in this time, so these shares cannot be trusted."));
  }
  if (log.leftOut > 0) {
    used.push(el("p", "sub", log.leftOut === 1
      ? "1 record was left out: it claims more than the hub sent in that time."
      : `${log.leftOut} records were left out: each claims more than the hub sent in that time.`));
  }
  if (log.count === 0) {
    return fill("who", el("p", "sub", "No sessions in the log for this time."), ...(log.rest ? used : []));
  }
  const shown = log.sessions.length;
  const list = sessionList(log.sessions);
  fill("who",
    ...used,
    el("h3", "", shown < log.count ? `The newest ${shown} of ${log.count} sessions` : `Sessions, newest first: ${log.count}`),
    list);
  if (place) {
    list.scrollTo(place.left, place.top);
    if (place.focused) list.focus({ preventScroll: true });
  }
  return undefined;
}

/** `isAsked`: the owner wants the log read now, however long it is. */
async function refreshWho(isAsked = false) {
  const asked = span;
  try {
    const response = await fetch(`log.json?span=${asked}`, { ...(isAsked && { headers: { "X-Read-Now": "yes" } }), signal: AbortSignal.timeout(100 * 1000) });
    if (!response.ok) throw new Error("no log");
    const log = await response.json();
    // Another span may have been chosen in the meantime.
    if (asked === span) showWho(log);
  } catch {
    // The line at the top says that the tool is gone. Figures of another span must not stay here.
    if (asked === span && shownSpan !== span) showWho({ span, trouble: "The usage log could not be read." });
  }
}

const buttons = [...document.querySelectorAll(".spans button")];
for (const button of buttons) {
  button.addEventListener("click", () => {
    span = button.dataset.span;
    for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
    if (shownSpan !== span) {
      byId("who-span").textContent = "";
      fill("who", el("p", "sub", "Reading the log…"));
      shownSpan = "";
    }
    refreshWho();
  });
}

async function refresh() {
  refreshWho();
  const status = byId("status");
  try {
    const response = await fetch("state.json", { signal: AbortSignal.timeout(100 * 1000) });
    if (!response.ok) throw new Error("no figures");
    const page = await response.json();
    drawn = page;
    showFigures(page);
    showCharts();
    showCost(page);
    showOps(page);
    status.className = "";
    status.textContent = `Last read ${clock.format(page.at)}, every minute`;
  } catch {
    status.className = "lost";
    const last = drawn ? ` These figures are from ${clock.format(drawn.at)}.` : "";
    status.textContent = `The admin tool does not answer. Start tools\\Start-Admin.ps1 again.${last}`;
  }
  setTimeout(refresh, EVERY_MS);
}

for (const tile of document.querySelectorAll(".tile")) {
  tile.append(...["tl", "tr", "bl", "br"].map((side) => el("span", `corner ${side}`)));
}
// Also draws the charts whose box had no size yet when the figures came.
const sizes = new ResizeObserver(showCharts);
for (const box of document.querySelectorAll(".chart")) sizes.observe(box);
refresh();
