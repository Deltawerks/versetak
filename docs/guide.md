# VerseTAK: the one-page guide

VerseTAK shows a team on a second screen: who is up, who is down, where everyone is, the mission and the ride. Each player runs one small program; the board is a web page.

## Once

1. In Star Citizen: Options › Comms, FOIP, VR & Head Tracking › **Game Telemetry = Yes**. Then restart the game. LIVE, PTU and HOTFIX each have their own setting: turn it on in the one you play. VerseTAK follows whichever one is running.
2. Unzip `versetak.exe` somewhere outside the game folder (the Desktop is fine) and start it. Windows SmartScreen warns once because the program is not code-signed yet: More info › Run anyway.
3. It sits in the tray, next to the clock (a small V). That is all it does until you join an op.
4. That was the last zip. Later versions come through the tray: right-click the icon › **Check for updates**.

## Every session

1. **Open your invite link.** Whoever set up the op posted one link per squad.
2. **Press SHARE MY STATUS** on the board. Your browser asks whether to open VerseTAK; allow it. The program asks whether to join; press Join. If the browser does not ask, press OPEN VERSETAK in the box that appears.
3. **In a platoon or company, pick your squad:** PICK YOUR SQUAD comes up by itself, and every squad has a JOIN button.
4. **Put the board where you can see it:** a second monitor, or the same link on a phone or tablet. On a device that does not run VerseTAK, press ALREADY SHARING? PICK MY ROW and then THIS IS ME on your row, so the board knows which one is you.
5. **To stop:** press STOP SHARING on the board, or right-click the tray icon › Leave op. Quit VerseTAK leaves the op and closes the program. Closing the browser does not stop sharing.

Next time, the tray menu offers **Rejoin last op**.

Just watching? Open the link. You need nothing else. The board shows the steps for joining, in case you change your mind.

Lost the board? Right-click the tray icon › Open my last board, or open **versetak-app.web.app**: the ops you had open are listed there as YOUR OPS. Inside a platoon or company, the arrow before the names at the top goes back up one level, and the VERSETAK name goes to the top of the op.

## Setting up an op

1. Open **versetak-app.web.app** and pick what you are running: SQUAD, PLATOON or COMPANY.
2. Name the squads if you like, and give each a line saying what it does (HEAVY WEAPONS, RECON, MEDICAL).
3. Press CREATE and paste the invite links in your Discord. Each squad's link puts people straight into that squad. COPY ALL copies the links together with what a newcomer has to do; COPY STEPS copies the steps alone.

ORG, on the board, renames squads and moves people. Only whoever holds the op can end it: END OP, on the top bar.

**Leaving early?** Hand the op over, so it keeps going without you: ORG › HAND OVER on that person's line, then they press TAKE IT on their board. From then on they are the one who can end it. Ask them by voice first: the op goes to the browser they pressed SHARE MY STATUS in, and all the board knows of a player is the name on the line.

Roles: click the role on anyone's row in the squad view (or use ORG) and pick one: Teammate, Medic, Marine, Heavy, Sniper, Pilot, Co-Pilot, Gunner, Engineer, Miner or Salvager. Leading is separate from the role: the same menu has a Leader button, so a squad's leader can also be its pilot. A star before a name marks a leader; ORG names platoon leaders and the commander.

## Reading the board

- **Green** = up. **Amber** = low (under 40 %). **Red** = critical (under 20 %). **Red, pulsing, with a clock** = down; the clock shows how long. **Dim red** = dead. **Dim blue** = away (offline or not in the game).
- **Marks** on a person: O2 (blood oxygen low), RAD, COLD, HOT, INTOX, WATER, FOOD, INJ (injured).
- **MISSION**: the contract your squad is on, its objective, progress, time left, and who is not on it.
- **VEHICLE**: the ship most of the squad is with, who is aboard, who is only at the ship and who is not there, and, when its pilot is in the op, the ship itself: its warnings first (MISSILE and TAKING HITS in red; PROXIMITY and faults such as POWER, WEAPONS, THRUSTERS, SHIELDS, COOLING, QDRIVE or RADAR in amber, red when they are severe), then hull, shields with each face, countermeasures (decoys / noise), the flight mode, LANDED, and the quantum jump with its countdown. In the platoon and company views a squad whose ship reports a missile or hits is marked MISSILE or UNDER FIRE.
- **Where someone is**: SEATED in a ship; ABOARD when on foot in a ship that has a pilot in the seat and has left the ground; AT a ship that is landed or that nobody pilots (the game counts people with a ship for about a minute after they get out, so the board does not call that aboard). WITH YOU means in the same ship as you. SAME AREA means the same named place; the game does not say whether that is the same room.
- **Readiness** of a squad: ON FOOT, AT SHIP, ABOARD, SPOOLING, QUANTUM with a countdown, or SPLIT.
- **Platoon view**: the squads side by side. **Company view**: every person is one pip; the ticker along the bottom lists who is down.
- **BOARD | VITALS**, at the right of the column headings in a squad: VITALS shows every person's numbers (health, blood oxygen, pulse, temperature, radiation, intoxication, food, water, injuries) and colours the ones that are not fine. Your choice is remembered. On the board, each row carries an oxygen line under the health bar, and your own panel shows your own readings.
- **Press a callsign** to open that person's card: body, injuries, surroundings, where they are, their mission and their program's version.
- **The gear** opens Settings: the colour theme, a spoken "low health" alert for yourself, and alert tones for your squad. Sound stays silent until you have clicked the page once.
- **DEBRIEF** shows who went down, when and for how long, and copies it as text for Discord.

## What it shares, and what it does not

- Shared with the op, only while the program is sharing: your callsign, state, health, blood oxygen, heart rate, body temperature, radiation, food, water, intoxication level, movement and crew seat, place names, ship channel (the ship's model and its owner's name), vehicle type, server shard, the contract you track, and, when you fly, the ship's status. Since 0.2.2 also: the seat you sit in and what you operate, whether you are in an armistice zone, the temperature, air, gravity and pressure around you, injuries, whether the game is at its menu or loading, and the ship's shield faces, countermeasures, mode, landed or not, and warning lights. With them go the program's version, whether the game is running and why not, which install of the game it reads, and an anonymous id that stands for you in this op.
- Never shared: aUEC, crime stat, inventory, your position, anything else about other players.
- The server's frame rate and your ping are shared only if you turn on **Game Telemetry Debug Info** in the game (the setting under Game Telemetry). Turn it on if you want to see when the server is struggling.
- Anyone who has the link can see the op. Share it only with your people.
- The program only reads. It never sends commands to the game and never writes to the game folder.
- When you leave, your status is removed. An op stays until whoever holds it ends it: END OP, on the board.
- Updates: the program asks GitHub for the newest version when you join an op (once a day, and again after an hour if that look failed) or when you click Check for updates. It installs one only when you choose Update, and only when the file carries this project's signature.

## If something does not work

| What you see | What to do |
|---|---|
| Windows says it "cannot access the specified device, path, or file", or your antivirus removes `versetak.exe` | The program is new and not code-signed yet, and some antivirus programs (Norton, for one) block such a file. Running it as administrator does not help. In your antivirus, restore the file and exclude the VerseTAK folder. In Norton: Security › History (or View details on an alert) › the newest entry for `versetak.exe` › Options › Restore & exclude this file. No Restore option: Settings › Antivirus › Scans and Risks › Exclusions, add the VerseTAK folder to both lists, then unzip again. You can check your download first: its SHA-256 is on the release page. |
| A notice says a security program blocked the update, or stopped the new version | Your antivirus distrusts the new file. VerseTAK keeps running the version you had. Allow VerseTAK in the antivirus (the README says how for Norton), then right-click the icon › Update to x.y.z again. |
| Nothing happens when you press SHARE MY STATUS | Start `versetak.exe` once (look for the V by the clock), then press the button again. |
| "Game Telemetry is off" (on the board or in the tray) | Turn it on in the options of the game you are playing, then restart that game. LIVE, PTU and HOTFIX each have their own setting. |
| "waiting for the game" | VerseTAK is ready and follows whichever install you start (LIVE, PTU or HOTFIX). Start the game; it connects by itself. There is nothing to set up. |
| "HOTFIX needs a restart" | The game refused VerseTAK's link. Restart the game once. |
| "VerseTAK could not find Star Citizen" | The game is not in a usual place. Right-click the tray icon › Find the game folder… and pick your `StarCitizen` folder once. |
| You show up twice | The program had to make a new identity for you. The older entry goes away by itself within two minutes. |
| A box asks whether VerseTAK should read another folder | The game seems to run from a folder VerseTAK was not told about. Press Use it if that is the game you are playing. No is remembered for that folder; Not now asks again the next time VerseTAK starts. |
| "VerseTAK x.y.z is out" | Right-click the tray icon › Update to x.y.z. While you are sharing, it leaves the op for a moment and rejoins. |
| "VerseTAK cannot update itself in this folder" | Its folder cannot be written, or it sits inside the game folder. Download the new zip and put `versetak.exe` in a folder of your own. |
| A box asks "Let this page act for you in …?" | You pressed SHARE MY STATUS on a page that VerseTAK does not know for this op yet: another browser, the same one after NOT YOU? or after its site data was cleared, or while the board showed you as offline. Press Use it if it was you who pressed; the page you used before then stops acting for you. Cancel changes nothing. |
| The board lists you but does not show you as YOU | On the PC that runs VerseTAK: press SHARE MY STATUS once. Your own board knows you by the link it made, and a link from before the board's last update no longer counts. On a phone, tablet or second PC: press ALREADY SHARING? PICK MY ROW, then THIS IS ME on your row. |
| No HAND OVER on someone's line in ORG | They need VerseTAK 0.2.2 or newer, and they have to press SHARE MY STATUS on the board once (on their own board they then show as YOU). It also stays off for a name with unusual letters, for a name two players in the op have carried (look-alikes count, such as l and 1), and for a player whose program came back as somebody new. |
| Someone has to look at it for you | Right-click the tray icon › Copy diagnostics, and paste it to whoever is helping. It holds what the program did, never a passphrase or token. |
| "The code in that link is not an op code" | The link was cut off. Copy the whole link again. |
| "There is no such op" | The code is complete but no op has it. Check the link with whoever sent it. |
| "This op has ended" | Whoever held it ended it. Ask for a new link. |
| The tray says "no connection" | Your internet dropped. It reconnects by itself. |

To remove VerseTAK: quit it from its tray icon; open PowerShell in its folder and run `.\versetak.exe unregister`; then delete the file and the folder `%LOCALAPPDATA%\VerseTAK`.

VerseTAK is free to use. Its terms are in `LICENSE.txt` in the download, and the notices for the software it contains are in the `THIRD-PARTY` files beside it; the same texts are on its GitHub page.

VerseTAK is an independent fan project, neither endorsed nor supported by RSI or Cloud Imperium Games.
