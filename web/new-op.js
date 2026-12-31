// Making an op so that none is left behind without an owner, and the names typed for it. No DOM and no Firebase.

export const failure = (reason) => Object.assign(new Error(reason), { reason });

/** What to tell someone when the site has no configuration, the reason "unconfigured". */
export const NOT_SET_UP = "This copy of the site has no hub configured. See the README.";

/** Why the hub could not be reached, from what connecting to it failed with. */
export const notReady = (error) => (error?.reason === "unconfigured" ? "unconfigured" : "unreachable");

/**
 * Makes an op, or fails with a `reason`: "unreachable" (not ready or not answered within `limitMs`), "unconfigured"
 * (`ready` failed with that reason), "refused", or "abandoned" (`signal` was aborted). An op that turns out to have been made after the page gave up is ended again.
 * @param {{ ready: () => Promise, write: () => Promise, end: () => Promise, limitMs: number, signal?: AbortSignal }} steps
 */
export async function makeOp({ ready, write, end, limitMs, signal }) {
  let over = false;     // the caller has its answer
  let timer;
  let stop;
  const gaveUp = new Promise((_, reject) => {
    stop = (reason) => {
      over = true;
      reject(failure(reason));
    };
  });
  const abandon = () => stop("abandoned");
  const making = (async () => {
    await ready().catch((error) => { throw failure(notReady(error)); });
    if (over) return;
    await write().catch(() => { throw failure("refused"); });
    if (over) await end();
    over = true;
  })();
  // Whichever loses the race may still fail; nobody is waiting for it any more.
  making.catch(() => {});
  timer = setTimeout(() => stop("unreachable"), limitMs);
  signal?.addEventListener("abort", abandon);
  if (signal?.aborted) abandon();
  try {
    await Promise.race([making, gaveUp]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abandon);
  }
}

/**
 * The squads as `newOpPlan` wants them, in order across the op, from what was typed per platoon and position
 * (`typed[platoon][squad]`), so that a name stays where it was typed when the counts change.
 */
export function typedSquads(typed, platoons, squadsPerPlatoon) {
  return Array.from({ length: platoons * squadsPerPlatoon }, (_, index) =>
    typed[Math.floor(index / squadsPerPlatoon)]?.[index % squadsPerPlatoon] ?? {});
}
