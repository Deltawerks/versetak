// Builds the site into the folder given as the first argument. With `--require-config` after it, only when there is a
// web/config.js. Build-Site.ps1 is what a person runs.
import { build } from "esbuild";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const NOTICE = "/*! VerseTAK (c) 2026 DeltaWerks LLC. All rights reserved. Not open source: https://github.com/Deltawerks/versetak/blob/main/LICENSE */";

const web = fileURLToPath(new URL("../web", import.meta.url));
const out = resolve(process.argv[2]);

function refuse(why) {
  console.error(why);
  process.exit(1);
}

const holds = (folder, path) => `${path}${sep}`.toLowerCase().startsWith(`${folder}${sep}`.replace(/[\\/]+$/, sep).toLowerCase());
/** Whether the folder holds a site that this script built: its app.js begins with the notice. */
function isEarlierBuild(folder) {
  try {
    return readFileSync(join(folder, "app.js"), "utf8").split("\n")[0] === NOTICE;
  } catch {
    return false;
  }
}
// The folder is emptied, so it must not be one that has the source in it, is part of it, or holds anything but a build.
if (holds(out, web) || holds(web, out)) refuse(`The site cannot be built into ${out}: the source would be deleted.`);
if (existsSync(out) && readdirSync(out).length && !isEarlierBuild(out)) {
  refuse(`The site cannot be built into ${out}: it holds files that are not an earlier build, and they would be deleted.`);
}
const config = join(web, "config.js");
if (process.argv[3] === "--require-config" && !existsSync(config)) {
  refuse("web/config.js is missing: a deploy without it would put a site without a hub online.");
}

// What is at the top of web/ is copied, bundled or left out on purpose. Anything else would be missing without a word.
const FOLDERS = ["css", "img", "sounds", "tests", "views"];
const PAGES = ["index.html", "how.html", "start.html", "faq.html"];
const FILES = [...PAGES, "favicon.ico", "tokens.css"];
for (const entry of readdirSync(web, { withFileTypes: true })) {
  // As everywhere in the site, a name that begins with a dot is not deployed.
  if (entry.name.startsWith(".")) continue;
  const known = entry.isDirectory() ? FOLDERS.includes(entry.name) : FILES.includes(entry.name) || entry.name.endsWith(".js");
  if (!known) refuse(`web/${entry.name} is not part of the build: add it to tools/build-site.mjs.`);
}

/** The files in a folder of the site and in the folders inside it, without any whose name begins with a dot. */
const filesIn = (folder) => readdirSync(join(web, folder), { withFileTypes: true })
  .filter((entry) => !entry.name.startsWith("."))
  .flatMap((entry) => (entry.isDirectory() ? filesIn(`${folder}/${entry.name}`) : [`${folder}/${entry.name}`]));

const common = {
  absWorkingDir: web,
  outdir: out,
  write: false,
  minify: true,
  // Minifying never writes newer syntax than these know.
  target: ["es2022", "chrome105", "edge105", "firefox105", "safari15.4"],
  charset: "utf8",
  legalComments: "none",
  tsconfigRaw: {},
  logLevel: "warning",
};
const results = await Promise.all([
  // The hub's configuration stays a file of its own, which a copy of the site may lack.
  build({ ...common, entryPoints: ["app.js"], bundle: true, format: "esm", external: ["./config.js"], banner: { js: NOTICE }, metafile: true }),
  build({ ...common, entryPoints: ["tokens.css", ...filesIn("css")], outbase: web }),
  // Runs before the page is drawn, and so cannot be in the bundle, which is a module.
  build({ ...common, entryPoints: ["first.js"] }),
]).catch((error) => {
  // esbuild has printed what is wrong with the source, but not why it could not run at all.
  if (!error.errors?.length) console.error(error.message);
  process.exit(1);
});
if (results.some(({ warnings }) => warnings.length)) process.exit(1);

// A script that is not in the bundle would be missing without a word as well.
const SCRIPTS = ["config.js", "config.example.js", "first.js"];
const { inputs } = results[0].metafile;
for (const name of readdirSync(web)) {
  if (name.startsWith(".") || !name.endsWith(".js") || SCRIPTS.includes(name) || Object.hasOwn(inputs, name)) continue;
  refuse(`web/${name} would not be deployed: nothing that app.js loads imports it.`);
}

const files = new Map();
for (const { path, contents } of results.flatMap(({ outputFiles }) => outputFiles)) {
  files.set(relative(out, path).replaceAll(sep, "/"), contents);
}
for (const name of PAGES) files.set(name, Buffer.from(readFileSync(join(web, name), "utf8").replace(/<!--[\s\S]*?-->/g, "")));
for (const name of ["favicon.ico", ...filesIn("img"), ...filesIn("sounds")]) files.set(name, readFileSync(join(web, name)));
if (existsSync(config)) files.set("config.js", readFileSync(config));

mkdirSync(out, { recursive: true });
// app.js is what marks the folder as a build. It goes last, so that a folder that could be emptied only in part is not
// refused the next time.
const earlier = readdirSync(out).filter((name) => name !== "app.js");
if (existsSync(join(out, "app.js"))) earlier.push("app.js");
for (const name of earlier) rmSync(join(out, name), { recursive: true });
let total = 0;
for (const name of [...files.keys()].sort()) {
  const contents = files.get(name);
  mkdirSync(dirname(join(out, name)), { recursive: true });
  writeFileSync(join(out, name), contents);
  total += contents.length;
  console.log(`${String(contents.length).padStart(9)} ${name}`);
}
console.log(`${String(total).padStart(9)} bytes in ${files.size} files`);
