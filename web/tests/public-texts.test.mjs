// What the public reads about accounts and orgs: every page and document says it, and in a player's words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** A file as it is read: without markup, on one line. */
const read = (name) => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8").replace(/\r/g, "");
const words = (text) => text.replace(/<!--[\s\S]*?-->|<[^>]*>/g, " ").replace(/\*\*/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const part = (text, pattern) => {
  const found = text.match(pattern);
  assert.ok(found, String(pattern));
  return words(found[0]);
};

const README = read("README.md");
const GUIDE = read("docs/guide.md");
const FAQ = read("web/faq.html");
const HOW = read("web/how.html");
const INDEX = read("web/index.html");
const START = read("web/start.html");
const NOTICES = read("THIRD-PARTY-NOTICES.md");

const MONEY = ["free while", "stay free", "stays free", "no cost", "at no charge", "free plan"];
const chapter = (text) => part(text, /^## Accounts and orgs\n[\s\S]*?(?=^## )/m);
const question = (title) => part(FAQ, new RegExp(`<h2>${title.replace("?", "\\?")}</h2>[\\s\\S]*?</section>`));

const LINE = "one line for each op you shared your status in from a browser where you were signed in";
const KEPT = `your sign-in, your callsign, the orgs you are in, and ${LINE}`;
const SEEN = "No other player sees those lines. Members of an org you are in see your callsign, your role in the org, when you joined, and the org's record of every op that was run for it. No other player sees your email address.";
const PART = "the org it was run for, your unit, your role and what you led, and when.";
const HUB = "including your sign-in address and, for a Google sign-in, the name and picture on that Google account";
const GAME = "Of the game, an account keeps only your callsign.";
const COUNTED = "how often each player went down, died and came back up, how long they were down, and each squad's contracts, by the title the game gives them, with how far each one got";
const ENDED = " and whether it was quit or failed.";
const PLACE = ", but the title of a contract in an org's record can name a place.";
const NEITHER = `Neither keeps health numbers, where you were or what you flew${PLACE}`;
const NEITHER_OF_THEM = `Neither an account nor an org's record keeps health numbers, where you were or what you flew${PLACE}`;
const WATCHED = "The numbers from the debrief count only what a holder's board saw while it was open. When the op changes hands, the two boards' times and numbers are not added up: the higher one stays.";
const DELETE_OP = "The org's owner can delete the record of an op a quarter of an hour after a board last wrote to it. A holder's open board writes every five minutes, so end the op or close that board first.";
const WRITTEN_AGAIN = "If the op was never ended, its holder's board can write the record again.";
const FROM_DEBRIEF = `From the op's debrief it keeps ${COUNTED}`;
const ALSO_KEEPS = `An org's record of an op also keeps, from its debrief, ${COUNTED}`;
const HOLDS = "when it was, the last owner or officer who held it, and who was in it, each with callsign, the id VerseTAK made for them (the same from op to op), unit, role, what they led and for how long, and which member of the org they are, if any.";
const UNDER_THE_OP = "When the op is run for your org, the org's page shows how often each player went down, died and came back up, and each squad's contracts, under that op, with awards where somebody earned one.";
const LISTED = /everyone that board saw in the op is listed, with or without an account/i;
const READ_BY = /every member of the org can read the records of all its ops\./i;
const WRITTEN = /the record is written by the board of whoever holds the op, as long as they are the org's owner or an officer\. Everyone that board saw in the op is listed, with or without an account\. When the op is handed to another owner or officer of the org, their board carries the record on\. While that board is closed, or while the op is held by somebody who is neither, nothing is written\. Players and contracts that a later holder's board saw in that time go in when they take over\./i;
const RECORD = "When an op is run for an org, the org keeps a record of it, written by the board of the owner or officer who holds the op: everyone that board saw in the op is listed, with or without an account. That record keeps the op's name and size, when it was, the last owner or officer who held it, and each player's callsign, the id VerseTAK made for them (the same from op to op), unit, role, what they led and for how long, and which member of the org they are, if any. Every member of the org can read the records of all its ops.";
const STAYS = "an org keeps its records of the ops you were in, and your callsign on its removed list if you were removed.";
const STAYS_ANYWHERE = new RegExp(STAYS.replaceAll(".", "\\."), "i");
const OWNER_FIRST = "If you own an org, hand it over or delete it first.";
const DELETE = "You can delete your account from your profile at any time, unless you own an org: hand it over or delete it first.";
const STAYS_STILL = "After that, an org still keeps its records of the ops you were in, and your callsign on its removed list if you were removed.";
const NO_HOLDER = "End the ops you hold first: once your account is gone nobody can end them.";
const CHANNEL = "ship channel (the ship's model and its owner's name";
const WATCHING = "Anyone who has an op's link can watch it, and the board does not show who is watching. A link cannot be taken back: if it got out, end the op and make a new one.";
const READS = "the game's log, and one settings file of the game";
const PASSWORD = "the one with the password the game made for Game Telemetry. That password never leaves your PC.";
const LEFT = "Your status is removed when you leave, normally within seconds. If your connection drops at that moment, or the program is killed, your last status stays in the op, shown as offline and hidden after 10 minutes, until the op is ended, you join and leave again, or a day has passed and an open board clears it.";
const HUB_READS = "Whoever runs the hub can read everything on it, your live status included.";
const WATCH_LOGGED = "Every open board or overlay is logged too, also when you only watch,";
const LOG_STAYS = "and with your account if you are signed in. Other players cannot read the log. Lines older than about 30 days are deleted.";
const STOPS = "On a phone or another PC the button cannot stop it.";
const bullet = (text, name) => part(text, new RegExp(`^- \\*\\*${name}[\\s\\S]*?(?=^- |^\\n)`, "m"));

/** Every text that speaks of accounts and orgs, and what it has to say. */
const TEXTS = {
  README: [chapter(README), [
    "An account is optional.", "with Google or with an email address and a password", KEPT, SEEN, "Whoever runs the hub can see all of it", PART, HUB, "They are kept with your sign-in.", "uses neither the name nor the picture", `${GAME} An org's record of an op holds more, listed under Orgs below. ${NEITHER}`, `its name and size, ${HOLDS} ${FROM_DEBRIEF}`, WATCHED, `${DELETE_OP} Deleting cannot be undone. ${WRITTEN_AGAIN}`, LISTED, READ_BY, WRITTEN,
    "members join by its invite link", "an owner, officers and members", "unit, role, what they led and for how long",
    "Org names are not checked against the game's org list, so its page says \"not verified against the game's org list\".", "The board shows the org's tag beside the op's name.",
    "Delete my account. That removes your sign-in, your callsign, your own op lines and your place in every org.", NO_HOLDER, OWNER_FIRST,
    "What stays: an org's records of the ops you were in keep your line (callsign, the id VerseTAK made for you, unit, role, what you led, time, your numbers from the debrief, and its tie to the account you had), an org you were removed from keeps your callsign on its list of removed members, and the usage log stays for its 30 days.",
    "An org is deleted by its owner, and its roster and records go with it.",
  ]],
  "README, what the hub keeps": [bullet(README, "What the hub keeps"), ["The hub is a Google Firebase database.", HUB_READS, LEFT, "what an org keeps of the ops it runs, stays after that", "Your squad, your role and what you led stay until the op is ended. So does an org invite sent to you in that op, unless you dismiss it; other players cannot read it."]],
  "README, before you join": [bullet(README, "Before you join an op"), ["the program sends nothing, unless you click Check for updates, which asks GitHub.", "Joining signs the program in to the hub without an account: it never asks for an account, an email address or a password"]],
  "README, the site": [bullet(README, "The site"), ["Opening a board, your profile or an org's page signs your browser in to the hub. So does the home page, once it lists ops you had open or once this browser has an account. The sign-in is anonymous unless you have signed in to an account.", "A browser without an account writes nothing into the op by itself.", "when you hold an op that runs for an org and are that org's owner or an officer", "the board notes in the op which row is yours, with an id for your browser (your account's id if you are signed in), your colour theme and whether your overlay shows yourself.", "Anyone with the op's link can read these notes.", "they go when the op ends", "A tab that had the board open can keep its own copy until you close the tab."]],
  "README, the overlay": [bullet(README, "The overlay"), ["as a board without an account does"]],
  "README, the debrief": [bullet(README, "PARTY"), [UNDER_THE_OP]],
  guide: [chapter(GUIDE), [
    "An account is optional", `With one, the site keeps ${LINE}, and you can join your org.`, "with Google or with an email address and a password", KEPT, PART, SEEN, "Whoever runs the hub can see all of it", HUB, `${GAME} An org's record of an op holds what is listed above. ${NEITHER}`, `The org then keeps the op's name and size, ${HOLDS} ${FROM_DEBRIEF}`, WATCHED, LISTED, READ_BY, WRITTEN,
    `the org's owner opens the op on the org's page and presses DELETE THIS RECORD. The button is there a quarter of an hour after a board last wrote to the record. A holder's open board writes every five minutes, so end the op or close that board first. Deleting cannot be undone. ${WRITTEN_AGAIN}`,
    "an owner, officers and members", "not verified against the game's org list", "unit, role, what they led and for how long",
    "DELETE MY ACCOUNT", NO_HOLDER, OWNER_FIRST, STAYS_ANYWHERE, "The usage log stays for its 30 days.", "An org is deleted by its owner, with its roster and records.",
  ]],
  "guide, the debrief": [bullet(GUIDE, "DEBRIEF"), [UNDER_THE_OP]],
  "guide, what it shares": [part(GUIDE, /^- Your status is removed when you leave.*$/m), [LEFT, "An account and an org keep more than that, see below."]],
  "FAQ, who runs it": [question("What can the people who run it see?"), [
    "Everything on the hub: your live status, the usage log, and what an account or an org keeps. DeltaWerks LLC runs it.", WATCH_LOGGED, LOG_STAYS,
    "Your squad, your role and what you led stay in the op until it is ended, and so do the note of which row is yours, with an id for your browser, your colour theme and overlay setting, and an org invite sent to you, unless you dismiss it.",
    "For an op run for an org, the hub also keeps the org's record of it, which lists everyone the holder's board saw in the op, with or without an account, until the org's owner deletes the record or the org.",
  ]],
  "FAQ, what it shares": [question("What does it share?"), ["If the op is run for an org (the board shows the org's tag beside the op's name), that org's record also gets your callsign, the id VerseTAK made for you, unit, role, what you led and your time in the op, how often you went down, died and came back up and how long you were down, and your squad's contracts. The org's members can read it, and it stays until the org's owner deletes it or the org.", "With anyone who has the op's link, and only while you are sharing.", "In short:", "The full list, field by field, is on GitHub."]],
  "FAQ, whether": [question("Do I need an account?"), ["No. You can create ops, join them, share your status and watch without one.", "with Google or with an email address and a password", LINE]],
  "FAQ, what": [question("What does an account keep?"), [KEPT.replace("your", "Your"), PART, SEEN, "Whoever runs the hub can see all of it", HUB, GAME, `An org's record of an op holds its name and size, ${HOLDS} ${FROM_DEBRIEF}${ENDED} ${NEITHER_OF_THEM}`, `${WATCHED} ${DELETE_OP} ${WRITTEN_AGAIN}`, READ_BY, WRITTEN, `${DELETE} ${STAYS_STILL}`, "The usage log stays for its 30 days."]],
  "how it works": [part(HOW, /<h2 class="title" id="accounts-title">[\s\S]*?<\/section>/), [
    "All of this works without an account.", LINE, "join your org by its invite link", RECORD, `${GAME} ${ALSO_KEEPS}${ENDED} ${NEITHER}`, `${DELETE} ${STAYS_STILL}`,
  ]],
  about: [part(INDEX.slice(INDEX.indexOf('<dialog id="about"')), /<p>An account is optional\.[\s\S]*?<\/p>/), [KEPT, RECORD, `${GAME} ${ALSO_KEEPS}${ENDED} ${NEITHER}`, `${DELETE} ${STAYS_STILL}`]],
  "the account, signed out": [part(INDEX, /<section id="account-out"[\s\S]*?<\/p>/), ["Keep a record of the ops you share your status in, and join your org.", "You can use VerseTAK without one."]],
  "what an account keeps": [part(INDEX, /<summary>What an account keeps<\/summary>[\s\S]*?<\/details>/), [
    "An account is optional. It keeps your sign-in, your callsign, the orgs you are in, and one line for each op you shared your status in from a browser where you were signed in: its name and size, the org it was run for, your unit, your role and what you led, and when. No other player sees those lines. Members of an org you are in see your callsign, your role there, when you joined, and the org's record of every op run for it, which lists everyone the holder's board saw in the op. That record keeps the op's name and size, when it was, the last owner or officer who held it, and each player's callsign, the id VerseTAK made for them (the same from op to op), unit, role, what they led and for how long, and which member of the org they are, if any. Whoever runs the hub can see all of it, including your sign-in address and, for a Google sign-in, the name and picture on that Google account. Of the game, an account keeps only your callsign. An org's record of an op also keeps, from its debrief, how often each player went down, died and came back up, how long they were down, and each squad's contracts, by the title the game gives them, with how far each one got and whether it was quit or failed. Neither keeps health numbers, where you were or what you flew, but the title of a contract in an org's record can name a place. You can delete your account here at any time, unless you own an org: hand it over or delete it first. After that, an org still keeps its records of the ops you were in, and your callsign on its removed list if you were removed.",
  ]],
  "no ops yet": [part(INDEX, /<p id="account-no-ops"[\s\S]*?<\/p>/), ["Ops show here when you share your status from a browser where you are signed in."]],
  "the org without an officer": [part(INDEX, /<p id="org-page-no-officer"[\s\S]*?<\/p>/), ["To hand the org over, make somebody an officer first."]],
  "not in the org": [part(INDEX, /<div id="org-page-out"[\s\S]*?<\/button>/), ["You are not in this org."]],
};

for (const [name, [text, sentences]] of Object.entries(TEXTS)) test(`${name}: says what is true of accounts, without inner workings`, () => {
  for (const sentence of sentences) assert.ok(sentence instanceof RegExp ? sentence.test(text) : text.includes(sentence), `${sentence}\n${text}`);
  assert.doesNotMatch(text, /\b(slots?|claim(s|ed)?|pin(s|ned)?|uids?|tokens?|record ids?|listeners?|rules?)\b/i);
  for (const phrase of MONEY) assert.ok(!text.toLowerCase().includes(phrase), phrase);
});

test("the README and the guide say in bold what an account keeps of the game", () => {
  for (const text of [README, GUIDE]) assert.ok(text.includes(`- **${GAME}** `));
});

const LINK_LETS = "Anyone with the link can also join. Whoever holds the op names it. Its platoons and squads, and the lines that say what they do, can be changed by whoever holds the op and by any player who is sharing, on the board where they pressed SHARE MY STATUS.";
const PILOT = "he ship's pilot also shares height above the ground, speed, climb or descent,";
const PILOT_WHEN = "below 2,000 m, with the gear out or moving, and after landing.";
const IN_LIST = ["when it last changed", "blood oxygen", "body temperature, radiation, food, water and intoxication level", "server shard", "armistice zone", "the temperature, air, gravity and pressure around you", "what you operate from it", "and the game's id for it", "one from before you joined (its title, when, and which of the two)", "shields and each shield face", "quantum travel (state, destination, arrival time)", "whether it has landed", "countermeasures left", "warning lights (incoming missile, taking hits, system faults)", "when it is not connected, why", "whether it is at its menu or loading", "LIVE, PTU, HOTFIX", "the program's version", "with a mark while that id is new", "the server's frame rate and your ping"];
const MADE_ID = "an id that VerseTAK made for you, the same from op to op";

/** What is shared and who can change what, outside the chapters on accounts. */
const FACTS = {
  "README, what is shared": [bullet(README, "Shared with everyone"), ["Shared with everyone who has the op's link, only while VerseTAK is sharing:", CHANNEL, ...IN_LIST, PILOT, PILOT_WHEN, "which link you joined by", MADE_ID]],
  "README, the link": [bullet(README, "The op's link"), [WATCHING, LINK_LETS, "Only whoever holds the op can end it"]],
  "README, a link of another browser": [bullet(README, "Press SHARE MY STATUS yourself"), ["you are tied to that browser. It can then treat you as its own player, be handed the op for you, change your role and squad, and get an org invite meant for you. If you lead a squad, it can change the roles in that squad too."]],
  "README, roles": [bullet(README, "Roles, squads"), ["You can change your own role and squad on the board where you pressed SHARE MY STATUS, with VerseTAK 0.2.10 or newer.", "whoever holds the op picks the leaders and can move anyone."]],
  "README, the overlay's look": [bullet(README, "Overlay"), ["On the board where you pressed SHARE MY STATUS, open Settings and tick Show myself in overlay", "your ship's pilot is in your squad and shares"]],
  "guide, what is shared": [part(GUIDE, /^- Shared with everyone[\s\S]*?(?=^- When you press)/m), ["only while VerseTAK is sharing", CHANNEL, "with the game's id for it", "with a mark while that id is new", PILOT, PILOT_WHEN, "when your state last changed", "which link you joined by", MADE_ID]],
  "guide, the board's notes": [part(GUIDE, /^- When you press SHARE MY STATUS[^\n]*$/m), ["which row is yours, with an id for your browser (your account's id if you are signed in), your colour theme and whether your overlay shows yourself. Anyone with the op's link can read that. It goes when the op ends."]],
  "guide, the link": [part(GUIDE, /^- Anyone who has an op's link[^\n]*$/m), [WATCHING, LINK_LETS]],
  "guide, squads": [part(GUIDE, /^\*\*Changing squads[^\n]*$/m), ["You can change your own squad on the board where you pressed SHARE MY STATUS (VerseTAK 0.2.10 or newer), not on a phone", "Only whoever holds the op can move someone else."]],
  "guide, handing over": [part(GUIDE, /^\*\*Leaving early[^\n]*$/m), ["tied to that browser: it can treat them as its own player, be handed the op for them, change their role and squad, and get an org invite meant for them."]],
  "guide, picking a squad": [part(GUIDE, /^\| JOIN or PICK YOUR SQUAD[^\n]*$/m), ["Pick it on the board you shared from. On your gaming PC another browser can take over: PARTY › SHARE MY STATUS. Update VerseTAK if it is older than 0.2.10."]],
  "guide, the names of units": [part(GUIDE, /^In PARTY, on the board,[^\n]*$/m), ["whoever holds the op can rename it. Its platoons and squads can be renamed there by whoever holds the op and by any player who is sharing, on the board where they pressed SHARE MY STATUS."]],
  "guide, drop readiness": [bullet(GUIDE, "Drop readiness"), ["when you are below 2,000 m, when the gear is out or moving, and after landing:"]],
  "guide, inviting": [bullet(GUIDE, "COPY LINK instead"), ["Share first: press SHARE MY STATUS in PARTY, on your own board. Update first: your own VerseTAK is older than 0.2.10."]],
  "guide, no HAND OVER": [part(GUIDE, /^\| No HAND OVER[^\n]*$/m), ["press SHARE MY STATUS on their own board once (in PARTY, if the button at the top says STOP SHARING)"]],
  "guide, the overlay's look": [bullet(GUIDE, "Your own health"), ["On the board where you pressed SHARE MY STATUS"]],
  "FAQ, the readings": [question("What does it share?"), ["your health, heart rate, oxygen, injuries, food and water and other body readings", "(near the ground, with the gear out or after landing, also its height, speed, gear and doors)", "the mission you track and the one you last quit or failed", "your ship and how it is doing"]],
  "README, the usage log": [bullet(README, "The usage log"), ["your callsign and the id VerseTAK made for you, the op, when and for how long, the program's version, and how much data it took.", WATCH_LOGGED, LOG_STAYS]],
  "README, what it reads": [bullet(README, "The program only reads"), [READS, PASSWORD]],
  "README, never shared": [bullet(README, "Never shared"), ["anything else about other players, your files, or anything about your PC beyond what this chapter lists."]],
  "README, updates": [part(README, /^\*\*Updates\.[\s\S]*?(?=^\n)/m), ["The new version is not downloaded until you choose Update", "After an update the program keeps the version from before beside itself for 10 minutes (`versetak.old.exe`), then removes it."]],
  "guide, the usage log": [part(GUIDE, /^- Whoever runs the hub[^\n]*$/m), [HUB_READS, WATCH_LOGGED, LOG_STAYS]],
  "guide, what it reads": [part(GUIDE, /^- The program only reads[^\n]*$/m), [READS, PASSWORD]],
  "FAQ, what it reads": [question("Does it change or control the game?"), [READS, PASSWORD]],
  "FAQ, who can see an op": [question("Who can see my op?"), [WATCHING]],
  "FAQ, stopping": [question("How do I stop sharing?"), [STOPS]],
  "README, stopping": [part(README, /^To stop:[\s\S]*?(?=^\n)/m), [STOPS]],
  "guide, stopping": [part(GUIDE, /^5\. \*\*To stop[^\n]*$/m), [STOPS]],
  "get started, stopping": [words(START), [STOPS]],
  "about, the hub": [part(INDEX, /<p>The hub is a Google Firebase database\.[\s\S]*?<\/p>/), [HUB_READS, WATCH_LOGGED, LOG_STAYS]],
  "about, what the browser keeps": [part(INDEX, /<p>The list of your ops on the home page[\s\S]*?<\/p>/), ["The list of your ops on the home page is kept in this browser only. So is the debrief of an op you had open, with the callsigns in it, so that a new tab goes on where the last one was. It goes the next time you open the site once it is a day old, and at once when you take the op off your list or sign out, unless its board is still open in another tab. A tab that had the board open can keep its own copy until you close the tab."]],
  "about, what is shared": [part(INDEX, /<p>Each member's program shares[\s\S]*?(?=<p>Never shared)/), [CHANNEL, "and the game's id for it", "the contract you last quit or failed, also one from before you joined (its title, when, and which of the two).", "which link you joined by; and an id that VerseTAK made for you, the same from op to op, with a mark while that id is new.", "Your board also saves in the op which row is yours, with an id for your browser (your account's id if you are signed in), your colour theme and overlay setting.", "Anyone with the op's link can see all of this."]],
};

for (const [name, [text, sentences]] of Object.entries(FACTS)) test(`${name}: says what is shared and who can change what`, () => {
  for (const sentence of sentences) assert.ok(text.includes(sentence), `${sentence}\n${text}`);
});

test("the documents and pages speak a player's words", () => {
  for (const text of [README, GUIDE, FAQ, HOW, START].map(words)) {
    assert.doesNotMatch(text, /\b(paired|unpaired|tray client|tokens?|anonymous identity|account page|HUD|incapacitat\w+|carrier)\b/i);
  }
});

test("whoever holds the op is called that everywhere", () => {
  for (const text of [README, GUIDE, FAQ, HOW, INDEX, START].map(words)) assert.doesNotMatch(text, /\bruns the op\b/i);
});

/** What was said before and is not so. */
const UNTRUE = [
  "There are no accounts", "A browser that only watches writes nothing", "the ops you were in with them", "for each op you were in", "a list of the ops you were in",
  "Nothing from the game", "anything from the game", "Nobody else sees your email address", "Anybody can pick any name", "The sign-in service keeps",
  "or once somebody else holds the op", "on its page at any time;", "on its page at any time.", "your account here at any time;", "everyone in the op is listed",
  "from that browser while signed in", "from this browser while signed in", "Only you see that", "Who sees it: you", "the name on that Google account",
  "only your callsign is kept", "no missions", "places or ships", "a few awards", "after it is over", "nothing is added",
  "once nothing has been added", "opens the board again", "when it was, who held it,", "who last held it",
  "two small notes", "can see the op and rename its squads", "With the people in your op", "What they keep after you leave is", "right of the column headings",
  "anything from outside the game", "Windows asks once", "Whoever runs the hub you use", "Nothing is downloaded until", "Since 0.2.", "the people who run it see? Everything you share", "only the owner and the officers see", "used under the Star Citizen",
  "stands for you in this op", "Press SHARE MY STATUS on that board first", "Check the ramp",
];

test("nothing public still says what is not so", () => {
  for (const text of [README, GUIDE, FAQ, HOW, INDEX, START].map(words)) {
    for (const sentence of UNTRUE) assert.ok(!text.toLowerCase().includes(sentence.toLowerCase()), sentence);
  }
});

test("no public text says more about money than that VerseTAK is free", () => {
  for (const [name, text] of Object.entries({ README, GUIDE, FAQ, HOW, INDEX, START })) {
    for (const phrase of MONEY) assert.ok(!words(text).toLowerCase().includes(phrase), `${name}: ${phrase}`);
  }
});

test("the README and the site say who makes VerseTAK, how it was made and whom to write to", () => {
  const maker = "VerseTAK is made by DeltaWerks LLC, who also run the hub. VerseTAK was built with the help of AI coding tools.";
  for (const text of [README, INDEX].map(words)) assert.ok(text.includes(maker));
  const contact = "Questions about your data, or something of yours you want removed from the hub? Write to contact@deltawerks.com.";
  for (const text of [README, FAQ].map(words)) assert.ok(text.includes(contact));
  for (const text of [README, GUIDE, FAQ, HOW, INDEX, START, NOTICES]) {
    assert.deepEqual((text.match(/[\w.+-]+@[\w-]+\.[\w.-]*\w/g) ?? []).filter((address) => address !== "contact@deltawerks.com"), []);
  }
  for (const name of ["LICENSE", "THIRD-PARTY-NOTICES.md"]) assert.ok(INDEX.includes(`href="https://github.com/Deltawerks/versetak/blob/main/${name}"`), name);
});

test("the README and the notices say which licence the Star Citizen SDK comes under, and no more", () => {
  for (const text of [README, NOTICES].map(words)) {
    assert.ok(text.includes("The Star Citizen SDK comes under CIG's Star Citizen Developer Terms and Licence. Its licence text and its notice are in the download."));
    assert.doesNotMatch(text, /non-commercial|under the Star Citizen Developer/i);
  }
});
