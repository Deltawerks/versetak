# VerseTAK: the one-page guide

VerseTAK shows a team on a second screen: who is up, who is down, where everyone is, the mission and the ride. Each player runs one small program; the board is a web page.

## Once

1. In Star Citizen: Options › Comms, FOIP, VR & Head Tracking › **Game Telemetry = Yes**. Then restart the game. LIVE, PTU and HOTFIX each have their own setting: turn it on in the one you play. VerseTAK follows whichever one is running.
2. Unzip `versetak.exe` somewhere outside the game folder (the Desktop is fine) and start it. The program is signed by DeltaWerks LLC. If Windows asks the first time: More info › Run anyway.
3. It sits in the tray, next to the clock (a small V). That is all it does until you join an op.
4. That was the last zip. Later versions come through the tray: right-click the icon › **Check for updates**.

## Every session

1. **Open your invite link.** Whoever set up the op posted one link per squad.
2. **Press SHARE MY STATUS** on the board. Your browser asks whether to open VerseTAK; allow it. The program asks whether to join; press Join. If the browser does not ask, press OPEN VERSETAK in the box that appears.
3. **In a platoon or company, pick your squad:** PICK YOUR SQUAD comes up by itself on the board where you pressed SHARE MY STATUS, and every squad has a JOIN button there. You need VerseTAK 0.2.10 or newer. On any other board, ask whoever holds the op to place you.
4. **Put the board where you can see it:** a second monitor, or the same link on a phone or tablet. On a device that does not run VerseTAK, press ALREADY SHARING? PICK MY ROW and then THIS IS ME on your row, so the board knows which one is you. That only marks your row: change your squad and role on the board you shared from.
5. **To stop:** press STOP SHARING on the board on your gaming PC, or right-click the tray icon › Leave op. On a phone or another PC the button cannot stop it. Quit VerseTAK leaves the op and closes the program. Closing the browser does not stop sharing.

Next time, the tray menu offers **Rejoin last op**.

Just watching? Open the link. You need nothing else. The board shows the steps for joining, in case you change your mind.

Lost the board? Right-click the tray icon › Open my last board, or open **versetak-app.web.app**: the ops you had open are listed there as YOUR OPS. Inside a platoon or company, the arrow before the names at the top goes back up one level, and the VERSETAK name goes to the top of the op.

## The overlay

Playing on one screen? VerseTAK can put your squad on top of the game: one line for each squadmate with their name and health.

- **Turn it on:** while you are sharing, right-click the tray icon › Show overlay.
- **Location and quantum travel.** Your location appears above the squad. During a jump, the remaining time appears on the right as **QT 0:34**. As a passenger you see it when the ship's pilot is in your own squad and shares. It goes away when the jump ends.
- **Your own health and colours.** On the board where you pressed SHARE MY STATUS, open Settings and tick **Show myself in overlay**. Your own line appears first, above your squadmates. Whoever leads the squad has a star before their name. Untick it to hide it again. The colour theme you pick on that board is the overlay's too.
- **Server FPS and ping:** enable Game Telemetry Debug Info in Star Citizen. The bar shows server FPS and your own ping in milliseconds when available.
- **Move it to the top:** right-click the tray icon › Move overlay to top. This keeps it on the same monitor.
- **Place it anywhere:** choose Move overlay, drag anywhere inside the gold frame, then choose Move overlay again to lock it. Dropping near the top snaps to the edge.
- It shows your own squad only. A platoon or a company belongs on a second screen.
- It is a window of its own on top of the game and never touches the game. If you do not see it, set the game's window mode to borderless or windowed.

## Setting up an op

1. Open **versetak-app.web.app** and pick what you are forming: SQUAD, PLATOON or COMPANY. A platoon has 2 to 8 squads. A company has 2 to 6 platoons with 2 to 8 squads in each. You choose the numbers before you press CREATE; they stay as they are after that.
2. Name the squads if you like, and give each a line saying what it does (HEAVY WEAPONS, RECON, MEDICAL).
3. Press CREATE and paste the invite links in your Discord. Each squad's link puts people straight into that squad when they press SHARE MY STATUS (VerseTAK 0.2.10 or newer). COPY ALL copies the links together with what a newcomer has to do; COPY STEPS copies the steps alone. A big company does not fit in one Discord message, so there you get a copy button for each platoon instead.

In PARTY, on the board, whoever holds the op can rename it. Its platoons and squads can be renamed there by whoever holds the op and by any player who is sharing, on the board where they pressed SHARE MY STATUS. Only whoever holds the op can move other people, pick the leaders and end the op: END OP, on the top bar.

**Leaving early?** Hand the op over, so it keeps going without you: PARTY › HAND OVER on that person's line, then they press TAKE IT on their board. From then on they are the one who can end it. Ask them by voice first: the op goes to the browser they pressed SHARE MY STATUS in, and all the board knows of a player is the name on the line. Ask too whether they pressed it on their own board. Somebody who joined by a link that another person's browser made is tied to that browser: it can treat them as its own player, be handed the op for them, change their role and squad, and get an org invite meant for them. Pressing SHARE MY STATUS on their own board puts that right.

**Roles.** On the board where you pressed **SHARE MY STATUS**, click your role to change it. You need VerseTAK 0.2.10 or newer. Your squad leader can change it too, from the board they shared from; nobody else can. A star marks the leader, who can still be a pilot, medic or any other role.

**Choosing a leader.** Whoever holds the op opens **PARTY** and uses the Lead menu beside a player's name. Holding the op does not let you change other players' roles.

**Changing squads.** You can change your own squad on the board where you pressed SHARE MY STATUS (VerseTAK 0.2.10 or newer), not on a phone where you only pressed THIS IS ME. Only whoever holds the op can move someone else.

## Reading the board

- **Health** on the Board shows a green bar while up, amber below 40% and red below 20%. **DOWN** replaces the bar and shows elapsed time when known. **DEAD**, **OFFLINE** and **NOT IN GAME** also replace the bar so an old percentage cannot be mistaken for current health.
- **Respawning.** Once you are DEAD you stay DEAD on the board until you respawn. If the game never says you respawned, VerseTAK brings you back after two seconds of full health with a pulse. Zero health alone can just mean you are down. The game does not tell VerseTAK what killed you.
- **Status** on a person: O2 (blood oxygen low), RAD, COLD, HOT, INTOX, WATER, FOOD, INJ (injured).
- **MISSION**: the contract your squad is on, its objective, progress, time left, and who is not on it.
- **VEHICLE**: the ship most of the squad is with, who is aboard, who is only at the ship and who is not there, and, when its pilot is in the op, the ship itself: its warnings first (MISSILE and TAKING HITS in red; PROXIMITY and faults such as POWER, WEAPONS, THRUSTERS, SHIELDS, COOLING, QDRIVE or RADAR in amber, red when they are severe), then hull, shields with each face, countermeasures (decoys / noise), the flight mode, LANDED, and the quantum jump with its countdown. In the platoon and company views a squad whose ship reports a missile or hits is marked MISSILE or UNDER FIRE.
- **Drop readiness** comes up by itself in the vehicle bar when you are below 2,000 m, when the gear is out or moving, and after landing: height above the ground, speed, climb or descent, gear and doors. The ship's pilot has to share, with VerseTAK 0.2.13 or newer. **DOORS OPEN** is about the ship as a whole, not one door.
- **Where** shows a seated player's station when the game names it. Their assigned squad role stays in **Role**.
- **Aboard** includes walking passengers. **Seated** counts only seats on that vehicle. Hover over the count to see names. Tank and buggy crews are listed separately: the game does not say whether they are still inside your ship.
- **Likely aboard** means the board is not sure. Someone who just stepped off a landed ship can still count, because the game has not taken them off the ship yet. Someone who just stood up counts for up to 90 seconds, as long as they are still where the ship is. **Unconfirmed** means there is too little to tell. **Same area** alone never counts as aboard.
- **Readiness** of a squad: ON FOOT, IN VEHICLES (seated, but in no ship the board can name, such as a tank crew), AT SHIP, ABOARD, SPOOLING, QUANTUM with a countdown, or SPLIT.
- **Platoon view**: the squads side by side. **Company view**: every person is one box; the ticker along the bottom lists who is down. A person's box is as full as their health, and an empty black box with a dim red edge is someone dead. Someone on a version before 0.2.5 shows a full box until they update.
- **Fleet view**: press FLEET at the top, in any op, and everyone is grouped by the ship they are in, one tile for each ship: what it is doing, MISSILE or TAKING HITS in red, its hull and shields, and a box for each person aboard, with the pilot and the gunners marked. People stay with their ship when they get up and walk around, and for about a minute after they leave it. NOBODY IN THE OP IS FLYING IT means just that: the pilot got up, or is not in the op. Everyone else stands under the ships: IN VEHICLES if they are seated, such as a tank crew, ON FOOT if not.
- **BOARD | VITALS | FLEET**, at the top left of the board: in a squad, VITALS shows every person's numbers (health, blood oxygen, pulse, temperature, radiation, intoxication, food, water, injuries) and colours the ones that are not fine. Your choice is remembered. On the board, each row carries an oxygen line under the health bar, and your own panel shows your own readings.
- **Press a callsign** to open that person's card: body, injuries, surroundings, where they are, their mission and their program's version.
- **The gear** opens Settings for the colour theme, your spoken low-health alert and squad alert tones. Tap the page once to arm sound. With squad tones on, low health gives a beep. Each new DOWN shuffles through the arcade tone, falling bricks and the Wilhelm scream. DEAD is silent. **Test down** plays the next sound just for you.

  The [Wilhelm scream](https://commons.wikimedia.org/wiki/File:Wilhelm_Scream.ogg) and the brick recordings by [LauraWebdev](https://freesound.org/people/LauraWebdev/sounds/257243/) and [Stefan21100190](https://freesound.org/people/Stefan21100190/sounds/593107/) are [CC0](https://creativecommons.org/publicdomain/zero/1.0/). VerseTAK trims and levels the scream and mixes the brick recordings into a short crash.
- **DEBRIEF** shows who went down, when and for how long, and copies it as text for Discord. When the op is run for your org, the org's page shows how often each player went down, died and came back up, and each squad's contracts, under that op, with awards where somebody earned one.

## What it shares, and what it does not

- Shared with everyone who has the op's link, only while VerseTAK is sharing: your callsign, state, health, blood oxygen, heart rate, body temperature, radiation, food, water, intoxication level and injuries; place names, server shard, whether you are in an armistice zone, and the temperature, air, gravity and pressure around you; whether you are on foot, floating or seated, your seat, what you operate from it, ship channel (the ship's model and its owner's name) and vehicle type; the contract you track, with the game's id for it, and the one you last quit or failed, also one from before you joined (its title, when, and which of the two).
- When you fly or drive, the vehicle's status is shared as well: name, hull, shields and their faces, fuel, quantum travel, countermeasures, mode, landed or not, and warning lights. The ship's pilot also shares height above the ground, speed, climb or descent, gear and doors: below 2,000 m, with the gear out or moving, and after landing.
- With them go VerseTAK's version, whether the game is running and why not, whether it is at its menu or loading, which install of the game it reads, when your state last changed, which link you joined by, and an id that VerseTAK made for you, the same from op to op, with a mark while that id is new.
- When you press SHARE MY STATUS, the board also notes in the op which row is yours, with an id for your browser (your account's id if you are signed in), your colour theme and whether your overlay shows yourself. Anyone with the op's link can read that. It goes when the op ends.
- Never shared: aUEC, crime stat, inventory, your map coordinates, anything else about other players, your files, or anything about your PC beyond what this chapter lists.
- The server's frame rate and your ping are shared only if you turn on **Game Telemetry Debug Info** in the game (the setting under Game Telemetry). Turn it on if you want to see when the server is struggling.
- Anyone who has an op's link can watch it, and the board does not show who is watching. A link cannot be taken back: if it got out, end the op and make a new one. Anyone with the link can also join. Whoever holds the op names it. Its platoons and squads, and the lines that say what they do, can be changed by whoever holds the op and by any player who is sharing, on the board where they pressed SHARE MY STATUS.
- The program only reads: what the game's own Game Telemetry feature reports, the game's log, and one settings file of the game, the one with the password the game made for Game Telemetry. That password never leaves your PC. The program never sends commands to the game and never writes to the game folder.
- Your status is removed when you leave, normally within seconds. If your connection drops at that moment, or the program is killed, your last status stays in the op, shown as offline and hidden after 10 minutes, until the op is ended, you join and leave again, or a day has passed and an open board clears it. Your squad, your role and what you led stay in the op until it is ended. An op stays until whoever holds it ends it: END OP, on the board. An account and an org keep more than that, see below.
- Whoever runs the hub can read everything on it, your live status included. They also have a usage log: your callsign and your VerseTAK id, the op, when and for how long, the program's version and how much data it took. Every open board or overlay is logged too, also when you only watch, and with your account if you are signed in. Other players cannot read the log. Lines older than about 30 days are deleted.
- Updates: the program asks GitHub for the newest version when you join an op (once a day, and again after an hour if that check failed) or when you click Check for updates. It installs one only when you choose Update, and only when the file carries this project's signature. It keeps the version from before beside itself for 10 minutes, then removes it.

## Accounts and orgs

An account is optional: without one you can do everything above. With one, the site keeps one line for each op you shared your status in from a browser where you were signed in, and you can join your org. Open **PROFILE** at the top of the site and sign up with Google or with an email address and a password.

- **What an account keeps:** your sign-in, your callsign, the orgs you are in, and one line for each op you shared your status in from a browser where you were signed in: the op's name and size, the org it was run for, your unit, your role and what you led, and when.
- **Who sees it:** No other player sees those lines. Members of an org you are in see your callsign, your role in the org, when you joined, and the org's record of every op that was run for it. No other player sees your email address. Whoever runs the hub can see all of it, including your sign-in address and, for a Google sign-in, the name and picture on that Google account.
- **Create an account during an op.** Press CREATE ACCOUNT on the board or in PARTY. Continue with Google or use email and a password, then save your callsign. Existing players can use SIGN IN.
- **Make an org:** PROFILE › MAKE AN ORG, then send your people its invite link. It has an owner, officers and members, and it is not verified against the game's org list.
- **COPY LINK instead of INVITE?** The button says why. **Share first**: press SHARE MY STATUS in PARTY, on your own board. **Update first**: your own VerseTAK is older than 0.2.10. **Not shared yet**: they have not pressed it on theirs. **Old version**: they need VerseTAK 0.2.10 or newer. **Check name**: their name has unusual letters, or two players in the op have carried it (look-alikes count, such as l and 1). Or press COPY LINK and send the link to them privately.
- **Open your org** with MY ORG on the board. If you have several, the button says MY ORGS and you pick one. PROFILE shows your callsign, org roles and op history. Use EDIT PROFILE to change your callsign or sign out.
- **Invite from the party.** In PARTY, an org's owner and officers can choose the org and press INVITE beside a player. The player presses REVIEW INVITE on their board and then JOIN, or DISMISS. They can get the invite without an account, but need one to join. Ask them by voice first: all the board knows of a player is the name on the line. Anyone who has the org's invite link can use it until the org's owner or an officer makes a new one.
- **Run an op for your org:** the owner or an officer picks the org under RUN IT FOR when creating the op. The org then keeps the op's name and size, when it was, the last owner or officer who held it, and who was in it, each with callsign, the id VerseTAK made for them (the same from op to op), unit, role, what they led and for how long, and which member of the org they are, if any. From the op's debrief it keeps how often each player went down, died and came back up, how long they were down, and each squad's contracts, by the title the game gives them, with how far each one got and whether it was quit or failed. Every member of the org can read the records of all its ops.
- **Keep the board open:** the record is written by the board of whoever holds the op, as long as they are the org's owner or an officer. Everyone that board saw in the op is listed, with or without an account. When the op is handed to another owner or officer of the org, their board carries the record on. While that board is closed, or while the op is held by somebody who is neither, nothing is written. Players and contracts that a later holder's board saw in that time go in when they take over. The numbers from the debrief count only what a holder's board saw while it was open. When the op changes hands, the two boards' times and numbers are not added up: the higher one stays.
- **Delete a record:** the org's owner opens the op on the org's page and presses DELETE THIS RECORD. The button is there a quarter of an hour after a board last wrote to the record. A holder's open board writes every five minutes, so end the op or close that board first. Deleting cannot be undone. If the op was never ended, its holder's board can write the record again.
- **Of the game, an account keeps only your callsign.** An org's record of an op holds what is listed above. Neither keeps health numbers, where you were or what you flew, but the title of a contract in an org's record can name a place.
- **To delete it:** PROFILE › DELETE MY ACCOUNT. That removes your sign-in, your callsign, your own op lines and your place in every org. End the ops you hold first: once your account is gone nobody can end them. If you own an org, hand it over or delete it first. An org keeps its records of the ops you were in, and your callsign on its removed list if you were removed. The usage log stays for its 30 days. An org is deleted by its owner, with its roster and records.

## If something does not work

| What you see | What to do |
|---|---|
| Windows says it "cannot access the specified device, path, or file", or your antivirus removes `versetak.exe` | The program is signed by DeltaWerks LLC, but it is new, and some antivirus programs (Norton, for one) block a file this new. Running it as administrator does not help. First check the signature (right-click the file › Properties › Digital Signatures) and the SHA-256, which is on the release page. If both are right, restore the file in your antivirus and exclude the VerseTAK folder. If it has already removed the file, check the file once it is back, before you start it. In Norton: Security › History (or View details on an alert) › the newest entry for `versetak.exe` › Options › Restore & exclude this file. No Restore option: Settings › Antivirus › Scans and Risks › Exclusions, add the VerseTAK folder to both lists, then unzip again. |
| "The update could not be installed" | VerseTAK keeps running the version you had. Right-click the icon › Update to x.y.z again. If it keeps failing, download the new zip from the release page. |
| Nothing happens when you press SHARE MY STATUS | Start `versetak.exe` once (look for the V by the clock), then press the button again. |
| "Game Telemetry is off" (on the board or in the tray) | Turn it on in the options of the game you are playing, then restart that game. LIVE, PTU and HOTFIX each have their own setting. |
| "waiting for the game" | VerseTAK is ready and follows whichever install you start (LIVE, PTU or HOTFIX). Start the game; it connects by itself. There is nothing to set up. |
| "HOTFIX needs a restart" | The game refused VerseTAK's link. Restart the game once. |
| "VerseTAK could not find Star Citizen" | The game is not in a usual place. Right-click the tray icon › Find the game folder… and pick your `StarCitizen` folder once. |
| You show up twice | VerseTAK had to start over with a new ID for you. The older entry goes away by itself within two minutes. |
| A box asks whether VerseTAK should use another folder | The game seems to be running from a folder VerseTAK was not told about. Press Use it if that is the game you are playing. No means it will not ask about that folder again; Not now means it asks again the next time it starts. |
| "VerseTAK x.y.z is out" | Right-click the tray icon › Update to x.y.z. While you are sharing, it leaves the op for a moment and rejoins. |
| "VerseTAK cannot update itself in this folder" | Its folder cannot be written, or it sits inside the game folder. Download the new zip and put `versetak.exe` in a folder of your own. |
| A box asks "Did you just press SHARE MY STATUS?" | You are already sharing in that op and the button was pressed again, for example in another browser. Press Yes if that was you. Cancel changes nothing. |
| JOIN or PICK YOUR SQUAD does not put you in the squad | Pick it on the board you shared from. On your gaming PC another browser can take over: PARTY › SHARE MY STATUS. Update VerseTAK if it is older than 0.2.10. |
| The board lists you but does not show you as YOU | On the PC that runs VerseTAK: press SHARE MY STATUS once. That tells the board which row is you. On a phone, tablet or second PC: press ALREADY SHARING? PICK MY ROW, then THIS IS ME on your row. |
| No HAND OVER on someone's line in PARTY | They need VerseTAK 0.2.2 or newer, and they have to press SHARE MY STATUS on their own board once (in PARTY, if the button at the top says STOP SHARING). They then show as YOU there. It also stays off for a name with unusual letters, for a name two players in the op have carried (look-alikes count, such as l and 1), and for a player whose VerseTAK had to start over with a new ID. |
| Someone has to look at it for you | Right-click the tray icon › Copy diagnostics, and paste it to whoever is helping. It holds what the program did, your VerseTAK id, your Windows version and where the game is installed, never a passphrase or sign-in key. |
| "The code in that link is not an op code" | The link was cut off. Copy the whole link again. |
| "There is no such op" | The code is complete but no op has it. Check the link with whoever sent it. |
| "This op has ended" | Whoever held it ended it. Ask for a new link. |
| The tray says "no connection" | VerseTAK cannot reach the hub, most often because your internet dropped. After about a minute the icon shows it too. It reconnects by itself. |
| "The overlay needs Microsoft Edge WebView2" | Windows 11 has it built in. On Windows 10, install the WebView2 Runtime from Microsoft (search for "WebView2 Runtime"), then choose Show overlay again. |
| The overlay says NO CONNECTION | Your internet dropped. The lines show what was last known and come back to life by themselves. |

To remove VerseTAK: quit it from its tray icon; open PowerShell in its folder and run `.\versetak.exe unregister`; then delete the file and the folder `%LOCALAPPDATA%\VerseTAK`. What is already on the hub stays: an org's records of ops you were in, and the usage log for its 30 days.

VerseTAK is free to use. Its terms are in `LICENSE.txt` in the download, and the notices for the software it contains are in the `THIRD-PARTY` files beside it; the same texts are on its GitHub page.

VerseTAK is an independent fan project, neither endorsed nor supported by RSI or Cloud Imperium Games.
