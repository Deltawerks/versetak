// The setup of a new op on the landing page: what it is, its name, the org it is run for, how many platoons and squads, and each squad's
// name and title line.
import { NOT_SET_UP, typedSquads } from "../new-op.js";
import { SHAPES, SIZES, newOpPlan } from "../op.js";
import { ANSWER_LIMIT_MS } from "../timing.js";
import { $, make, makeText, setText } from "./dom.js";

const FAILURES = {
  unreachable: "The hub cannot be reached. Check your connection, then press CREATE again.",
  unconfigured: NOT_SET_UP,
  refused: "The hub did not accept the op. Press CREATE to try again.",
};

/** The hub may say no because of the org, and pressing again would not help then. */
const REFUSED_FOR_ORG = "The hub did not accept the op for that org. You may not lead it any more: choose nobody, or press CREATE to try again.";

const NO_ORGS = "Could not reach your orgs. This op would not be run for an org.";
const LEADS_NO_MORE = "You no longer lead that org. This op would not be run for an org.";

/** What the number of squads is called: that of the platoon, or of each one. */
const SQUADS_LABEL = { platoon: "Squads", company: "Squads in each platoon" };

/**
 * `create(plan)` makes the op and goes to it, or fails with a `reason`. `orgsToRunFor()`: the orgs that this player leads,
 * `[{ org, n, tag }]`; it may fail, and then an op is for nobody.
 * @returns {(org?: string|null) => void} starts over: a squad, and nothing typed; run for the org with this id, if it is one of those
 */
export function createSetup(create, orgsToRunFor = async () => []) {
  const form = $("setup");
  const button = $("setup-create");
  let shape = SHAPES[0];
  const counts = {}; // of SIZES
  let typed = [];    // what was typed, by platoon and position in it; kept while the counts change
  let orgs = [];     // those that the op can be run for
  let forNobody = ""; // why the org that the form opened for is not chosen, "" for no reason
  let attempt = 0;   // the form that is open now: an answer for an earlier one is ignored

  function plan() {
    const platoons = shape === "company" ? counts.platoons : 1;
    const squadsPerPlatoon = shape === "squad" ? 1 : counts.squads;
    const squads = typedSquads(typed, platoons, squadsPerPlatoon);
    const chosen = orgs.find(({ org }) => org === $("setup-org").value);
    return newOpPlan(shape, { name: $("setup-name").value, platoons, squadsPerPlatoon, squads, org: chosen ? { id: chosen.org, n: chosen.n, tag: chosen.tag } : null });
  }

  /** Whoever leads no org never sees that there is a choice. */
  function offerOrgs(list) {
    orgs = list;
    $("setup-for").hidden = !orgs.length;
    $("setup-org").replaceChildren(...[{ org: "", text: "nobody" }, ...orgs.map(({ org, n, tag }) => ({ org, text: `[${tag}] ${n}` }))].map(({ org, text }) => {
      const option = makeText("option", "", null, text);
      option.value = org;
      return option;
    }));
    $("setup-org").value = "";
  }

  /** The reason stands for as long as it is true: until they choose an org. */
  const drawNote = () => setText($("setup-org-note"), $("setup-org").value ? "" : forNobody);

  /** The orgs to choose from, null when there is no answer in time. */
  async function orgsInTime() {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, ANSWER_LIMIT_MS, null); });
    try {
      return await Promise.race([orgsToRunFor(), late]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function askForOrgs() {
    const mine = attempt;
    offerOrgs([]);
    const list = await orgsToRunFor().catch(() => []);
    if (mine === attempt) offerOrgs(list);
  }

  /** The same for a form that opens for one org. An op cannot be given to an org later, so none is made before the list is there. */
  async function askForOrg(wanted) {
    const mine = attempt;
    offerOrgs([]);
    button.disabled = true;
    const list = await orgsInTime();
    if (mine !== attempt) return;
    button.disabled = false;
    offerOrgs(list ?? []);
    if (list?.some(({ org }) => org === wanted)) {
      $("setup-org").value = wanted;
      return;
    }
    $("setup-for").hidden = false;
    forNobody = list ? LEADS_NO_MORE : NO_ORGS;
    drawNote();
  }

  function addSquad(parent, unit, platoon, position) {
    const row = make("li", "setup-squad", parent);
    const add = (key, value, label, limit, placeholder) => {
      const field = make("input", `field setup-${key}`, row);
      Object.assign(field, { type: "text", value, maxLength: limit, placeholder, spellcheck: false, autocomplete: "off" });
      field.setAttribute("aria-label", `${label} of ${unit.name}`);
      field.addEventListener("input", () => {
        typed[platoon] ??= [];
        typed[platoon][position] = { ...typed[platoon][position], [key]: field.value };
      });
    };
    add("name", unit.name, "Name", 24, unit.name);
    add("title", unit.title ?? "", "Title line", 40, "what it does (optional)");
  }

  function draw() {
    $("setup-platoons").hidden = shape !== "company";
    $("setup-squads").hidden = shape === "squad";
    setText($("setup-squads-label"), SQUADS_LABEL[shape] ?? "");
    for (const [name, { from, to }] of Object.entries(SIZES)) {
      setText($(`setup-${name}-count`), String(counts[name]));
      // Not disabled: that would take the focus away from whoever presses it by keyboard.
      $(`setup-${name}-less`).setAttribute("aria-disabled", String(counts[name] <= from));
      $(`setup-${name}-more`).setAttribute("aria-disabled", String(counts[name] >= to));
    }
    const { units } = plan();
    const squads = Object.entries(units).filter(([, unit]) => unit.kind === "squad");
    const platoons = Object.entries(units).filter(([, unit]) => unit.kind === "platoon");
    const groups = platoons.length ? platoons.map(([id, unit]) => [unit.name, id]) : [["", undefined]];
    $("setup-units").replaceChildren(...groups.map(([name, id], platoon) => {
      const group = make("section", "setup-group");
      if (name) makeText("h3", "legend", group, name);
      const list = make("ul", "", group);
      squads.filter(([, unit]) => unit.parent === id).forEach(([, unit], position) => addSquad(list, unit, platoon, position));
      return group;
    }));
    $("setup-units").dataset.groups = groups.length;
  }

  function busy(working) {
    button.disabled = working;
    setText(button, working ? "Creating…" : "Create");
  }

  $("setup-org").addEventListener("change", drawNote);
  $("setup-shape").addEventListener("change", ({ target }) => {
    shape = target.value;
    draw();
    $("setup-units").scrollTop = 0;
  });
  for (const [name, { from, to }] of Object.entries(SIZES)) {
    for (const [button, step] of [["less", -1], ["more", 1]]) {
      $(`setup-${name}-${button}`).addEventListener("click", () => {
        const next = counts[name] + step;
        if (next < from || next > to) return;
        counts[name] = next;
        draw();
      });
    }
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    setText($("setup-error"), "");
    busy(true);
    const mine = attempt;
    const wanted = plan();
    try {
      await create(wanted);
    } catch (error) {
      if (mine !== attempt) return;
      const refused = wanted.meta.org ? REFUSED_FOR_ORG : FAILURES.refused;
      setText($("setup-error"), error?.reason === "refused" ? refused : FAILURES[error?.reason] ?? refused);
    }
    if (mine === attempt) busy(false);
  });

  return function reset(org = null) {
    shape = SHAPES[0];
    for (const [name, { usual }] of Object.entries(SIZES)) counts[name] = usual;
    typed = [];
    attempt += 1;
    busy(false);
    form.reset();
    setText($("setup-error"), "");
    forNobody = "";
    drawNote();
    if (org) askForOrg(org);
    else askForOrgs();
    draw();
  };
}
