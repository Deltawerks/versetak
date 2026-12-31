// The op's data without a network: the same interface as `firebaseStore` in store.js, over the scripted op of demo.js.
import { DEMO_ME, DEMO_PAGE, demoOp } from "./demo.js";
import { FLEETS, fleetOp } from "./demo-fleet.js";
import { failure } from "./new-op.js";
import { claimKey, cleanOp, newCode } from "./op.js";
import { soon, steadyTime } from "./timing.js";
import { assignWrites, claimWrites, clearStatusWrites, createWrites, interestChange, leadWrites, offerWrites, oldStatuses, onlyDetail, onlySquad, onlyVitals, opNameWrites, pageWrites, takeWrites, unitWrites, withWrites } from "./store-rules.js";
import { renameAccess } from "./you.js";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** There are no accounts and no orgs without the hub. */
const offline = async () => { throw failure("offline"); };
const ORG_STEPS = ["createOrg", "orgProfile", "orgsIn", "joinOrg", "leaveOrg", "removeMember", "setRole", "handOrg", "newInvite", "allowBack", "deleteOrg",
  "myOrgs", "orgPeople", "orgTasks", "dropOrgOps", "keepOwnLine", "keepOrgOp", "orgOpSoFar"];
function neverHeard(onFail = () => {}) {
  onFail();
  return () => {};
}
const freshCode = () => newCode(crypto.getRandomValues(new Uint32Array(12)));

/** The scripted op's code: it opens nothing online. */
const DEMO_CODE = "DEM0DEM0DEM0";
const DEMO_CREATE_MS = 700;
const DEMO_JOIN_MS = 3000;
const DEMO_LEAVE_MS = 1500;

/** The scripted op (one of DEMOS in op.js), and any op created during the visit. It also has `code`, `shape`, `simulateJoin` and `simulateLeave`. */
export function demoStore(shape) {
  // As the hub's: a clock that is set on this PC changes nothing in the op.
  const time = steadyTime();
  const clock = () => time.now();
  const startedAt = clock();
  const script = Object.hasOwn(FLEETS, shape) ? fleetOp : demoOp;
  const watchers = new Set();
  const tell = () => { for (const watcher of watchers) watcher(); };
  // By code: `base(now)` is the op before edits, `writes` the edits so far, `join` the viewer's simulated join, `{ nonce }`, `left` whether they stopped sharing.
  const ops = new Map([[DEMO_CODE, { base: (now) => script(shape, now, startedAt), writes: [], join: null, left: false }]]);
  const ended = new Set();

  function read(code, now) {
    const op = ops.get(code);
    if (!op) return { ended: ended.has(code) };
    let raw = op.base(now);
    if (op.join) {
      // The viewer's program is the script's first member.
      const { roster, vitals } = demoOp("squad", now, startedAt);
      raw = withWrites(raw, { [`roster/${DEMO_ME}`]: { ...roster[DEMO_ME], jn: op.join.nonce, jk: claimKey(op.join.nonce) }, [`vitals/${DEMO_ME}`]: vitals[DEMO_ME] });
    }
    raw = op.writes.reduce(withWrites, raw);
    return op.left ? withWrites(raw, { [`roster/${DEMO_ME}`]: null, [`vitals/${DEMO_ME}`]: null }) : raw;
  }

  async function write(code, writes) {
    ops.get(code)?.writes.push(writes);
    tell();
  }

  /** As the hub's rules have it: a write that `isAllowed(op)` does not have, of the op as it is now, is refused. */
  async function writeIf(isAllowed, code, writes) {
    if (!isAllowed(cleanOp(read(code, clock())))) throw failure("refused");
    await write(code, writes);
  }

  /** The same: the op's owner offers it, and whoever it is offered to takes it. */
  async function writeAs(key, code, writes) {
    if (read(code, clock()).meta?.[key] !== DEMO_PAGE) throw failure("refused");
    await write(code, writes);
  }

  /** `part(raw, detail, whole)`: what of the op the page has; `detail`: whose slow records it has asked for, `whole`: everyone's. */
  function watch(code, onChange, onStatus, part) {
    let interest = [];
    let detail = [];
    let whole = null;
    const isNew = (before, uids) => Object.values(interestChange(before, uids)).some(({ length }) => length);
    const send = soon(() => {
      if (watchers.has(send)) onChange(onlyVitals(part(read(code, clock()), detail, Boolean(whole)), interest));
    });
    watchers.add(send);
    const timer = setInterval(send, 1000);
    onStatus({ offset: 0, connected: true, problem: null });
    send();
    return {
      async reconnect() {
        time.told(0, true);
        onStatus({ offset: 0, connected: false, problem: null });
        onStatus({ offset: 0, connected: true, problem: null });
      },
      setInterest(uids) {
        const news = isNew(interest, uids);
        interest = [...uids];
        if (news) send();
      },
      setDetail(uids) {
        const news = isNew(detail, uids);
        detail = [...uids];
        if (news) send();
      },
      setWhole(reason) {
        if (reason === whole) return undefined;
        whole = reason;
        send();
        return part(read(code, clock()), detail).whole;
      },
      confirm: async () => onlyVitals(part(read(code, clock()), detail, true), interest),
      expect() {},
      stop() {
        clearInterval(timer);
        watchers.delete(send);
      },
    };
  }

  return {
    uid: DEMO_PAGE,
    me: () => null,
    signUp: offline,
    signIn: offline,
    signOut: offline,
    resetPassword: offline,
    ready: offline,
    now: () => clock(),
    isRecent: () => false,
    watchAccount: (onChange, onFail) => neverHeard(onFail),
    saveName: offline,
    deleteAccount: offline,
    ...Object.fromEntries(ORG_STEPS.map((step) => [step, offline])),
    watchOrg: (org, onChange, onFail) => neverHeard(onFail),
    leadMembers: (org, onChange, onFail) => neverHeard(onFail),
    code: DEMO_CODE,
    shape,
    async createOp(plan, { signal } = {}) {
      await pause(DEMO_CREATE_MS);
      if (signal?.aborted) throw failure("abandoned");
      const code = freshCode();
      const op = withWrites({ units: {} }, createWrites(plan, { by: DEMO_PAGE, created: clock() }));
      ops.set(code, { base: () => op, writes: [], join: null, left: false });
      return code;
    },
    watch: (code, onChange, onStatus) => watch(code, onChange, onStatus, onlyDetail),
    watchSquad: (code, meUid, onChange, onStatus) => watch(code, onChange, onStatus, (raw) => onlySquad(raw, meUid)),
    exists: async (code) => ops.has(code),
    ended: async (code) => ended.has(code),
    setAssign: (code, member, patch) => write(code, assignWrites(member, patch)),
    setLead: (code, member, lead, holders) => write(code, leadWrites(member, lead, holders)),
    setUnit: (code, id, names) => writeIf((op) => op.exists && renameAccess(op, DEMO_PAGE).units, code, unitWrites(id, names)),
    setOpName: (code, name) => writeIf((op) => op.exists && renameAccess(op, DEMO_PAGE).op, code, opNameWrites(name)),
    clearStatus: (code, uid) => writeIf((op) => op.exists && oldStatuses(op, clock()).includes(uid), code, clearStatusWrites(uid)),
    setOffer: (code, pageUid) => writeAs("by", code, offerWrites(pageUid)),
    async claim(code, nonce, slot) {
      const raw = read(code, clock());
      if (raw.claims?.[claimKey(nonce)] || raw.slots?.[DEMO_PAGE]?.[slot]) throw failure("refused");
      await write(code, claimWrites(DEMO_PAGE, nonce, slot));
    },
    async setPage(code, player) {
      if (player !== null && !read(code, clock()).roster?.[player]) throw failure("refused");
      await write(code, pageWrites(DEMO_PAGE, player));
    },
    takeOp: (code) => writeAs("offer", code, takeWrites(DEMO_PAGE)),
    async endOp(code) {
      ops.delete(code);
      ended.add(code);
      tell();
    },
    /** Stands in for the program: after a moment the viewer is a member who carries this nonce, null for none. */
    async simulateJoin(code, nonce) {
      await pause(DEMO_JOIN_MS);
      if (ops.has(code)) Object.assign(ops.get(code), { join: { nonce }, left: false });
      tell();
    },
    /** The same for leaving: after a moment the viewer's records are gone. */
    async simulateLeave(code) {
      await pause(DEMO_LEAVE_MS);
      if (ops.has(code)) Object.assign(ops.get(code), { join: null, left: true });
      tell();
    },
  };
}
