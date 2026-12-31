// Moving between the views of an op. The address holds the view, so the browser's Back and Forward go through them.

/**
 * Goes from the view at `current` to the one at `next`, both addresses that name their view: one entry in the history.
 * An address that names none shows whatever fits you at the time, so the entry being left is first made to say what it showed.
 */
export function goTo(current, next, { location, history }) {
  if (location.hash !== current) history.replaceState(null, "", current);
  location.hash = next;
}
