// The stand-in for store.js: one state of an account and an org, chosen by `?as=` in the address. Everybody and everything in it is
// made up, no step reaches a hub, and none changes anything but a sign-up, a callsign and a join.
import { demoStore } from "../../demo-store.js";

const ORG = "nightOwls0000001";
const LONG = "longName00000002";
const KEY = "previewKeyOnly0000000000";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.now();
const failure = (reason) => Object.assign(new Error(reason), { reason });
const states = {
  out: { how: "anonymous" },
  new: { how: "password", n: "" },
  google: { how: "google", uid: "kestrel", n: "Kestrel" },
  alone: { how: "google", uid: "kestrel", n: "Kestrel", hasNoOfficer: true },
  email: { how: "password", uid: "vex", n: "Vex" },
  member: { how: "password", uid: "nomad", n: "Nomad" },
  empty: { how: "password", uid: "wren", n: "Wren", isEmpty: true },
  outsider: { how: "password", uid: "raven", n: "Raven" },
  unreachable: { how: "anonymous", fails: "unreachable" },
  long: { how: "password", uid: "kestrel", n: "Commander Kestrel of the Northern Watch", isLong: true },
};
const state = states[new URLSearchParams(location.search).get("as")] ?? states.out;
const signedUp = state.how !== "anonymous";
// As a browser remembers that it has an account.
if (signedUp) localStorage.setItem("vt.account", "yes");
else localStorage.removeItem("vt.account");

const OPS = {
  K7QM2XPA9RT1: { s: "platoon", n: "Night raid", t0: NOW - 1 * DAY, t1: NOW - 1 * DAY + 130 * MIN, c: 7, u: "ALPHA 1", r: "pilot", l: "platoon" },
  K7QM2XPA9RT2: { s: "squad", n: "Salvage run", t0: NOW - 4 * DAY, t1: NOW - 4 * DAY + 48 * MIN, c: 5, u: "ALPHA", r: "salvager" },
  K7QM2XPA9RT3: { s: "company", n: "Station defence", t0: NOW - 11 * DAY, t1: NOW - 11 * DAY + 185 * MIN, c: 42, u: "BRAVO 2", r: "medic", l: "squad" },
  K7QM2XPA9RT4: { s: "squad", t0: NOW - 380 * DAY, t1: NOW - 380 * DAY + 22 * MIN, c: 1 },
};
const PEOPLE = {
  r1: { n: "Kestrel", t: 130, u: "ALPHA 1", r: "pilot", l: "platoon", a: "kestrel", d: 2, b: 2, s: 250 },
  r2: { n: "Wren", t: 126, u: "ALPHA 1", r: "medic", a: "wren", d: 1, k: 1, s: 40 },
  r3: { n: "Moth", t: 41, u: "ALPHA 1" },
  r4: { n: "Vex", t: 128, u: "ALPHA 2", r: "gunner", l: "squad", a: "vex" },
  r5: { n: "Nomad", t: 97, u: "ALPHA 2", r: "marine", a: "nomad" },
  r6: { n: "Raven", t: 60, u: "ALPHA 2", r: "sniper" },
  r7: { n: "Talon", t: 3 },
};
const TASKS = [
  { u: "ALPHA 1", t: "Clear the bunker", n: 4, c: true }, { u: "ALPHA 1", t: "Bring the cargo that was left at the outpost back to the station", n: 1 },
  { u: "ALPHA 2", t: "Escort", n: 2 }, { u: "ALPHA 2", t: "Salvage", n: 0 },
  { u: "ALPHA 2", t: "Hunt the ace", n: 0, e: "q" }, { u: "ALPHA 2", t: "Recover the data", n: 2, e: "q" }, { u: "ALPHA 2", t: "Hold the relay", n: 1, e: "f" },
];
const line = (r, n, p = "0") => ({ r, n, at: NOW - 30 * DAY, p });
const name = state.isLong ? "Independent Night Owls of the Outer Rim" : "Night Owls";
const org = {
  profile: { n: name, tag: "OWLS", key: "nightowls", by: "kestrel", at: NOW - 30 * DAY },
  members: { kestrel: line("owner", state.isLong ? state.n : "Kestrel"), vex: line(state.hasNoOfficer ? "member" : "officer", "Vex"), nomad: line("member", "Nomad"), wren: line("member", "Wren") },
  out: { talon: "Talon" },
  ops: Object.fromEntries(Object.entries(OPS).map(([code, { s, n, t0, t1, c }]) => [code, { s, by: "kestrel", t0, t1, c, ...(n && { n }) }])),
  turnout: { kestrel: { K7QM2XPA9RT1: 130, K7QM2XPA9RT2: 48, K7QM2XPA9RT3: 185 }, vex: { K7QM2XPA9RT1: 128, K7QM2XPA9RT3: 180 }, nomad: { K7QM2XPA9RT1: 97 }, wren: { K7QM2XPA9RT1: 126 } },
  key: KEY,
};

const role = () => org.members[state.uid]?.r;
const leads = () => ["owner", "officer"].includes(role());
const toldOrg = () => (role() ? { ...org, key: leads() ? org.key : null, out: leads() ? org.out : {} } : { ...org, members: {}, out: {}, ops: {}, turnout: {}, key: null });

export function firebaseStore() {
  const demo = demoStore("platoon");
  let how = state.how;
  let n = state.n ?? "";
  let told = () => {};
  const account = () => ({
    n, at: NOW - 30 * DAY, made: [null, null, null], in: [ORG, LONG, ...Array(8).fill(null)],
    ops: state.isEmpty ? {} : Object.fromEntries(Object.entries(OPS).map(([code, { c, ...rest }], i) => [code, i === 1 ? rest : { ...rest, o: ORG, ot: "OWLS" }])),
  });
  const mine = () => (state.isEmpty || !role() ? [] : [{ org: ORG, n: name, tag: "OWLS", r: role() }, { org: LONG, n: "Deep Salvage Union", tag: "DSU", r: "member" }]);
  const me = () => ({ uid: state.uid ?? "me", signedUp: how !== "anonymous", how, email: how === "password" ? "pilot@example.com" : null });
  const refused = async () => { throw failure("refused"); };
  const { simulateJoin, simulateLeave, code, shape, ...board } = demo;
  return {
    ...board,
    ...Object.fromEntries(["signIn", "signOut", "resetPassword", "deleteAccount", "createOrg", "leaveOrg", "removeMember", "setRole", "handOrg", "newInvite", "allowBack", "deleteOrg", "dropOrgOps"].map((step) => [step, refused])),
    me,
    async ready() {
      if (state.fails) throw failure(state.fails);
      return me();
    },
    isRecent: () => state.how === "google",
    watchAccount(onChange) {
      told = () => onChange(n || state.uid ? account() : null);
      queueMicrotask(told);
      return () => {};
    },
    async signUp(way) { how = way; },
    async saveName(typed) {
      n = typed;
      told();
    },
    orgsIn: async () => mine(),
    myOrgs: async () => mine().filter(({ r }) => r !== "member"),
    async joinOrg() {
      if (!signedUp) throw failure("account");
      org.members[state.uid] = line("member", n);
    },
    watchOrg(id, onChange) {
      queueMicrotask(() => onChange(toldOrg()));
      return () => {};
    },
    orgPeople: async () => PEOPLE,
    orgTasks: async () => TASKS,
    exists: async () => true,
    // Any code shows the demo's platoon, run for the org.
    watch: (any, onChange, onStatus) => demo.watch(code, (raw) => onChange({ ...raw, meta: { ...raw.meta, name: "NIGHT RAID", org: ORG, on: name, ot: "OWLS" } }), onStatus),
    leadMembers: () => () => {},
    async keepOwnLine() {},
    async keepOrgOp() {},
  };
}
