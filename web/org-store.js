// The part of the online store that is about orgs: what it asks the hub, and in what order. store.js gives it the hub and makes the
// contact. The hub lets nobody read an org as a whole: its profile can be read by anybody, its other parts by its members, its
// invite key and who was removed by the owner and the officers. So a read that is refused is an answer too: they are not in that org.
import { cleanAccount, freePlace, isRefusal, typedName } from "./account.js";
import { failure } from "./new-op.js";
import {
  allowWrites, cleanMember, cleanMembers, cleanOrg, cleanPeople, cleanProfile, cleanTasks, cleanTurnout, createOrgWrites, deleteOrgWrites, dropOpsWrites, handWrites, isInviteKey,
  joinWrites, keyWrites, leads, leaveWrites, may,
  lowerWrites, nameKey, newKey, newOrgId, placeWrites, removeWrites, roleWrites, shutOutWrites, typedOrgName, typedTag,
} from "./orgs.js";
import { ORG, isUid, own } from "./op.js";
import { soon } from "./timing.js";

const random = (count) => crypto.getRandomValues(new Uint32Array(count));
/** What a member hears of an org beside its profile and its members. */
const INSIDE = ["ops", "turnout"];

/**
 * @param {object} hub
 * @param {() => Promise<object>} hub.connect the hub's database, as store.js opens it
 * @param {() => string|null} hub.uid
 * @param {(step: Function) => Function} hub.online a step that runs once there is contact, and fails with "unreachable" without it
 * @param {(path: string) => Promise<*>} hub.read what is at a path now
 * @param {(writes: object) => Promise<void>} hub.write from the database's root
 * @param {() => *} hub.stamp what stands for the hub's time in a write
 */
export function orgStore({ connect, uid, online, read, write, stamp }) {
  const me = () => uid();
  const readAccount = () => read(`accounts/${me()}`);
  const profileOf = async (org) => cleanProfile(await read(`orgs/${org}/profile`));

  /** This player's own line in an org, null when they are not in it. */
  async function lineIn(org) {
    try {
      return cleanMember(await read(`orgs/${org}/members/${me()}`));
    } catch (error) {
      if (isRefusal(error)) return null;
      throw error;
    }
  }

  /**
   * What the places of an account hold now: `made` and `in` as in the account, with null for each place whose org is gone, was
   * handed over, has them no more, or counts them by another place. So no org is in `in` twice. `profiles` and `lines` by org.
   */
  async function placesOf(account) {
    const about = async (orgs, ask) => Object.fromEntries(await Promise.all([...new Set(orgs.filter(Boolean))].map(async (org) => [org, await ask(org)])));
    const [profiles, lines] = await Promise.all([about([...account.made, ...account.in], profileOf), about(account.in, lineIn)]);
    return {
      profiles, lines,
      made: account.made.map((org) => (org && profiles[org]?.by === me() ? org : null)),
      in: account.in.map((org, i) => (org && lines[org]?.p === String(i) ? org : null)),
    };
  }

  /** Each place is cleared once at most: a hub that refuses would otherwise be asked again with every news of the account. */
  const cleared = new Set();
  function sweep(account, places) {
    const writes = placeWrites(me(), account, (org, kind, i) => {
      const name = `${kind}/${i}/${org}`;
      if (places[kind][i] || cleared.has(name)) return false;
      cleared.add(name);
      return true;
    });
    if (!Object.keys(writes).length) return;
    // Nobody waits for it, and nothing hangs on it: a place that names something gone is free anyway.
    write(writes).catch((error) => console.warn("a place was not cleared", error?.code ?? error?.reason));
  }

  /** The account of somebody who is about to be in one more org. */
  async function forOneMore() {
    const account = cleanAccount(await readAccount());
    if (!account.n) throw failure("account");
    const places = await placesOf(account);
    // A left-over place of an org they are in is the one kind that the hub does not let them write over before it is empty.
    const leftOver = placeWrites(me(), account, (org, kind, i) => kind === "in" && !places.in[i] && Boolean(places.lines[org]));
    if (Object.keys(leftOver).length) await write(leftOver);
    return { account, places };
  }

  async function createOrg({ name, tag }) {
    const plan = { name: typedOrgName(name), tag: typedTag(tag) };
    if (!plan.name || !plan.tag) throw failure("org-name");
    const { account, places } = await forOneMore();
    const [made, into] = [freePlace(places.made), freePlace(places.in)];
    if (made < 0) throw failure("three");
    if (into < 0) throw failure("ten");
    const isTaken = async () => (await read(`orgnames/${nameKey(plan.name)}`)) !== null;
    if (await isTaken()) throw failure("taken");
    const org = newOrgId(random);
    try {
      await write(createOrgWrites(me(), { ...plan, org, key: newKey(random), made, into, callsign: account.n }, stamp()));
    } catch (error) {
      // Somebody may have been quicker.
      throw isRefusal(error) && (await isTaken()) ? failure("taken") : error;
    }
    return org;
  }

  // Invite links are bearer links. Keep them out of ops/, which everyone with the op code can read.
  async function inviteKey(org) {
    const key = await read(`orgkeys/${org}`);
    if (!isInviteKey(key)) throw failure("invite");
    return key;
  }

  async function inviteFromParty(code, page, player, { org, n, tag }) {
    const key = await inviteKey(org);
    await write({ [`partyInvites/${code}/${page}/${org}`]: { key, player, n, tag } });
  }

  function watchPartyInvites(code, tell) {
    let stopped = false;
    let off = () => {};
    connect().then(({ db, ref, onValue }) => {
      if (stopped) return;
      off = onValue(ref(db, `partyInvites/${code}/${me()}`), (snap) => {
        if (stopped) return;
        const list = [];
        for (const [org, row] of Object.entries(snap.val() ?? {})) {
          if (!ORG.test(org) || !isUid(row?.player) || !isInviteKey(row?.key)) continue;
          const n = typedOrgName(row.n);
          const tag = typedTag(row.tag);
          if (n && tag) list.push({ org, n, tag, key: row.key, player: row.player });
        }
        tell(list);
      }, () => { if (!stopped) tell([]); });
    }).catch(() => { if (!stopped) tell([]); });
    return () => { stopped = true; off(); };
  }

  async function joinOrg(org, key) {
    const { account, places } = await forOneMore();
    // In another tab, or by a write whose answer never came.
    if (places.in.includes(org)) return;
    if (!isInviteKey(key)) throw failure("invite");
    // Whoever was in it before may have a place that still names it: a second one could not be cleared while they are a member.
    const before = account.in.indexOf(org);
    const into = before < 0 ? freePlace(places.in) : before;
    if (into < 0) throw failure("ten");
    try {
      await write(joinWrites(me(), { org, key, into, callsign: account.n }, stamp()));
    } catch (error) {
      throw isRefusal(error) ? failure("invite") : error;
    }
  }

  async function leaveOrg(org) {
    const line = await lineIn(org);
    if (line) await write(leaveWrites(me(), org, line.p));
  }

  /** `shown`: what the page called them, for when their line is gone: whoever leaves before they are removed is shut out all the same. */
  async function removeMember(org, uid, shown) {
    const readName = () => read(`orgs/${org}/members/${uid}/n`);
    const callsign = await readName();
    if (callsign !== null) {
      try {
        await write(removeWrites(org, uid, newKey(random), callsign));
        return;
      } catch (error) {
        // The hub says no as well when they have left since.
        if (!isRefusal(error) || (await readName()) !== null) throw error;
      }
    }
    if ((await read(`orgs/${org}/out/${uid}`)) !== null) return;
    // The page may have shown them as "?", which the hub does not take.
    await write(shutOutWrites(org, uid, newKey(random), typedName(shown) || "Somebody"));
  }

  async function deleteOrg(org) {
    const [profile, raw] = await Promise.all([profileOf(org), readAccount()]);
    if (!profile) return;
    await write({ ...deleteOrgWrites(org, profile), ...placeWrites(me(), cleanAccount(raw), (each) => each === org) });
  }

  /** The orgs this player is in, by name: `[{ org, n, tag, r }]`. Places of the account that name something gone are cleared. */
  async function orgsIn({ sweep: clearStale = true } = {}) {
    const account = cleanAccount(await readAccount());
    const places = await placesOf(account);
    if (clearStale) sweep(account, places);
    const list = places.in.filter((org) => org && places.profiles[org]).map((org) => ({ org, n: places.profiles[org].n, tag: places.profiles[org].tag, r: places.lines[org].r }));
    return list.sort((a, b) => (nameKey(a.n) < nameKey(b.n) ? -1 : 1));
  }

  /** Takes the records of these ops out of an org, with who was in them, their debrief and what they count for each member. */
  async function dropOrgOps(org, codes) {
    if (!codes.length) return;
    await write(dropOpsWrites(org, codes, cleanTurnout(await read(`orgs/${org}/turnout`))));
  }

  /**
   * The members of an org for as long as this player leads it: `onChange(members)`, and `onChange(null)` once, the last there is to hear,
   * when they do not or no longer do. Who they are is asked first, so that nobody else begins to listen. `onFail`: the hub did not answer that.
   */
  function leadMembers(org, onChange, onFail = () => {}) {
    let stopped = false;
    let off = () => {};
    const end = () => {
      stopped = true;
      off();
    };
    const told = (members) => {
      if (stopped) return;
      const isLeader = leads(own(members ?? {}, me())?.r);
      if (!isLeader) end();
      onChange(isLeader ? members : null);
    };
    (async () => {
      const line = await lineIn(org);
      if (!leads(line?.r)) {
        told(null);
        return;
      }
      const { db, ref, onValue } = await connect();
      if (stopped) return;
      off = onValue(ref(db, `orgs/${org}/members`), (snap) => told(cleanMembers(snap.val())), () => told(null));
      if (stopped) off();
    })().catch(() => { if (!stopped) onFail(); });
    return end;
  }

  /**
   * Leaves every org of an account that is about to be deleted, and takes the keys they joined with from every org that a place of it
   * names, also one they are in no more. Whoever owns one is told which, before anything is changed: it fails
   * with "owner" and the org's name in `org`.
   */
  async function leaveAll(raw) {
    const account = cleanAccount(raw);
    const { profiles, in: joined } = await placesOf(account);
    const owned = Object.values(profiles).find((profile) => profile?.by === me());
    if (owned) throw Object.assign(failure("owner"), { org: owned.n });
    const keys = [...account.made, ...account.in].filter(Boolean).map((org) => [`orgjoins/${org}/${me()}`, null]);
    const writes = Object.assign(Object.fromEntries(keys), ...joined.map((org, i) => org && leaveWrites(me(), org, i)));
    if (Object.keys(writes).length) await write(writes);
  }

  /** The orgs that an account, as the hub has it, is in now. */
  async function rosters(raw) {
    return (await placesOf(cleanAccount(raw))).in.filter(Boolean);
  }

  function watchOrg(org, onChange, onFail = () => {}) {
    let stopped = false;
    let firebase = null; // once there is contact
    const raw = {};
    const waiting = new Set(); // parts that are listened to and were not heard yet
    const offs = new Map();

    function listen(part, path = `orgs/${org}/${part}`) {
      if (offs.has(part)) return;
      waiting.add(part);
      const heard = (value) => {
        raw[part] = value;
        waiting.delete(part);
        changed();
      };
      const { db, ref, onValue } = firebase;
      offs.set(part, onValue(ref(db, path), (snap) => heard(snap.val()), (error) => {
        if (part !== "profile" && isRefusal(error)) heard(null);
        else if (!stopped) onFail();
      }));
    }
    function drop(part) {
      offs.get(part)?.();
      offs.delete(part);
      waiting.delete(part);
      delete raw[part];
    }

    // What may be listened to hangs on the role, which can change at any time.
    const changed = soon(() => {
      if (stopped) return;
      const role = own(raw.members ?? {}, me())?.r;
      for (const part of INSIDE) if (role) listen(part); else drop(part);
      if (may(role, "allow")) listen("out");
      else drop("out");
      if (may(role, "invite")) listen("key", `orgkeys/${org}`);
      else drop("key");
      if (!waiting.size) onChange(cleanOrg(raw));
    });

    connect().then((hub) => {
      if (stopped) return;
      firebase = hub;
      listen("profile");
      listen("members");
    }).catch(() => { if (!stopped) onFail(); });
    return () => {
      stopped = true;
      for (const off of offs.values()) off();
    };
  }

  return {
    leaveAll,
    rosters,
    /** What the site's pages use. */
    steps: {
      createOrg: online(createOrg),
      orgProfile: online(profileOf),
      orgsIn: online(orgsIn),
      myOrgs: online(async () => (await orgsIn()).filter(({ r }) => leads(r))),
      orgPeople: online(async (org, code) => cleanPeople(await read(`orgs/${org}/people/${code}`))),
      orgTasks: online(async (org, code) => cleanTasks(await read(`orgs/${org}/tasks/${code}`))),
      dropOrgOps: online(dropOrgOps),
      leadMembers,
      inviteKey: online(inviteKey),
      inviteFromParty: online(inviteFromParty),
      watchPartyInvites,
      dismissPartyInvite: online((code, org) => write({ [`partyInvites/${code}/${me()}/${org}`]: null })),
      watchOrg,
      joinOrg: online(joinOrg),
      leaveOrg: online(leaveOrg),
      removeMember: online(removeMember),
      setRole: online((org, uid, role) => write(role === "member" ? lowerWrites(org, uid, newKey(random)) : roleWrites(org, uid, role))),
      handOrg: online((org, uid) => write(handWrites(org, me(), uid))),
      newInvite: online((org) => write(keyWrites(org, newKey(random)))),
      allowBack: online((org, uid) => write(allowWrites(org, uid))),
      deleteOrg: online(deleteOrg),
    },
  };
}
