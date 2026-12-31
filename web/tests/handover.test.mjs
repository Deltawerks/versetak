// Whom a page acts for: the nonce it claims for its join links, the record it says is you, and handing an op over to a page.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DEMO_PAGE } from "../demo.js";
import { sha256 } from "../digest.js";
import { demoStore } from "../demo-store.js";
import { recall, remember } from "../memory.js";
import { forgetOp } from "../my-ops.js";
import { claimKey, cleanOp, joinLink, members, newOpPlan, parseOpHash } from "../op.js";
import { hereText } from "../readout.js";
import { PARTS, claimWrites, offerWrites, pageWrites, takeWrites, wholeOp } from "../store-rules.js";
import { aloneNames } from "../names.js";
import { pageName, pageOfNonce, pinned, takerOf } from "../you.js";
import { openBoard, settle } from "./board-page.mjs";

const NOW = 1_800_000_000_000;
const ME = "MyOwnPage0000000000000000000";
const OTHER = "OtherPage0000000000000000000";
const THIRD = "ThirdPage0000000000000000000";
const FOURTH = "FourthPage000000000000000000";
/** The nonce of each page's links, and the claims of them all. */
const nonceOf = (page) => `c-${page.slice(0, 16)}`;
const CLAIMS = Object.fromEntries([ME, OTHER, THIRD, FOURTH, DEMO_PAGE].map((page) => [claimKey(nonceOf(page)), { by: page, slot: "0" }]));
/** What this browser remembers as its nonce: the tests share its memory. */
const keep = (nonce, { seen = false, owner = null } = {}) => remember("vt.nonce.DEM0DEM0DEM0", nonce && JSON.stringify({ nonce, seen, owner }));
const shown = (page, id) => !page(id).hidden;

test("the digest is SHA-256, at every length of its padding", () => {
  for (let length = 0; length < 130; length += 1) {
    const text = "aé".repeat(length).slice(0, length);
    assert.equal(Buffer.from(sha256(text)).toString("hex"), crypto.createHash("sha256").update(text).digest("hex"), String(length));
  }
});

test("a claim does not tell the nonce, and has the form the hub takes", () => {
  const nonce = "c-AZaz09AAAAAAAAAB";
  assert.match(claimKey(nonce), /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(claimKey(nonce), claimKey("c-AZaz09AAAAAAAAAC"));
  assert.ok(!JSON.stringify(claimWrites(ME, nonce, "7")).includes(nonce));
  assert.equal(joinLink("K7QM2XPA9RTB", nonce), `versetak://join/K7QM2XPA9RTB?n=${nonce}`);
});

const person = (page, more = {}) => ({ handle: "X", lvl: "up", seen: NOW, ver: "0.2.2", ...(page && { jn: nonceOf(page) }), ...more });
const opOf = (roster, pages = {}, claims = CLAIMS) => cleanOp({ ...newOpPlan("squad"), meta: { shape: "squad", by: ME }, roster, pages, claims });

test("a record is a page's player when the page says so and made its nonce", () => {
  assert.equal(pinned(opOf({ a: person(ME), b: person(ME) }, { [ME]: "a" }), ME), "a", "a copy of the nonce changes nothing");
  assert.equal(pinned(opOf({ a: person(ME) }), ME), null, "the record alone");
  assert.equal(pinned(opOf({ a: person(OTHER) }, { [ME]: "a" }), ME), null, "it joined by another page's link");
  assert.equal(pinned(opOf({ a: person(ME) }, { [ME]: "a" }, {}), ME), null, "nobody claimed its nonce");
  assert.equal(pinned(opOf({ b: person(ME) }, { [ME]: "a" }), ME), null, "its record is gone");
  for (const nobody of [null, undefined, "", "constructor", "__proto__"]) assert.equal(pinned(opOf({ a: person(ME) }, { [ME]: "a" }), nobody), null, String(nobody));
  assert.deepEqual({ ...opOf({}, { [ME]: "a", b: 5, c: { x: 1 }, d: "no/uid", "e f": "a" }).pages }, { [ME]: "a" });
  const [key, claim] = ["k".repeat(32), { by: "a", slot: "7" }];
  const { claims, claimSlots } = opOf({}, {}, { [key]: claim, ["k".repeat(31)]: claim, [`${"k".repeat(31)}+`]: claim, ["l".repeat(32)]: "a", ["m".repeat(32)]: { by: "a", slot: 7 }, ["n".repeat(32)]: { by: "a", slot: "50" }, ["o".repeat(32)]: { by: 5, slot: "1" } });
  assert.deepEqual([{ ...claims }, [...claimSlots]], [{ [key]: "a" }, [["a", new Set(["7"])]]]);
  // A stranger can claim what was public before there were claims. It says nothing.
  for (const old of ["AZaz09AAAAAAAAAB", ME]) assert.equal(pageOfNonce(opOf({}, {}, { [claimKey(old)]: { by: OTHER, slot: "0" } }), old), undefined, old);
  assert.equal(pageOfNonce(opOf({}), ""), undefined);
});

test("who can take an op over: a member whose page made their link and says that it acts for them", () => {
  const taker = (record, pages, others = { b: person(OTHER, { handle: "Y" }) }) => {
    const op = opOf({ a: record, ...others }, pages);
    return takerOf(op, members(op, NOW).find(({ uid }) => uid === "a"), aloneNames(op.roster, null));
  };
  assert.equal(taker(person(OTHER), { [OTHER]: "a" }), OTHER);
  assert.equal(taker(person(OTHER, { ver: "0.2.10" }), { [OTHER]: "a" }), OTHER);
  assert.equal(taker(person(OTHER), {}), null, "its page never said so");
  assert.equal(taker(person(OTHER), { [OTHER]: "b" }), null, "a copied nonce: that page acts for b");
  assert.equal(taker(person(OTHER, { ver: "0.2.1" }), { [OTHER]: "a" }), null);
  assert.equal(taker(person(null, { jn: "NobodysNonce0000" }), { NobodysNonce0000: "a" }), null, "an unclaimed nonce");
  assert.equal(taker(person(ME), { [ME]: "a" }), null, "the owner's own");
  assert.equal(taker(person(OTHER), { [OTHER]: "a" }, { b: person(THIRD, { handle: "x" }) }), null, "not the only one of that name");
});

test("a page is named by the player it acts for, or not at all", () => {
  const op = opOf({ a: person(OTHER, { handle: "COPY" }), b: person(OTHER, { handle: "KESTREL" }) }, { [OTHER]: "b" });
  assert.deepEqual([pageName(op, OTHER), pageName(op, ME), pageName(op, "")], ["KESTREL", null, null]);
});

test("how long someone has been here", () => {
  const MIN = 60_000;
  assert.deepEqual([hereText(12 * MIN, false), hereText(12 * MIN, true), hereText(59_000, false), hereText(5000, true), hereText(125 * MIN, false)],
    ["here for 12 min", "here for 12 min or longer", "here for less than a minute", "here since before this page was opened", "here for 2 h 5 min"]);
});

test("what offering, withdrawing and taking write", async () => {
  assert.deepEqual([offerWrites(OTHER), offerWrites(null), takeWrites(OTHER), pageWrites(ME, "a"), pageWrites(ME, null), claimWrites(ME, "Nonce_-1", "7")],
    [{ "meta/offer": OTHER }, { "meta/offer": null }, { "meta/by": OTHER, "meta/offer": null }, { [`pages/${ME}`]: "a" }, { [`pages/${ME}`]: null }, { [`claims/${claimKey("Nonce_-1")}`]: { by: ME, slot: "7" }, [`slots/${ME}/7`]: claimKey("Nonce_-1") }]);
  assert.deepEqual([cleanOp({ meta: { offer: OTHER } }).meta.offer, cleanOp({ meta: { offer: 7 } }).meta.offer, cleanOp({ meta: {} }).meta.offer], [OTHER, "", ""]);
});

test("the demo store refuses what the hub refuses", async () => {
  const metaOf = async (store) => {
    let meta = null;
    const watch = store.watch(store.code, (raw) => { ({ meta } = raw); }, () => {});
    await settle();
    watch.stop();
    return [meta.by, meta.offer];
  };
  const mine = demoStore("squad");
  await assert.rejects(mine.takeOp(mine.code), "nobody has offered it");
  await mine.setOffer(mine.code, OTHER);
  assert.deepEqual(await metaOf(mine), [DEMO_PAGE, OTHER]);
  await mine.setOffer(mine.code, null);
  assert.deepEqual(await metaOf(mine), [DEMO_PAGE, undefined]);
  const offered = demoStore("handover");
  await assert.rejects(offered.setOffer(offered.code, OTHER), "it is not yours to offer");
  await offered.takeOp(offered.code);
  assert.deepEqual(await metaOf(offered), [DEMO_PAGE, undefined]);
  await offered.setOffer(offered.code, OTHER);
  await assert.rejects(offered.setPage(offered.code, "nobody"), "no such record");
  await offered.setPage(offered.code, "demo-kestrel");
  await offered.setPage(offered.code, null);
  await offered.claim(offered.code, "Nonce_-1", "7");
  await assert.rejects(offered.claim(offered.code, "Nonce_-1", "8"), "once");
  await assert.rejects(offered.claim(offered.code, "Nonce_-2", "7"), "the slot is used");
  await assert.rejects(offered.claim(offered.code, "Nonce_-2", "0"), "by the claim the demo starts with");
});

// ---- who you are, on the board ----

/**
 * The board on an op of its own that the test changes as the hub would: `hub.set(uid, record)` and `hub.op` say what is there,
 * `hub.log` what this page did, `hub.refuse` how many of its next claims are refused. `kept`: the nonce this browser remembers.
 * A record with `page` joined by that page's link; its nonce is claimed.
 * The page hears the op as it does online: each part by a listener of its own, and through what the store makes of the parts
 * (`wholeOp`). So a part that was there and is gone reaches the page only once the hub has said whether the op ended, and a read
 * of what the page listens to (`exists`) is answered from what the listener heard last, not by the hub.
 * `hub.over`: the op has ended, so the hub refuses every write, and the next `tell` lets every listener hear its part go.
 * `hub.ending()` ends it with a look after each part. `hub.again()` shows the same page the op anew.
 * The hub's answers wait for these: `hub.answer` (a claim), `hub.pinAnswer` (a pin), `hub.endedAnswer` (the store asks whether the op
 * ended), `hub.askAnswer` (the page asks the same).
 */
async function openOp(t, { shape = "squad", address = "", roster = {}, pages = {}, by = OTHER, delay = null, kept = null, about = {} } = {}) {
  keep(kept, about);
  remember("vt.names.DEM0DEM0DEM0", null);
  remember("vt.me.DEM0DEM0DEM0", null);
  const now = () => Date.now();
  const op = { ...newOpPlan(shape), meta: { shape, by, created: NOW }, assign: {}, roster: {}, pages: { ...pages }, claims: { ...CLAIMS }, vitals: {} };
  const hub = {
    op, log: [], voice: 0, refuse: 0, refusePins: false, slots: [], over: false,
    answer: Promise.resolve(), pinAnswer: Promise.resolve(), endedAnswer: Promise.resolve(), askAnswer: Promise.resolve(),
  };
  /** Whether the op has ended, as the hub says when it is asked; the answer comes when `wait` lets it. */
  const endedWhen = (wait) => {
    const { over } = hub;
    return wait.then(() => over);
  };
  /** What the page has said about whom it acts for, and the nonces it asked the program to join with. */
  hub.pins = () => hub.log.filter(([what]) => what === "pin").map(([, uid]) => uid);
  hub.joins = () => hub.log.filter(([what]) => what === "join").map(([, nonce]) => nonce);
  hub.set = (uid, record) => {
    if (!record) delete op.roster[uid];
    else {
      const { page, ...more } = record;
      op.roster[uid] = { handle: uid.toUpperCase(), lvl: "up", in_game: true, ver: "0.2.10", ...(page && { jn: nonceOf(page), jk: claimKey(nonceOf(page)) }), ...more };
    }
  };
  for (const [uid, record] of Object.entries(roster)) hub.set(uid, record);
  const page = await openBoard(t, `#demo=${shape}${address}`, {
    alert: () => { hub.voice += 1; },
    prepare(store) {
      const tell = [];
      hub.tell = () => tell.forEach((each) => each());
      store.watch = (code, onChange, onStatus) => {
        const whole = () => {
          const seen = Object.fromEntries(Object.entries(op.roster).map(([uid, { silent = 0, ...record }]) => [uid, { ...record, seen: now() - silent * 1000 }]));
          return structuredClone({ ...op, roster: seen, vitals: Object.fromEntries(Object.entries(op.vitals).map(([uid, record]) => [uid, { ...record, seen: now() }])) });
        };
        // The page's listeners, one on each part: `told` is what each heard last, `parts` what the store makes of what they hear.
        let told = {};
        let parts = null;
        let vitals = {};
        let telling = false;
        /** The page looks at what the store has for it. */
        const hand = () => {
          const raw = parts.read();
          if (raw) onChange(structuredClone({ ...raw, vitals, whole: true }));
        };
        const listen = () => {
          told = {};
          parts = wholeOp(PARTS, () => endedWhen(hub.endedAnswer), () => { if (!telling) hand(); });
        };
        /** A listener hears its part, unless that is what it heard last. In the database a part with nothing in it is not there. */
        const hear = (part, value) => {
          const next = value && Object.keys(value).length ? value : null;
          if (told[part] === JSON.stringify(next)) return;
          told[part] = JSON.stringify(next);
          parts.hear(part, next);
        };
        const send = () => {
          const raw = hub.over ? { vitals: {} } : whole();
          vitals = raw.vitals;
          telling = true;
          for (const part of PARTS) hear(part, raw[part]);
          telling = false;
          hand();
        };
        listen();
        tell.push(send);
        hub.heard = (part) => told[part] !== undefined && told[part] !== "null";
        /**
         * The op is over at the hub from now on, and the hub's answer to whether it ended waits. `gone(part)`: the listener of
         * that part hears it go, and the page looks; `fast()`: the same for the fast records; `answer()`: the hub says that it ended.
         */
        hub.ending = () => {
          let answer = null;
          hub.over = true;
          hub.endedAnswer = new Promise((resolve) => { answer = resolve; });
          return {
            async gone(part) {
              hear(part, null);
              hand();
              await settle();
            },
            async fast() {
              vitals = {};
              hand();
              await settle();
            },
            async answer() {
              answer();
              await settle();
            },
          };
        };
        /** The op is there once more, and the page hears it as one that has just begun to listen. */
        hub.again = async () => {
          Object.assign(hub, { over: false, endedAnswer: Promise.resolve() });
          listen();
          await hub.look();
        };
        onStatus({ offset: 0, connected: true, problem: null });
        queueMicrotask(send);
        // Every record is loaded here, and so the page is certain at once. `hub.onConfirm`, when a test sets it, runs first: what
        // happens at the hub between a press and the look that the page takes before it writes.
        const confirm = async () => {
          await hub.onConfirm?.();
          const raw = parts.read();
          return raw && structuredClone({ ...raw, vitals, whole: true });
        };
        return { setInterest() {}, setDetail() {}, setWhole() {}, confirm, expect() {}, stop() { tell.length = 0; } };
      };
      // A read of what the page listens to is answered from what the listener heard last, as the SDK does it.
      store.exists = async () => hub.heard("meta");
      store.ended = () => endedWhen(hub.askAnswer);
      store.simulateJoin = async (code, nonce) => { hub.log.push(["join", nonce]); };
      store.claim = async (code, nonce, slot) => {
        hub.log.push(["claim", nonce]);
        hub.slots.push(slot);
        await hub.answer;
        if (hub.refuse || hub.over) {
          if (!hub.over) hub.refuse -= 1;
          hub.log.push(["refused", nonce]);
          throw new Error("refused");
        }
        hub.log.push(["claimed", nonce]);
        op.claims[claimKey(nonce)] = { by: DEMO_PAGE, slot };
      };
      store.setPage = async (code, uid) => {
        hub.log.push(["pin", uid]);
        await hub.pinAnswer;
        // A page that pins again and again is refused in the end, so that its test fails and does not run on.
        if (hub.refusePins || hub.over || hub.pins().length > 50) throw new Error("refused");
        if (uid) op.pages[DEMO_PAGE] = uid;
        else delete op.pages[DEMO_PAGE];
      };
      store.takeOp = async () => {
        const write = () => { Object.assign(op.meta, { by: DEMO_PAGE, offer: undefined }); };
        if (delay !== "answer first") write();
        if (delay === "update first") hub.tell();
        if (delay === "answer first") hub.later = write;
      };
    },
  });
  /** The page sees the op, and then what it wrote about it. */
  hub.look = async () => {
    for (let i = 0; i < 2; i += 1) {
      hub.tell();
      await settle();
    }
  };
  /** SHARE MY STATUS; gives the nonce the program was asked to join with. */
  hub.share = async () => {
    page.page("share").click();
    await settle();
    return hub.joins().at(-1);
  };
  await settle();
  // After a reload the panel of the page before is still in this one, in front of the new one.
  const own = () => page.page("own-watching").hidden && page.page("own").all("own-grid").at(-1).all("handle")[0].textContent;
  const notYou = async () => {
    page.page("own").all("own-grid").at(-1).all("claim")[0].click();
    await hub.look();
  };
  const pickRow = async (handle) => {
    page.page("pick-row").click();
    page.page("squads").all("claim").find((button) => button.closest(".row")?.all("handle")[0].textContent === handle).click();
    await hub.look();
  };
  /** The same address again. The page that was takes its buttons along. */
  const reload = async () => {
    page.board.close();
    page.page("share").listeners = {};
    await page.load();
    await hub.look();
  };
  // What the board writes about squads goes to the demo's own op; here it is only counted.
  return { ...page, hub, own, notYou, pickRow, reload };
}

test("a nonce is claimed before the program is asked to join with it, and used again", async (t) => {
  const { hub, own } = await openOp(t, { roster: { a: {}, b: { page: OTHER } } });
  assert.deepEqual([own(), hub.log], [false, []], "whoever only watches writes nothing");
  const nonce = await hub.share();
  assert.match(nonce, /^c-[A-Za-z0-9]{16}$/);
  assert.deepEqual(hub.log, [["claim", nonce], ["claimed", nonce], ["join", nonce]]);
  assert.equal(await hub.share(), nonce);
  await hub.look();
  assert.equal(await hub.share(), nonce);
  assert.equal(hub.log.filter(([what]) => what === "claim").length, 1);
});

test("a refused claim: another nonce, three times at most, and no link without one", async (t) => {
  await t.test("twice", async (sub) => {
    const { hub, page } = await openOp(sub);
    hub.refuse = 2;
    const nonce = await hub.share();
    const tried = hub.log.filter(([what]) => what === "claim").map(([, each]) => each);
    assert.deepEqual([tried.length, new Set(tried).size, tried[2], hub.joins(), page("waiting").open, hub.slots], [3, 3, nonce, [nonce], true, ["1", "2", "3"]], "another slot each time");
  });
  await t.test("three times", async (sub) => {
    const { hub, page } = await openOp(sub);
    hub.refuse = 3;
    await hub.share();
    assert.deepEqual([hub.joins(), hub.log.filter(([what]) => what === "claim").length, page("waiting").open, page("toast").textContent],
      [[], 3, false, "The hub did not accept that change."]);
    assert.ok(await hub.share(), "the next press tries again");
  });
});

test("SHARE MY STATUS: the first record with the nonce is you, and a copy that follows never is", async (t) => {
  const { page, hub, own, reload } = await openOp(t, { roster: { copy: {}, me: {} } });
  const jn = await hub.share();
  assert.equal(page("waiting").open, true);
  hub.set("me", { jn });
  await hub.look();
  assert.deepEqual([hub.pins(), own(), page("waiting").open], [["me"], "ME", false]);
  hub.set("copy", { jn });
  await hub.look();
  assert.deepEqual([hub.pins(), own(), page("waiting").open], [["me"], "ME", false]);
  await reload();
  assert.deepEqual([hub.pins(), own()], [["me"], "ME"], "after a reload");
  // You leave, and the copy is the only one left.
  hub.set("me", null);
  await hub.look();
  assert.deepEqual([hub.pins(), own(), page("own-notice").textContent, page("waiting").open], [["me"], false, "You left this op. Press SHARE MY STATUS to come back.", false]);
  await reload();
  assert.deepEqual([hub.pins(), own()], [["me"], false], "after another reload");
  // Coming back needs a nonce the copy does not have.
  const next = await hub.share();
  assert.notEqual(next, jn);
  await hub.look();
  assert.deepEqual([hub.pins(), own()], [["me"], false]);
  hub.set("me", { jn: next });
  await hub.look();
  assert.deepEqual([hub.pins(), own()], [["me"], "ME"]);
});

test("your program comes back by itself: under the same record id it is you, a copy under another is not", async (t) => {
  const { page, hub, own, reload } = await openOp(t, { roster: { me: { page: DEMO_PAGE } }, pages: { [DEMO_PAGE]: "me" }, kept: nonceOf(DEMO_PAGE) });
  hub.set("me", null);
  await hub.look();
  hub.set("copy", { page: DEMO_PAGE });
  await hub.look();
  assert.equal(own(), false);
  hub.set("me", { page: DEMO_PAGE });
  await hub.look();
  assert.deepEqual([own(), hub.log], ["ME", []], "without a press");
  hub.set("me", null);
  await reload();
  assert.equal(own(), false);
  hub.set("me", { page: DEMO_PAGE });
  await hub.look();
  assert.deepEqual([own(), hub.log, page("waiting").open], ["ME", [], false], "after a reload too");
});

test("stopping and sharing again takes a new nonce, as the old one can be read", async (t) => {
  const { page, hub, own } = await openOp(t);
  const jn = await hub.share();
  hub.set("me", { jn });
  await hub.look();
  hub.set("me", null);
  await hub.look();
  const next = await hub.share();
  assert.notEqual(next, jn);
  hub.set("me", { jn: next });
  await hub.look();
  assert.deepEqual([own(), hub.pins(), page("waiting").open], ["ME", ["me"], false]);
});

test("the binding to somebody who has gone gives way to the first record with a new nonce", async (t) => {
  const { hub, own } = await openOp(t, { roster: { old: { page: DEMO_PAGE, silent: 300 } }, pages: { [DEMO_PAGE]: "old" }, kept: nonceOf(DEMO_PAGE) });
  assert.equal(own(), "OLD");
  hub.set("fresh", { jn: await hub.share() });
  await hub.look();
  assert.deepEqual([own(), hub.pins()], ["FRESH", ["fresh"]]);
});

test("a record that joined while the page was away is found", async (t) => {
  const { hub, own } = await openOp(t, { roster: { me: { page: DEMO_PAGE } }, kept: nonceOf(DEMO_PAGE) });
  await hub.look();
  assert.deepEqual([hub.pins(), own()], [["me"], "ME"]);
});

test("two unpinned records with the nonce: neither is you, and the next press has another one", async (t) => {
  const { page, hub, own } = await openOp(t, { roster: { me: {}, copy: {} } });
  const jn = await hub.share();
  hub.set("copy", { jn });
  hub.set("me", { jn });
  await hub.look();
  assert.deepEqual([hub.pins(), own(), page("waiting").open, page("waiting-note").textContent], [[], false, true, "Press SHARE MY STATUS once more, or pick your row."]);
  page("waiting").close();
  await hub.look();
  assert.equal(page("waiting").open, false, "said once");
  const next = await hub.share();
  assert.notEqual(next, jn);
  hub.set("me", { jn: next });
  await hub.look();
  assert.deepEqual([hub.pins(), own()], [["me"], "ME"]);
});

test("NOT YOU? and then SHARE MY STATUS: only a record with the new nonce is you", async (t) => {
  const { page, hub, own, notYou, reload } = await openOp(t, { roster: { me: { page: DEMO_PAGE } }, pages: { [DEMO_PAGE]: "me" }, kept: nonceOf(DEMO_PAGE) });
  assert.equal(own(), "ME");
  await notYou();
  assert.deepEqual([hub.pins(), own(), hub.op.pages], [[null], false, {}]);
  await reload();
  assert.deepEqual([hub.pins(), own()], [[null], false], "also after a reload");
  const jn = await hub.share();
  assert.notEqual(jn, nonceOf(DEMO_PAGE));
  await hub.look();
  assert.deepEqual([hub.pins(), own(), page("waiting").open], [[null], false, true]);
  hub.set("me", { jn });
  await hub.look();
  assert.deepEqual([hub.pins(), own(), page("waiting").open], [[null, "me"], "ME", false]);
});

test("NOT YOU? when the page's pin was the only one: other news before the hub's answer does not bring that player back", async (t) => {
  const { hub, own, notYou, writes } = await openOp(t, { shape: "platoon", address: "&u=s2&v=s1", roster: { me: { page: DEMO_PAGE }, other: {} }, pages: { [DEMO_PAGE]: "me" }, kept: nonceOf(DEMO_PAGE) });
  assert.deepEqual([own(), writes], ["ME", [["me", { unit: "s2" }]]], "the page puts its player in the squad that its link names");
  // The emptied `pages` is held back until the hub has said that the op has not ended, and that answer is on its way.
  let answer = null;
  hub.endedAnswer = new Promise((resolve) => { answer = resolve; });
  await notYou();
  assert.deepEqual([hub.pins(), hub.op.pages], [[null], {}]);
  hub.set("other", { handle: "NEWS" });
  hub.op.vitals.me = { hp: 50 };
  await hub.look();
  assert.deepEqual([own(), writes.length, hub.pins()], [false, 1, [null]], "the op still shows the pin, which is not news: nobody is you, and nothing is written for that player");
  answer();
  await hub.look();
  assert.deepEqual([own(), writes.length, hub.pins()], [false, 1, [null]]);
});

test("a nonce from before there were claims is not taken over", async (t) => {
  const old = "OldNonce12345678";
  const { hub, own } = await openOp(t, { roster: { me: { jn: old } }, kept: old });
  await hub.look();
  assert.deepEqual([hub.pins(), own()], [[], false]);
  const jn = await hub.share();
  assert.notEqual(jn, old);
  assert.ok(!hub.log.some(([, nonce]) => nonce === old));
});

test("a claim and a binding that a stranger made for a nonce without the mark change nothing", async (t) => {
  const old = "OldNonce12345678";
  const { page, hub, own } = await openOp(t, { by: DEMO_PAGE, roster: { victim: { jn: old }, mine: { jn: DEMO_PAGE } }, pages: { [OTHER]: "victim", [DEMO_PAGE]: "mine" } });
  for (const [nonce, by] of [[old, OTHER], [DEMO_PAGE, DEMO_PAGE]]) hub.op.claims[claimKey(nonce)] = { by, slot: "3" };
  page("org-open").click();
  await hub.look();
  assert.deepEqual([buttons(page).length, own()], [0, false]);
  hub.op.meta.offer = OTHER;
  await hub.look();
  assert.equal(page("org-hand-text").textContent, "Offered to another browser");
});

test("a nonce that another page has claimed is not used", async (t) => {
  const { hub, own } = await openOp(t, { roster: { other: { page: OTHER } }, kept: nonceOf(OTHER) });
  await hub.look();
  assert.deepEqual([hub.pins(), own()], [[], false]);
  assert.notEqual(await hub.share(), nonceOf(OTHER));
});

test("your program came back as somebody new: SHARE MY STATUS gets you out", async (t) => {
  const { hub, own } = await openOp(t, { roster: { old: { page: DEMO_PAGE, handle: "ME", silent: 200 }, fresh: { page: DEMO_PAGE, handle: "ME", id: "new" } }, pages: { [DEMO_PAGE]: "old" }, kept: nonceOf(DEMO_PAGE) });
  await hub.look();
  assert.deepEqual([own(), hub.pins()], ["ME", []], "the new one may be a copy: the old one stays, and the page does nothing");
  const jn = await hub.share();
  assert.notEqual(jn, nonceOf(DEMO_PAGE));
  hub.set("fresh", { jn, handle: "ME", id: "new" });
  await hub.look();
  assert.deepEqual([own(), hub.pins()], ["ME", ["fresh"]]);
});

test("your own row picked by hand: the page acts for it when it joined by its link, else it is a mark for the eye", async (t) => {
  for (const [record, pins] of [[{ page: DEMO_PAGE }, ["me"]], [{ page: OTHER }, []]]) {
    await t.test(pins.length ? "by its link" : "by another", async (sub) => {
      const { page, hub, own, writes } = await openOp(sub, { shape: "platoon", address: "&u=s2&v=s1", roster: { me: record } });
      // Without a squad you stand among the unassigned, whose block is folded.
      const bar = page("squads").all("squad-bar").at(-1);
      if (bar.getAttribute("aria-expanded") === "false") bar.click();
      page("pick-row").click();
      page("squads").all("claim").find((button) => button.closest(".row")).click();
      await hub.look();
      assert.deepEqual([own(), hub.pins()], ["ME", pins]);
      assert.deepEqual(writes, pins.length ? [["me", { unit: "s2" }]] : [], "only for the certain one does the page write by itself");
      assert.equal(page("pick").open, false);
    });
  }
});

test("a rejected record picked by hand after all, and another row picked instead of the certain one", async (t) => {
  const { hub, own, notYou, pickRow } = await openOp(t, { roster: { me: { page: DEMO_PAGE }, b: {} }, pages: { [DEMO_PAGE]: "me" }, kept: nonceOf(DEMO_PAGE) });
  await notYou();
  await pickRow("B");
  await hub.look();
  assert.deepEqual([own(), hub.pins()], ["B", [null]]);
  await notYou();
  await pickRow("ME");
  assert.deepEqual([own(), hub.pins()], ["ME", [null, "me"]]);
});

test("a row picked by hand stays, also when somebody else has the page's newer nonce", async (t) => {
  const { hub, own, notYou, pickRow } = await openOp(t, { roster: { me: { page: DEMO_PAGE }, b: {} }, pages: { [DEMO_PAGE]: "me" }, kept: nonceOf(DEMO_PAGE) });
  await notYou();
  hub.set("b", { jn: await hub.share() });
  await hub.look();
  assert.equal(own(), "B");
  await pickRow("ME");
  assert.deepEqual([own(), hub.op.pages[DEMO_PAGE]], ["ME", "me"]);
  await hub.look();
  assert.equal(own(), "ME");
});

test("two tabs remember the names together", async (t) => {
  const stored = new Map();
  globalThis.localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
  t.after(() => { delete globalThis.localStorage; });
  const { hub } = await openOp(t, { roster: { a: { handle: "KESTREL" } } });
  const key = "vt.names.DEM0DEM0DEM0";
  localStorage.setItem(key, JSON.stringify({ players: { gone: { at: NOW, first: false, names: ["heron"] } }, full: false }));
  hub.set("b", { handle: "MAGPIE" });
  await hub.look();
  assert.deepEqual(Object.keys(JSON.parse(localStorage.getItem(key)).players).sort(), ["a", "b", "gone"]);
});

test("a link that names somebody else, once you agree, is not undone by the page", async (t) => {
  const { page, hub, own, location, board, store } = await openOp(t, { roster: { me: { page: DEMO_PAGE }, b: {} }, pages: { [DEMO_PAGE]: "me" }, kept: nonceOf(DEMO_PAGE) });
  board.open(store, { demo: "squad", code: null, unit: null, me: "b", view: null });
  assert.equal(page("switch").open, true);
  page("switch-yes").click();
  await hub.look();
  await hub.look();
  assert.deepEqual([own(), hub.pins()], ["B", [null]]);
  assert.ok(!location.hash.includes("me="));
});

test("the low-health voice sounds for whoever the page shows as you: by its pin, by a picked row, by the link", async (t) => {
  const drop = async (hub) => {
    for (const hp of [90, 20]) {
      hub.op.vitals.me = { hp };
      await hub.look();
    }
  };
  for (const [name, by, address] of [["by its pin", DEMO_PAGE, ""], ["by a picked row", OTHER, ""], ["by the link", OTHER, "&me=me"]]) {
    await t.test(name, async (sub) => {
      const { hub, own, pickRow } = await openOp(sub, { address, roster: { me: { page: by } }, pages: { [by]: "me" } });
      if (name === "by a picked row") await pickRow("ME");
      await drop(hub);
      assert.deepEqual([own(), hub.voice, hub.log], ["ME", 1, []], "it sounds, and the page writes nothing for it");
    });
  }
  await t.test("and for nobody else", async (sub) => {
    const { hub, own } = await openOp(sub, { roster: { me: { page: OTHER } }, pages: { [OTHER]: "me" } });
    await drop(hub);
    assert.deepEqual([own(), hub.voice], [false, 0]);
  });
});

test("a pin that the hub refuses makes nobody you, and gives the nonce up", async (t) => {
  const { page, hub, own } = await openOp(t, { roster: { me: {} } });
  hub.refusePins = true;
  const jn = await hub.share();
  hub.set("me", { jn });
  for (let i = 0; i < 3; i += 1) await hub.look();
  assert.deepEqual([hub.pins(), own(), page("toast").textContent], [["me"], false, "The hub did not accept that change."]);
  hub.refusePins = false;
  hub.set("me", null);
  hub.set("copy", { jn });
  await hub.look();
  assert.deepEqual([hub.pins(), own()], [["me"], false], "nor is a copy taken for you");
  const next = await hub.share();
  assert.notEqual(next, jn);
  hub.set("me", { jn: next });
  await hub.look();
  assert.deepEqual([hub.pins(), own()], [["me", "me"], "ME"]);
});

// ---- the press ----

test("the waiting box is open before the hub answers, and one press waits at a time", async (t) => {
  const { page, hub } = await openOp(t);
  let answer = null;
  hub.answer = new Promise((resolve) => { answer = resolve; });
  await hub.share();
  assert.deepEqual([page("waiting").open, shown(page, "waiting-again"), hub.joins()], [true, false, []]);
  await hub.share();
  await hub.share();
  answer();
  await settle();
  assert.deepEqual([hub.joins().length, hub.slots.length, shown(page, "waiting-again")], [1, 1, true], "the program is started once");
});

test("whoever goes to another page while the hub is asked gets no box over it, and the next press starts the program", async (t) => {
  const { page, hub, board, store, location } = await openOp(t);
  let accept = null;
  hub.answer = new Promise((resolve) => { accept = resolve; });
  await hub.share();
  assert.equal(page("waiting").open, true);
  const back = board.background();
  accept();
  await settle();
  assert.deepEqual([page("waiting").open, hub.joins()], [false, []]);
  location.hash = back;
  board.open(store, parseOpHash(back));
  await hub.share();
  assert.deepEqual([page("waiting").open, hub.joins().length, hub.slots.length], [true, 1, 1]);
});

test("pressing again and again does not put the four seconds off", async (t) => {
  const { page, hub } = await openOp(t);
  hub.answer = new Promise(() => {});
  await hub.share();
  t.mock.timers.tick(3000);
  await hub.share();
  t.mock.timers.tick(1000);
  assert.equal(shown(page, "waiting-note"), true);
});

test("a hub that does not answer: said after four seconds, and a late answer starts nothing", async (t) => {
  const { page, hub } = await openOp(t);
  let answer = null;
  hub.answer = new Promise((resolve) => { answer = resolve; });
  await hub.share();
  t.mock.timers.tick(3999);
  assert.equal(shown(page, "waiting-note"), false);
  t.mock.timers.tick(1);
  assert.deepEqual([page("waiting").open, page("waiting-note").textContent], [true, "The hub is not answering. Check your connection and press SHARE MY STATUS again."]);
  answer();
  await settle();
  assert.deepEqual([hub.joins(), page("waiting-note").hidden], [[], false]);
  const nonce = await hub.share();
  assert.deepEqual([hub.log.filter(([what]) => what === "claim").map(([, each]) => each), hub.joins()], [[nonce], [nonce]], "what it accepted serves the next press");
});

test("no slot is left: the program is started without a nonce, and the box says what to do", async (t) => {
  const { page, hub, own, pickRow } = await openOp(t);
  for (let slot = 0; slot < 50; slot += 1) hub.op.claims[claimKey(`c-Used${String(slot).padStart(12, "0")}`)] = { by: DEMO_PAGE, slot: String(slot) };
  await hub.look();
  await hub.share();
  assert.deepEqual([hub.log, page("waiting-note").textContent], [[["join", null]], "This browser has started sharing too often in this op to know you by itself. Pick your row."]);
  hub.set("me", {});
  await hub.look();
  assert.equal(own(), false);
  await pickRow("ME");
  assert.deepEqual([own(), hub.pins()], ["ME", []]);
});

test("the waiting box says in its title that it waits only while it does", async (t) => {
  const title = (page) => [page("waiting-title-text").textContent, shown(page, "waiting-pips")];
  const WAITS = ["Waiting for VerseTAK on this PC…", true];
  const DOES_NOT = ["Share my status", false];
  await t.test("for the hub, until it does not answer", async (sub) => {
    const { page, hub } = await openOp(sub);
    hub.answer = new Promise(() => {});
    await hub.share();
    assert.deepEqual(title(page), WAITS);
    sub.mock.timers.tick(4000);
    assert.deepEqual([page("waiting-note").textContent, ...title(page)], ["The hub is not answering. Check your connection and press SHARE MY STATUS again.", ...DOES_NOT]);
  });
  await t.test("for the program, until the page cannot tell its player from a copy", async (sub) => {
    const { page, hub } = await openOp(sub, { roster: { me: {}, copy: {} } });
    const jn = await hub.share();
    assert.deepEqual([page("waiting").open, ...title(page)], [true, ...WAITS]);
    hub.set("copy", { jn });
    hub.set("me", { jn });
    await hub.look();
    assert.deepEqual([page("waiting-note").textContent, ...title(page)], ["Press SHARE MY STATUS once more, or pick your row.", ...DOES_NOT]);
    // The next press waits for the program again.
    await hub.share();
    assert.deepEqual([shown(page, "waiting-note"), ...title(page)], [false, ...WAITS]);
  });
  await t.test("not when no slot is left", async (sub) => {
    const { page, hub } = await openOp(sub);
    for (let slot = 0; slot < 50; slot += 1) hub.op.claims[claimKey(`c-Used${String(slot).padStart(12, "0")}`)] = { by: DEMO_PAGE, slot: String(slot) };
    await hub.look();
    await hub.share();
    assert.deepEqual([page("waiting-note").textContent, ...title(page)], ["This browser has started sharing too often in this op to know you by itself. Pick your row.", ...DOES_NOT]);
  });
});

test("another tab of this browser said NOT YOU?: this one does not act for that record again", async (t) => {
  const stored = new Map();
  globalThis.localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
  t.after(() => { delete globalThis.localStorage; });
  const { hub, own } = await openOp(t, { roster: { me: { page: DEMO_PAGE } }, pages: { [DEMO_PAGE]: "me" }, kept: nonceOf(DEMO_PAGE) });
  delete hub.op.pages[DEMO_PAGE];
  // Past this page's own memory, as another tab does it.
  localStorage.removeItem("vt.nonce.DEM0DEM0DEM0");
  await hub.look();
  assert.deepEqual([own(), hub.pins()], [false, []]);
});

// ---- the op ends ----

/** Every order of some things. */
const orders = (things) => (things.length < 2 ? [things] : things.flatMap((first, i) => orders(things.filter((_, j) => j !== i)).map((rest) => [first, ...rest])));

test("the op ends, its parts told gone in every order: the page writes nothing, and says only that the op has ended", async (t) => {
  const { page, hub, own } = await openOp(t, { roster: { me: {} } });
  // The session remembers its claim, and the page acts for a player whose fast record it reads.
  const jn = await hub.share();
  hub.set("me", { jn });
  hub.op.vitals.me = { hp: 90 };
  await hub.look();
  const wrote = hub.log.length;
  const says = () => [hub.log.slice(wrote), page("toast").textContent, page("announce").textContent];
  const all = orders([...PARTS].sort());
  assert.equal(all.length, 720);
  for (const order of all) {
    const name = order.join(", ");
    assert.deepEqual([own(), shown(page, "message")], ["ME", false], `before ${name}`);
    const end = hub.ending();
    for (const part of order) {
      await end.gone(part);
      assert.deepEqual([says(), shown(page, "message")], [[[], "", ""], false], `${name}: after ${part}`);
    }
    await end.fast();
    assert.deepEqual([says(), shown(page, "message")], [[[], "", ""], false], `${name}: after the fast records`);
    await end.answer();
    assert.deepEqual([says(), shown(page, "message") && page("message-text").textContent], [[[], "", ""], "This op has ended."], name);
    assert.equal(JSON.parse(recall("vt.nonce.DEM0DEM0DEM0")).nonce, jn, `${name}: the nonce is not given up`);
    // The same page is shown the op once more, to see it end in the next order.
    await hub.again();
  }
});

test("a claim that only the session remembers pins nobody: the op has to show it", async (t) => {
  const { hub, own } = await openOp(t, { roster: { me: {} } });
  const jn = await hub.share();
  // A record with the nonce and no claim of it: claims do not go away, so this is only part of an op.
  const claim = hub.op.claims[claimKey(jn)];
  delete hub.op.claims[claimKey(jn)];
  hub.set("me", { jn });
  await hub.look();
  assert.deepEqual([hub.pins(), own()], [[], false]);
  hub.op.claims[claimKey(jn)] = claim;
  await hub.look();
  assert.deepEqual([hub.pins(), own()], [["me"], "ME"], "once the claim is there");
});

test("a pin that the hub refuses because the op has ended is no news: nothing is given up, claimed or said", async (t) => {
  for (const first of ["the news of the end", "the hub's no"]) {
    await t.test(`${first} comes first`, async (sub) => {
      const { page, hub } = await openOp(sub, { roster: { me: {} } });
      const jn = await hub.share();
      let answer = null;
      hub.pinAnswer = new Promise((resolve) => { answer = resolve; });
      hub.set("me", { jn });
      await hub.look();
      const wrote = hub.log.length;
      assert.deepEqual(hub.pins(), ["me"], "the pin is under way");
      const end = hub.ending();
      if (first === "the news of the end") {
        for (const part of PARTS) await end.gone(part);
        await end.answer();
      }
      answer();
      await settle();
      if (first === "the hub's no") {
        // Until the hub has said that the op ended, the page goes on looking at the op as it was.
        for (const part of PARTS) await end.gone(part);
        assert.deepEqual([hub.log.slice(wrote), page("toast").textContent, shown(page, "message")], [[], "", false]);
        await end.answer();
      }
      assert.deepEqual([hub.log.slice(wrote), page("toast").textContent, shown(page, "message") && page("message-text").textContent], [[], "", "This op has ended."]);
      assert.equal(JSON.parse(recall("vt.nonce.DEM0DEM0DEM0")).nonce, jn, "the nonce is not given up");
    });
  }
  await t.test("the op ends while the page asks whether it has ended", async (sub) => {
    const { page, hub } = await openOp(sub, { roster: { me: {} } });
    const jn = await hub.share();
    // Refused while the op lives, and the hub's "not ended" is on its way when the op ends.
    hub.refusePins = true;
    let answer = null;
    hub.askAnswer = new Promise((resolve) => { answer = resolve; });
    hub.set("me", { jn });
    await hub.look();
    const wrote = hub.log.length;
    assert.deepEqual(hub.pins(), ["me"]);
    hub.over = true;
    await hub.look();
    answer();
    await settle();
    assert.deepEqual([hub.log.slice(wrote), page("toast").textContent, shown(page, "message") && page("message-text").textContent], [[], "", "This op has ended."]);
  });
});

// ---- the op changes hands ----

test("after a hand-over each page says what meta/by was and is for it, in whatever order the news comes", async (t) => {
  for (const delay of [null, "answer first", "update first"]) {
    await t.test(`the new owner, ${delay ?? "together"}`, async (sub) => {
      const { page, hub } = await openOp(sub, { roster: { old: { page: OTHER } }, pages: { [OTHER]: "old" }, delay });
      hub.op.meta.offer = DEMO_PAGE;
      await hub.look();
      assert.equal(page("hand-text").textContent, "OLD hands this op to you.");
      page("hand-take").click();
      await settle();
      if (delay === "answer first") {
        assert.equal(page("toast").textContent, "", "the op does not show it yet");
        hub.later();
      }
      await hub.look();
      await hub.look();
      assert.deepEqual([page("toast").textContent, shown(page, "hand-band"), shown(page, "end-open")], ["This op is yours now.", false, true]);
    });
  }
  for (const [by, text] of [[DEMO_PAGE, "You handed the op to NEW."], [THIRD, ""]]) {
    await t.test(text ? "the old owner" : "someone else", async (sub) => {
      const { page, hub } = await openOp(sub, { by, roster: { copy: { page: OTHER }, new: { page: OTHER } }, pages: { [OTHER]: "new" } });
      hub.op.meta.by = OTHER;
      await hub.look();
      assert.equal(page("toast").textContent, text);
    });
  }
  await t.test("to a page that acts for nobody here", async (sub) => {
    const { page, hub } = await openOp(sub, { by: DEMO_PAGE, roster: { copy: { page: OTHER } } });
    hub.op.meta.by = OTHER;
    await hub.look();
    assert.equal(page("toast").textContent, "You handed the op to another browser.");
  });
});

test("a take that the hub refuses changes nothing and says so", async (t) => {
  const { page, hub, store } = await openOp(t, { roster: {} });
  hub.op.meta.offer = DEMO_PAGE;
  await hub.look();
  assert.equal(page("hand-text").textContent, "Another browser hands this op to you.");
  // The SDK shows the change at once and takes it back when the hub refuses.
  store.takeOp = async () => {
    hub.op.meta.by = DEMO_PAGE;
    hub.tell();
    await Promise.resolve();
    hub.op.meta.by = OTHER;
    throw new Error("refused");
  };
  page("hand-take").click();
  await settle();
  await hub.look();
  assert.deepEqual([page("toast").textContent, shown(page, "hand-band"), shown(page, "end-open")], ["The hub did not accept that change.", true, false]);
});

test("HAND OVER: for a member whose page acts for them, under a plain name that only they have carried", async (t) => {
  const roster = { true: { page: OTHER, handle: "KESTREL ONE" }, copy: { page: OTHER }, unpinned: { page: THIRD }, older: { page: FOURTH, ver: "0.2.1" } };
  const { page, hub, reload } = await openOp(t, { by: DEMO_PAGE, roster, pages: { [OTHER]: "true", [FOURTH]: "older" } });
  const lines = () => buttons(page).map((button) => button.parentElement.all("org-handle")[0].textContent);
  const off = () => (page("org-hand-twins").hidden ? "" : page("org-hand-twins").textContent);
  const shared = (name) => `More than one player has carried the name ${name} here. Handing over to that name is off.`;
  page("org-open").click();
  await hub.look();
  assert.deepEqual([lines(), off()], [["KESTREL ONE"], ""]);
  assert.equal(page("org-hand-text").textContent, "Handing over needs VerseTAK 0.2.2 or newer on their PC, shared from the board, and a plain name that only they have carried here.");
  buttons(page)[0].click();
  assert.equal(page("org-hand-text").textContent, "Hand this op over to KESTREL ONE? They will be the one who can end it.");
  assert.deepEqual(["org-hand-who", "org-hand-where"].map((id) => page(id).textContent), ["KESTREL ONE · ALPHA · here since before this page was opened", "The op goes to the browser KESTREL ONE shared from."]);
  // Somebody joins honestly, with one letter from another alphabet.
  hub.set("copy", null);
  hub.set("false", { page: THIRD, handle: "K\u0415STREL ONE" });
  hub.op.pages[THIRD] = "false";
  await hub.look();
  assert.deepEqual([lines(), off(), shown(page, "org-hand-yes")], [["KESTREL ONE"], "", true], "the false one has no button and does not touch the true one's");
  hub.op.meta.offer = OTHER;
  await hub.look();
  assert.equal(page("org-hand-text").textContent, "Offered to KESTREL ONE");
  delete hub.op.pages[OTHER];
  await hub.look();
  assert.equal(page("org-hand-text").textContent, "Offered to another browser");
  hub.op.pages[OTHER] = "true";
  hub.op.meta.offer = undefined;
  // While the question stands, somebody takes a name that is alike, and is silent for so long that the board hides them.
  hub.set("false", { page: THIRD, handle: "kestrel_0ne", silent: 3600 });
  await hub.look();
  assert.deepEqual([lines(), shown(page, "org-hand-yes"), off()], [[], false, shared("KESTREL ONE")]);
  // The player leaves, and the name stays theirs: on this page, and after a reload.
  hub.set("true", null);
  hub.set("false", { page: THIRD, handle: "KESTREL ONE" });
  await hub.look();
  assert.deepEqual([lines(), off()], [[], shared("KESTREL ONE")]);
  await reload();
  page("org-open").click();
  await hub.look();
  assert.deepEqual([lines(), off()], [[], shared("KESTREL ONE")]);
  hub.set("false", { page: THIRD, handle: "HERON" });
  await hub.look();
  assert.deepEqual([lines(), off()], [[], ""], "nor does a new name help whoever had another");
});

test("two names that are alike: neither has the button", async (t) => {
  const { page, hub } = await openOp(t, { by: DEMO_PAGE, roster: { a: { page: OTHER, handle: "Iris" }, b: { page: THIRD, handle: "lris" } }, pages: { [OTHER]: "a", [THIRD]: "b" } });
  page("org-open").click();
  await hub.look();
  assert.deepEqual([buttons(page).length, page("org-hand-twins").textContent], [0, "More than one player has carried the name Iris here. Handing over to that name is off."]);
});

test("INVITE in the party goes straight to a browser only under a plain name that only they have carried", async (t) => {
  const roster = { a: { page: OTHER, handle: "Iris" }, b: { page: THIRD, handle: "HERON" }, c: { page: FOURTH, handle: "OSPREY" } };
  const { page, hub, store } = await openOp(t, { by: DEMO_PAGE, roster, pages: { [OTHER]: "a", [THIRD]: "b", [FOURTH]: "c" } });
  const org = { org: "nightOwls0000001", n: "Night Owls", tag: "OWLS" };
  const sent = [];
  let links = 0;
  Object.assign(store, {
    me: () => ({ signedUp: true }),
    orgsIn: async () => [{ ...org, r: "owner" }],
    watchPartyInvites: () => () => {},
    leadMembers: (_, tell) => { queueMicrotask(() => tell({})); return () => {}; },
    inviteFromParty: async (...args) => { sent.push(args); },
    inviteKey: async () => { links += 1; return "X".repeat(24); },
  });
  const all = () => page("org-people").all("party-send").filter(({ hidden }) => !hidden);
  const nameOf = (button) => button.parentElement.all("org-handle")[0].textContent;
  /** By callsign, what each button says and why it is no INVITE. */
  const buttons = () => Object.fromEntries(all().map((button) => [nameOf(button), [button.getAttribute("aria-label").split(" · ")[0], button.dataset.hint]]));
  const press = async (name) => {
    all().find((button) => nameOf(button) === name).click();
    await settle();
  };
  const note = () => page("party-note").textContent;
  page("org-open").click();
  await hub.look();
  assert.deepEqual(buttons(), { Iris: ["Invite", ""], HERON: ["Invite", ""], OSPREY: ["Invite", ""] });
  await press("HERON");
  assert.deepEqual([sent.length, sent[0].slice(1, 3), buttons().HERON[0], note()], [1, [THIRD, "b"], "Sent", "Sent a private invite to HERON for [OWLS] Night Owls."]);

  // Somebody joins under a name alike. Which of the two the leader means, the board cannot know: the link is theirs to send.
  hub.set("twin", { handle: "lris" });
  await hub.look();
  assert.deepEqual([buttons().Iris, buttons().lris, buttons().OSPREY], [["Copy link", "Check name"], ["Copy link", "Not shared yet"], ["Invite", ""]]);
  await press("Iris");
  assert.deepEqual([sent.length, links], [1, 1], "nothing goes to a browser; the leader has the link to send");
  // The same for a name with a letter of another alphabet, however honestly it is carried.
  hub.set("d", { page: ME, handle: "K\u0415STREL" });
  hub.op.pages[ME] = "d";
  await hub.look();
  assert.deepEqual(buttons()["K\u0415STREL"], ["Copy link", "Check name"]);

  // A name alike is taken between the press and the write: the board looks once more with everyone's record, and sends nothing.
  hub.onConfirm = () => {
    hub.onConfirm = null;
    hub.set("late", { handle: "0sprey" });
    hub.tell();
  };
  await press("OSPREY");
  await hub.look();
  assert.deepEqual([sent.length, note(), buttons().OSPREY], [1, "Not sent. The board is no longer sure which player OSPREY is. Use Copy link and send it privately.", ["Copy link", "Check name"]]);
  // The name stays taken when its other bearer has left.
  hub.set("late", null);
  await hub.look();
  assert.deepEqual(buttons().OSPREY, ["Copy link", "Check name"]);
});

test("HAND OVER: a member who shared before the game told their callsign has it once the callsign is there", async (t) => {
  // The program says "?" until it knows the callsign.
  const { page, hub, reload } = await openOp(t, { by: DEMO_PAGE, roster: { a: { page: OTHER, handle: "?" }, b: { page: THIRD, handle: "?" } }, pages: { [OTHER]: "a", [THIRD]: "b" } });
  const lines = () => buttons(page).map((button) => button.parentElement.all("org-handle")[0].textContent).sort();
  const off = () => (page("org-hand-twins").hidden ? "" : page("org-hand-twins").textContent);
  page("org-open").click();
  await hub.look();
  assert.deepEqual([lines(), off()], [[], ""], "nobody is handed an op under no name, and two without a name share none");
  hub.set("a", { page: OTHER, handle: "KESTREL ONE" });
  await hub.look();
  assert.deepEqual([lines(), off()], [["KESTREL ONE"], ""]);
  await reload();
  page("org-open").click();
  await hub.look();
  assert.deepEqual([lines(), off()], [["KESTREL ONE"], ""], "after a reload");
  hub.set("b", { page: THIRD, handle: "HERON" });
  await hub.look();
  assert.deepEqual([lines(), off()], [["HERON", "KESTREL ONE"], ""], "the other, who still showed \"?\" when the page was loaded again");
  // The game is started again: the callsign is unknown for a while, and then the same or another.
  hub.set("a", { page: OTHER, handle: "?" });
  hub.set("b", { page: THIRD, handle: "?" });
  await hub.look();
  assert.deepEqual([lines(), off()], [[], ""]);
  hub.set("a", { page: OTHER, handle: "KESTREL ONE" });
  hub.set("b", { page: THIRD, handle: "MAGPIE" });
  await hub.look();
  assert.deepEqual([lines(), off()], [["KESTREL ONE"], ""], "the same callsign again is still theirs alone, another one is a changed name");
});

test("HAND OVER: not for a member who showed signs or another alphabet for a name before the callsign", async (t) => {
  const roster = { a: { page: OTHER, handle: "---" }, b: { page: THIRD, handle: "\u041a\u0435\u0441\u0442\u0440\u0435\u043b" }, c: { page: FOURTH, handle: "---" }, d: { page: ME, handle: "?" } };
  const { page, hub, reload } = await openOp(t, { by: DEMO_PAGE, roster, pages: { [OTHER]: "a", [THIRD]: "b", [FOURTH]: "c", [ME]: "d" } });
  const lines = () => buttons(page).map((button) => button.parentElement.all("org-handle")[0].textContent).sort();
  const off = () => (page("org-hand-twins").hidden ? "" : page("org-hand-twins").textContent);
  page("org-open").click();
  await hub.look();
  assert.deepEqual([lines(), off()], [[], ""], "two of them with the same signs: no line about that");
  hub.set("a", { page: OTHER, handle: "KESTREL ONE" });
  hub.set("b", { page: THIRD, handle: "HERON" });
  hub.set("c", { page: FOURTH, handle: "MAGPIE" });
  hub.set("d", { page: ME, handle: "COBALT" });
  await hub.look();
  assert.deepEqual([lines(), off()], [["COBALT"], ""], "they changed their names; whoever showed \"?\" did not");
  await reload();
  page("org-open").click();
  await hub.look();
  assert.deepEqual([lines(), off()], [["COBALT"], ""], "after a reload");
});

test("many shared names: three, and how many more", async (t) => {
  const roster = Object.fromEntries(["ANTON", "BERTA", "CAESAR", "DORA", "EMIL"].flatMap((handle) => [[`${handle}1`, { handle }], [`${handle}2`, { handle }]]));
  const { page, hub } = await openOp(t, { by: DEMO_PAGE, roster });
  page("org-open").click();
  await hub.look();
  assert.equal(page("org-hand-twins").textContent, "More than one player has carried each of the names ANTON, BERTA, CAESAR and 2 more here. Handing over to those names is off.");
});

test("a thousand players: this browser cannot tell names any more", async (t) => {
  const { page, hub } = await openOp(t, { by: DEMO_PAGE, roster: { a: { page: OTHER, handle: "KESTREL" } }, pages: { [OTHER]: "a" } });
  page("org-open").click();
  await hub.look();
  assert.equal(buttons(page).length, 1);
  for (let i = 0; i < 999; i += 1) hub.set(`u${i}`, { handle: `P${i}`, silent: 3600 });
  await hub.look();
  for (let i = 0; i < 999; i += 1) hub.set(`u${i}`, null);
  await hub.look();
  assert.deepEqual([buttons(page).length, page("org-hand-twins").textContent], [0, "Too many players have passed through this op for this browser to keep track of names. Handing over is off here."]);
});

test("how long somebody has been here survives a reload, and is forgotten with the op", async (t) => {
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  let now = NOW;
  Date.now = () => now;
  const { page, hub, reload } = await openOp(t, { by: DEMO_PAGE, pages: { [OTHER]: "a" } });
  hub.set("a", { page: OTHER, handle: "KESTREL" });
  await hub.look();
  now += 12 * 60_000;
  await reload();
  page("org-open").click();
  await hub.look();
  buttons(page)[0].click();
  assert.equal(page("org-hand-who").textContent, "KESTREL · ALPHA · here for 12 min");
  forgetOp("DEM0DEM0DEM0", true);
  assert.deepEqual([recall("vt.names.DEM0DEM0DEM0"), recall("vt.nonce.DEM0DEM0DEM0")], [null, null]);
});

test("how long somebody has been here counts from when their callsign came, not from when they showed \"?\"", async (t) => {
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  let now = NOW;
  Date.now = () => now;
  const { page, hub, reload } = await openOp(t, { by: DEMO_PAGE, pages: { [OTHER]: "a" } });
  hub.set("a", { page: OTHER, handle: "?" });
  await hub.look();
  now += 3 * 60_000;
  await reload();
  now += 2 * 60_000;
  hub.set("a", { page: OTHER, handle: "KESTREL" });
  await hub.look();
  now += 7 * 60_000;
  page("org-open").click();
  await hub.look();
  assert.equal(buttons(page).length, 1);
  buttons(page)[0].click();
  assert.equal(page("org-hand-who").textContent, "KESTREL · ALPHA · here for 7 min");
});

const buttons = (page) => page("org-people").all("org-hand-over").filter(({ hidden }) => !hidden);

test("handing over: only the owner sees it, it asks once, and it can be withdrawn", async (t) => {
  const { page, store, board } = await openBoard(t, "#demo=squad");
  const offers = [];
  const { setOffer } = store;
  store.setOffer = (code, id) => {
    offers.push(id);
    return setOffer(code, id);
  };
  const say = () => page("org-hand-text").textContent;
  page("org-open").click();
  assert.match(say(), /needs VerseTAK 0\.2\.2 or newer/);
  const names = buttons(page).map((button) => button.parentElement.all("org-handle")[0].textContent);
  assert.ok(names.includes("HALYARD") && !names.includes("VANGUARD") && !names.includes("MAGPIE"), names.join());
  // The record of KESTREL's program from before it came back as somebody new.
  assert.ok(!names.includes("KESTREL"));
  assert.equal(page("org-hand-twins").textContent, "More than one player has carried the name KESTREL here. Handing over to that name is off.");
  buttons(page)[0].click();
  assert.equal(say(), `Hand this op over to ${names[0]}? They will be the one who can end it.`);
  page("org-hand-no").click();
  assert.match(say(), /needs VerseTAK/);
  assert.deepEqual(offers, []);
  buttons(page)[0].click();
  page("org-hand-yes").click();
  await settle();
  assert.equal(offers.length, 1);
  assert.match(offers[0], /^[A-Za-z0-9]{28}$/);
  assert.deepEqual([say(), buttons(page).length, shown(page, "org-withdraw")], [`Offered to ${names[0]}`, 0, true]);
  page("org-withdraw").click();
  await settle();
  assert.deepEqual([offers[1], buttons(page).length > 0], [null, true]);
  store.setOffer = async () => { throw new Error("refused"); };
  buttons(page)[0].click();
  page("org-hand-yes").click();
  await settle();
  assert.equal(page("org-note").textContent, "The hub did not accept that change.");
  board.close();
});

test("the offer's band: only for the one it is for; TAKE IT makes the op yours", async (t) => {
  await t.test("not in an op without one", async (sub) => {
    const { page } = await openBoard(sub, "#demo=squad");
    assert.equal(shown(page, "hand-band"), false);
  });
  await t.test("take", async (sub) => {
    const { page } = await openBoard(sub, "#demo=handover");
    assert.deepEqual([shown(page, "hand-band"), page("hand-text").textContent, shown(page, "end-open")], [true, "TUNGSTEN hands this op to you.", false]);
    page("org-open").click();
    assert.deepEqual([buttons(page).length, shown(page, "org-hand"), shown(page, "org-end")], [0, false, false]);
    page("hand-take").click();
    await settle();
    assert.deepEqual([shown(page, "hand-band"), shown(page, "end-open"), shown(page, "org-end"), page("toast").textContent], [false, true, true, "This op is yours now."]);
  });
  await t.test("not now", async (sub) => {
    const { page, store, load, board } = await openBoard(sub, "#demo=handover");
    let taken = 0;
    store.takeOp = async () => { taken += 1; };
    page("hand-later").click();
    assert.deepEqual([shown(page, "hand-band"), taken], [false, 0]);
    board.close();
    await load();
    assert.equal(shown(page, "hand-band"), false, "in this tab");
  });
  await t.test("refused", async (sub) => {
    const { page, store } = await openBoard(sub, "#demo=handover&v=s1");
    globalThis.sessionStorage?.clear?.();
    store.takeOp = async () => { throw new Error("refused"); };
    page("hand-take").click();
    await settle();
    assert.equal(page("toast").textContent, "The hub did not accept that change.");
  });
});

test("the old owner loses END OP without a reload", async (t) => {
  const { page, hub } = await openOp(t, { by: DEMO_PAGE });
  assert.equal(shown(page, "end-open"), true);
  hub.op.meta.by = OTHER;
  await hub.look();
  assert.equal(shown(page, "end-open"), false);
});
