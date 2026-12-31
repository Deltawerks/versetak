// The count of what the page receives: only the database's frames, and every socket works as it did.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { countReceived } from "../received.js";

const DATABASE = "https://stand-in-default-rtdb.firebaseio.com";
const OWN = "wss://stand-in-default-rtdb.firebaseio.com/.ws?v=5";

class StandIn extends EventTarget {
  static OPEN = 1;
  constructor(...args) {
    super();
    this.args = args;
    this.url = String(args[0]);
    this.sent = [];
    this.onmessage = null;
    this.addEventListener("message", (event) => this.onmessage?.(event));
  }
  send(data) { this.sent.push(data); }
  receive(data) { this.dispatchEvent(Object.assign(new Event("message"), { data })); }
}
const pageWith = (databaseURL) => {
  const page = { WebSocket: StandIn };
  return { page, received: countReceived(databaseURL, page) };
};

test("the lengths of text and binary frames are added up, in bytes", () => {
  const { page, received } = pageWith(DATABASE);
  const socket = new page.WebSocket(OWN);
  assert.equal(received(), 0);
  socket.receive("hello");
  assert.equal(received(), 5);
  socket.receive("é€");
  assert.equal(received(), 10, "text counts as it is sent, in UTF-8");
  socket.receive(new ArrayBuffer(7));
  socket.receive(new Blob(["abc"]));
  assert.equal(received(), 20);
  new page.WebSocket(OWN).receive("1234");
  assert.equal(received(), 24, "a second connection goes on from there");
  socket.send("what is sent is not received");
  assert.equal(received(), 24);
});

test("the server that the hub names for the database counts, and no other address does", () => {
  const { page, received } = pageWith(DATABASE);
  const after = (address) => {
    const before = received();
    new page.WebSocket(address).receive("12345");
    return received() - before;
  };
  assert.equal(after("wss://s-usc1c-nss-2000.firebaseio.com/.ws?v=5&ns=stand-in-default-rtdb"), 5);
  for (const other of [
    "wss://s-usc1c-nss-2000.firebaseio.com/.ws?v=5&ns=another-default-rtdb", "wss://s-usc1c-nss-2000.firebaseio.com/.ws?v=5",
    "wss://example.test/.ws?ns=stand-in-default-rtdb", "wss://another-default-rtdb.firebaseio.com/.ws?v=5", "ws://127.0.0.1:9/",
  ]) assert.equal(after(other), 0, other);

  const region = pageWith("https://stand-in.europe-west1.firebasedatabase.app/");
  new region.page.WebSocket("wss://s-gke-euw1-1.europe-west1.firebasedatabase.app/.ws?ns=stand-in").receive("12345");
  assert.equal(region.received(), 5);
});

test("a socket is the browser's own: its class, what it was made with, its handlers and its events", () => {
  const { page } = pageWith(DATABASE);
  assert.deepEqual([page.WebSocket.OPEN, page.WebSocket.name, page.WebSocket.prototype], [1, "StandIn", StandIn.prototype]);
  const options = {};
  const socket = new page.WebSocket(OWN, [], options);
  assert.ok(socket instanceof StandIn && socket instanceof page.WebSocket);
  assert.equal(Object.getPrototypeOf(socket), StandIn.prototype);
  assert.deepEqual(socket.args, [OWN, [], options]);
  assert.equal(socket.args[2], options);
  const heard = [];
  socket.onmessage = ({ data }) => heard.push(data);
  socket.receive("a");
  socket.receive("b");
  assert.deepEqual(heard, ["a", "b"]);
  assert.throws(() => page.WebSocket(OWN), TypeError, "it is still a class");
});

test("without a database's address, or in a browser without WebSocket, nothing changes and nothing is counted", () => {
  for (const address of [undefined, "", "no address"]) {
    const { page, received } = pageWith(address);
    assert.deepEqual([page.WebSocket, received()], [StandIn, 0]);
  }
  const page = {};
  assert.equal(countReceived(DATABASE, page)(), 0);
  assert.deepEqual(page, {});
});

test("a real WebSocket still connects, sends, receives and closes", async (t) => {
  // A server of this test's own, on this PC only: it answers whatever comes with two frames and closes.
  const server = createServer();
  let line = null;
  server.on("upgrade", (request, socket) => {
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    line = socket;
    socket.on("error", () => {});
    socket.once("data", () => socket.end(Buffer.from([0x81, 5, ...Buffer.from("hello"), 0x82, 3, 1, 2, 3, 0x88, 2, 0x03, 0xe8])));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { line?.destroy(); server.close(); });
  const address = `127.0.0.1:${server.address().port}`;
  const page = { WebSocket };
  const received = countReceived(`http://${address}`, page);
  const socket = new page.WebSocket(`ws://${address}/`);
  const heard = [];
  await new Promise((resolve, reject) => {
    socket.onopen = () => socket.send("hi");
    socket.onmessage = ({ data }) => heard.push(typeof data === "string" ? data : data.size);
    socket.onerror = reject;
    socket.onclose = resolve;
  });
  assert.ok(socket instanceof WebSocket);
  assert.deepEqual([heard, received(), socket.readyState], [["hello", 3], 8, page.WebSocket.CLOSED]);
});
