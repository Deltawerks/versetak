import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO_ME, demoOp } from "../demo.js";
import { cleanOp, companySummary, members, movePatch, newOpPlan, opTree, parseOpHash, platoonSummary, squadMembers, topView, upView } from "../op.js";
import { goTo } from "../navigation.js";
import { createCompany } from "../views/company.js";
import { createPickBand } from "../views/pick-band.js";
import { createPlatoon } from "../views/platoon.js";
import { assignWrites } from "../store-rules.js";
import { placement } from "../you.js";
import { fakePage } from "./fake-dom.mjs";

const NOW = 1_800_000_000_000;
const squad = (id) => ({ kind: "squad", id });
const platoon = (id) => ({ kind: "platoon", id });
const company = { kind: "company" };
const newcomer = () => cleanOp(demoOp("newcomer", NOW, NOW));

// ---- the way up ----

test("up from each view of each shape", () => {
  const up = (shape, view) => upView(cleanOp(newOpPlan(shape, { name: "big op" })), view);
  assert.equal(up("squad", squad("s1")), null);
  assert.deepEqual(up("platoon", squad("s2")), { label: "1ST PLATOON", view: platoon("p1") });
  assert.equal(up("platoon", platoon("p1")), null);
  assert.deepEqual(up("company", squad("s5")), { label: "2ND PLATOON", view: platoon("p2") });
  assert.deepEqual(up("company", platoon("p2")), { label: "BIG OP", view: company });
  assert.equal(up("company", company), null);
  const nameless = cleanOp(newOpPlan("company"));
  assert.equal(upView(nameless, platoon("p1")).label, "COMPANY");
});

test("up from a squad without a platoon is the top of the op", () => {
  const loose = cleanOp({ meta: { shape: "company", name: "OP" }, units: { p1: {}, s1: { parent: "p1" }, s2: {} } });
  assert.deepEqual(upView(loose, squad("s2")), { label: "OP", view: company });
});

test("the name at the top left leads to the top of the op", () => {
  const top = (shape) => topView(cleanOp(newOpPlan(shape)));
  assert.deepEqual([top("squad"), top("platoon"), top("company")], [squad("s1"), platoon("p1"), company]);
});

test("each change of view is one entry in the history, and the one it leaves is pinned to what it showed", () => {
  const entries = ["#r=X"];
  const location = { get hash() { return entries.at(-1); }, set hash(hash) { if (hash !== entries.at(-1)) entries.push(hash); } };
  const history = { replaceState: (_state, _title, hash) => { entries[entries.length - 1] = hash; } };
  goTo("#r=X&v=p1", "#r=X&v=s1", { location, history });
  assert.deepEqual(entries, ["#r=X&v=p1", "#r=X&v=s1"], "an address without a view would show another one later");
  goTo("#r=X&v=s1", "#r=X&v=p1", { location, history });
  goTo("#r=X&v=p1", "#r=X&v=p1", { location, history });
  assert.equal(entries.length, 3, "to where you are is no change");
});

// ---- into a squad ----

test("the demo's newcomer shares and is in no squad", () => {
  assert.equal(parseOpHash("#demo=newcomer").demo, "newcomer");
  const op = newcomer();
  assert.equal(op.meta.shape, "platoon");
  const me = members(op, NOW).find(({ uid }) => uid === DEMO_ME);
  assert.deepEqual([me.live, me.unit, me.lead], [true, null, null]);
  for (const { id } of opTree(op).squads) assert.equal(squadMembers(op, id, NOW).filter(({ lead }) => lead === "squad").length, 1, id);
  assert.deepEqual(placement(op, { uid: DEMO_ME, by: "pin" }, null, { placed: false, asked: false }), { act: "ask", unit: null });
});

test("a press on a squad in the band, or on JOIN on its card, puts you in that squad and opens nothing", (t) => {
  const page = fakePage(t);
  const [joined, opened] = [[], []];
  const on = { join: (id) => joined.push(id), go: (view) => opened.push(view), pick: () => opened.push("pick") };
  const op = newcomer();
  const summary = platoonSummary(op, "p1", NOW, DEMO_ME);
  const updateBand = createPickBand(page("band"), on);
  const updateCards = createPlatoon(page("platoon"), on);
  updateBand({ kind: "platoon", summary, joining: true });
  updateCards(summary, DEMO_ME, true);
  assert.equal(page("band").hidden, false);
  const buttons = page("band").all("btn");
  assert.deepEqual(buttons.map((button) => button.textContent), summary.squads.map(({ name, strength }) => `${name} ${strength.text}`));
  buttons[1].click();
  const joins = page("platoon").all("unit-join");
  assert.equal(joins.filter(({ hidden }) => !hidden).length, 3, "not on the card of those without a squad");
  joins[2].click();
  assert.deepEqual([joined, opened], [["s2", "s3"], []]);
  assert.deepEqual(assignWrites(DEMO_ME, movePatch(op, DEMO_ME, "s2", NOW)), { [`assign/${DEMO_ME}/unit`]: "s2" });

  page("platoon").all("unit-go")[0].click();
  page("platoon").all("unit-name")[1].click();
  assert.deepEqual(opened, [squad("s1"), squad("s2")], "once each");
  assert.equal(page("platoon").all("unit-go")[0].getAttribute("aria-label"), "Open ALPHA");
});

test("in a squad there is no band and no JOIN, and your squad's card says YOURS", (t) => {
  const page = fakePage(t);
  const op = cleanOp(demoOp("platoon", NOW, NOW));
  const summary = platoonSummary(op, "p1", NOW, DEMO_ME);
  createPickBand(page("band"), {})({ kind: "platoon", summary, joining: false });
  createPlatoon(page("platoon"), {})(summary, DEMO_ME, false);
  assert.equal(page("band").hidden, true);
  assert.ok(page("platoon").all("unit-join").every(({ hidden }) => hidden));
  assert.deepEqual(page("platoon").all("unit-yours").map(({ hidden }) => hidden), [false, true, true]);
});

test("the company's band has one button, for the dialog; its tiles and platoons open", (t) => {
  const page = fakePage(t);
  const opened = [];
  const on = { pick: () => opened.push("pick"), go: (view) => opened.push(view), join() {} };
  const summary = companySummary(cleanOp(demoOp("company", NOW, NOW)), NOW, DEMO_ME);
  createPickBand(page("band"), on)({ kind: "company", summary, joining: true });
  const [button, ...more] = page("band").all("btn");
  assert.deepEqual([button.textContent, more.length], ["Pick your squad", 0]);
  button.click();
  createCompany(page("company"), on)(summary, DEMO_ME);
  const go = page("company").all("unit-go");
  assert.deepEqual(go.slice(0, 2).map((each) => each.getAttribute("aria-label")), ["Open 1ST PLATOON", "Open ALPHA"]);
  go[0].click();
  go[1].click();
  page("company").all("platoon-name")[1].click();
  assert.deepEqual(opened, ["pick", platoon("p1"), squad("s1"), platoon("p2")]);
});
