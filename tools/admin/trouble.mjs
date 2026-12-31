// What can go wrong while a figure is fetched, in words for the page. A Trouble never carries an
// address, a token, an op's code or another program's error text.

const LINES = {
  "gcloud-missing": () => "Google's sign-in program (gcloud) was not found on this PC.",
  "signed-out": () => "The Google sign-in on this PC has run out. Run: gcloud auth login",
  "gcloud-slow": () => "Google's sign-in program (gcloud) did not answer in time.",
  "no-answer": (who) => `${who} did not answer.`,
  refused: (who) => `${who} refused the request. Is the right Google account signed in?`,
  busy: (who) => `${who} is turning requests away for now.`,
  odd: (who) => `${who} gave an answer this page cannot read.`,
  "not-taken": (who) => `${who} could not work with the request.`,
  "no-project": () => "The project's name was not found in .firebaserc.",
  "no-address": () => "The hub's address was not found in crates\\vt-hub\\hub.json.",
  inside: () => "This tool made a mistake while working this out.",
};

export class Trouble extends Error {
  constructor(kind, who = "Google") {
    super(LINES[kind](who));
    this.kind = kind;
  }
}

/** Any error as a Trouble. What is not one already is a fault of this tool. */
export const asTrouble = (error) => (error instanceof Trouble ? error : new Trouble("inside"));
