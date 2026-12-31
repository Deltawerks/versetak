// A stand-in for the hub, for testing what the online store listens to: no network and no config.js. Not a test itself.
// `globalThis.missingPart` is the name of a file of the library that cannot be loaded, while it is there.
// `globalThis.socketOfLibrary` is the WebSocket that was there when the library was loaded, which the real one goes on using.
import { registerHooks } from "node:module";
import { STAMP, afterWrites, mayRead } from "./hub-rules.mjs";

const module = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const SDK = {
  "firebase-app.js": "export const getApps = () => []; export const initializeApp = () => ({});",
  "firebase-auth.js": [
    ...["getAuth", "signInAnonymously", "linkWithPopup", "linkWithCredential", "signInWithPopup", "signInWithEmailAndPassword", "reauthenticateWithPopup",
      "reauthenticateWithCredential", "sendEmailVerification", "sendPasswordResetEmail", "signOut", "deleteUser", "onAuthStateChanged"].map((name) => `export const ${name} = (...rest) => globalThis.fakeAuth.${name}(...rest);`),
    "export class GoogleAuthProvider { providerId = 'google.com'; }",
    "export const EmailAuthProvider = { credential: (email, password) => ({ providerId: 'password', email, password }) };",
  ].join("\n"),
  "firebase-database.js": ["globalThis.socketOfLibrary = globalThis.WebSocket;", ...["ref", "onValue", "get", "update", "getDatabase", "serverTimestamp", "goOffline", "goOnline"].map((name) => `export const ${name} = (...rest) => globalThis.fakeHub.${name}(...rest);`)].join("\n"),
};
registerHooks({ resolve(specifier, context, next) {
  if (specifier.endsWith("/config.js")) return { url: module("export const firebaseConfig = { databaseURL: 'https://stand-in-default-rtdb.firebaseio.com' };"), shortCircuit: true };
  // A store that is loaded as the one of a page of its own has a session of its own too.
  const page = specifier === "./session.js" && /\/store\.js(\?page=.+)$/.exec(context.parentURL)?.[1];
  if (page) return next(specifier + page, context);
  if (specifier.startsWith("https://") && specifier.split("/").at(-1) === globalThis.missingPart) throw new Error("Failed to fetch dynamically imported module");
  if (specifier.startsWith("https://")) return { url: module(SDK[specifier.split("/").at(-1)]), shortCircuit: true };
  return next(specifier, context);
} });

/** An identity as the library has it. What a Google profile says of a person is there, and reading it fails the test. */
function identity(calls, { uid, how = "anonymous", email = null, signedInAt = Date.now() }) {
  const user = {
    uid, email, isAnonymous: how === "anonymous", providerData: how === "anonymous" ? [] : [{ providerId: how, email }],
    getIdToken: async (fresh) => {
      if (fresh) calls.push(["getIdToken", uid]);
      return "token";
    },
    getIdTokenResult: async () => ({ authTime: new Date(signedInAt).toUTCString() }),
  };
  for (const each of [user, ...user.providerData]) guard(each);
  return user;
}
function guard(record) {
  for (const key of ["displayName", "photoURL"]) Object.defineProperty(record, key, { get() { throw new Error(`${key} was read`); } });
  return record;
}

/**
 * The hub's sign-in. `held`: the identity that the browser holds from before, `{ uid, how: "google.com"|"password"|"anonymous", email, signedInAt }`,
 * null for none (`signedInAt`: when the sign-in was last used, now without it); it is there only once the library has looked, as with the real one. `calls`: what was asked of it, in order, each
 * `[name, ...what with]`; `fail`: by name, the error that a call fails with. Whoever listens to the identity hears nothing, until
 * `tell(person)` says that it is this one now, null for none.
 */
function signInOf(held = null) {
  const calls = [];
  const fail = {};
  const auth = { currentUser: null, authStateReady: async () => { auth.currentUser ??= held && identity(calls, held); } };
  const listeners = new Set();
  const asked = async (name, ...what) => {
    calls.push([name, ...what]);
    if (fail[name]) throw fail[name];
  };
  const attach = (user, providerId, email) => {
    user.isAnonymous = false;
    user.email = email;
    user.providerData.push(guard({ providerId, email }));
    return { user };
  };
  const become = (person) => ({ user: (auth.currentUser = identity(calls, person)) });
  return {
    calls, fail, auth,
    getAuth: () => auth,
    onAuthStateChanged(_auth, told) {
      listeners.add(told);
      return () => listeners.delete(told);
    },
    tell(person) {
      auth.currentUser = person && identity(calls, person);
      for (const told of listeners) told(auth.currentUser);
    },
    async signInAnonymously() {
      await asked("signInAnonymously");
      return become({ uid: "page" });
    },
    async linkWithPopup(user, { providerId }) {
      await asked("linkWithPopup", user.uid, providerId);
      return attach(user, providerId, "google@example.test");
    },
    async linkWithCredential(user, { providerId, email, password }) {
      await asked("linkWithCredential", user.uid, providerId, email, password);
      return attach(user, providerId, email);
    },
    async signInWithPopup(_auth, { providerId }) {
      await asked("signInWithPopup", providerId);
      return become({ uid: "account", how: providerId, email: "google@example.test" });
    },
    async signInWithEmailAndPassword(_auth, email, password) {
      await asked("signInWithEmailAndPassword", email, password);
      return become({ uid: "account", how: "password", email });
    },
    reauthenticateWithPopup: (user, { providerId }) => asked("reauthenticateWithPopup", user.uid, providerId),
    reauthenticateWithCredential: (user, { email, password }) => asked("reauthenticateWithCredential", user.uid, email, password),
    sendEmailVerification: (user) => asked("sendEmailVerification", user.uid),
    sendPasswordResetEmail: (_auth, email) => asked("sendPasswordResetEmail", email),
    async signOut() {
      await asked("signOut");
      auth.currentUser = null;
    },
    async deleteUser(user) {
      await asked("deleteUser", user.uid);
      auth.currentUser = null;
    },
  };
}
globalThis.fakeAuth = signInOf();

/** Puts another sign-in in place for one test: that of a browser that holds this identity, null for none. */
export function fakeSignIn(t, held = null) {
  const before = globalThis.fakeAuth;
  t.after(() => { globalThis.fakeAuth = before; });
  return (globalThis.fakeAuth = signInOf(held));
}

const { firebaseStore } = await import("../store.js");

const at = (tree, path) => path.split("/").reduce((node, key) => node?.[key], tree) ?? null;

/**
 * A hub that holds `tree`, and the online store on it.
 * `listening()`: the paths that are listened to now, sorted; `ever`: every path that ever was; `writes`: what was written by the page;
 * `asked`: every path whose ids were asked for, and `idsFail`: what becomes of such a question while it is there: "refused" (the hub
 * says no), "offline" (there is no answer) or "silent" (it never comes);
 * `held`: the paths whose listeners are told nothing yet, and `release(path)` tells them; `opened`: how often a path of each part was begun;
 * `failure`: what every write fails with while it is there, as an error code of the hub;
 * `put(changes)`: `{ path: value }`, all at once, and then each listener is told on its own, in the order `order(paths)` gives.
 * With `as`, an identity `{ uid, signedUp }`, the hub goes by its own rules for that one: what they do not have cannot be read or
 * written, a listener that they no longer allow is told so and gone, and a write that they take changes the tree. `refusals`: the places
 * whose rules said no to a write; `tree()`: what the hub holds now.
 */
export function fakeHub(t, tree, { as = null } = {}) {
  let data = structuredClone({ ".info": { connected: true, serverTimeOffset: 0 }, ...tree });
  const listeners = new Set();
  const hub = {
    ever: new Set(), writes: [], failure: null, asked: [], idsFail: null, held: new Set(), opened: {},
    release(path) {
      hub.held.delete(path);
      for (const listener of listeners) if (listener.path === path) listener.tell();
    },
    connects: 0, refusals: [],
    /** Ends the listeners of this path as the hub does when it refuses them. */
    refuse(path) {
      for (const listener of [...listeners]) if (listener.path === path) listener.refuse();
    },
    tree: () => structuredClone(data),
    listening: () => [...listeners].map(({ path }) => path).sort(),
    put(changes, order = (paths) => paths) {
      data = structuredClone(data);
      for (const [path, value] of Object.entries(changes)) {
        const keys = path.split("/");
        const last = keys.pop();
        const parent = keys.reduce((node, key) => (node[key] ??= {}), data);
        if (value === null) delete parent[last];
        else parent[last] = value;
      }
      const byPath = new Map([...listeners].map((listener) => [listener.path, listener]));
      for (const path of order([...byPath.keys()])) byPath.get(path)?.tell();
    },
  };
  const isOpen = (path) => !as || path.startsWith(".info") || mayRead(data, path, as);
  const snap = (value) => ({ val: () => structuredClone(value), exists: () => value !== null });
  globalThis.fakeHub = {
    getDatabase: () => ({}), goOffline: () => hub.put({ ".info/connected": false }), goOnline: () => { hub.connects += 1; hub.put({ ...(hub.measure && { ".info/serverTimeOffset": hub.measure() }), ".info/connected": true }); }, serverTimestamp: () => (as ? STAMP : 0), ref: (_db, path = "") => path,
    async get(path) {
      // As the library has it: no code, and other words than a listener's.
      if (!isOpen(path)) throw new Error("Permission denied");
      return snap(at(data, path));
    },
    update: async (path, writes) => {
      hub.writes.push([path, writes]);
      if (hub.failure) throw Object.assign(new Error(hub.failure), { code: hub.failure });
      if (!as) return;
      const { tree: after, refused } = afterWrites(data, path ? Object.fromEntries(Object.entries(writes).map(([key, value]) => [`${path}/${key}`, value])) : writes, as);
      if (refused) {
        hub.refusals.push(refused);
        throw Object.assign(new Error("PERMISSION_DENIED: Permission denied"), { code: "PERMISSION_DENIED" });
      }
      data = after;
      for (const listener of [...listeners]) listener.tell();
    },
    onValue(path, told, refused = () => {}) {
      let last;
      const listener = { path, refuse() {
        listeners.delete(listener);
        refused(Object.assign(new Error(`permission_denied at /${path}`), { code: "PERMISSION_DENIED" }));
      }, tell() {
        const value = at(data, path);
        if (!listeners.has(listener) || hub.held.has(path)) return;
        if (!isOpen(path)) {
          listener.refuse();
          return;
        }
        if (JSON.stringify(value) === last) return;
        last = JSON.stringify(value);
        told(snap(value));
      } };
      hub.ever.add(path);
      const part = path.split("/")[2] ?? path;
      hub.opened[part] = (hub.opened[part] ?? 0) + 1;
      listeners.add(listener);
      queueMicrotask(listener.tell);
      return () => listeners.delete(listener);
    },
  };
  const { fetch } = globalThis;
  globalThis.fetch = async (address) => {
    const { origin, pathname, search } = new URL(address);
    if (origin !== "https://stand-in-default-rtdb.firebaseio.com" || search !== "?shallow=true&auth=token") throw new Error("not a request for ids");
    const path = pathname.slice(1).replace(/\.json$/, "");
    hub.asked.push(path);
    if (hub.idsFail === "offline") throw new TypeError("Failed to fetch");
    if (hub.idsFail === "silent") return new Promise(() => {});
    const value = at(data, path);
    return { ok: !hub.idsFail, json: async () => value && Object.fromEntries(Object.keys(value).map((key) => [key, true])) };
  };
  t.after(() => {
    delete globalThis.fakeHub;
    globalThis.fetch = fetch;
  });
  return Object.assign(hub, { store: firebaseStore() });
}
