// The awards of an op, worked out from an org's record of it. Pure rules: no DOM, no network, no clock.
import { longDuration } from "./logic.js";

const NAMED = 3;
/** Whoever was there for less has not earned that they never went down. */
const LEAST_MINUTES = 5;

/** "MOROZ, ROVER, VEX +2". */
const namesText = (names) => names.slice(0, NAMED).join(", ") + (names.length > NAMED ? ` +${names.length - NAMED}` : "");

/** Everyone with the largest number, and that number in brackets; "" when nobody has any. `scores`: `[name, number]`. */
function mostText(scores, say) {
  const most = Math.max(0, ...scores.map(([, score]) => score));
  return most ? `${namesText(scores.filter(([, score]) => score === most).map(([name]) => name))} (${say(most)})` : "";
}

/** Who never went down, "" when nobody in the op did. */
function neverDownText(people) {
  const wentDown = ({ d = 0, k = 0 }) => d > 0 || k > 0;
  if (!people.some(wentDown)) return "";
  return namesText(people.filter((person) => person.t >= LEAST_MINUTES && !wentDown(person)).map(({ n }) => n));
}

/** The objectives of each squad, `[name, number]`. */
function objectives(tasks) {
  const squads = new Map();
  for (const { u, n } of tasks) squads.set(u, (squads.get(u) ?? 0) + n);
  return [...squads];
}

/**
 * Only the awards that somebody has. Several with the same number are named in the order of the list.
 * @param {{ n: string, t: number, d?: number, k?: number, b?: number, s?: number }[]} people as `cleanPeople` in orgs.js gives each of them
 * @param {{ u: string, t: string, n: number, c?: true }[]} tasks as `cleanTasks` there gives them
 * @returns {{ title: string, text: string }[]}
 */
export function awards(people, tasks) {
  return [
    { title: "Got picked up most", text: mostText(people.map(({ n, b = 0 }) => [n, b]), (times) => `${times} ${times === 1 ? "time" : "times"}`) },
    { title: "Longest down", text: mostText(people.map(({ n, s = 0 }) => [n, s]), longDuration) },
    { title: "Never went down", text: neverDownText(people) },
    { title: "Most objectives", text: mostText(objectives(tasks), String) },
  ].filter(({ text }) => text);
}
