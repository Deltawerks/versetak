// The account: signing up and in, the callsign, the orgs they are in, the ops they were in, signing out and deleting it all.
// The email address shows here, to the signed-in player, and nowhere else.
import { typedName } from "../account.js";
import { formatCode } from "../op.js";
import { orgHash } from "../orgs.js";
import { ANSWER_LIMIT_MS, turns } from "../timing.js";
import { $, make, makeText, setText, syncList } from "./dom.js";
import { dayText, leadWords, roleWords, spanText } from "./record-text.js";
import { REFUSED, UNREACHABLE, createQuestion } from "./steps.js";

const SAYS = {
  "in-use": "That sign-in already has an account.",
  wrong: "That email and password do not match an account.",
  weak: "Use a password of at least six characters.",
  "bad-email": "That is not an email address.",
  popup: "The Google window was closed before it finished. Try again.",
  again: "Sign in once more to do this.",
  unreachable: UNREACHABLE,
  offline: "Accounts are not part of the demo.",
  "org-name": "A name is 2 to 40 letters, digits, spaces, _ or -. A tag is 2 to 6 letters or digits.",
  taken: "That name is taken.",
  three: "You have made three orgs. Delete or hand over one first.",
  ten: "You are in ten orgs. Leave one first.",
};
/** `org`: the name of the one that is in the way. */
function says(reason, org) {
  if (reason === "owner") return `Hand over or delete ${org} first.`;
  return Object.hasOwn(SAYS, reason) ? SAYS[reason] : REFUSED;
}
const NO_CALLSIGN = "A callsign has up to 40 letters, digits, spaces, - and _.";
const CHECK_MAIL = "A mail to check your address is on its way. You can use your account meanwhile.";
const RESET_MAIL = "A mail to choose a new password is on its way.";
const DELETE = "Delete your account? This cannot be undone.";

/** What becomes of the ops that this browser made once it is somebody else to the hub. */
function leftBehind(count, isSignOut) {
  const [ops, them, links] = count === 1 ? ["op", "it", "its link"] : ["ops", "them", "their links"];
  return `This browser made ${count} ${ops}. After this you can still open ${them}${isSignOut ? ` with ${links}` : ""}, but not end ${them} or hand ${them} over from here.`;
}

/** What becomes of them once the account that holds them is gone. */
function leftForGood(count) {
  const [ops, them] = count === 1 ? ["op", "it"] : ["ops", "them"];
  return `This browser made ${count} ${ops}. Once your account is gone, you can no longer end ${them} or hand ${them} over.`;
}

/** The unit, and what they did and led there: "ALPHA 2 · medic · squad leader". Whoever only was there has no role to name. */
function partText({ u, r, l }) {
  return [u, roleWords(r), leadWords(l)].filter(Boolean).join(" · ");
}

/**
 * `on`: madeOps() (how many ops this browser holds), callsign() (the one it last showed as "you", "" for none), known(name): the
 * account's callsign as it is now, "" for none, openOrg(id): to that org's page, left(): they have signed out or deleted their account,
 * settle(): a promise that the board behind the page has written what only this account can, which never fails and does not take long.
 */
export function createAccount(on) {
  const page = $("account");
  let store = null; // while the view is open, and after it for as long as its account is watched
  let phase = "wait"; // "wait" for the hub, "failed", "offline" in the demo, "out", or "in"
  let account; // undefined until the hub has told it, null while there is none
  let answerTimer = null;
  let isLate = false; // the hub has not told the account in time; it still may
  let watched = null; // the store whose account is watched
  let busy = false; // one step at a time, and nothing is redrawn under it
  let isLost = false; // the watch has failed, and the page has not said so yet
  let goOn = null; // where to go once there is an account with a callsign: back to the invite that led here
  let put = null; // the callsign as the page last wrote it into the field
  const ops = new Map();
  let orgs = null; // those they are in, as the store lists them; null until it has
  let orgsAsked = null; // the places of the account for which that was asked last
  let editing = false;
  const orgRows = new Map();
  const orgsTurn = turns();

  // ---- what is said ----

  /** `text`: what went wrong, "" for nothing; `taken`: the sign-in has an account that can be signed in to. */
  function complain(text, taken = false) {
    setText($("account-error"), text);
    $("account-use").hidden = !taken;
  }
  const tell = (text) => setText($("account-news"), text);

  function clearPasswords() {
    for (const id of ["account-password", "account-again"]) $(id).value = "";
  }

  // ---- drawing ----

  function createOp() {
    const root = make("li", "account-op");
    const part = (name) => make("span", `account-op-${name}`, root);
    return { root, day: part("day"), name: part("name"), tag: part("tag"), shape: part("shape"), part: part("part"), span: part("span") };
  }

  function drawOps() {
    const lines = Object.entries(account.ops).map(([id, line]) => ({ id, ...line })).sort((a, b) => b.t0 - a.t0);
    $("account-no-ops").hidden = lines.length > 0;
    syncList($("account-ops"), ops, lines, createOp, (item, line) => {
      setText(item.day, dayText(line.t0, Date.now()));
      setText(item.name, line.n || formatCode(line.id));
      setText(item.tag, line.ot ? `[${line.ot}]` : "");
      setText(item.shape, line.s);
      setText(item.part, partText(line));
      setText(item.span, spanText(line.t1 - line.t0));
    });
  }

  function createOrgRow(id) {
    const root = make("li", "account-org");
    const part = (name) => make("span", `account-org-${name}`, root);
    const row = { root, tag: part("tag"), name: part("name"), role: part("role"), open: makeText("a", "btn small", root, "Open") };
    row.open.setAttribute("href", orgHash(id));
    return row;
  }

  function drawOrgs() {
    const count = orgs?.length;
    const history = Object.keys(account.ops).length;
    const affiliations = count == null ? "" : count ? `${count} org${count === 1 ? "" : "s"}` : "No org yet";
    setText($("profile-summary"), [affiliations, `${history} op${history === 1 ? "" : "s"}`].filter(Boolean).join(" · "));
    syncList($("account-orgs"), orgRows, (orgs ?? []).map(({ org, ...line }) => ({ id: org, ...line })), createOrgRow, (row, { n, tag, r }) => {
      setText(row.tag, `[${tag}]`);
      setText(row.name, n);
      setText(row.role, r);
      row.open.setAttribute("aria-label", `Open ${n}`);
    });
  }

  /** Asks which orgs they are in, when the places of their account have changed or the page has just opened. */
  async function askForOrgs() {
    if (page.hidden || phase !== "in" || !account?.n) return;
    const places = account.in.join();
    if (orgsAsked === places) return;
    orgsAsked = places;
    const isLatest = orgsTurn();
    let note = "";
    try {
      const list = await store.orgsIn();
      if (isLatest()) orgs = list;
    } catch (error) {
      note = says(error?.reason);
    }
    if (!isLatest()) return;
    setText($("account-orgs-note"), note);
    $("account-orgs-retry").hidden = !note;
    draw();
  }

  /** Nothing stays of the orgs of whoever was signed in, nor of a list that did not come; an answer that is still to come is ignored. */
  function dropOrgs() {
    orgsTurn();
    orgs = orgsAsked = null;
    setText($("account-orgs-note"), "");
    $("account-orgs-retry").hidden = true;
  }

  function drawName() {
    const field = $("account-name");
    // What they are typing stays, whatever the hub says meanwhile.
    if (put !== null && field.value !== put) return;
    const name = account ? account.n : on.callsign();
    if (put === name) return;
    field.value = put = name;
  }

  function draw() {
    if (busy) return;
    const me = phase === "in" ? store.me() : null;
    const isKnown = Boolean(me) && account !== undefined;
    const failed = phase === "failed" || (Boolean(me) && !isKnown && isLate);
    $("account-wait").hidden = isKnown || phase === "out";
    setText($("account-wait-text"), failed ? SAYS.unreachable : phase === "offline" ? SAYS.offline : "Connecting…");
    $("account-retry").hidden = !failed;
    $("account-leave").hidden = !failed || !store.me()?.signedUp;
    $("account-out").hidden = phase !== "out";
    $("account-in").hidden = !isKnown;
    if (!isKnown) return;
    const isNew = !account?.n;
    drawName();
    setText($("account-how"), me.how === "google" ? "signed in with Google" : ["signed in with email", me.email].filter(Boolean).join(", "));
    $("account-new").hidden = !isNew;
    $("profile-card").hidden = isNew;
    $("account-settings").hidden = !isNew && !editing;
    $("profile-edit").setAttribute("aria-expanded", String(editing));
    setText($("profile-edit"), editing ? "Close settings" : "Edit profile");
    setText($("profile-callsign"), account?.n ?? "");
    $("account-record").hidden = isNew;
    if (isNew) return;
    drawOrgs();
    drawOps();
    askForOrgs();
  }

  // ---- the question: a click, and another one ----

  let wantsPassword = false; // with the question that is there
  const question = createQuestion("account", {
    said() {
      if (busy) return null;
      const password = $("account-again").value;
      if (!wantsPassword || password) return password;
      $("account-again").focus();
      return null;
    },
    closed() { $("account-again").value = ""; },
  });

  /** `password`: whether the yes needs one; it is given to `yes`. */
  function ask({ password = false, ...what }) {
    wantsPassword = password;
    $("account-again-box").hidden = !password;
    question.open(what);
  }

  // ---- the steps ----

  /**
   * One step with the store. `step` is called at once, still inside the click. `leaves`: the page loads anew after it, so that
   * nothing here is to be used until then.
   */
  async function act(step, { leaves = false, failed = () => {} } = {}) {
    if (busy) return false;
    busy = true;
    page.classList.add("busy");
    complain("");
    tell("");
    let reason = null;
    let org = "";
    try {
      await step();
    } catch (error) {
      reason = error?.reason ?? "refused";
      org = error?.org;
    }
    if (reason === null && leaves) return true;
    busy = false;
    page.classList.remove("busy");
    // Whoever has left the page meanwhile is not told of it.
    if (reason !== null && !page.hidden) {
      complain(says(reason, org), reason === "in-use");
      failed(reason);
    }
    if (isLost) lose();
    draw();
    return reason === null;
  }

  const typed = () => ({ email: $("account-email").value.trim(), password: $("account-password").value });

  /** Whatever was typed stays but the password, which the one button of "in-use" still needs. */
  function afterForm(how) {
    return (reason) => {
      if (reason === "in-use") {
        $("account-use").dataset.how = how;
        $("account-use").focus();
        return;
      }
      clearPasswords();
      if (how === "password") $(reason === "bad-email" ? "account-email" : "account-password").focus();
    };
  }

  /** What is missing in the form, without asking the hub. */
  function isMissing(how, reason) {
    const { email, password } = typed();
    const lacks = how !== "password" ? null : !email ? "bad-email" : !password ? reason : null;
    if (!lacks) return false;
    tell("");
    complain(says(lacks));
    $(lacks === "bad-email" ? "account-email" : "account-password").focus();
    return true;
  }

  async function signUp(how) {
    if (busy || isMissing(how, "weak")) return;
    question.close();
    if (!(await act(() => store.signUp(how, how === "password" ? typed() : undefined), { failed: afterForm(how) }))) return;
    clearPasswords();
    $("account-email").value = "";
    phase = "in";
    know(store);
    awaitAccount();
    draw();
    if (page.hidden) return;
    if (how === "password") tell(CHECK_MAIL);
    wantsName = true;
    toName();
  }

  /** They have signed out or deleted their account, and the page is about to load anew. */
  function gone() {
    dropOrgs();
    on.left();
  }

  /** This browser becomes somebody else: when it holds ops they stay behind, and that is said first. */
  function changeWho(back, label, step, isSignOut = false) {
    const count = on.madeOps();
    if (!count) {
      step();
      return;
    }
    // What the hub said of this sign-in stays with its button: a no leads back to it.
    if (back !== $("account-use")) complain("");
    tell("");
    ask({ text: leftBehind(count, isSignOut), label, back, yes: step });
  }

  function signIn(how, back) {
    if (busy || isMissing(how, "wrong")) return;
    changeWho(back, "Sign in", () => act(() => store.signIn(how, how === "password" ? typed() : undefined), { leaves: true, failed: afterForm(how) }));
  }

  function signOut(back) {
    if (busy) return;
    const from = store;
    changeWho(back, "Sign out", () => act(() => on.settle().then(() => from.signOut()).then(gone), { leaves: true }), true);
  }

  async function forgot() {
    if (busy) return;
    const { email } = typed();
    question.close();
    if (!email) {
      isMissing("password", "wrong");
      return;
    }
    const sent = await act(async () => {
      try {
        await store.resetPassword(email);
      } catch (error) {
        // That address has no account: nobody is told so.
        if (error?.reason !== "wrong") throw error;
      }
    }, { failed: (reason) => { if (reason === "bad-email") $("account-email").focus(); } });
    if (sent) tell(RESET_MAIL);
  }

  async function saveName() {
    if (busy) return;
    const name = typedName($("account-name").value);
    if (!name) {
      tell("");
      complain(NO_CALLSIGN);
      $("account-name").focus();
      return;
    }
    if (!(await act(() => store.saveName(name)))) return;
    put = $("account-name").value = name;
    tell("Callsign saved.");
    moveOn();
  }

  function showOrgForm(on) {
    $("account-org-form").hidden = !on;
    $("account-make").hidden = on;
    if (on) return;
    for (const id of ["account-org-name", "account-org-tag"]) $(id).value = "";
  }

  async function makeOrg() {
    let org = null;
    const plan = { name: $("account-org-name").value, tag: $("account-org-tag").value };
    const failed = () => $("account-org-name").focus();
    if (!(await act(async () => { org = await store.createOrg(plan); }, { failed })) || page.hidden) return;
    showOrgForm(false);
    on.openOrg(org);
  }

  async function remove(password) {
    const from = store;
    const settled = on.settle();
    // Google's window has to come right from the click. The board writes while that is open.
    if (password || from.isRecent()) await settled;
    await from.deleteAccount(password);
    gone();
  }

  function askToDelete() {
    if (busy) return;
    complain("");
    tell("");
    const owned = orgs?.find(({ r }) => r === "owner");
    if (owned) {
      question.close();
      complain(says("owner", owned.n));
      return;
    }
    const isRecent = store.isRecent();
    const count = on.madeOps();
    ask({
      text: count ? `${DELETE} ${leftForGood(count)}` : DELETE, more: isRecent ? "" : SAYS.again, label: "Yes, delete it", danger: true, back: $("account-delete"),
      password: !isRecent && store.me().how === "password",
      // Should the sign-in have become too old while the question was there, it is asked once more, now with the password.
      yes: (password) => act(() => remove(password || undefined), { leaves: true, failed: (reason) => { if (reason === "again") askToDelete(); } }),
    });
  }

  // ---- whose account it is ----

  let wantsName = false; // they have just signed up: on to the callsign, once it is there
  function toName() {
    if (!wantsName || busy || page.hidden || $("account-in").hidden) return;
    wantsName = false;
    if (!account?.n) $("account-name").focus();
  }

  /** Back to the invite that led here, once they can join. */
  function moveOn() {
    if (!goOn || busy || page.hidden || phase !== "in" || !account?.n) return;
    const go = goOn;
    goOn = null;
    go();
  }

  /** The hub does not tell the account any more. */
  function lose() {
    isLost = false;
    watched = null;
    if (phase === "in") phase = "failed";
  }

  /** Follows the account of a store that has been in contact with the hub, if its browser is signed up. */
  function know(from) {
    if (watched === from || !from?.me()?.signedUp) return;
    watched = from;
    isLost = false;
    from.watchAccount((news) => {
      account = news;
      clearTimeout(answerTimer);
      on.known(news?.n ?? "");
      draw();
      toName();
      moveOn();
    }, () => {
      // Refused, as while the page is on its way to somebody else: a step that ends here after all says so then.
      isLost = true;
      if (busy) return;
      lose();
      draw();
    });
  }

  /** Contact with the hub is made without its database, so that may still not answer: then the page says so, and goes on listening. */
  function awaitAccount() {
    clearTimeout(answerTimer);
    isLate = false;
    if (phase !== "in" || account !== undefined) return;
    answerTimer = setTimeout(() => {
      isLate = true;
      draw();
    }, ANSWER_LIMIT_MS);
  }

  async function reach() {
    const mine = store;
    phase = "wait";
    draw();
    try {
      const me = await mine.ready();
      if (store !== mine || page.hidden) return;
      phase = me?.signedUp ? "in" : "out";
      know(mine);
      awaitAccount();
    } catch (error) {
      if (store !== mine || page.hidden) return;
      phase = error?.reason === "offline" ? "offline" : "failed";
    }
    draw();
    moveOn();
  }

  // ---- wiring ----

  $("account-retry").addEventListener("click", reach);
  $("account-google").addEventListener("click", () => signUp("google"));
  $("account-sign-up").addEventListener("click", () => signUp("password"));
  $("account-form").addEventListener("submit", (event) => {
    event.preventDefault();
    signIn("password", $("account-sign-in"));
  });
  $("account-use").addEventListener("click", () => signIn($("account-use").dataset.how, $("account-use")));
  $("account-forgot").addEventListener("click", forgot);
  $("profile-edit").addEventListener("click", () => {
    if (busy) return;
    editing = !editing;
    draw();
    if (editing) $("account-name").focus();
  });
  $("account-name-form").addEventListener("submit", (event) => {
    event.preventDefault();
    saveName();
  });
  for (const id of ["account-sign-out", "account-leave"]) $(id).addEventListener("click", () => signOut($(id)));
  $("account-delete").addEventListener("click", askToDelete);
  // Nobody is hurried while they type their password.
  $("account-again").addEventListener("input", question.stay);
  $("account-orgs-retry").addEventListener("click", () => {
    orgsAsked = null;
    askForOrgs();
  });
  $("account-make").addEventListener("click", () => {
    showOrgForm(true);
    $("account-org-name").focus();
  });
  $("account-org-cancel").addEventListener("click", () => {
    if (busy) return;
    complain("");
    showOrgForm(false);
    $("account-make").focus();
  });
  $("account-org-form").addEventListener("submit", (event) => {
    event.preventDefault();
    makeOrg();
  });

  return {
    know,
    /** To be called with the view's screen already showing. `then`: called once, as soon as there is an account with a callsign. */
    show(from, then = null) {
      store = from;
      editing = false;
      goOn = then;
      dropOrgs();
      showOrgForm(false);
      put = null;
      $("account-email").value = "";
      clearPasswords();
      complain("");
      tell("");
      scrollTo(0, 0);
      reach();
    },
    /** Nothing that was typed stays behind. */
    close() {
      clearTimeout(answerTimer);
      goOn = null;
      question.close();
      clearPasswords();
      $("account-email").value = "";
    },
  };
}
