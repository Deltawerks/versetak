import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { askGcloud, createAsk, createSignIn, findGcloud } from "../sign-in.mjs";
import { startStandIn } from "./stand-in.mjs";

const MINUTE = 60 * 1000;
const fixtures = fileURLToPath(new URL("fixtures", import.meta.url));

test("gcloud.cmd is found on PATH and its answer is the token", async () => {
  // The one found here is a stand-in that prints a fixed word.
  const file = findGcloud(`relative;C:\\no such folder;"${fixtures}"`);
  assert.ok(file?.startsWith(fixtures));
  assert.equal(await askGcloud(file), "stand-in-token");
});

test("without gcloud, or signed out, the trouble says so and nothing more", async () => {
  assert.equal(findGcloud(""), null);
  await assert.rejects(askGcloud(null), { kind: "gcloud-missing" });
  await assert.rejects(askGcloud(`${fixtures}\\no-such.cmd`), { kind: "signed-out" });
});

test("one token serves for 45 minutes, and requests at once share one sign-in", async () => {
  let clock = 0;
  let count = 0;
  const signIn = createSignIn({ now: () => clock, getToken: async () => `token-${count += 1}` });
  assert.deepEqual(await Promise.all([signIn.token(), signIn.token()]), ["token-1", "token-1"]);
  clock = 45 * MINUTE - 1;
  assert.equal(await signIn.token(), "token-1");
  clock = 45 * MINUTE;
  assert.equal(await signIn.token(), "token-2");
});

test("a refused token is replaced once, for all who were refused", async (t) => {
  let count = 0;
  const other = await startStandIn({ ops: null, refuse: (_, token) => (token === "Bearer token-1" ? 401 : 0) });
  t.after(other.stop);
  const signIn = createSignIn({ getToken: async () => `token-${count += 1}` });
  const ask = createAsk({ signIn, who: "The hub" });
  await Promise.all([1, 2, 3].map(() => ask(`${other.address}/ops.json`)));
  assert.equal(count, 2);
});

test("every refusal is one plain line", async (t) => {
  let status = 0;
  const other = await startStandIn({ ops: null, refuse: () => status });
  t.after(other.stop);
  const ask = createAsk({ signIn: createSignIn({ getToken: async () => "secret-token" }), who: "The hub" });
  for (const [answer, kind] of [[401, "refused"], [403, "refused"], [429, "busy"], [503, "no-answer"], [400, "not-taken"], [404, "odd"]]) {
    status = answer;
    await assert.rejects(ask(`${other.address}/ops.json`), (error) => {
      assert.equal(error.kind, kind);
      assert.doesNotMatch(error.message, /secret|127\.0|long text|\n/);
      return true;
    });
  }
});
