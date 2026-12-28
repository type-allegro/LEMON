// A TCP relay on loopback between a host and a client, for the tests that need a network that
// misbehaves. The host dials the relay; the relay connects to the client's listening port.
//
// A connection can be frozen: bytes stop in both directions, and neither side is told that the
// other closed, which is how a silently dead path looks. Replies can also be dropped on their
// own: requests go through and answers vanish. Connections made after that work normally.
//
// The host connects the moment it dials, and the client listens only for a while, so the relay
// waits for the client's port to open (up to 4 s, less than the 6 s handshake) before it gives
// up on a connection. Without that wait, a handshake that fails would make the host sleep 60 s.
import { createConnection, createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { LOOPBACK } from "./tools.mjs";

const PATIENCE = 4000;

export class Relay {
  static async start(target, { port = 0 } = {}) {
    const relay = new Relay(target);
    await new Promise((resolve, reject) => {
      relay.server.once("error", reject);
      relay.server.listen(port, LOOPBACK, resolve);
    });
    relay.port = relay.server.address().port;
    return relay;
  }

  constructor(target) {
    this.target = target;
    this.pairs = new Set();
    this.server = createServer((down) => this.#accept(down));
  }

  async #accept(down) {
    const pair = { down, up: null, frozen: false, dropReplies: false, closed: false };
    this.pairs.add(pair);
    const queued = [];
    // `down` is the host's connection and `up` the client's. What the host writes is replies.
    down.on("data", (data) => {
      if (pair.frozen || pair.dropReplies) return;
      if (pair.up?.writable) pair.up.write(data);
      else queued.push(data);
    });
    const end = () => {
      if (pair.frozen) return;
      pair.closed = true;
      this.pairs.delete(pair);
      pair.up?.destroy();
      down.destroy();
    };
    down.on("close", end);
    down.on("error", end);
    const until = Date.now() + PATIENCE;
    while (!pair.closed && !pair.up) {
      const up = await new Promise((resolve) => {
        const socket = createConnection({ host: LOOPBACK, port: this.target });
        socket.once("connect", () => resolve(socket));
        socket.once("error", () => resolve(null));
      });
      if (up) pair.up = up;
      else if (Date.now() >= until) return end();
      else await delay(40);
    }
    if (pair.closed) return pair.up?.destroy();
    pair.up.setNoDelay(true);
    for (const data of queued) pair.up.write(data);
    pair.up.on("data", (data) => {
      if (!pair.frozen && down.writable) down.write(data);
    });
    pair.up.on("close", end);
    pair.up.on("error", end);
  }

  /** Every connection now open goes silent in both directions. Neither side sees a close. */
  freeze() {
    for (const pair of this.pairs) pair.frozen = true;
  }

  /** Every connection now open still carries requests, but no reply gets back. */
  dropReplies() {
    for (const pair of this.pairs) pair.dropReplies = true;
  }

  async close() {
    for (const pair of this.pairs) {
      pair.frozen = false;
      pair.down.destroy();
      pair.up?.destroy();
    }
    this.pairs.clear();
    await new Promise((resolve) => this.server.close(resolve));
  }
}
