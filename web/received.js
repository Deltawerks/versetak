// How much this page receives from the hub, in bytes: the length of every frame that comes in on a WebSocket to the database.
// Nothing else about a frame is looked at, and nothing of it is kept.

const encoder = new TextEncoder();
/** A text frame counts as it was sent, in UTF-8. */
const lengthOf = (data) => (typeof data === "string" ? encoder.encode(data).length : data.size ?? data.byteLength);

/** The last two labels of a host's name. */
const siteOf = (host) => host.split(".").slice(-2).join(".");

/** The host in an address, or null when it is none. */
function hostIn(address) {
  try {
    return new URL(address).hostname;
  } catch {
    return null;
  }
}

/**
 * Whether a socket's address is the database's. After the first contact the hub names the server that has the database, and the
 * library goes to that one from then on, with the database's name as `ns` in the address.
 */
function isDatabase(address, database) {
  const { hostname, searchParams } = new URL(address);
  return hostname === database || (searchParams.get("ns") === database.split(".")[0] && siteOf(hostname) === siteOf(database));
}

/**
 * Counts from now on. It has to run before the hub's library is loaded, as that takes its WebSocket once, when it loads. The
 * sockets are the browser's own, with one more listener on those to the database.
 * @param {string|undefined} databaseURL as in the hub's configuration; without one nothing is counted
 * @returns {() => number} the bytes so far
 */
export function countReceived(databaseURL, page = globalThis) {
  let bytes = 0;
  const database = hostIn(databaseURL);
  if (database && page.WebSocket) {
    try {
      page.WebSocket = new Proxy(page.WebSocket, {
        construct(target, args, made) {
          const socket = Reflect.construct(target, args, made);
          if (isDatabase(socket.url, database)) socket.addEventListener("message", ({ data }) => { bytes += lengthOf(data); });
          return socket;
        },
      });
    } catch {
      // A browser that does not let its WebSocket be replaced: the board matters more than the count.
    }
  }
  return () => bytes;
}
