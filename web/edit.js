// Small rules for editing a board that keeps changing: no DOM; the timer can be passed in.

/** How long a saved value is still shown after the hub has answered, in case the op with it in arrives later. */
const LINGER_MS = 1000;

/**
 * What a control shows between a change and the op that contains it. Without it the control would jump back to the old value
 * on the next redraw. `onRelease` is called when the control must be drawn again from the op.
 */
export function createHeld(onRelease, later = setTimeout) {
  let held = null;
  return {
    /** The value to show, given the one in the op. */
    show(value) {
      // Before the answer, a match may only be the old value: going back to it is a change too.
      if (held?.settled && held.value === value) held = null;
      return held ? held.value : value;
    },
    /** Shows `value` while `saving` runs. @returns {Promise<boolean>} whether it was saved */
    async hold(value, saving) {
      const mine = { value, settled: false };
      held = mine;
      const release = () => {
        if (held !== mine) return;
        held = null;
        onRelease();
      };
      try {
        await saving;
        mine.settled = true;
        later(release, LINGER_MS);
        return true;
      } catch {
        release();
        return false;
      }
    },
    drop() { held = null; },
  };
}

/**
 * A control edited in place: a text, or the choice in a list. It says what to save and what to show; the control's own
 * content is passed in. Only `commit` gives something to save. `clean` gives a value as it will be stored; without
 * `optional` an empty one is not saved.
 */
export function createField({ clean = (value) => value, optional = false, onRelease = () => {}, later } = {}) {
  const held = createHeld(onRelease, later);
  let current = "";
  let touched = false; // someone has changed it here, and neither saved nor left it
  const shown = () => held.show(current);
  const isEdited = (content) => touched && content !== shown();
  /** What a commit would save now, null for nothing. */
  function unsaved(content) {
    const value = clean(content);
    return isEdited(content) && value !== shown() && (value !== "" || optional) ? value : null;
  }
  return {
    /** Someone changes it here. */
    edit() { touched = true; },
    isEdited,
    unsaved,
    /** They said so. @returns {string|null} the value to save, null for nothing: only what was changed here counts */
    commit(content) {
      const value = unsaved(content);
      touched = false;
      return value;
    },
    /** They left without saying so, or took it back: the edit is gone. @returns {string} what the control should say */
    leave() {
      touched = false;
      return shown();
    },
    /** The op's value. @returns {string} what the control should say: someone else's change does not take an edit away */
    update(value, content) {
      const edited = isEdited(content);
      current = value;
      if (edited) return content;
      touched = false;
      return shown();
    },
    shown,
    hold: held.hold,
    /** Forgets the edit and what was being saved, before another op is shown. */
    drop() {
      touched = false;
      held.drop();
    },
  };
}
