// Serves the site's own page, styles and code with a stand-in for the hub in place of store.js, so that every view of accounts and
// orgs can be looked at with made-up data. It is not part of the site: the build copies nothing from tests/.
//   node web/tests/preview/serve.mjs PORT     then http://127.0.0.1:PORT/?as=STATE#account, with the states of store.js beside this
// It answers this PC only, and never gives out the hub's configuration.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../../", import.meta.url));
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon", ".mp3": "audio/mpeg",
};
const MAP = `<script type="importmap">{"imports":{"/store.js":"/tests/preview/store.js"}}</script>`;

createServer(async ({ url }, answer) => {
  try {
    const name = decodeURIComponent(new URL(url, "http://127.0.0.1").pathname).slice(1) || "index.html";
    const file = resolve(web, name);
    if (!file.startsWith(resolve(web) + sep) || /(^|\/)(\.|config\.js$)/i.test(name) || !TYPES[extname(file)]) throw new Error("not served");
    let body = await readFile(file);
    if (name === "index.html") body = body.toString("utf8").replace("<head>", `<head>${MAP}`);
    answer.writeHead(200, { "Content-Type": TYPES[extname(file)], "Cache-Control": "no-store" }).end(body);
  } catch {
    answer.writeHead(404).end();
  }
}).listen(Number(process.argv[2]), "127.0.0.1");
