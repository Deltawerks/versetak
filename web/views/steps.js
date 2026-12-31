// What the account's page and an org's page share: two sentences for a step that failed, and the question before a step that cannot
// be taken back.
import { $, setText } from "./dom.js";

export const REFUSED = "That did not work. Try again in a moment.";
export const UNREACHABLE = "The hub cannot be reached. Check your connection and try again.";

/** The question goes away by itself after this long, and for this long after it appears it takes no yes: as when an op is ended. */
const CONFIRM_MS = 30_000;
const REST_MS = 500;

/**
 * The question in the form `${id}-ask`, with `-question`, `-more`, `-no` and `-yes`: a click, and another one.
 * @param {() => *} said what the yes is given, null while it cannot be answered
 * @param {() => void} closed called whenever the question goes away
 */
export function createQuestion(id, { said, closed = () => {} }) {
  const part = (name) => $(`${id}-${name}`);
  let asking = null; // the question that is there: `{ yes, back }`
  let confirmTimer = null;
  let restTimer = null; // while it runs the question is too new for a yes

  function close() {
    clearTimeout(confirmTimer);
    clearTimeout(restTimer);
    restTimer = null;
    asking = null;
    part("ask").hidden = true;
    closed();
  }

  function lapse() {
    // Only for someone who was at it: nobody is taken away from what they are typing elsewhere.
    const back = part("ask").contains(document.activeElement) ? asking?.back : null;
    close();
    back?.focus();
  }

  /** Gives them the whole time again. */
  function stay() {
    clearTimeout(confirmTimer);
    confirmTimer = setTimeout(lapse, CONFIRM_MS);
  }

  /**
   * `more`: what else there is to say. `danger`: the yes removes something. `back`: what has the focus after a no.
   * `yes(said)` runs inside the click, so it may open a window. `put(form)`: moves the question to where it belongs, before it shows.
   */
  function open({ text, more = "", label, danger = false, back, yes, put = () => {} }) {
    close();
    asking = { yes, back };
    put(part("ask"));
    setText(part("question"), text);
    setText(part("more"), more);
    setText(part("yes"), label);
    part("yes").classList.toggle("danger", danger);
    part("ask").hidden = false;
    stay();
    restTimer = setTimeout(() => { restTimer = null; }, REST_MS);
    // On the harmless one: Enter or Space pressed by habit must not answer yes.
    part("no").focus();
  }

  part("ask").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!asking || restTimer !== null) return;
    const { yes } = asking;
    const answer = said();
    if (answer === null) return;
    close();
    yes(answer);
  });
  part("no").addEventListener("click", () => {
    const back = asking?.back;
    close();
    back?.focus();
  });

  return { open, close, stay };
}
