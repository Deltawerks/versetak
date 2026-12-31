// The band over the board of whoever an op is offered to: take it, or not now.
import { $, announce, setText } from "./dom.js";

/** `on`: take(), later(). */
export function createHandBand(on) {
  $("hand-take").addEventListener("click", on.take);
  $("hand-later").addEventListener("click", on.later);
  /** `offer`: `{ from, busy }`, or null for no band. `from` is the callsign of the op's owner, null when nobody here is certain to be. */
  return function update(offer) {
    const appears = offer && $("hand-band").hidden;
    $("hand-band").hidden = !offer;
    if (!offer) return;
    setText($("hand-text"), `${offer.from ?? "Another browser"} hands this op to you.`);
    for (const id of ["hand-take", "hand-later"]) $(id).disabled = offer.busy;
    if (appears) announce($("hand-text").textContent);
  };
}
