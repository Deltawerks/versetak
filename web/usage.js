// The usage log: one small record on the hub for each op that this page opens, of when, for how long and how much was received.
// Only the hub's owner can read it. Nothing of it shows on the page, and whatever goes wrong with it is dropped without a word.

/** How often a record is brought up to date. */
export const TURN_MS = 5 * 60_000;
/** What a site's record says instead of a program's version. */
const VERSION = "web";
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const newId = () => Array.from(crypto.getRandomValues(new Uint32Array(20)), (value) => ALPHABET[value % ALPHABET.length]).join("");
/** What the hub takes as a player's id. An address can hold others. */
const PLAYER = /^[A-Za-z0-9]{1,128}$/;

/**
 * The usage log of this page.
 * @param {{ uid: () => string, stamp: () => *, received: () => number, write: (path: string, fields: object) => Promise<void> }} hub
 * `uid`: this page's own id. `stamp`: what stands for the server's time in a write. `received`: the bytes since the page's start.
 * Each is asked for only once an op has been heard
 * @returns {(kind: "b"|"o", op: string, player: () => string|null) => { heard: (raw: object) => void, stop: () => void }} begins the
 * session of a board or an overlay. `player`: whom it shows as you, null while it knows nobody; the first one stays in the record.
 * `heard`: takes the raw op whenever the view has been told it; the first with an op in it makes the record, and one that has ended
 * ends the session. `stop`: the view closes
 */
export function usageLog({ uid, stamp, received, write }) {
  let logged = 0; // the bytes that are in the records of the sessions before: no byte is in two

  return function session(kind, op, player) {
    const path = `log/${newId()}`;
    const from = logged;
    const left = new AbortController(); // takes the listeners away
    let timer = null;
    let made = false;
    let mine = null; // the player, once known
    let named = false; // the record has the player
    let writing = false; // without a connection a write waits, and a second one would only wait behind it
    let over = false;

    function meet() {
      const uid = mine ?? player();
      if (PLAYER.test(uid ?? "")) mine = uid;
    }

    async function tell() {
      if (over || writing) return;
      writing = true;
      try {
        meet();
        logged = received();
        const names = Boolean(mine) && !named;
        const news = { ...(names && { m: mine }), t1: stamp(), rx: logged - from };
        await write(path, made ? news : { u: uid(), k: kind, op, v: VERSION, t0: stamp(), ...news });
        made = true;
        named ||= names;
      } catch (error) {
        if (error?.code === "PERMISSION_DENIED") end();
      } finally {
        writing = false;
      }
    }

    function begin() {
      timer = setInterval(tell, TURN_MS);
      document.addEventListener("visibilitychange", () => { if (document.hidden) tell(); }, { signal: left.signal });
      addEventListener("pagehide", tell, { signal: left.signal });
      tell();
    }

    function end() {
      over = true;
      clearInterval(timer);
      left.abort();
    }

    function stop() {
      if (timer !== null) tell();
      end();
    }

    return {
      heard(raw) {
        if (over) return;
        if (raw.ended) stop();
        else if (raw.meta && timer === null) begin();
        else meet();
      },
      stop,
    };
  };
}
