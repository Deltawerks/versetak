// Who this browser is to the hub: the only code that signs in and out. Every visitor has an identity, an anonymous one at first;
// signing up attaches a Google account, or an email address and a password, to that same identity, so its id stays.
// Nothing of a Google profile is read. The email address is for the signed-in player's own eyes: it is told by `who` and goes
// nowhere else. A failure is an Error of this site's own with a `reason`; the library's carries what was typed, and is dropped.
import { failure } from "./new-op.js";

export const SDK = "https://www.gstatic.com/firebasejs/13.5.1";
const GOOGLE = "google.com";

/** How long a sign-in counts as recent. The hub deletes one for five minutes after it was used; the rest is for taking the account off first. */
const RECENT_MS = 3 * 60_000;

/**
 * Since the first contact: the library's sign-in module `sdk`, its `auth`, `user`, whom this page acts as until it reloads,
 * `signedInAt`, when this browser's sign-in was last used (the hub's time, Unix ms; NaN while nobody knows), and `leaving`, whether
 * the page is on its way to reload.
 */
let here = null;
let contact = null; // the first one, made or being made

const REASONS = {
  "auth/credential-already-in-use": "in-use",
  "auth/email-already-in-use": "in-use",
  "auth/wrong-password": "wrong",
  "auth/invalid-credential": "wrong",
  "auth/user-not-found": "wrong",
  "auth/weak-password": "weak",
  "auth/invalid-email": "bad-email",
  "auth/popup-closed-by-user": "popup",
  "auth/popup-blocked": "popup",
  "auth/cancelled-popup-request": "popup",
  "auth/requires-recent-login": "again",
  "auth/network-request-failed": "unreachable",
};
/** @returns {"in-use"|"wrong"|"weak"|"bad-email"|"popup"|"again"|"unreachable"|"refused"} why, from the library's error code */
export const reasonOf = (code) => (Object.hasOwn(REASONS, code) ? REASONS[code] : "refused");

/** Loads the page anew, once, however many say that it has to be. */
function leave(from) {
  if (from.leaving) return;
  from.leaving = true;
  location.reload();
}

/**
 * Finds out when the sign-in was last used. The token says it for this browser; the account's own record would name a sign-in on
 * another device too, and the hub does not go by that. Asked for ahead: a click that has to open a window cannot wait for it.
 */
async function learnSignInTime(from) {
  from.signedInAt = NaN;
  if (from.user.isAnonymous) return;
  from.signedInAt = await from.user.getIdTokenResult().then(({ authTime }) => Date.parse(authTime), () => NaN);
}

async function reach(loadConfig) {
  const config = await loadConfig();
  const [library, sdk] = await Promise.all(["app", "auth"].map((name) => import(`${SDK}/firebase-${name}.js`)));
  const app = library.getApps()[0] ?? library.initializeApp(config);
  const auth = sdk.getAuth(app);
  // Signing in anonymously replaces a signed-up identity, so what the browser holds has to be known first.
  await auth.authStateReady();
  const user = auth.currentUser ?? (await sdk.signInAnonymously(auth)).user;
  const now = (here = { sdk, auth, user, signedInAt: NaN, leaving: false });
  // The tabs of a browser share its identity: when another one signs in or out, this one must not go on under the old id.
  sdk.onAuthStateChanged(auth, (person) => { if (person?.uid !== user.uid) leave(now); });
  learnSignInTime(now);
  return { app, auth, user };
}

/**
 * Waits for the identity that the browser holds, and signs in anonymously only when there is none. That is done once for the page,
 * whoever asks. Fails as the library or `loadConfig` does; the next call tries again.
 * @param {() => Promise<object>} loadConfig the hub's web configuration
 * @returns {Promise<{ app, auth, user }>}
 */
export function connect(loadConfig) {
  contact ??= reach(loadConfig).catch((error) => {
    contact = null;
    throw error;
  });
  return contact;
}

/** @returns {{ uid: string, signedUp: boolean, how: "anonymous"|"google"|"password", email: string|null }|null} null before the first contact */
export function who() {
  if (!here) return null;
  const { uid, isAnonymous, email, providerData } = here.user;
  if (isAnonymous) return { uid, signedUp: false, how: "anonymous", email: null };
  const google = providerData.find(({ providerId }) => providerId === GOOGLE);
  // An identity that was anonymous before may have the address only with its Google sign-in.
  return { uid, signedUp: true, how: google ? "google" : "password", email: email ?? google?.email ?? null };
}

/** Runs a step with the library; whatever it fails with is told as a reason alone. */
async function attempt(step) {
  if (!here) throw failure("unreachable");
  try {
    return await step(here);
  } catch (error) {
    throw failure(reasonOf(error?.code));
  }
}
const typed = (email) => String(email ?? "").trim();

/** Attaches the sign-in to the present identity, which keeps its id. */
export async function signUp(how, { email, password } = {}) {
  await attempt(({ sdk, user }) => (how === "google"
    ? sdk.linkWithPopup(user, new sdk.GoogleAuthProvider())
    : sdk.linkWithCredential(user, sdk.EmailAuthProvider.credential(typed(email), password))));
  // It is attached now, whatever becomes of the rest: a failure here would say that it is not.
  // The hub tells a signed-up identity by its token.
  await attempt(({ user }) => user.getIdToken(true)).catch(({ reason }) => console.warn("no fresh token", reason));
  learnSignInTime(here);
  if (how !== "google") await attempt(({ sdk, user }) => sdk.sendEmailVerification(user)).catch(({ reason }) => console.warn("no verification email", reason));
}

/** Becomes that account, and loads the page anew as it. */
export async function signIn(how, { email, password } = {}) {
  await attempt(({ sdk, auth }) => (how === "google"
    ? sdk.signInWithPopup(auth, new sdk.GoogleAuthProvider())
    : sdk.signInWithEmailAndPassword(auth, typed(email), password)));
  leave(here);
}

/** The page loads anew, holds no identity then, and gets a new anonymous one. */
export async function signOut() {
  await attempt(({ sdk, auth }) => sdk.signOut(auth));
  leave(here);
}

export async function resetPassword(email) {
  await attempt(({ sdk, auth }) => sdk.sendPasswordResetEmail(auth, typed(email)));
}

/** Whether the hub would delete the sign-in now. `now`: the hub's time. When it cannot be told, the answer is no. */
export const isRecent = (now = Date.now()) => Math.abs(now - here?.signedInAt) < RECENT_MS;

/** The same person signs in once more: with Google in its window, which has to come right from a click, else with `password`; without one it fails with "again". */
export async function signInAgain(password) {
  const { how, email } = who() ?? {};
  if (how === "password" && !password) throw failure("again");
  await attempt(({ sdk, user }) => (how === "google"
    ? sdk.reauthenticateWithPopup(user, new sdk.GoogleAuthProvider())
    : sdk.reauthenticateWithCredential(user, sdk.EmailAuthProvider.credential(email, password))));
  learnSignInTime(here);
}

/** Deletes the identity with its sign-in, and loads the page anew. Fails with "again" when that was not used lately: see `signInAgain`. */
export async function deleteSignIn() {
  try {
    await attempt(({ sdk, user }) => sdk.deleteUser(user));
  } catch (error) {
    // Whatever was known of it, it is too old.
    if (error.reason === "again") here.signedInAt = NaN;
    throw error;
  }
  leave(here);
}
