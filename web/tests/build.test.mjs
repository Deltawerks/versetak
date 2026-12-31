// The one test that builds: it runs tools/Build-Site.ps1 in a temporary copy of the project and reads the files it writes.
// The copy never holds this PC's own config.js; the one test that needs such a file writes a stand-in.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT = fileURLToPath(new URL("../../", import.meta.url));
const BANNER = "/*! VerseTAK (c) 2026 DeltaWerks LLC. All rights reserved. Not open source: https://github.com/Deltawerks/versetak/blob/main/LICENSE */";
const FIREBASE = "https://www.gstatic.com/firebasejs/";
const STAND_IN = "// A stand-in.\nexport const firebaseConfig = { projectId: \"stand-in\" };\n";
const SHEETS = ["css/account.css", "css/base.css", "css/dialogs.css", "css/echelon.css", "css/fleet.css", "css/landing.css", "css/org-page.css", "css/overlay.css", "css/pages.css", "css/shell.css", "css/squad.css", "tokens.css"];

/** The pages that are only read: they load no part of the board. */
const PLAIN = ["how.html", "start.html", "faq.html"];
const PAGES = ["index.html", ...PLAIN];
/** The one place of the app that every page's header leads to. */
const ACCOUNT = "./#account";
const DEMO = "./#demo=platoon";
const GITHUB = "https://github.com/Deltawerks/versetak";
/** The only addresses outside the site that a plain page links to. */
const OUTSIDE = [
  GITHUB, `${GITHUB}/releases/latest`, `${GITHUB}/issues`, `${GITHUB}/blob/main/docs/guide.md`,
  `${GITHUB}/blob/main/docs/guide.md#if-something-does-not-work`,
  `${GITHUB}#what-it-shares-and-what-it-does-not`, `${GITHUB}#if-norton-or-another-antivirus-blocks-it`, `${GITHUB}#accounts-and-orgs`,
];

const KEEPS = "An account is optional. It keeps your sign-in, your callsign, the orgs you are in, and one line for each op you shared your status in from a browser where you were signed in: its name and size, the org it was run for, your unit, your role and what you led, and when. No other player sees those lines. Members of an org you are in see your callsign, your role there, when you joined, and the org's record of every op run for it, which lists everyone the holder's board saw in the op. That record keeps the op's name and size, when it was, the last owner or officer who held it, and each player's callsign, the id VerseTAK made for them (the same from op to op), unit, role, what they led and for how long, and which member of the org they are, if any. Whoever runs the hub can see all of it, including your sign-in address and, for a Google sign-in, the name and picture on that Google account. Of the game, an account keeps only your callsign. An org's record of an op also keeps, from its debrief, how often each player went down, died and came back up, how long they were down, and each squad's contracts, by the title the game gives them, with how far each one got and whether it was quit or failed. Neither keeps health numbers, where you were or what you flew, but the title of a contract in an org's record can name a place. You can delete your account here at any time, unless you own an org: hand it over or delete it first. After that, an org still keeps its records of the ops you were in, and your callsign on its removed list if you were removed.";

let root;
let copy;
/** The build without a config.js, and a second one with the stand-in into a folder that held an earlier build. */
let bare;
let configured;

const build = (out, ...more) => spawnSync("pwsh", ["-NoProfile", "-File", join(copy, "tools/Build-Site.ps1"), "-Out", out, ...more], { encoding: "utf8" });
const filesIn = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => relative(folder, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
  .sort();
const text = (folder, name) => readFileSync(join(folder, name), "utf8");
/** Every file of a folder with what is in it. */
const contentOf = (folder) => filesIn(folder).map((name) => [name, readFileSync(join(folder, name), "base64")]);

/** Pictures and sounds: whatever the source has, but for names that begin with a dot. */
const COPIED = ["favicon.ico", ...["img", "sounds"].flatMap((folder) => filesIn(join(PROJECT, "web", folder)).map((name) => `${folder}/${name}`))]
  .filter((name) => !/(^|\/)\./.test(name));
/** One in a folder of its own, which only the copy has. */
const DEEP = "img/icons/deep.png";
const EXPECTED = ["app.js", "first.js", ...PAGES, DEEP, ...SHEETS, ...COPIED].sort();

before(() => {
  assert.ok(existsSync(join(PROJECT, "node_modules/esbuild")), "esbuild is not installed: run `npm ci` in the project folder");
  // In the project's ignored `target` and not in the system's temporary folder: esbuild lists every folder above the source,
  // which takes seconds where that folder holds very many files.
  mkdirSync(join(PROJECT, "target"), { recursive: true });
  root = mkdtempSync(join(PROJECT, "target/site-build-test-"));
  copy = join(root, "project");
  const ownConfig = join(PROJECT, "web", "config.js");
  for (const part of ["package.json", "tools", "node_modules", "web"]) {
    cpSync(join(PROJECT, part), join(copy, part), { recursive: true, filter: (from) => from !== ownConfig });
  }
  // Files that must not be deployed.
  writeFileSync(join(copy, "web/.hidden"), "hidden");
  writeFileSync(join(copy, "web/img/.hidden"), "hidden");
  mkdirSync(join(copy, "web/img/.folder"), { recursive: true });
  writeFileSync(join(copy, "web/img/.folder/picture.png"), "hidden");
  mkdirSync(join(copy, "web/img/icons"), { recursive: true });
  writeFileSync(join(copy, "web", DEEP), "a picture");

  bare = { out: join(root, "bare") };
  bare.run = build(bare.out);
  bare.content = contentOf(bare.out);
  bare.refused = build(bare.out, "-RequireConfig");

  writeFileSync(join(copy, "web/config.js"), STAND_IN);
  configured = { out: join(root, "configured") };
  mkdirSync(join(configured.out, "old"), { recursive: true });
  writeFileSync(join(configured.out, "app.js"), `${BANNER}\nan earlier build`);
  writeFileSync(join(configured.out, "old/left-over.js"), "left over");
  configured.run = build(configured.out, "-RequireConfig");

  for (const { run } of [bare, configured]) assert.equal(run.status, 0, `${run.error ?? ""}${run.stdout}${run.stderr}`);
});

after(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

test("the build holds exactly the files of the site, config.js only when there is one, and nothing of an earlier build", () => {
  assert.deepEqual(filesIn(bare.out), EXPECTED);
  assert.deepEqual(filesIn(configured.out), [...EXPECTED, "config.js"].sort());
  assert.equal(text(configured.out, "config.js"), STAND_IN);
});

test("the build prints a line for every file and the total last", () => {
  const lines = bare.run.stdout.trimEnd().split(/\r?\n/);
  assert.equal(lines.length, EXPECTED.length + 1);
  for (const name of EXPECTED) assert.equal(lines.slice(0, -1).filter((line) => line.endsWith(` ${name}`)).length, 1, name);
  const total = EXPECTED.reduce((sum, name) => sum + readFileSync(join(bare.out, name)).length, 0);
  assert.equal(lines.at(-1).replace(/\D+/g, " ").trim(), `${total} ${EXPECTED.length}`);
});

test("the bundle begins with the notice, has no source map and is a module", () => {
  const bundle = text(bare.out, "app.js");
  assert.equal(bundle.split("\n")[0], BANNER);
  assert.ok(!bundle.includes("sourceMappingURL"));
  const module = join(root, "app.mjs");
  writeFileSync(module, bundle);
  const check = spawnSync(process.execPath, ["--check", module], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
});

test("no comment of the source is in the build", () => {
  const web = join(copy, "web");
  const comments = filesIn(web)
    .filter((name) => /\.(js|css)$/.test(name) && !name.startsWith("tests/") && name !== "config.js")
    .flatMap((name) => text(web, name).split(/\r?\n/))
    .map((line) => line.trim())
    .filter((line) => /^(\/\/|\/\*|\*)/.test(line) && line.length >= 24)
    // Without its marks, so that a comment that was only wrapped differently is found as well.
    .map((line) => line.replace(/^(\/\/+|\/\*+|\*)\s*/, "").replace(/\s*\*\/$/, ""));
  assert.ok(comments.length > 100, "the source has comments to look for");
  for (const name of ["app.js", ...SHEETS]) {
    const built = text(bare.out, name);
    assert.deepEqual(comments.filter((comment) => built.includes(comment)), [], name);
  }
  for (const name of SHEETS) assert.ok(!text(bare.out, name).includes("/*"), name);
});

test("the hub's configuration and the Firebase library are still loaded at run time, and nothing else is", () => {
  for (const { out } of [bare, configured]) {
    const bundle = text(out, "app.js");
    assert.ok(bundle.includes(FIREBASE));
    const relatives = [...bundle.matchAll(/\b(?:import|from)\s*\(?\s*(["'`])(\.{0,2}\/[^"'`]*)\1/g)].map((match) => match[2]);
    assert.deepEqual(relatives, ["./config.js"]);
    assert.match(bundle, /new URL\(["'`]config\.js["'`],\s*import\.meta\.url\)/);
    assert.ok(!bundle.includes("stand-in"), "the configuration is not in the bundle");
  }
});

test("the usage log and the count of what is received are in the bundle", () => {
  const bundle = text(bare.out, "app.js");
  for (const part of ["log/${", "PERMISSION_DENIED", "new Proxy("]) assert.ok(bundle.includes(part), part);
});

test("the style sheets and the bundle are smaller than their source", () => {
  for (const name of SHEETS) {
    const built = text(bare.out, name);
    assert.ok(built.length > 0 && built.length < text(join(copy, "web"), name).length, name);
  }
  assert.ok(text(bare.out, "app.js").split("\n").length < 100, "the bundle is not laid out in lines");
});

test("the pages lose their comments and nothing else", () => {
  assert.ok(text(join(copy, "web"), "index.html").includes("<!--"));
  for (const name of PAGES) {
    const built = text(bare.out, name);
    assert.ok(!built.includes("<!--") && !built.includes("-->"), name);
    assert.equal(built, text(join(copy, "web"), name).replace(/<!--[\s\S]*?-->/g, ""), name);
  }
});

test("everything the pages refer to is in the build", () => {
  for (const name of PAGES) {
    const addresses = [...text(bare.out, name).matchAll(/\s(?:href|src|srcset)="([^"]*)"/g)]
      .map((match) => match[1])
      .filter((address) => !/^(#|[a-z]+:)/.test(address))
      // A place in a page is there when the page is.
      .map((address) => address.replace(/#.*$/, ""));
    assert.equal(addresses.includes("app.js"), name === "index.html", name);
    assert.ok(addresses.includes("img/splash-1200.webp"), name);
    assert.deepEqual(addresses.filter((address) => !existsSync(join(bare.out, address))), [], name);
  }
});

test("the one script that runs before the page is drawn is a file of its own, no module, and ahead of every style sheet; no page has a script in it", () => {
  for (const name of PAGES) for (const [, attributes, inside] of text(bare.out, name).matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
    assert.equal(inside, "", name);
    assert.ok([' src="first.js"', ' type="module" src="app.js"'].includes(attributes), attributes);
  }
  const page = text(bare.out, "index.html");
  assert.ok(page.indexOf('src="first.js"') < page.indexOf('rel="stylesheet"'));
  const run = (hash) => {
    const document = { documentElement: { dataset: {} } };
    new Function("location", "document", text(bare.out, "first.js"))({ hash }, document);
    return document.documentElement.dataset.screen;
  };
  assert.deepEqual(["#r=K7QM2XPA9RTD&me=x&v=ov", "#r=K7QM2XPA9RTD", ""].map(run), ["overlay", undefined, undefined]);
});

test("the plain pages load no part of the board and nothing of the hub", () => {
  for (const name of PLAIN) {
    const page = text(bare.out, name);
    // No script at all: neither an element, nor one loaded ahead, nor one in an attribute.
    assert.doesNotMatch(page, /<script|modulepreload|<iframe|javascript:|\son[a-z]+\s*=/i, name);
    assert.doesNotMatch(page, /\.m?js\b|firebase|www\.gstatic/i, name);
  }
});

test("every link of a plain page leads to a page of the site or to an address it is meant to have", () => {
  const used = new Set();
  for (const name of PLAIN) {
    const links = [...text(bare.out, name).matchAll(/<a\s[^>]*?href="([^"]*)"/g)].map((match) => match[1]);
    for (const page of [...PLAIN, "./", ACCOUNT]) assert.ok(links.includes(page), `${name} leads to ${page}`);
    for (const link of links) {
      if (OUTSIDE.includes(link)) used.add(link);
      else assert.ok(PLAIN.includes(link) || ["./", ACCOUNT, DEMO].includes(link), `${name}: ${link}`);
    }
  }
  assert.deepEqual([...used].sort(), [...OUTSIDE].sort());
});

test("the start page leads to the three plain pages and to the account from its header band", () => {
  const band = text(bare.out, "index.html").match(/<header class="band">[\s\S]*?<\/header>/)[0];
  assert.deepEqual([...band.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((match) => [match[1], match[2]]),
    [["how.html", "HOW IT WORKS"], ["start.html", "GET STARTED"], ["faq.html", "FAQ"], ["#account", "PROFILE"]]);
});

test("every plain page's header ends with PROFILE", () => {
  for (const name of PLAIN) assert.match(text(bare.out, name), /<a href="\.\/#account">PROFILE<\/a>\s*<\/nav>/, name);
});

test("the account page says word for word what an account keeps, closed until it is pressed", () => {
  const page = text(bare.out, "index.html");
  assert.ok(page.includes(KEEPS));
  assert.match(page, /<details class="account-keeps">\s*<summary>What an account keeps<\/summary>/);
});

test("every page has a title and a description of its own, and the beta label once", () => {
  const heads = PAGES.map((name) => {
    const page = text(bare.out, name);
    assert.equal(page.match(/<span class="beta">BETA<\/span>/g)?.length, 1, name);
    return [page.match(/<title>([^<]+)<\/title>/)[1], page.match(/<meta name="description" content="([^"]+)">/)[1]];
  });
  for (const part of [0, 1]) assert.equal(new Set(heads.map((head) => head[part])).size, PAGES.length);
});

test("no page says more about money than that VerseTAK is free", () => {
  for (const name of PAGES) {
    const words = text(bare.out, name).replace(/<[^>]*>/g, "").replace(/&nbsp;|\s+/g, " ").toLowerCase();
    for (const phrase of ["free while", "stay free", "no cost", "at no charge"]) assert.ok(!words.includes(phrase), `${name}: ${phrase}`);
  }
});

test("pictures and sounds are copied as they are", () => {
  for (const name of COPIED) {
    assert.ok(readFileSync(join(bare.out, name)).equals(readFileSync(join(copy, "web", name))), name);
  }
});

test("two builds are byte for byte the same", () => {
  for (const name of EXPECTED) {
    assert.ok(readFileSync(join(bare.out, name)).equals(readFileSync(join(configured.out, name))), name);
  }
});

test("-RequireConfig fails without config.js, says why and leaves the earlier build", () => {
  assert.notEqual(bare.refused.status, 0);
  const said = bare.refused.stdout + bare.refused.stderr;
  assert.equal(said.trim(), "web/config.js is missing: a deploy without it would put a site without a hub online.");
  assert.deepEqual(contentOf(bare.out), bare.content);
});

test("an error or a warning of esbuild fails the build and leaves the earlier one as it was", () => {
  const out = join(root, "kept");
  cpSync(bare.out, out, { recursive: true });
  const earlier = contentOf(out);
  for (const [name, faulty, report] of [
    ["app.js", "\nconst = ;\n", /ERROR/],
    ["app.js", "\nconsole.log({ twice: 1, twice: 2 });\n", /WARNING/],
    ["css/base.css", "\nbody { colr: red; }\n", /WARNING/],
  ]) {
    const path = join(copy, "web", name);
    const source = readFileSync(path);
    writeFileSync(path, source + faulty);
    const run = build(out);
    writeFileSync(path, source);
    assert.notEqual(run.status, 0, faulty);
    assert.match(run.stdout + run.stderr, report);
    assert.deepEqual(contentOf(out), earlier, faulty);
  }
});

test("a file or folder at the top of web/ that the build does not know fails it and leaves the earlier one as it was", () => {
  const out = join(root, "unknown");
  cpSync(bare.out, out, { recursive: true });
  const earlier = contentOf(out);
  // The last two have a known name or ending, but are a folder where a file is known, or the other way round.
  for (const [name, isFolder] of [["fonts", true], ["manifest.json", false], ["old.js", true], ["views", false]]) {
    const path = join(copy, "web", name);
    const aside = join(root, "aside");
    if (existsSync(path)) renameSync(path, aside);
    if (isFolder) mkdirSync(path);
    else writeFileSync(path, "new");
    const run = build(out);
    rmSync(path, { recursive: true });
    if (existsSync(aside)) renameSync(aside, path);
    assert.notEqual(run.status, 0, name);
    assert.equal((run.stdout + run.stderr).trim(), `web/${name} is not part of the build: add it to tools/build-site.mjs.`);
    assert.deepEqual(contentOf(out), earlier, name);
  }
});

test("a script at the top of web/ that the site does not load fails the build and leaves the earlier one as it was", () => {
  const out = join(root, "unused");
  cpSync(bare.out, out, { recursive: true });
  const earlier = contentOf(out);
  const path = join(copy, "web/unused.js");
  writeFileSync(path, "export const unused = 1;\n");
  const run = build(out);
  rmSync(path);
  assert.notEqual(run.status, 0);
  assert.equal((run.stdout + run.stderr).trim(), "web/unused.js would not be deployed: nothing that app.js loads imports it.");
  assert.deepEqual(contentOf(out), earlier);
});

test("an esbuild that cannot run fails the build, which says so and leaves the earlier one as it was", () => {
  const out = join(root, "stopped");
  cpSync(bare.out, out, { recursive: true });
  const earlier = contentOf(out);
  // The variable is esbuild's own, for a program to run in place of the one it installed. Node.js ends at once here,
  // because it does not know the options that esbuild gives.
  process.env.ESBUILD_BINARY_PATH = process.execPath;
  const run = build(out);
  delete process.env.ESBUILD_BINARY_PATH;
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /^The service (was stopped|is no longer running)/m);
  assert.deepEqual(contentOf(out), earlier);
});

// Only Windows refuses to delete a folder that a program runs in.
test("a folder that could be emptied only in part is built into again", { skip: process.platform !== "win32" }, async () => {
  const out = join(root, "partly");
  cpSync(configured.out, out, { recursive: true });
  const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: join(out, "sounds"), stdio: "ignore" });
  const ended = once(holder, "exit");
  let run;
  try {
    run = build(out);
  } finally {
    holder.kill();
    await ended;
  }
  assert.notEqual(run.status, 0);
  assert.ok(!existsSync(join(out, "css")), "a part of the earlier build is gone");
  const again = build(out);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.deepEqual(contentOf(out), contentOf(configured.out));
});

test("a folder with files that are no earlier build is refused and stays as it was", () => {
  const out = join(root, "other");
  mkdirSync(join(out, "deep"), { recursive: true });
  writeFileSync(join(out, "deep/notes.md"), "notes");
  // Without an app.js, and with one that is not ours.
  for (const own of [null, "console.log(1);\n", `// mine\n${BANNER}\n`]) {
    if (own) writeFileSync(join(out, "app.js"), own);
    const before = contentOf(out);
    const run = build(out);
    assert.notEqual(run.status, 0);
    assert.equal((run.stdout + run.stderr).trim().split("\n").length, 1, "one line");
    assert.deepEqual(contentOf(out), before);
  }
});

test("an empty folder is built into", () => {
  const out = join(root, "empty");
  mkdirSync(out);
  assert.equal(build(out).status, 0);
  assert.ok(existsSync(join(out, "app.js")));
});

test("a folder that holds the source, or is part of it, is not emptied", () => {
  // The copy is the source here, so a mistake would cost nothing.
  const web = join(copy, "web");
  const source = filesIn(web);
  for (const out of [root, copy, web, join(web, "css")]) {
    assert.notEqual(build(out).status, 0, out);
    assert.deepEqual(filesIn(web), source, out);
  }
});
