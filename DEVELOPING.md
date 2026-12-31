# Developing VerseTAK

For whoever reads, builds or works on VerseTAK's source.

## The repository

`Deltawerks/versetak` is where people get VerseTAK and where its code can be read: the program,
the site, the hub's rules and the tests, with the releases people download.

VerseTAK is source-available, not open source. The code is published so that anyone can read
what the program and the site do. The licence (`LICENSE`, PolyForm Strict 1.0.0) allows reading
it and building it for yourself, and does not allow changed versions or passing copies on, so
this repository takes no pull requests. Questions and reports go to its issues.

The repository's name must not change. Every installed program asks it for updates
(`RELEASES` in `crates/versetak/src/update.rs`), and the site, the README and the steps the
site copies for Discord link to its releases.

`README.md`, `THIRD-PARTY-NOTICES.md` and `docs/guide.md` are what people who use VerseTAK
read, so they describe it for them and say nothing that needs the code to follow. The README
shows its pictures from the live site.

The third-party notices name the licences of other people's software inside the program, and
those have to come with every download.

## How it is built

- `crates/vt-core` — the status model and the rules that turn telemetry and log events into one
  status (no I/O, no clock, no network).
- `crates/vt-gamelog` — reads and follows `Game.log`.
- `crates/vt-telemetry` — reads the game's local telemetry stream (gRPC on loopback) through
  CIG's own `sc-telemetry-proto` crate.
- `crates/vt-hub` — uploads one player's two records (a slow one and a fast one) over HTTPS,
  with an anonymous Firebase identity.
- `crates/versetak` — two programs: `versetak.exe` (the tray program people download) and
  `versetak-cli.exe` (a console tool for developers).
- `web/` — the site's source: static files, no framework. It runs as it is, and its tests run
  on it.
- `web-build/` — what is deployed: the same site with its code as one compressed file and
  without comments. `tools/Build-Site.ps1` makes it from `web/` with esbuild; it is not in the
  repository.
- `database.rules.json` — who may read and write what in the hub. `tools/Test-HubRules.ps1`
  checks the deployed rules with real allowed and refused requests.

A board loads only what it shows: a company view reads the slow records and the fast records of
the ships' pilots, a squad view adds the fast records of that squad. The overlay of a platoon or a company op reads the records of the player's own squad only. That is what lets a company-sized op run on Firebase's free plan,
which the official hub uses: about 100 boards open at once and 10 GB of downloads a month,
shared by everyone using it.

## Building and testing

Requires Rust stable on Windows (`x86_64-pc-windows-msvc`) with the Windows SDK (its resource
compiler puts the icon into the program), and `protoc` (the Protocol Buffers compiler) on your
`PATH`, or the `PROTOC` environment variable pointing at it. The site's tests need Node 22 or
newer.

```powershell
cargo build
cargo test
npm ci                                # once: installs esbuild, which builds the site
node --test "web/tests/*.test.mjs"
pwsh tools/Build-Site.ps1             # builds what is deployed into web-build
```

The site's tests run on the source in `web/`; one of them, `build.test.mjs`, builds the site and
checks the files. A warning of esbuild fails the build. A new folder or file at the top of
`web/` has to be added to `tools/build-site.mjs`; the build fails until it is. The bundle holds
only this project's code: if a library is ever bundled, its licence notice has to be kept
(`legalComments`).
`firebase deploy --only hosting` builds first by itself, so what is deployed is never an old build.
That build fails when `web/config.js` is missing, so a deploy cannot put a site without a hub
online.

The site has an offline demo for each shape, which needs no hub: serve the `web` folder with
any static server and add `#demo`, `#demo=platoon` or `#demo=company` to the address. To try the
built site locally, serve `web-build` instead.

`versetak-cli` stays on your PC unless you tell it to join an op:

```powershell
cargo run --bin versetak-cli -- join K7QM-2XPA-9RTD           # share your status from a console
cargo run --bin versetak-cli -- watch                         # print your status as JSON lines
cargo run --bin versetak-cli -- record --out session.jsonl    # record a session without joining anything
cargo run --bin versetak-cli -- replay session.jsonl          # replay a recording through the same rules
cargo run --bin versetak-cli -- dump session.jsonl            # print every record of a recording
```

It can also fill an op with simulated members (named `SIM …`), which is how the boards are
tested without forty friends: `cargo run --bin versetak-cli -- sim-op --shape company`.

**Bring your own hub.** The official hub's configuration is not in this repository. A build
from source has no hub until you give it one:

1. Create a Firebase project with a Realtime Database, Hosting, and three sign-in methods:
   anonymous for boards and programs, Google and email-and-password for accounts.
2. Copy `crates/vt-hub/hub.example.json` to `crates/vt-hub/hub.json` and
   `web/config.example.js` to `web/config.js`, and fill in your project's values. Before you
   deploy, also put your own Firebase project id in `.firebaserc` and your own site name in
   `firebase.json`, because both files name this project's resources.
3. Deploy `database.rules.json` and the site (`firebase deploy`, after `npm ci`), then run
   `tools/Test-HubRules.ps1` (PowerShell 7).

`tools/Test-HubRules.ps1` needs three signed-up test identities for the cases about accounts and
orgs. It uses the same three in every run and makes them the first time; their passwords are in
`%USERPROFILE%\.versetak-release\rule-test-accounts.json`, outside the repository. Sign-in with
email and password has to be on for the hub, or those cases cannot run.

**Looking at the account and org pages without a hub.** `node web/tests/preview/serve.mjs 8931`
serves the site to this PC only, with a stand-in for the hub and made-up people. Open
`http://127.0.0.1:8931/?as=google#account`, or `?as=google#org=nightOwls0000001` for an org; the
other states are at the top of `web/tests/preview/store.js`. None of it is in the build.

## Releases

A release is built from this repository and published on it.

1. Set the version in `Cargo.toml`, commit, and tag `vX.Y.Z`.
2. Build with this PC's folders taken out of the program. Rust keeps the paths of the code it
   compiles inside a program, for its error messages, and those paths name the Windows user
   folder and this project's folder. The extra flags replace them and change nothing else:

   ```powershell
   $remap = "target.x86_64-pc-windows-msvc.rustflags=['--remap-path-prefix=$env:USERPROFILE=home', '--remap-path-prefix=$env:USERPROFILE\.cargo=cargo', '--remap-path-prefix=$PWD=versetak']"
   cargo build --release --locked -p versetak --config $remap
   cargo test --release --locked -p versetak --test tray_program --config $remap
   cargo build --release --locked -p versetak --config $remap
   ```

   The third line is meant: the test run links the program again, and the file to package is
   the one the plain build leaves. Before packaging, check its version, and that neither it
   nor any other file of the release contains `Users\`, the Windows user name or this
   project's folder path.
3. `pwsh tools\New-LicenseBundle.ps1` writes `target\THIRD-PARTY-LICENSES.txt`.
4. Sign the program with DeltaWerks LLC's code-signing certificate:
   `pwsh tools\Sign-Program.ps1 -File target\release\versetak.exe`. Microsoft keeps the
   certificate (Artifact Signing); the script's header says what it needs on this PC, all of it
   outside every repository. Signing changes the file, so it comes before the zip and before
   `update-sign`: the one signed file goes into the zip, onto the release as the bare
   `versetak.exe`, and into `update.json`. The script stops when the certificate would show
   more than the company, its city, state and country.
5. The download, `VerseTAK-X.Y.Z-windows.zip`, holds:
   - `versetak.exe`
   - `READ-ME-FIRST.md` (`docs/guide.md`)
   - `LICENSE.txt` (`LICENSE`)
   - `THIRD-PARTY-NOTICES.md`
   - `THIRD-PARTY-LICENSES.txt`
   - `THIRD-PARTY-LICENSES-Rust.html` (the `share\doc\rust\COPYRIGHT-library.html` of the Rust
     toolchain that built the release: the notices of the standard library)
   - `LICENSE-StarCitizen-SDK.txt` and `NOTICE-StarCitizen-SDK.txt` (CIG's `LICENSE` and
     `NOTICE`, from Cargo's checkout of the SDK)
   - `LICENSE-WebView2.txt` and `NOTICE-WebView2.txt` (Microsoft's, for the WebView2 loader
     inside the program, from `tools\licenses\`)
6. Sign the release with `versetak-cli update-sign` (`crates/versetak/src/release.rs`), on the
   file step 4 signed. The key is kept outside every repository.
7. Create the release as a draft, always naming the repository
   (`gh release create vX.Y.Z --repo Deltawerks/versetak --target <the tagged commit>`).
   Upload exactly four assets:
   - `VerseTAK-X.Y.Z-windows.zip` labelled **Download VerseTAK for Windows (.zip)**
   - `versetak.exe`, `update.json` and `update.json.sig`, labelled as automatic update files.
     Keep their filenames unchanged. Installed copies request them by name.

   Verify that the ZIP includes every licence and notice from step 5 and the same signed
   executable as the updater. Keep the notices in the ZIP without separate duplicate uploads.
   Start the release notes with the direct, versioned download link (replace both X.Y.Z values):

   `## [Download VerseTAK for Windows (.zip)](https://github.com/Deltawerks/versetak/releases/download/vX.Y.Z/VerseTAK-X.Y.Z-windows.zip)`

   Follow with brief install and tray update steps. Put checksums and licence details under
   collapsible headings and retain the fan project disclaimer. Publish as latest, then test
   the link signed out and compare the downloaded ZIP's SHA-256 with the local ZIP.
8. The site needs a deploy only when `web/`, its build (`tools/Build-Site.ps1`,
   `tools/build-site.mjs`, `package-lock.json`), the hub's rules or `firebase.json` changed.
   `firebase deploy --only hosting` builds the site and deploys `web-build`; the hub's rules
   are deployed with `firebase deploy --only database`.

**The order across the three.** When a version changes more than the program, the hub's rules
go first, then the site, then the program (steps 6 and 7). Each earlier one works with the
programs already in use; the program does not work without the other two. A program that sends
a field the live rules do not know has its whole record refused, and the overlay of a program
whose site does not know its page yet shows the whole board instead. Once such a program is
out, the rules are never put back to an earlier version.

Accounts and orgs go live in the same order and need no program: first the sign-in methods
(Google, email and password) and the rules, then the site. A site that is there before them offers
a sign-up that the hub refuses.

**What a later version must keep.** The version before does the updating, with the code it was
released with. It expects four things of the program it starts: it accepts the start argument
`updated` followed by at most one op code; it stays alive for 5 seconds with its file under its
own name (a start that hands over to another process and ends is undone, with the notice that the
new version stopped); it waits for its place in the tray longer than the old program needs to end
(25 seconds today); and it rejoins only the op that `handover` in `settings.json` names (a code,
or null for none), and sets that to null at every start.

The program from before stays beside the new one as `versetak.old.exe` until the new one has been in
the tray for 10 minutes, so that a person whose new version does not work can go back by hand: quit
VerseTAK, delete `versetak.exe` and give the old file that name. A later version must not remove it
earlier, at its start for example: the 5 seconds only prove that it can wait for its place. And it
must take a file of that name that is still there out of the way when it updates again, because an
update may be chosen within those 10 minutes.

Programs in use also depend on two things outside themselves, which later versions of the site
and of the rules must keep: the board's address with `&v=ov` (`#r=CODE&me=UID&v=ov`) draws the
overlay's page, which the program from 0.2.5 on shows in its own window; and the rules accept
the field `hb` in a slow record, which the program from 0.2.5 on sends.

From 0.2.6 the program and the boards also write a usage record under `/log`, and from 0.2.7 the
program writes a third record for each player, `brief/{uid}`: fourteen fields copied from the slow
record (handle, lvl, hb, st_at, in_game, gs, shard, jn, id, ship, crew, pl, loco, seen; `pl` is
the last name of `place`). Later rules must keep accepting both, with those fields. The boards
listen to all of `brief` and to a slow record only for the people a view shows in detail. Two
things later versions of the site must keep: a player on a program older than 0.2.7 has no brief
record and is found through the list of ids under `roster` (asked for when an op opens and once
a minute; an op that is one squad listens to the whole `roster`); and who a board's own player is,
and who an op may be handed to, is decided on slow records with the whole, fresh list of members,
never on brief records. A brief record can only be written while its slow record exists.

Accounts and orgs outlive every op, so what they are stored as has to stay readable. Later rules
keep `accounts`, `orgs`, `orgnames`, `orgkeys`, `orgjoins` and `orggone`, and the three fields
`org`, `on` and `ot` in an op's `meta`. `orggone` marks the ids of deleted orgs for good, so it is
never cleared. A member line carries `p`, the place in that member's account that names the org;
the rules count memberships by it, so no version writes a member line without it. Later sites
keep the addresses `#account` and `#org=ID&k=KEY`: players share invite links with each other, and
an old one has to lead to its org for as long as its key is the org's.
