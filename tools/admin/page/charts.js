// The page's charts, drawn as SVG at the size of their box so that the text keeps its size.

const SVG = "http://www.w3.org/2000/svg";
const MB = 1024 ** 2;
const LEFT = 48;
const RIGHT = 8;
const TOP = 10;

function make(name, attributes = {}, ...children) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

/** The smallest of 1, 2, 3, 4, 6, 8, 10, 20, 30 … that is not below the value. */
export function niceTop(value) {
  if (value <= 1) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 3, 4, 6, 8, 10].map((step) => step * power).find((top) => top >= value);
}

/** The empty plot, or null while the box is too small for one: it is then left empty. */
function frame(box, { top, count, bottom }) {
  const { width, height } = box.getBoundingClientRect();
  if (width - LEFT - RIGHT < count || height <= TOP + bottom) {
    box.replaceChildren();
    return null;
  }
  const y = (value) => TOP + (height - TOP - bottom) * (1 - value / top);
  const step = (width - LEFT - RIGHT) / count;
  const x = (index) => LEFT + index * step;
  const svg = make("svg", { role: "img" });
  const ticks = Number.isInteger(top / 2) ? [0, top / 2, top] : [0, top];
  for (const tick of ticks) {
    svg.append(
      make("line", { class: "grid", x1: LEFT, x2: width - RIGHT, y1: y(tick), y2: y(tick) }),
      make("text", { x: LEFT - 8, y: y(tick) + 4, "text-anchor": "end" }, String(tick)),
    );
  }
  box.replaceChildren(svg);
  return { svg, x, y, step, width, height };
}

const label = (x, y, text) => make("text", { x, y, "text-anchor": "middle" }, text);

/** A bar's width: its column without the gap, and never nothing. */
const barWidth = (step, gap) => Math.max(1, step - gap);

/** A bar with round upper corners; bars that hold anything are at least 2 px high. */
function bar(x, width, top, base, name = "mark") {
  const high = Math.max(2, base - top);
  const r = Math.min(4, width / 2, high);
  return make("path", {
    class: name,
    d: `M${x},${base}v${r - high}q0,${-r} ${r},${-r}h${width - 2 * r}q${r},0 ${r},${r}v${high - r}z`,
  });
}

/** One bar's column: the marks, the text shown on pointing at it, and a target as high as the chart. */
const column = ({ x, step, y }, index, title, marks) => make("g", {},
  make("rect", { class: "hit", x: x(index), width: step, y: TOP, height: Math.max(0, y(0) - TOP) }),
  ...marks, make("title", {}, title));

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const hourTitle = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

export function drawBoards(box, hours) {
  const top = niceTop(Math.max(...hours.map((hour) => hour.value)));
  const plot = frame(box, { top, count: hours.length, bottom: 8 });
  if (!plot) return;
  const { svg, x, y } = plot;
  svg.setAttribute("aria-label", "Open boards by hour");
  const steps = hours.map(({ value }, i) => `${i ? "L" : "M"}${x(i)},${y(value)}H${x(i + 1)}`).join("");
  svg.append(
    make("path", { class: "area", d: `${steps}V${y(0)}H${x(0)}z` }),
    make("path", { class: "line", d: steps }),
    ...hours.map(({ start, value }, i) => column(plot, i, `${hourTitle.format(start)}: ${value} open`, [])),
  );
}

export function drawHours(box, hours) {
  const top = niceTop(Math.max(...hours.map((hour) => hour.value)) / MB);
  const plot = frame(box, { top, count: hours.length, bottom: 24 });
  if (!plot) return;
  const { svg, x, y, step, height } = plot;
  svg.setAttribute("aria-label", "MB downloaded by hour");
  hours.forEach(({ start, value }, i) => {
    const mb = value / MB;
    const marks = value > 0 ? [bar(x(i) + 1, barWidth(step, 2), y(mb), y(0))] : [];
    svg.append(column(plot, i, `${hourTitle.format(start)}: ${mb.toFixed(1)} MB`, marks));
    const hour = new Date(start).getHours();
    if (hour % 6 === 0) {
      svg.append(label(x(i), height - 6, hour === 0 ? weekday.format(start) : clock.format(start)));
    }
  });
}

/** `days` are the days so far; the month's other days stay empty. */
export function drawDays(box, days, freeBytes, usdPerGb) {
  const [year, month] = days[0].day.split("-").map(Number);
  const count = new Date(year, month, 0).getDate();
  const free = freeBytes / MB;
  const top = niceTop(Math.max(free, ...days.map((day) => day.bytes / MB)));
  const plot = frame(box, { top, count, bottom: 24 });
  if (!plot) return;
  const { svg, x, y, step, width, height } = plot;
  svg.setAttribute("aria-label", "MB downloaded by day");
  days.forEach(({ day, bytes, usd }, i) => {
    const mb = bytes / MB;
    const at = [x(i) + 1.5, barWidth(step, 3)];
    const marks = [];
    if (mb > free) marks.push(make("rect", { class: "mark", x: at[0], width: at[1], y: y(free) + 1, height: Math.max(0, y(0) - y(free) - 1) }), bar(...at, y(mb), y(free) - 1, "mark over"));
    else if (mb > 0) marks.push(bar(...at, y(mb), y(0)));
    const cost = usdPerGb > 0 && usd > 0 ? `, $${usd.toFixed(2)}` : "";
    svg.append(column(plot, i, `${day}: ${mb.toFixed(1)} MB${cost}`, marks));
  });
  for (let day = 1; day <= count; day += 1) {
    if (day === 1 || (day % 5 === 0 && day !== 30) || day === count) {
      svg.append(label(x(day - 0.5), height - 6, String(day)));
    }
  }
  svg.append(make("line", { class: "free", x1: LEFT, x2: width - RIGHT, y1: y(free), y2: y(free) }));
}
