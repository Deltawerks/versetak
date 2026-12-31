// The landing page: the setup of a new op (in setup.js), a code to open, the ops of this browser, and the first steps.
import { agoText } from "../logic.js";
import { formatCode, parseCode } from "../op.js";
import { $, make, makeButton, makePips, setText, syncList } from "./dom.js";
import { openAbout } from "./settings.js";
import { createSetup } from "./setup.js";

const NOT_A_CODE = "That is not an op code. It has 12 letters and digits, like K7QM-2XPA-9RTD.";

/**
 * `on`: create(plan), orgsToRunFor() (see setup.js), open(code), and for the ops this browser has opened: kept() (the list, see my-ops.js), reopen(op), forget(code, isTheirWish): by its button, or because the op has ended,
 * exists(code), which fails when the hub cannot be asked.
 */
export function createLanding(on) {
  const page = $("landing");
  let drawn = false;

  const resetSetup = createSetup(on.create, on.orgsToRunFor);

  // ---- the ops this browser has opened ----

  const items = new Map();

  function createOp(code) {
    const root = make("li", "my-op");
    const item = { root, op: null };
    const open = makeButton("btn primary my-op-open", root, () => on.reopen(item.op));
    item.name = make("span", "my-op-name", open);
    item.about = make("span", "my-op-about", open);
    item.forget = makeButton("btn my-op-forget", root, () => {
      on.forget(code, true);
      drawOps();
      // The button is gone: on to the next one, or to the page's own.
      ($("my-ops-list").querySelector(".my-op-forget") ?? $("setup-shape")).focus();
    }, "×");
    return item;
  }

  function drawOps() {
    const list = on.kept();
    $("my-ops").hidden = !list.length;
    syncList($("my-ops-list"), items, list.map((op) => ({ ...op, id: op.code })), createOp, (item, op) => {
      const name = op.name || formatCode(op.code);
      item.op = op;
      setText(item.name, name);
      setText(item.about, [op.shape, op.mine && "held here", agoText(Date.now() - op.at)].filter(Boolean).join(" · "));
      item.forget.setAttribute("aria-label", `Forget ${name}`);
      item.forget.title = `Forget ${name}`;
    });
    return list;
  }

  /** The buttons work meanwhile. Without an answer an op stays: only a clear no takes it out. */
  function checkOps() {
    for (const { code } of drawOps()) {
      on.exists(code).then((there) => {
        if (there) return;
        on.forget(code, false);
        drawOps();
      }, () => {});
    }
  }

  setInterval(() => { if (!page.hidden) drawOps(); }, 30_000);

  $("landing-about").addEventListener("click", openAbout);
  $("code-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const code = parseCode($("code-field").value);
    setText($("code-error"), code ? "" : NOT_A_CODE);
    if (code) on.open(code);
  });
  $("code-field").addEventListener("input", () => setText($("code-error"), ""));

  return {
    /**
     * Back to the start: a squad to form, and nothing typed. To be called with the page's screen already showing. `runFor`: the id of an
     * org to start an op for, null for none: then the form comes into view, with that org chosen.
     */
    show(runFor = null) {
      if (!drawn) {
        makePips("band-pips", $("band-pips"), 8);
        drawn = true;
      }
      resetSetup(runFor);
      $("code-field").value = "";
      setText($("code-error"), "");
      scrollTo(0, 0);
      checkOps();
      if (!runFor) return;
      $("setup-title").scrollIntoView();
      $("setup-shape").focus({ preventScroll: true });
    },
  };
}
