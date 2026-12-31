<p align="center"><img src="https://versetak-app.web.app/img/splash.jpg" alt="Six armoured soldiers at night, a status bar floating over each head; one bar is red, over a soldier being helped up"></p>

# VerseTAK

**See your whole team at a glance.** A second-screen board for Star Citizen squads, platoons and
companies: health, who is down, where everyone is, the mission and the ride, live from the game.

**[Open VerseTAK](https://versetak-app.web.app)** · **[Get the program](https://github.com/Deltawerks/versetak/releases/latest)** · [One-page guide](docs/guide.md)

| Squad | Platoon | Company |
|---|---|---|
| ![A squad: one row per person](https://versetak-app.web.app/img/view-squad.webp) | ![A platoon: squads side by side](https://versetak-app.web.app/img/view-platoon.webp) | ![A company: every person is one box](https://versetak-app.web.app/img/view-company.webp) |
| One row per person, the mission on top, the ship at the bottom. | Squads side by side, a compact row per person. | Every person is one box. Names only for whoever needs attention. |

VerseTAK is made by DeltaWerks LLC, who also run the hub. VerseTAK was built with the help of AI
coding tools.

VerseTAK is an independent fan project. It is not affiliated with, endorsed by, or supported by
Roberts Space Industries (RSI) or Cloud Imperium Games (CIG). Star Citizen is a trademark of Cloud
Imperium Rights LLC. This repository contains no game artwork or logos. The name nods to ATAK, the
Team Awareness Kit. VerseTAK is not affiliated with the TAK Product Center or the U.S. Government
and is not part of the TAK ecosystem.

**Status: beta.** It has been tested with 96 simulated players. Real ops so far were small. How the
game reports "down", "dead", ship status and the hazard levels is still being tested in real
sessions: the board can show somebody as up who is down, or the other way round. It is free.

## Use it

**Whoever sets it up**

1. Open [versetak-app.web.app](https://versetak-app.web.app) and pick what you are forming: a
   squad, a platoon (two to eight squads) or a company (two to six platoons, each with two to
   eight squads). Name the squads if you like, and give each a line saying what it does.
2. Press CREATE. You get one invite link per squad. Paste them in your Discord.

**Everyone who shares their status**

1. Once, in the game: Options › Comms, FOIP, VR & Head Tracking › **Game Telemetry = Yes**,
   then restart the game. LIVE, PTU and HOTFIX each have their own setting: turn it on in the
   one you play.
2. Once: download the zip from [Releases](https://github.com/Deltawerks/versetak/releases/latest), unzip it anywhere outside the
   game folder, and start `versetak.exe`. It sits in the tray, next to the clock. The program
   is signed by DeltaWerks LLC. Windows may still ask the first time you start it:
   More info › Run anyway. If Windows says it "cannot access the specified device, path, or
   file", your antivirus is blocking it: see
   [If Norton or another antivirus blocks it](#if-norton-or-another-antivirus-blocks-it).
   Later versions come through the tray: right-click the icon › **Check for updates**.
3. Open your invite link and press **SHARE MY STATUS**. The program asks once whether to join;
   say yes. Put the board on a second monitor, or open the same link on a phone or tablet.
   Playing on one screen? Right-click the tray icon › **Show overlay** puts your squad on top
   of the game.

**Just watching?** Open the link. You need nothing else.

To stop: press **STOP SHARING** on the board on your gaming PC, or right-click the tray icon ›
**Leave op** or **Quit VerseTAK**. On a phone or another PC the button cannot stop it. Closing the
browser does not stop sharing. While it is not sharing, the program does nothing by itself: no
connection to the game, no network.

Windows only, like the game.

## If Norton or another antivirus blocks it

`versetak.exe` is signed by DeltaWerks LLC, and some antivirus programs still distrust a file this
new. Norton, for one, can block or remove the file, and Windows then says it "cannot access the
specified device, path, or file" when you double-click it. Running it as administrator does not
help.

**First check that you have the file this project published.** Right-click `versetak.exe` ›
Properties › **Digital Signatures** names DeltaWerks LLC. Each release page lists the SHA-256 of
`versetak.exe`, and `Get-FileHash .\versetak.exe` in PowerShell shows yours. If both are right, let
your antivirus allow it. If it has already removed the file, check the file once it is back, before
you start it.

**In Norton**

1. Open Norton › Security › **History** (or **View details** on one of its alerts).
2. Pick the newest entry for `versetak.exe` › **Options** › **Restore & exclude this file**.
3. Start `versetak.exe` again.

If there is no Restore option, exclude the folder instead: Norton › Settings › Antivirus › **Scans
and Risks** › Exclusions / Low Risks, add the folder you unzipped VerseTAK into to both lists
there, then unzip the download into that folder again. Menu names differ a little between Norton
versions; newer ones say Quarantine and Exceptions.

**Other antivirus programs** work the same way: restore the file from quarantine and add the
VerseTAK folder as an exclusion.

**What you can check.** The source code is in this repository for anyone to read. You can also
check the signature, the checksum, and with a network monitor when it connects and to whom. What
it shares is listed under [What it shares, and what it does
not](#what-it-shares-and-what-it-does-not).

## What you see

- **Squad view.** You on top. One row per squadmate: state, health, heart rate, hazard marks
  (low blood oxygen, radiation, cold, heat, intoxication, thirst, hunger) and where they are.
  A mission strip shows the contract your squad is on, its objective, progress and time left,
  and who is not on it. The vehicle bar shows the ship most of you are with, who is aboard, who
  is only at the ship, and when its pilot is in the op: its warnings first (MISSILE, TAKING
  HITS, PROXIMITY, system faults), then hull, shields with each face, countermeasures, flight
  mode, quantum destination and time to arrival. ABOARD includes passengers. SEATED counts
  occupied seats on that vehicle. Likely occupants are marked. Tank and buggy crews are listed
  separately: the game does not say whether they are still inside your ship. Hover over the
  count for names. SAME AREA says only that somebody is at the same place, not that they are aboard.
- **Vitals.** A squad can be switched from BOARD to VITALS: every person's numbers in one table
  (health, blood oxygen, pulse, temperature, radiation, intoxication, food, water), coloured
  where they are not fine. Made for whoever plays medic.
- **Platoon view.** The squads side by side, a compact row per person, and each squad's readiness:
  on foot, in vehicles, at the ship, aboard, spooling, in quantum, or split. A squad whose ship
  reports a missile or hits is marked MISSILE or UNDER FIRE.
- **Company view.** Every person is one box, as full as their health and coloured by state; an
  empty black box is someone dead. A squad in trouble shows on its edge, and one under fire
  says so. A casualty ticker along the bottom lists who is down and for how long.
- **Fleet view.** FLEET beside BOARD and VITALS groups everyone by the ship they are in, with
  nothing to set up. Each ship is a tile: what it is doing (landed, flight mode, quantum with
  destination and time left), MISSILE or TAKING HITS when it happens, hull and shields, and its
  crew as boxes with the pilot and the gunners marked. Everyone else stands under the ships: IN
  VEHICLES if they are seated, such as a tank crew, ON FOOT if not.
- **Overlay.** For playing on one screen: a small see-through window on top of the game with
  one line for each squadmate, their name and health. Turn it on from the tray icon › Show
  overlay. Turn on Game Telemetry Debug Info in Star Citizen for server FPS and your ping.
  On the board where you pressed SHARE MY STATUS, open Settings and tick **Show myself in
  overlay** to put your own health above your squadmates. The colour theme you pick on that
  board is the overlay's too. Your location appears above the squad. During a quantum jump,
  **QT** and the remaining time appear at the right, when you fly or when your ship's pilot is
  in your squad and shares.
  Choose **Move overlay to top** for the top edge, or **Move overlay** to drag anywhere
  inside the gold frame. Choose **Move overlay** again to lock it. The overlay shows your
  own squad only and needs the game in borderless or windowed mode.
- **PARTY** names the squads and shows who is in which. **DEBRIEF** gives you who went down, when
  and for how long, ready to paste in Discord. When the op is run for your org, the org's page
  shows how often each player went down, died and came back up, and each squad's contracts, under
  that op, with awards where somebody earned one.
- **Person card.** Press any callsign for everything the op knows about that person in one
  place: body, injuries, surroundings, where they are, their mission and their program.
- **Handing over.** Whoever holds the op can pass it on, so the group keeps going when they
  have to leave: **HAND OVER** on a member's line in PARTY, and that member presses **TAKE IT**
  on their own board. Ask them by voice first; why is under "What it shares" below.
- **Roles, squads and leaders.** You can change your own role and squad on the board where you
  pressed SHARE MY STATUS, with VerseTAK 0.2.10 or newer. On any other board, ask whoever holds
  the op to place you. A squad leader can also change the roles in their squad, on the board they
  shared from. In **PARTY**, whoever holds the op picks the leaders and can move anyone.
  The star marks a leader, who can still have a role such as Pilot or Medic.
- **Your org and your profile.** **MY ORG** on the board opens your org's page. If you have
  several, the button says **MY ORGS** and you pick one. **PROFILE** shows your callsign, your
  orgs and your op history. In **PARTY**, an org's owner and officers can invite a player to the
  org. A player who pressed SHARE MY STATUS on their board, with VerseTAK 0.2.10 or newer, sees
  the invite there. If they have not, use **COPY LINK** and send it to them privately.
- **Someone new?** The board shows them the three steps for joining, **HOW TO JOIN** shows them
  again, and in the invite panel **COPY STEPS** puts the steps on your clipboard and **COPY ALL**
  the links with them. In a platoon or company, **PICK YOUR SQUAD** comes up by itself on the
  board you shared from, and every squad has a JOIN button there. The home page lists the ops you
  had open, so a closed tab is one click away.

Nothing has to be pressed during play. Everything comes from the game.

## What it shares, and what it does not

- **Shared with everyone who has the op's link, only while VerseTAK is sharing:**
  - **You:** your callsign; your state (up, low, critical, down, dead) and when it last changed;
    health, blood oxygen and heart rate; body temperature, radiation, food, water and intoxication
    level; injuries, each with the body part, how bad it is and when it happened.
  - **Where you are:** place names; server shard; whether you are in an armistice zone; the
    temperature, air, gravity and pressure around you; on foot, EVA or seated; your crew seat, the
    seat's name and what you operate from it (mining, scanning, a turret and so on).
  - **Your ship:** ship channel (the ship's model and its owner's name, as the game names the
    channel); vehicle type. When you fly or drive, also the vehicle's name, hull, shields and each
    shield face, fuel, quantum travel (state, destination, arrival time), mode, whether it has
    landed, the countermeasures left and its warning lights (incoming missile, taking hits, system
    faults). The ship's pilot also shares height above the ground, speed, climb or descent, landing
    gear and whether the doors are open: below 2,000 m, with the gear out or moving, and after
    landing.
  - **Your contracts:** the one you track (title, giver, objective, progress, deadline, and the
    game's id for it), and the one you last quit or failed, also one from before you joined (its
    title, when, and which of the two).
  - **The game and the program:** whether the game is running and, when it is not connected, why;
    whether it is at its menu or loading; which install of it VerseTAK reads (LIVE, PTU, HOTFIX);
    the program's version; which link you joined by, which is how your own board finds you; and an
    id that VerseTAK made for you, the same from op to op, with a mark while that id is new. If you
    turn on the game's "Game Telemetry Debug Info" setting, also the server's frame rate and your
    ping.
- **Never shared:** aUEC, crime stat, inventory, your map coordinates, anything else about other
  players, your files, or anything about your PC beyond what this chapter lists.
- **Before you join an op** the program sends nothing, unless you click **Check for updates**,
  which asks GitHub. Joining signs the program in to the hub without an account: it never asks for
  an account, an email address or a password. An account is something for the site, and it is
  optional: see [Accounts and orgs](#accounts-and-orgs).
- **The op's link is the key.** Anyone who has an op's link can watch it, and the board does not
  show who is watching. A link cannot be taken back: if it got out, end the op and make a new one.
  Anyone with the link can also join. Whoever holds the op names it. Its platoons and squads, and
  the lines that say what they do, can be changed by whoever holds the op and by any player who is
  sharing, on the board where they pressed SHARE MY STATUS. Only whoever holds the op can end it
  (**END OP** on the board). That is the browser that created it, until the op is handed over. An
  ended op's code can never be used again.
- **Handing an op over.** HAND OVER shows on a member's line when their VerseTAK is 0.2.2 or
  newer, they pressed SHARE MY STATUS on the board, and their name is plain letters and digits
  that nobody else in the op has carried, look-alikes such as `l` and `1` included. The op then
  goes to the browser that member shared from, and they take it there. All the board knows of a
  player is the name their program reports, and someone can join under a name you expect. So ask
  by voice before you hand over.
- **Press SHARE MY STATUS yourself.** The op's invite link is fine to open: you then press the
  button on your own board. But if you join by a link that another person's browser made (one that
  starts VerseTAK straight away and begins with `versetak://`), you are tied to that browser. It
  can then treat you as its own player, be handed the op for you, change your role and
  squad, and get an org invite meant for you. If you lead a squad, it can change the roles in that
  squad too. Your own board does not show you as YOU then. To put it right, press SHARE MY STATUS on
  your own board and say Yes when VerseTAK asks whether you pressed it.
- **What the hub keeps.** The hub is a Google Firebase database. As with any website, Google can
  see the address you connect from. Whoever runs the hub can read everything on it, your live
  status included. Your status is removed when you leave, normally within seconds. If your
  connection drops at that moment, or the program is killed, your last status stays in the op,
  shown as offline and hidden after 10 minutes, until the op is ended, you join and leave again, or
  a day has passed and an open board clears it. Your squad, your role and what you led stay until
  the op is ended. So does an org invite sent to you in that op, unless you dismiss it; other
  players cannot read it. An op stays until whoever holds it ends it. What an account keeps, and
  what an org keeps of the ops it runs, stays after that and is listed under [Accounts and
  orgs](#accounts-and-orgs).
- **The usage log.** Whoever runs the hub can see who used it: your callsign and the id VerseTAK
  made for you, the op, when and for how long, the program's version, and how much data it took.
  Every open board or overlay is logged too, also when you only watch, with the player it shows as
  YOU, and with your account if you are signed in. Other players cannot read the log. Lines older than
  about 30 days are deleted.
- **The site.** Opening a board, your profile or an org's page signs your browser in to the hub. So
  does the home page, once it lists ops you had open or once this browser has an account. The
  sign-in is anonymous unless you have signed in to an account. A browser without an account writes
  nothing into the op by itself. One that is signed in keeps your own line of an op you share in,
  and, when you hold an op that runs for an org and are that org's owner or an officer, the org's
  record of it. When you press SHARE MY STATUS, the board notes in the op which row is yours, with
  an id for your browser (your account's id if you are signed in), your colour theme and whether
  your overlay shows yourself. It updates the last two when you change them. The op notes the same
  kind of id for the browser that holds it. Anyone with the op's link can read these notes. They
  are how your own board finds you, how an op can be handed to you and how your overlay gets its
  look, and they go when the op ends. The board also remembers, in your browser only, which names
  it has seen in an op, until the op leaves your list or you sign out. It keeps an op's debrief
  there too, with the callsigns in it, so that a new tab goes on where the last one was. It goes
  the next time you open the site once it is a day old, and at once when you take the op off your
  list or sign out, unless its board is still open in another tab. A tab that had the board open
  can keep its own copy until you close the tab. The pages load their fonts from Google Fonts and
  the Firebase library from Google's servers.
- **The overlay.** It is a small browser window of the program's own (Microsoft Edge WebView2,
  which Windows 11 has built in). It opens the board's own page and no other site, signs in to the
  hub as a board without an account does, and writes nothing to the op. What it keeps stays on your
  PC under `%LOCALAPPDATA%\VerseTAK\overlay`, the address of the op you had it on included. It is a
  separate window on top of the game and never touches the game.
- **The program only reads.** It reads what the game's own Game Telemetry feature reports, the
  game's log, and one settings file of the game: the one with the password the game made for Game
  Telemetry. That password never leaves your PC. The program never sends commands to the game,
  never presses keys, never reads game memory and never writes to the game folder.
- **Recording is off** unless you tick "Record sessions" in the tray menu. A recording stays on
  your own PC (under `%LOCALAPPDATA%\VerseTAK`) and is only for diagnosing problems. It holds what
  the game reported about your character and every new line of the game's log, which can name other
  players. Your balance and crime rating are left out, and so are log lines that mention aUEC, a
  wallet or crime. Read it before you give it to anybody.

The program follows whichever install of the game you are playing (LIVE, PTU, HOTFIX) by
itself. If the game is not in a usual place, right-click the tray icon › **Find the game
folder…** and pick your `StarCitizen` folder once.

**Updates.** Right-click the tray icon › **Check for updates**. The program asks GitHub for the
newest release when you join an op (once a day, and again after an hour if that check failed) or
when you click that line, never while it sits idle. The new version is not downloaded until you
choose **Update**, and it is put in place only when it carries this project's signature and is
exactly the file that was signed. While you are sharing, updating leaves the op for a moment and
rejoins it. After an update the program keeps the version from before beside itself for 10 minutes
(`versetak.old.exe`), then removes it.

**When something does not work.** The board says why someone is "not in game": the game is not
running, Game Telemetry is off, or the game was not found. The program also keeps a log on your PC
(`%LOCALAPPDATA%\VerseTAK\versetak.log`) of what it did, without any passphrase or sign-in key.
Tray icon › **Copy diagnostics** puts it on the clipboard for whoever is helping you. What it
copies does hold your VerseTAK id, your Windows version and where the game is installed.

To remove VerseTAK: quit it from its tray icon; open PowerShell in its folder and run
`.\versetak.exe unregister` (that removes the `versetak://` link type it registered for your
Windows user; starting the program again would register it again); then delete the file and the
folder `%LOCALAPPDATA%\VerseTAK`. What is already on the hub stays: an org's records of ops you
were in, and the usage log for its 30 days.

To report a problem, open an issue at <https://github.com/Deltawerks/versetak/issues>. Questions
about your data, or something of yours you want removed from the hub? Write to
contact@deltawerks.com.

## Accounts and orgs

**An account is optional.** Without one you can create ops, join them, share your status and
watch, the same as with one. You sign up on the site under
[PROFILE](https://versetak-app.web.app/#account), with Google or with an email address and a
password.

- **What it keeps:** your sign-in, your callsign, the orgs you are in, and one line for each op
  you shared your status in from a browser where you were signed in: the op's name and size, the
  org it was run for, your unit, your role and what you led, and when.
- **Who sees it:** No other player sees those lines. Members of an org you are in see your
  callsign, your role in the org, when you joined, and the org's record of every op that was run
  for it. No other player sees your email address.
- **Whoever runs the hub can see all of it,** including your sign-in address and, for a Google
  sign-in, the name and picture on that Google account. They are kept with your sign-in. VerseTAK
  shows your address to you alone, uses neither the name nor the picture, and puts none of the
  three where a board or an org can read it.
- **Of the game, an account keeps only your callsign.** An org's record of an op holds more, listed
  under Orgs below. Neither keeps health numbers, where you were or what you flew, but the title of
  a contract in an org's record can name a place.

**Orgs.** Anybody with an account can make an org, and members join by its invite link, which the
owner and the officers can see and send. An org has an owner, officers and members. Org names are
not checked against the game's org list, so its page says "not verified against the game's org
list".

- **Running an op for the org.** The owner or an officer can choose the org when they create an
  op. The board shows the org's tag beside the op's name.
- **What the org keeps of that op:** its name and size, when it was, the last owner or officer who
  held it, and who was in it, each with callsign, the id VerseTAK made for them (the same from op
  to op), unit, role, what they led and for how long, and which member of the org they are, if any.
  From the op's debrief it keeps how often each player went down, died and came back up, how long
  they were down, and each squad's contracts, by the title the game gives them, with how far each
  one got and whether it was quit or failed. Every member of the org can read the records of all
  its ops.
- **How complete it is.** The record is written by the board of whoever holds the op, as long as
  they are the org's owner or an officer. Everyone that board saw in the op is listed, with or
  without an account. When the op is handed to another owner or officer of the org, their board
  carries the record on. While that board is closed, or while the op is held by somebody who is
  neither, nothing is written. Players and contracts that a later holder's board saw in that time go
  in when they take over. The numbers from the debrief count only what a holder's board saw while
  it was open. When the op changes hands, the two boards' times and numbers are not added up: the
  higher one stays.
- **Deleting a record.** The org's owner can delete the record of an op a quarter of an hour after a
  board last wrote to it. A holder's open board writes every five minutes, so end the op or close
  that board first. Deleting cannot be undone. If the op was never ended, its holder's board can
  write the record again.
- **People who were removed.** The owner and the officers see the callsigns of those who were
  removed from the org, so that they can let them back in.

**Deleting.** On your profile, press **Delete my account**. That removes your sign-in, your
callsign, your own op lines and your place in every org. End the ops you hold first: once your
account is gone nobody can end them. If you own an org, hand it over or delete it first. What
stays: an org's records of the ops you were in keep your line (callsign, the id VerseTAK made for
you, unit, role, what you led, time, your numbers from the debrief, and its tie to the account you
had), an org you were removed from keeps your callsign on its list of removed members, and the
usage log stays for its 30 days. An org is deleted by its owner, and its roster and records go with it.

## The hub

There is one hub, shared by everyone using VerseTAK. A board loads the fast-changing numbers only
for the people it shows in detail, and the program mostly sends only what changed, which keeps a
company-sized op light.

## Licence

VerseTAK is free to use, and the download here is free. Its source code is in this repository to
read: VerseTAK is source-available, not open source. It comes under the
[PolyForm Strict License 1.0.0](LICENSE): use it for any noncommercial purpose. It may not be
sold, passed on as a copy, modified or built into other products. To pass it on, share the link
to this page.

Copyright (c) 2026 DeltaWerks LLC.

The program contains software from others, each under its own terms: Rust crates, the Rust standard
library, Microsoft's WebView2 loader (for the overlay), and Cloud Imperium Games'
`sc-telemetry-proto` crate from <https://github.com/cig-oss/starcitizen-sdk>. The Star Citizen SDK
comes under CIG's Star Citizen Developer Terms and Licence. Its licence text and its notice are in
the download. No file of any of this software is in this repository; every download includes the
licence texts and notices. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
