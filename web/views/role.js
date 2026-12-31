// The menu for someone's role, with the arrow keys moving between the buttons, and above it whether they lead their squad.
import { ROLES, ROLE_CELLS, ROLE_LABELS, moveInGrid, rolePatch } from "../logic.js";
import { squadLeadButton } from "../op.js";
import { $, SETTLE_MS, make, makeButton, makeText, setIcon, setText, setTitle, wireBackdrop, wireDialog } from "./dom.js";

/**
 * `on`: pick(uid, patch), a role other than the one they have: the panel closes itself; lead(uid, "squad" or null), giving
 * them their squad or taking it away: it stays open. `lead` returns a promise that settles with the write, and never fails.
 */
export function createRolePanel(on, { now = () => performance.now() } = {}) {
  const dialog = $("role");
  const grid = $("role-grid");
  const leadButton = $("role-lead");
  let shown = null; // the member it is open for, as last drawn
  let shape = "";
  let cell = 0; // where the focus is in the grid, see `moveInGrid`
  const { opened, isRest } = wireBackdrop(dialog, { now });
  // The leader button turns round as soon as it is pressed, so a second press would undo the first: it has to wait.
  let leadWrite = null;
  let leadAt = -Infinity;
  const close = () => { if (dialog.open) dialog.close(); };
  wireDialog(dialog);

  const buttons = ROLES.map((role) => {
    const button = makeButton("btn role-pick", grid, ({ detail }) => {
      if (isRest(detail) || !dialog.open || !on.access(shown.uid).role) return;
      const { uid, role: current } = shown;
      const patch = rolePatch(current, role);
      close();
      if (patch) on.pick(uid, patch);
    });
    setIcon(make("span", "icon-slot", button), role);
    makeText("span", "role-label", button, ROLE_LABELS[role]);
    return button;
  });

  setIcon($("role-lead-icon"), "leader");
  leadButton.addEventListener("click", async ({ detail }) => {
    if (!dialog.open || !on.access(shown.uid).lead) return;
    const button = squadLeadButton(shown, shape);
    if (isRest(detail) || leadWrite || now() - leadAt < SETTLE_MS || !button?.text) return;
    const mine = (leadWrite = {});
    await on.lead(shown.uid, button.lead);
    if (leadWrite !== mine) return; // the menu was opened again meanwhile
    leadWrite = null;
    leadAt = now();
  });

  const focusRole = (role) => buttons[ROLES.indexOf(role)].focus();

  grid.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    // Narrow screens have fewer columns, so the arrows follow what is on the screen.
    const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
    const role = ROLES[buttons.indexOf(event.target)];
    if (ROLE_CELLS[cell] !== role) cell = ROLE_CELLS.indexOf(role);
    const next = moveInGrid(cell, event.key, columns, ROLE_CELLS);
    if (next === null) return;
    event.preventDefault();
    cell = next;
    focusRole(ROLE_CELLS[cell]);
  });

  function drawLead(view) {
    const button = on.access(view.uid).lead ? squadLeadButton(view, shape) : null;
    const wasThere = document.activeElement === leadButton;
    leadButton.hidden = !button?.text;
    leadButton.setAttribute("aria-pressed", String(Boolean(button?.pressed)));
    setText($("role-lead-text"), button?.text ?? "");
    $("role-lead-note").hidden = !button?.note;
    setText($("role-lead-note"), button?.note ?? "");
    if (wasThere && leadButton.hidden) focusRole(view.role);
  }

  function draw(view) {
    shown = view;
    setText($("role-who"), view.handle);
    setTitle($("role-who"), view.handle);
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(ROLES[i] === view.role)));
    drawLead(view);
  }

  return {
    /** `view`: the member's MemberView (see op.js). `opShape`: the op's. */
    open(view, opShape) {
      if (dialog.open || !on.access(view.uid).role) return;
      shape = opShape;
      cell = 0;
      leadWrite = null;
      leadAt = -Infinity;
      draw(view);
      dialog.showModal();
      opened();
      focusRole(view.role);
    },
    /** Follows the op while it is open; closes when the member is not in it any more. */
    update(everyone) {
      if (!dialog.open) return;
      const view = everyone.find(({ uid }) => uid === shown.uid);
      if (view && on.access(view.uid).role) draw(view);
      else close();
    },
    close,
  };
}
