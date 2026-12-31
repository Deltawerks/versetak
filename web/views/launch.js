// Starting the program through its link without ever taking the board away.

/** The browser may be asking all this time whether to open the program, so the frame it was asked from stays that long. */
const FRAME_MS = 60_000;

let frame = null;
let timer = null;

function drop() {
  clearTimeout(timer);
  frame?.remove();
  frame = null;
}

/**
 * Opens a program's link from a hidden frame: a browser that shows a page or an error instead shows it in there.
 * Call it inside the press, or the browser may not allow it.
 * @returns {boolean} false when the browser said at once that no program answers to this link; true says nothing yet
 */
export function launch(link) {
  drop();
  frame = document.createElement("iframe");
  frame.hidden = true;
  frame.title = "Opening the program";
  document.body.append(frame);
  timer = setTimeout(drop, FRAME_MS);
  try {
    // Through its window: that is where some browsers throw for a link type they do not know.
    frame.contentWindow.location.href = link;
    return true;
  } catch {
    drop();
    return false;
  }
}
