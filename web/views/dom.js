// Small helpers for drawing. Elements are kept and updated in place, never rebuilt, so a redraw cannot swallow a tap, drop
// the keyboard focus or restart the pulse. Every value goes in through textContent.
import { icon } from "../icons.js";

export const $ = (id) => document.getElementById(id);

export function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

export function setTitle(element, text) {
  if (element.title !== text) element.title = text;
}

export function make(tag, className, parent) {
  const element = document.createElement(tag);
  element.className = className;
  parent?.append(element);
  return element;
}

export function makeText(tag, className, parent, text) {
  const element = make(tag, className, parent);
  element.textContent = text;
  return element;
}

export function makeButton(className, parent, onClick, text = "") {
  const button = makeText("button", className, parent, text);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

/** A callsign: a press opens that person's card, and nothing that the callsign stands in hears of it. */
export function makeName(className, parent, onOpen) {
  return makeButton(`name ${className}`, parent, (event) => {
    event.stopPropagation();
    onOpen();
  });
}

export function setName(button, handle) {
  if (button.textContent === handle) return;
  button.textContent = handle;
  button.setAttribute("aria-label", `${handle}: details`);
}

/** Puts the elements in this order. `still` stays where it is and the others move around it: taking it out would close an open list. */
function arrange(container, roots, still) {
  let next = container.firstChild;
  for (const root of roots) {
    if (root === still) {
      while (next !== root) {
        const later = next;
        next = later.nextSibling;
        container.append(later);
      }
    }
    if (root === next) next = next.nextSibling;
    else container.insertBefore(root, next);
  }
}

/** Keeps one child per entry (by `uid` or `id`), in order, creating and removing only what changed. `create(key)` returns `{ root, ... }`. */
export function syncList(container, cache, entries, create, update) {
  const keyOf = (entry) => entry.uid ?? entry.id;
  const focused = container.contains(document.activeElement) ? document.activeElement : null;
  const wanted = new Set(entries.map(keyOf));
  for (const [key, item] of cache) {
    if (!wanted.has(key)) {
      item.root.remove();
      cache.delete(key);
    }
  }
  for (const entry of entries) if (!cache.has(keyOf(entry))) cache.set(keyOf(entry), create(keyOf(entry)));
  const roots = entries.map((entry) => cache.get(keyOf(entry)).root);
  arrange(container, roots, roots.find((root) => root.contains(focused)));
  for (const entry of entries) update(cache.get(keyOf(entry)), entry);
}

/** Shows the named icon in a slot, or none. The drawing is replaced only when the name changes. */
export function setIcon(slot, name = "") {
  if ((slot.dataset.icon ?? "") === name) return;
  slot.dataset.icon = name;
  slot.replaceChildren(...(name ? [icon(name)] : []));
}

export function makePips(className, parent, cells = 20) {
  const bar = make("div", `pips ${className}`, parent);
  bar.setAttribute("aria-hidden", "true");
  for (let i = 0; i < cells; i += 1) make("i", "", bar);
  return bar;
}

export function setPips(bar, lit) {
  if (bar.dataset.lit === String(lit)) return;
  bar.dataset.lit = lit;
  [...bar.children].forEach((cell, i) => cell.classList.toggle("lit", i < lit));
}

/** Puts a text on the clipboard. @returns {Promise<boolean>} whether the browser allowed it */
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

let announceTimer;
export function announce(text) {
  // An open dialog silences the page behind it, so each dialog has a region of its own.
  const dialog = [...document.querySelectorAll("dialog[open]")].at(-1);
  setText(dialog?.querySelector(".announce") ?? $("announce"), text);
  // Emptied so that the same words are announced again next time.
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    for (const region of document.querySelectorAll(".announce")) setText(region, "");
  }, 5000);
}

const NOTE_MS = 1600;

/** A button that copies what `text()` gives, and says so on itself for a moment. */
export function wireCopy(button, text) {
  const label = button.textContent;
  let timer;
  button.addEventListener("click", async () => {
    const done = await copy(text());
    setText(button, done ? "Copied" : "Not copied");
    announce(done ? "Copied" : "Not copied");
    button.classList.toggle("done", done);
    clearTimeout(timer);
    timer = setTimeout(() => {
      setText(button, label);
      button.classList.remove("done");
    }, NOTE_MS);
  });
}

/** Closes with its CLOSE button or Esc; focus goes back to where it was by itself. */
export function wireDialog(dialog) {
  for (const button of dialog.querySelectorAll("[data-close]")) button.addEventListener("click", () => dialog.close());
}

/** For this long after a dialog opens, the mouse does nothing in it but close it with its button: a double-click ends here. */
export const SETTLE_MS = 400;

/** Closes a dialog with a click outside. Call `opened()` when it opens; `isRest(presses)`: this click is the rest of a double-click. */
export function wireBackdrop(dialog, { now = () => performance.now() } = {}) {
  let pressedOutside = false;
  let openedAt = -Infinity;
  const settling = () => now() - openedAt < SETTLE_MS;
  // The panel fills the dialog, so what lands on the dialog itself is outside. A press that only ends there does not count.
  dialog.addEventListener("pointerdown", ({ target }) => { pressedOutside = target === dialog; });
  dialog.addEventListener("click", ({ target }) => { if (pressedOutside && target === dialog && !settling()) dialog.close(); });
  // Nor does it take the focus away.
  dialog.addEventListener("mousedown", (event) => { if (settling()) event.preventDefault(); });
  return {
    opened() { openedAt = now(); },
    // A click made with a key counts no presses, and cannot be the rest of a double-click.
    isRest: (presses) => presses > 0 && settling(),
  };
}
