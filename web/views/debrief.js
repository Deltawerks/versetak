// The debrief dialog: who went down, for how long, and what happened when.
import { CUT_TEXT, clockTime, debriefSummary, debriefText, eventText, sinceText } from "../debrief.js";
import { longDuration, percentText } from "../logic.js";
import { $, make, makeText, setText, syncList, wireCopy, wireDialog } from "./dom.js";

const COLUMNS = ["handle", "squad", "downs", "time", "deaths", "lowest"];

/** `read()` gives `{ state, now, name }`: the debrief so far, the time, and the op's name. */
export function createDebriefPanel(read) {
  const dialog = $("debrief");
  const rows = new Map();
  let drawn = "";
  let summary = null;
  let name = "";
  wireDialog(dialog);
  setText($("debrief-cut"), CUT_TEXT);
  wireCopy($("debrief-copy"), () => debriefText(summary, name));

  function createRow() {
    const root = make("tr", "");
    return { root, cells: COLUMNS.map((column) => make(column === "handle" ? "th" : "td", `debrief-${column}`, root)) };
  }

  function drawEvents({ events }) {
    const key = `${events.length}:${events.at(-1)?.at ?? 0}:${events.at(-1)?.kind ?? ""}`;
    if (key === drawn) return;
    drawn = key;
    $("debrief-events").replaceChildren(...events.toReversed().map((event) => {
      const line = make("li", "debrief-event");
      line.dataset.kind = event.kind;
      makeText("span", "debrief-at", line, clockTime(event.at));
      makeText("span", "debrief-what", line, eventText(event));
      return line;
    }));
  }

  /** Draws only while the dialog is open. */
  function update() {
    const news = dialog.open ? read() : null;
    if (!news) return;
    name = news.name;
    summary = debriefSummary(news.state, news.now);
    setText($("debrief-since"), sinceText(news.state.startedAt, summary.secs));
    syncList($("debrief-rows"), rows, summary.rows, createRow, ({ cells }, { handle, squad, downs, downSecs, deaths, lowestHp }) => {
      const texts = [handle, squad || "–", String(downs), longDuration(downSecs), String(deaths), lowestHp === null ? "–" : percentText(lowestHp)];
      cells.forEach((cell, i) => setText(cell, texts[i]));
    });
    $("debrief-table").hidden = !summary.rows.length;
    $("debrief-nobody").hidden = summary.rows.length > 0;
    $("debrief-cut").hidden = !summary.cut;
    $("debrief-nothing").hidden = summary.events.length > 0;
    drawEvents(summary);
  }

  return {
    open() {
      drawn = "";
      dialog.showModal();
      update();
    },
    update,
  };
}
