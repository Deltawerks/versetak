// On a touch screen a pip has no tooltip: a tap shows whom it stands for, and a second tap opens their card.
import { make, setText } from "./dom.js";

const SHOWN_MS = 4000;

/** Wires every pip inside `root`, now and later. */
export function createPipTip(root) {
  const tip = make("p", "pip-tip", document.body);
  tip.hidden = true;
  let shown = null;
  let timer = null;

  function hide() {
    clearTimeout(timer);
    shown = null;
    tip.hidden = true;
  }

  function show(pip) {
    shown = pip;
    setText(tip, pip.title);
    tip.hidden = false;
    // Over the pip, kept inside the window.
    const at = pip.getBoundingClientRect();
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(innerWidth - half - 4, Math.max(half + 4, at.left + at.width / 2))}px`;
    tip.style.top = `${Math.max(tip.offsetHeight + 4, at.top - 4)}px`;
    clearTimeout(timer);
    timer = setTimeout(hide, SHOWN_MS);
  }

  // Before the tile hears of it.
  root.addEventListener("click", (event) => {
    const pip = event.target.closest(".pip");
    const isNew = event.pointerType === "touch" && pip && pip !== shown;
    hide();
    if (!isNew) return;
    event.stopPropagation();
    show(pip);
  }, true);
  document.addEventListener("click", (event) => { if (!root.contains(event.target)) hide(); });
  addEventListener("scroll", hide, { passive: true });
  addEventListener("hashchange", hide);
}
