// The band over a platoon or company while you share and are in no squad: the way into one.
import { make, makeButton, makeText, setText, setTitle, syncList } from "./dom.js";

/** `on`: join(squadId), pick() (open the dialog with every squad). */
export function createPickBand(root, on) {
  const buttons = new Map();
  const title = makeText("h2", "title", root, "Pick your squad");
  const list = make("div", "pick-band-squads", root);

  function create(id) {
    const button = makeButton("btn primary", list, () => (id === "all" ? on.pick() : on.join(id)));
    return { root: button, name: make("span", "pick-band-name", button), strength: make("span", "pick-band-strength", button) };
  }

  /** `kind` and `summary` as in echelon.js; `joining`: you share and are in no squad. */
  return function update({ kind, summary, joining }) {
    root.hidden = !joining;
    if (!joining) return;
    // A company has too many squads for a line, so its one button says it all; the fleet view knows no squads.
    const company = kind !== "platoon";
    title.hidden = company;
    const entries = company ? [{ id: "all", name: "Pick your squad", text: "" }] : summary.squads.map(({ id, name, strength }) => ({ id, name, text: ` ${strength.text}` }));
    syncList(list, buttons, entries, create, (item, { name, text }) => {
      setText(item.name, name);
      setText(item.strength, text);
      setTitle(item.root, company ? "" : `Join ${name}`);
    });
  };
}
