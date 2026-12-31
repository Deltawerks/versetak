// The Google sign-in this PC already has. The token stays in this process's memory: it goes into
// the Authorization header of a request and nowhere else.
import { exec } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { Trouble } from "./trouble.mjs";

const RENEW_AFTER_MS = 45 * 60 * 1000;
const ANSWER_WITHIN_MS = 30 * 1000;

/** The full path of gcloud.cmd, or null. */
export function findGcloud(path = process.env.PATH ?? "") {
  const folders = path.split(delimiter).map((folder) => folder.replaceAll('"', "").trim());
  return folders.filter((folder) => isAbsolute(folder))
    .map((folder) => join(folder, "gcloud.cmd"))
    .find((file) => existsSync(file)) ?? null;
}

/** Asks gcloud for a token. A .cmd file only runs through the shell; the path comes from PATH. */
export function askGcloud(file = findGcloud()) {
  if (!file) return Promise.reject(new Trouble("gcloud-missing"));
  return new Promise((resolve, reject) => {
    const child = exec(`"${file}" auth print-access-token`, {
      cwd: dirname(file),
      env: { ...process.env, CLOUDSDK_CORE_DISABLE_PROMPTS: "1" },
      timeout: ANSWER_WITHIN_MS,
      windowsHide: true,
    }, (error, stdout) => {
      const token = stdout.trim();
      if (error?.killed) reject(new Trouble("gcloud-slow"));
      else if (error || !/^[\x21-\x7e]+$/.test(token)) reject(new Trouble("signed-out"));
      else resolve(token);
    });
    child.stdin.end();
  });
}

/** Keeps one token and gets a new one when it is old or was refused. */
export function createSignIn({ getToken = askGcloud, now = Date.now } = {}) {
  let held = null;
  let asking = null;
  const ask = () => {
    asking ??= Promise.resolve().then(getToken)
      .then((token) => {
        held = { token, at: now() };
        return token;
      })
      .finally(() => { asking = null; });
    return asking;
  };
  return {
    token: async () => (held && now() - held.at < RENEW_AFTER_MS ? held.token : ask()),
    /** After a 401: a new token, unless another request has already fetched one. */
    renew: async (refused) => (held && held.token !== refused ? held.token : ask()),
  };
}

/** Returns `ask(url)`, which gets JSON with the sign-in. `who` names the other side in a Trouble. */
export function createAsk({ signIn, who, timeoutMs = 15000 }) {
  const send = async (url, token) => {
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { status: response.status, text: await response.text() };
    } catch {
      throw new Trouble("no-answer", who);
    }
  };
  return async (url) => {
    const token = await signIn.token();
    let answer = await send(url, token);
    if (answer.status === 401) answer = await send(url, await signIn.renew(token));
    if (answer.status === 401 || answer.status === 403) throw new Trouble("refused", who);
    if (answer.status === 400) throw new Trouble("not-taken", who);
    if (answer.status === 429) throw new Trouble("busy", who);
    if (answer.status >= 500) throw new Trouble("no-answer", who);
    if (answer.status !== 200) throw new Trouble("odd", who);
    try {
      return JSON.parse(answer.text);
    } catch {
      throw new Trouble("odd", who);
    }
  };
}
