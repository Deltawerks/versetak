// The mission strip: one line that is always there, so that nothing below it moves when a contract starts or ends.
import { onItText, plainTitle, progress, timeLeft } from "../readout.js";
import { $, setText, setTitle } from "./dom.js";
import { setSteps } from "./parts.js";

/** `mission` as `mission()` in op.js gives it, or null. */
export function updateMissionStrip(mission, now) {
  $("strip").classList.toggle("idle", !mission);
  setText($("mission-name"), mission ? plainTitle(mission.title) : "no contract tracked");
  setTitle($("mission-name"), mission?.title ?? "");
  setText($("mission-giver"), mission?.giver ?? "");
  setTitle($("mission-giver"), mission?.giver ?? "");
  setText($("mission-objective"), mission?.objective ?? "");
  setTitle($("mission-objective"), mission?.objective ?? "");

  const { cells, lit, text } = progress(mission?.done ?? 0, mission?.total ?? 0);
  $("mission-progress").hidden = !text;
  setSteps($("mission-steps"), cells, lit);
  setText($("mission-count"), text);
  // The pips are for the eye; the words stay for a screen reader.
  $("mission-count").classList.toggle("visually-hidden", cells > 0);
  setTitle($("mission-progress"), text);

  const left = timeLeft(mission?.endsAt ?? null, now);
  $("mission-time").hidden = !left;
  setText($("mission-time-text"), left?.text ?? "");
  setText($("mission-time-words"), left?.words ?? "");
  $("mission-time").classList.toggle("late", Boolean(left?.late));

  // Who is on it is not known before everyone's record is there.
  $("mission-crew").hidden = !mission || mission.of === null;
  if (!mission || mission.of === null) return;
  const { count, off, everyone } = onItText(mission);
  setText($("mission-on"), count);
  setText($("mission-off"), off);
  setTitle($("mission-off"), everyone);
}
