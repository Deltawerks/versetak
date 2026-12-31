// The op's data online: the only code that talks to the hub's database; signing in is session.js. `demoStore` in demo-store.js is its twin without a network.
// Both have:
//   uid                                this browser's own signed-in uid (null until the first contact)
//   me()                               who this browser is, as `who` in session.js tells it; null before the first contact and in the demo
//   ready() -> me()                    makes the first contact, if there was none
//   signUp, signIn, signOut, resetPassword   as in session.js, after the first contact. A failure has a `reason`; in the demo it is "offline"
//   now()                              the hub's time, once `ready` has made contact
//   isRecent()                         whether an account can be deleted now without signing in once more
//   watchAccount(onChange, onFail) -> stop   this browser's account as `cleanAccount` in account.js gives it, null while the hub has none
//   saveName(name)                     its callsign, there and on the rosters of its orgs, and with the first one the account itself
//   deleteAccount(password)            signs in once more when that is needed, then takes the account off the hub, then the sign-in, and loads
//                                      the page anew. It leaves the orgs they are in; while they own one it removes nothing and fails with
//                                      "owner" and that org's name in `org`. Until they have signed in, nothing is removed either
//   createOrg({ name, tag }) -> org id  fails with "org-name", "account" (they have none yet), "three", "ten" or "taken"
//   orgProfile(org), orgsIn()          one org's profile or null; `[{ org, n, tag, r }]`, those this player is in
//   myOrgs()                           those of them that this player leads, as owner or officer: they can run an op for these
//   orgPeople(org, code)               who was in an op of that org, by record, as `cleanPeople` in orgs.js gives it
//   orgTasks(org, code)                the contracts that the squads of that op worked, as `cleanTasks` there gives them
//   dropOrgOps(org, codes)             removes the records of these ops, which only the org's owner may
//   leadMembers(org, onChange, onFail) -> stop   its members for as long as this player leads it, and null once when they do not
//   watchOrg(org, onChange, onFail) -> stop   an org as `cleanOrg` in orgs.js gives it, null when there is none. Whoever is not in it is told
//                                      its profile and no members, and is told no more should they join: then it is to be watched anew
//   joinOrg(org, key)                  fails with "account", "ten", or "invite" when the hub does not take the key; in it already is no failure
//   leaveOrg(org), removeMember(org, uid, shown), allowBack(org, uid), setRole(org, uid, role), handOrg(org, uid), newInvite(org), deleteOrg(org)
//                                      removing somebody replaces the invite key as well. `shown` is the callsign the page has of them: it is
//                                      kept when they have left meanwhile
//   createOp(plan, { signal }) -> code  fails with an Error whose `reason` is "unreachable", "unconfigured", "refused" or "abandoned"
//                                      (`signal` was aborted); an op made after that is ended again
//   watch(code, onChange, onStatus, player) -> { setInterest(uids), setDetail(uids), setWhole(reason), confirm(), expect(on), stop() }
//     setInterest, setDetail           whose fast records and whose slow records to load; of everyone there is the brief record
//     setWhole(reason)                 load everyone's slow record, null for no more. For each new reason the list of who has one is asked
//                                      for anew, and once that and all of the records are there the raw op says `whole`. Returns
//                                      false when they are not there now
//     confirm()                        the raw op as it is now, `whole`, after a new list and with every slow record; null when that cannot be had
//     reconnect()                      drops the connection and makes it anew, so that the hub's clock is measured once more
//     expect(on)                       somebody is about to join by this page: look for them more often, for a while
//     onChange(raw)                    the raw op, whole, on every change; without `meta` there is no op, and `ended` tells why
//     onStatus({ offset, connected, problem })   server clock minus this one; `problem` is null, "unreachable", "unconfigured" or "refused"
//     player()                         the uid of whom the page shows as you, or null: for the usage log, which only this store keeps, see usage.js
//   watchSquad(code, uid of the player, onChange, onStatus)   the same for the overlay: of a platoon or a company only the player's own
//                                      squad is loaded and told, and whom somebody in it came back as
//   exists(code)                       whether there is such an op now; fails when the hub cannot be asked. For an op that this
//                                      page watches the answer is what the page has heard, which may be older than the hub's
//   ended(code)                        whether the op was ended, as the hub says now; fails when the hub cannot be asked
//   setAssign(code, uid, { unit, role, lead }), setLead(code, uid, lead, holders): from its `holders` to `uid`, all or nothing;
//   setUnit(code, id, { name, title }), setOpName(code, name)
//   clearStatus(code, uid)             removes the status of a player whose program has not renewed it for a day; the hub refuses it for any other
//   endOp(code, last)                  `last`: `{ org, record }`, that org's record of the op, written in the same write; null for none. When the
//                                      hub does not take the record the op ends without it
//   keepOwnLine(code, line), keepOrgOp(org, code, record, isWanted), orgOpSoFar(org, code, isAwaited) -> { people, t0, tasks }   who showed up, for attendance-log.js, which gives them: the player's own line
//                                      of an op in their account, an org's record of it, and what that holds now (`t0` null when there is none,
//                                      `tasks` null when the hub did not say in time: with `isAwaited`, in a second).
//                                      `isWanted()` is asked right before the write
//   setOffer(code, uid of a page, or null to withdraw), which only the owner may; takeOp(code), which only the one it is offered to may
//   claim(code, nonce, slot): this page made it; fails when it is claimed or the slot is used already
//   setPage(code, uid of the player this page acts for, or null for nobody)
//   setOverlayPreferences(code, nonce, theme, showSelf), watchOverlayPreferences(code, nonce, tell)   per claimed join link
import { accountWrites, cleanAccount, deleteWrites, nameWrites, ownLineWrites, typedName } from "./account.js";
import { boardOp } from "./board-op.js";
import { failure, makeOp, notReady } from "./new-op.js";
import { claimKey, newCode } from "./op.js";
import { memberNameWrites, orgOpWrites } from "./orgs.js";
import { orgStore } from "./org-store.js";
import * as person from "./session.js";
import { squadOp } from "./squad-op.js";
import { countReceived } from "./received.js";
import { EXPECT_FOR_MS, assignWrites, claimWrites, clearStatusWrites, createWrites, endWrites, leadWrites, offerWrites, opNameWrites, pageWrites, takeWrites, unitWrites } from "./store-rules.js";
import { ANSWER_LIMIT_MS, paced, retryAfter } from "./timing.js";
import { usageLog } from "./usage.js";

/** The first wait before the hub is tried once more; each next one is twice as long, up to a minute. */
const RETRY_MS = 5000;
/** A company's records change many times a second; the page is told at most this often. */
const PACE_MS = 250;
/** While somebody is expected a board asks this often who is there. */
const EXPECT_MS = 5000;
/** The end of an op waits no longer than this for what its last record needs to know. */
const LAST_MS = 2000;
/** The last record of an op, for which somebody waits, waits no longer than this for the contracts the org has: less than the end of the op waits for it. */
const TASKS_MS = 1000;

const freshCode = () => newCode(crypto.getRandomValues(new Uint32Array(12)));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The hub's web configuration. It is no part of the source code, so a copy of the site can be without it. */
async function loadConfig() {
  try {
    return (await import("./config.js")).firebaseConfig;
  } catch (error) {
    // A failed import does not tell why: only a clear "not there" means that the site is not set up.
    const answer = await fetch(new URL("config.js", import.meta.url), { method: "HEAD" }).catch(() => null);
    throw answer?.status === 404 ? failure("unconfigured") : error;
  }
}

/** The bytes this page has received from the hub. Counted once for the page, as the library is loaded once. */
let received = null;

async function open() {
  const config = await loadConfig();
  received ??= countReceived(config.databaseURL);
  const [{ app, user }, database] = await Promise.all([person.connect(async () => config), import(`${person.SDK}/firebase-database.js`)]);
  /** The ids under a path. The library can only load all that is in them, so this is a request of its own. */
  async function idsUnder(path, signal) {
    const address = `${config.databaseURL.replace(/\/+$/, "")}/${path}.json?shallow=true&auth=${await user.getIdToken()}`;
    const answer = await fetch(address, { cache: "no-store", signal });
    if (!answer.ok) throw failure("refused");
    return Object.keys((await answer.json()) ?? {});
  }
  return { ...database, db: database.getDatabase(app), uid: user.uid, idsUnder };
}

/** `onTime(now)`: called once, with the hub's time, as soon as this page has contact for whatever reason. */
export function firebaseStore({ onTime = null } = {}) {
  let session = null;
  let uid = null;
  let stamp = null; // what stands for the server's time in a write
  /**
   * By code, while this page's own end of an op is under way: a promise of whether the hub took it. Until the hub has answered,
   * what the SDK shows of that op is this page's own write and not the hub's word, so that answer is what counts.
   */
  const ending = new Map();

  /** Signs in once; after a failure the next call tries again. */
  function connect() {
    session ??= open().then((firebase) => {
      uid = firebase.uid;
      stamp = firebase.serverTimestamp;
      if (onTime) tellTime(firebase);
      return firebase;
    }).catch((error) => {
      session = null;
      throw error;
    });
    return session;
  }

  /** Drops the connection and makes it anew: the library measures the hub's clock with each one. */
  async function reconnect() {
    const { db, goOffline, goOnline } = await connect();
    goOffline(db);
    goOnline(db);
  }

  /** The library knows the offset by the time it says that it is connected. */
  async function tellTime(firebase) {
    const tell = onTime;
    onTime = null;
    await connected(firebase);
    const off = firebase.onValue(firebase.ref(firebase.db, ".info/serverTimeOffset"), (snap) => {
      tell(Date.now() + (snap.val() ?? 0));
      queueMicrotask(() => off());
    });
  }

  /** Tries to reach the hub until it answers, less and less often. Null when the page has gone, or the site has no hub. */
  async function firstContact(report, isStopped) {
    for (let failures = 1; !isStopped(); failures += 1) {
      try {
        return await connect();
      } catch (error) {
        console.warn("sign-in failed", error?.code ?? error?.message);
        const problem = notReady(error);
        report({ problem });
        if (problem === "unconfigured") return null;
        await pause(retryAfter(failures, RETRY_MS));
      }
    }
    return null;
  }

  /** A step of session.js, once there is somebody to take it. */
  const asMe = (step) => async (...rest) => {
    await connect().catch(() => { throw failure("unreachable"); });
    return step(...rest);
  };

  /** Resolves when the database is connected. A write made before that would wait in a queue without a word. */
  const connected = ({ db, ref, onValue }) => new Promise((resolve) => {
    const off = onValue(ref(db, ".info/connected"), (snap) => {
      if (snap.val() !== true) return;
      resolve();
      queueMicrotask(() => off());
    });
  });

  /** What `asked` gives, for somebody who waits for it: fails with "unreachable" when it takes too long. A write may still arrive after that. */
  async function inTime(asked, limitMs = ANSWER_LIMIT_MS) {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(failure("unreachable")), limitMs); });
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function write(path, writes) {
    const { db, ref, update } = await connect();
    await update(path ? ref(db, path) : ref(db), writes);
  }

  const usage = usageLog({ uid: () => uid, stamp: () => stamp(), received: () => received(), write });

  async function createOp(plan, { signal } = {}) {
    const code = freshCode();
    let firebase = null;
    await makeOp({
      async ready() {
        firebase = await connect();
        await connected(firebase);
      },
      write: () => write(`ops/${code}`, createWrites(plan, { by: uid, created: firebase.serverTimestamp() })),
      end: () => write("", endWrites(code)),
      limitMs: ANSWER_LIMIT_MS,
      signal,
    });
    return code;
  }

  /**
   * Whether the op was ended, as the hub says now. Nothing listens to `ended/{code}`, so the SDK has to ask the hub: what a page
   * listens to it answers from what it heard last. While this page's own end of the op is under way, the answer is whether the
   * hub takes that.
   */
  async function ended(code) {
    const own = ending.get(code);
    if (own) return own;
    const { db, ref, get } = await connect();
    return (await get(ref(db, `ended/${code}`))).val() === true;
  }

  function watch(code, onChange, onStatus, player = () => null) {
    const log = usage("b", code, player);
    const status = { offset: 0, connected: false, problem: null };
    const offs = [];
    let op = null; // once there is a session
    let interest = [];
    let detail = [];
    let whole = null;
    let stopped = false;
    let expecting = null;

    const changed = paced(() => {
      const raw = stopped ? null : op.read();
      if (!raw) return;
      onChange(raw);
      log.heard(raw); // after the page, which knows by then whom it shows as you
    }, PACE_MS);
    const report = (news) => {
      Object.assign(status, news);
      if (!stopped) onStatus({ ...status });
    };

    // An op that ends takes many records with it, and each asks whether it did: one question at a time answers them all.
    let asking = null;
    const isEnded = () => (asking ??= ended(code).catch(() => false).finally(() => { asking = null; }));

    function expect(on) {
      clearInterval(expecting);
      expecting = null;
      if (!on || stopped) return;
      const until = performance.now() + EXPECT_FOR_MS;
      expecting = setInterval(() => (performance.now() < until ? op?.look() : expect(false)), EXPECT_MS);
    }

    (async () => {
      const firebase = await firstContact(report, () => stopped);
      if (!firebase || stopped) return;
      const { db, ref, onValue, idsUnder } = firebase;
      report({ problem: null });
      offs.push(
        onValue(ref(db, ".info/serverTimeOffset"), (snap) => report({ offset: snap.val() ?? 0 })),
        onValue(ref(db, ".info/connected"), (snap) => report({ connected: snap.val() === true })),
      );
      op = boardOp({
        listen: (path, told) => onValue(ref(db, `ops/${code}/${path}`), (snap) => told(snap.val()), () => report({ problem: "refused" })),
        ids: (signal) => idsUnder(`ops/${code}/roster`, signal),
        isEnded,
        changed,
      });
      op.setWhole(whole);
      op.setDetail(detail);
      op.setInterest(interest);

    })();

    return {
      reconnect,
      setInterest(uids) {
        interest = uids;
        op?.setInterest(uids);
      },
      setDetail(uids) {
        detail = uids;
        op?.setDetail(uids);
      },
      setWhole(reason) {
        whole = reason;
        return op?.setWhole(reason);
      },
      confirm: async () => (await op?.confirm()) ?? null,
      expect,
      stop() {
        stopped = true;
        log.stop();
        expect(false);
        for (const off of offs) off();
        op?.stop();
      },
    };
  }

  // ---- the account ----

  let offset = 0; // the hub's clock minus this one, known once the account view has asked
  let clock = null;

  const ready = asMe(async () => {
    const { db, ref, onValue } = await connect();
    clock ??= onValue(ref(db, ".info/serverTimeOffset"), (snap) => { offset = snap.val() ?? 0; });
    return person.who();
  });
  const now = () => Date.now() + offset;
  const isRecent = () => person.isRecent(now());

  function watchAccount(onChange, onFail = () => {}) {
    let stopped = false;
    let off = () => {};
    connect().then(({ db, ref, onValue }) => {
      if (stopped) return;
      off = onValue(ref(db, `accounts/${uid}`), (snap) => onChange(snap.val() === null ? null : cleanAccount(snap.val())), () => { if (!stopped) onFail(); });
    }).catch(() => { if (!stopped) onFail(); });
    return () => {
      stopped = true;
      off();
    };
  }

  const saveName = asMe(async (text) => {
    const name = typedName(text);
    if (!name) throw failure("refused");
    const firebase = await connect();
    await inTime(connected(firebase));
    const { db, ref, get, serverTimestamp } = firebase;
    const raw = (await inTime(get(ref(db, `accounts/${uid}`)))).val();
    const writes = raw === null ? accountWrites(uid, name, serverTimestamp()) : { ...nameWrites(uid, name), ...memberNameWrites(uid, await orgs.rosters(raw), name) };
    await inTime(write("", writes));
  });

  const orgs = orgStore({
    connect,
    uid: () => uid,
    online: (step) => asMe(async (...rest) => {
      await inTime(connected(await connect()));
      return step(...rest);
    }),
    async read(path) {
      const { db, ref, get } = await connect();
      return (await inTime(get(ref(db, path)))).val();
    },
    write: (writes) => inTime(write("", writes)),
    stamp: () => stamp(),
  });

  const deleteAccount = asMe(async (password) => {
    // First of all, and without asking the hub anything before it: a browser blocks a window that does not come right from the click.
    if (!isRecent()) await person.signInAgain(password);
    const firebase = await connect();
    await inTime(connected(firebase));
    const { db, ref, get } = firebase;
    const raw = (await inTime(get(ref(db, `accounts/${uid}`)))).val();
    await orgs.leaveAll(raw);
    if (raw !== null) await inTime(write("", deleteWrites(uid, raw)));
    await person.deleteSignIn();
  });

  // ---- who showed up ----

  /** By path, when a record began, as the hub has it: it is the hub's own time and must stay, so every later write repeats it. */
  const begun = new Map();

  /** Undefined for a record that is not there. */
  async function beginOf(path) {
    if (!begun.has(path)) await askBegin(path);
    return begun.get(path);
  }
  async function askBegin(path) {
    const { db, ref, get } = await connect();
    const t0 = (await inTime(get(ref(db, `${path}/t0`)))).val();
    if (t0 === null) begun.delete(path);
    else begun.set(path, t0);
    return t0;
  }

  /** Writes a record anew, unless it is not wanted any more by then. `writesOf(t0)`: what to write, from the time the hub has for its begin. */
  async function keep(path, writesOf, isWanted = () => true) {
    const t0 = await beginOf(path);
    if (!isWanted()) return;
    try {
      await inTime(write("", writesOf(t0)));
    } catch (error) {
      // It may be gone: the next time the hub is asked again.
      begun.delete(path);
      throw error;
    }
    // Asked now, so that the last write of a page that is left has nothing to wait for.
    if (t0 === undefined) beginOf(path).catch(() => {});
  }

  const keepOwnLine = (code, line) => keep(`accounts/${uid}/ops/${code}`, (t0) => ownLineWrites(uid, code, { ...line, t0 }, stamp()));

  const summaryOf = (org, code) => `orgs/${org}/ops/${code}`;
  const orgWrites = (org, code, record, t0) => orgOpWrites(org, code, { ...record, summary: { ...record.summary, t0 } }, stamp());
  const keepOrgOp = (org, code, record, isWanted) => keep(summaryOf(org, code), (t0) => orgWrites(org, code, record, t0), isWanted);

  async function orgOpSoFar(org, code, isAwaited = false) {
    const asked = orgs.steps.orgTasks(org, code);
    const tasks = (isAwaited ? inTime(asked, TASKS_MS) : asked).catch(() => null);
    // They may take long, and others write meanwhile: who was there is read after them, so that nothing newer is written over.
    if (!isAwaited) await tasks;
    const [people, t0] = await Promise.all([orgs.steps.orgPeople(org, code), askBegin(summaryOf(org, code))]);
    return { people, t0, tasks: await tasks };
  }

  /** Once an op has ended nothing can be written about it any more, so its last record goes along. The op ends in any case. */
  async function end(code, last) {
    if (last) {
      try {
        const t0 = await inTime(beginOf(summaryOf(last.org, code)), LAST_MS);
        await write("", { ...orgWrites(last.org, code, last.record, t0), ...endWrites(code) });
        return;
      } catch (error) {
        console.warn("the op ends without its last record", error?.code ?? error?.reason);
      }
    }
    await write("", endWrites(code));
  }

  /** Beside `watch`, which is the board's: the overlay needs one squad and nothing of anyone else. */
  function watchSquad(code, meUid, onChange, onStatus) {
    const log = usage("o", code, () => meUid);
    const status = { offset: 0, connected: false, problem: null };
    const offs = [];
    let op = null; // once there is a session
    let interest = [];
    let stopped = false;

    const changed = paced(() => {
      const raw = stopped ? null : op.read();
      if (!raw) return;
      onChange(raw);
      log.heard(raw);
    }, PACE_MS);
    const report = (news) => {
      Object.assign(status, news);
      if (!stopped) onStatus({ ...status });
    };

    (async () => {
      const firebase = await firstContact(report, () => stopped);
      if (!firebase || stopped) return;
      const { db, ref, onValue } = firebase;
      report({ problem: null });
      offs.push(
        onValue(ref(db, ".info/serverTimeOffset"), (snap) => report({ offset: snap.val() ?? 0 })),
        onValue(ref(db, ".info/connected"), (snap) => report({ connected: snap.val() === true })),
      );
      op = squadOp(meUid, {
        listen: (path, told) => onValue(ref(db, `ops/${code}/${path}`), (snap) => told(snap.val()), () => report({ problem: "refused" })),
        isEnded: () => ended(code).catch(() => false),
        changed,
      });
      op.setInterest(interest);
    })();

    return {
      reconnect,
      setInterest(uids) {
        interest = uids;
        op?.setInterest(uids);
      },
      stop() {
        stopped = true;
        log.stop();
        for (const off of offs) off();
        op?.stop();
      },
    };
  }

  // The overlay has a separate Firebase identity. It needs only the preference
  // for its own join link, never a list of the other players' preferences.
  function watchOverlayPreferences(code, nonce, tell) {
    let stopped = false;
    const offs = [];
    const key = claimKey(nonce);
    let theme = null;
    let showSelf = false;
    connect().then(({ db, ref, onValue }) => {
      if (stopped) return;
      const listen = (part, set) => onValue(ref(db, `ops/${code}/${part}/${key}`), (snap) => {
        if (stopped) return;
        set(snap.val());
        tell(theme, showSelf);
      }, () => {});
      offs.push(listen("hudThemes", (value) => { theme = value; }));
      offs.push(listen("hudSelf", (value) => { showSelf = value === true; }));
    }).catch(() => {});
    return () => { stopped = true; for (const off of offs) off(); };
  }

  return {
    get uid() { return uid; },
    me: person.who,
    signUp: asMe(person.signUp),
    signIn: asMe(person.signIn),
    signOut: asMe(person.signOut),
    resetPassword: asMe(person.resetPassword),
    ready,
    now,
    isRecent,
    watchAccount,
    saveName,
    deleteAccount,
    ...orgs.steps,
    createOp,
    watch,
    watchSquad,
    async exists(code) {
      const firebase = await connect();
      await connected(firebase);
      return (await firebase.get(firebase.ref(firebase.db, `ops/${code}/meta`))).exists();
    },
    ended,
    setAssign: (code, member, patch) => write(`ops/${code}`, assignWrites(member, patch)),
    setLead: (code, member, lead, holders) => write(`ops/${code}`, leadWrites(member, lead, holders)),
    setUnit: (code, id, names) => write(`ops/${code}`, unitWrites(id, names)),
    setOpName: (code, name) => write(`ops/${code}`, opNameWrites(name)),
    clearStatus: (code, player) => write(`ops/${code}`, clearStatusWrites(player)),
    setOffer: (code, pageUid) => write(`ops/${code}`, offerWrites(pageUid)),
    claim: (code, nonce, slot) => write(`ops/${code}`, claimWrites(uid, nonce, slot)),
    setPage: (code, player) => write(`ops/${code}`, pageWrites(uid, player)),
    setOverlayPreferences(code, nonce, theme, showSelf) {
      const key = claimKey(nonce);
      return write(`ops/${code}`, { [`hudThemes/${key}`]: theme, [`hudSelf/${key}`]: showSelf });
    },
    watchOverlayPreferences,
    takeOp: (code) => write(`ops/${code}`, takeWrites(uid)),
    keepOwnLine,
    keepOrgOp,
    orgOpSoFar,
    endOp(code, last = null) {
      const done = end(code, last);
      const taken = done.then(() => true, () => false);
      ending.set(code, taken);
      taken.then(() => { if (ending.get(code) === taken) ending.delete(code); });
      return done;
    },
  };
}
