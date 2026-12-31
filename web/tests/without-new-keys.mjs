// How members look who send none of the keys that program 0.2.2 added. What this gives was written down before the page knew
// those keys (without-new-keys.json), and has to stay as it was. Not a test itself.
import { cleanOp, members, newOpPlan, platoonSummary } from "../op.js";
import { personCard } from "../person.js";
import { createOwnPanel, createRow, updateMember } from "../views/member.js";
import { createPersonCard } from "../views/person.js";
import { createPlatoon } from "../views/platoon.js";
import { createVitalsRow, updateVitalsRow } from "../views/vitals.js";
import { shown } from "./fake-dom.mjs";

const NOW = 1_800_000_000_000;
const SHIP = "Anvil Carrack : PILOT";
const slow = (handle, extra = {}) => ({
  handle, lvl: "up", in_game: true, seen: NOW - 2000, ch: "LIVE", ver: "0.2.1", loco: "on_foot", place: ["Stanton", "microTech", "New Babbage"], shard: "shard-1", ...extra,
});
const fast = (extra = {}) => ({ hp: 77, o2: 98, hr: 72, bt: 37, food: 80, water: 60, seen: NOW - 1000, ...extra });
const PEOPLE = {
  walker: [slow("WALKER"), fast()],
  hurt: [slow("HURT", { lvl: "crit", ship: SHIP }), fast({ hp: 12, o2: 8, rad: 1.2, bt: 30, tox: 2, water: 5 })],
  pilot: [slow("PILOT", { ship: SHIP, loco: "seated", crew: "pilot", veh: "spaceship", qt: { n: "Carrack", state: "traveling", dest: "Hurston", eta: NOW + 42_000 }, ct: { id: "1", t: "ESCORT", g: "G", o: "Fly", n: 1, m: 4 } }),
    fast({ hull: 90, sh: 100, h2: 70, qf: 60 })],
  gunner: [slow("GUNNER", { ship: SHIP, loco: "seated", crew: "gunner", veh: "spaceship" }), fast()],
  outside: [slow("OUTSIDE", { loco: "eva" }), fast()],
  down: [slow("DOWN", { lvl: "down", st_at: NOW - 42_000 }), fast({ hp: 0 })],
  dead: [slow("DEAD", { lvl: "dead" }), fast({ hp: 0, hr: 0 })],
  early: [slow("EARLY"), null],
  waiting: [slow("WAITING", { in_game: false, gl: "wait", lvl: "unknown" }), { seen: NOW - 1000 }],
  silent: [slow("SILENT", { in_game: false, lvl: "unknown" }), { seen: NOW - 1000 }],
  away: [slow("AWAY", { seen: NOW - 200_000 }), fast({ seen: NOW - 200_000 })],
};

/** `page`: the fake page's elements by id. @returns {Object<string, string[]>} what each person's row, panel and card show */
export function looks(page) {
  for (const id of ["person-stars", "person-lead", "person-role", "person-squad", "person-show"]) page("person-duty").append(page(id));
  for (const id of ["person-left", "person-right"]) page("person-columns").append(page(id));
  page("person-left").append(page("person-state"));
  const pick = (index) => Object.fromEntries(Object.entries(PEOPLE).filter(([, person]) => person[index]).map(([uid, person]) => [uid, person[index]]));
  const op = cleanOp({
    ...newOpPlan("platoon"), roster: pick(0), vitals: pick(1),
    assign: Object.fromEntries(Object.keys(PEOPLE).map((uid, i) => [uid, { unit: i % 2 ? "s2" : "s1", role: i % 3 ? "pilot" : "medic", ...(uid === "pilot" && { lead: "squad" }) }])),
  });
  const everyone = members(op, NOW);
  const on = { pickRole() {}, claim() {}, join() {}, card() {}, go() {} };
  const all = {};
  const card = createPersonCard({ redraw() {}, role() {}, show() {} }, { now: () => 0 });
  for (const view of everyone) {
    // Compare the original editable controls. Read-only rows depend on the viewer's permissions.
    view.canEditRole = true;
    const row = { view, trace: "0,80 59,90", you: false, withYou: view.uid === "gunner", sameArea: view.uid === "walker", otherShard: view.uid === "outside" };
    const [board, vitals, own] = [createRow(view.uid, on), createVitalsRow(view.uid, on), createOwnPanel(view.uid, on)];
    updateMember(board, row, true);
    updateVitalsRow(vitals, row, true);
    updateMember(own, { view, trace: row.trace }, true, "silence");
    card.update(personCard({ op, everyone, row, meUid: view.uid === "waiting" ? view.uid : null, now: NOW }), view, null);
    Object.assign(all, {
      [`${view.uid} board`]: shown(board.root), [`${view.uid} vitals`]: shown(vitals.root), [`${view.uid} own`]: shown(own.root),
      [`${view.uid} card`]: ["person-duty", "person-columns"].flatMap((id) => shown(page(id))),
    });
  }
  createPlatoon(page("platoon"), on)(platoonSummary(op, "p1", NOW, "walker"), "walker", false);
  return { ...all, platoon: shown(page("platoon")) };
}
