"use strict";
// The cut of the link (section 15.5) without touching a network setting: a small TCP forwarder on
// the laptop. It listens on the laptop's own tailnet address and port, where the desktop dials, and
// passes the bytes to lemon-host client, which then listens on 127.0.0.1. It reads nothing: the
// channel stays encrypted from host to host. cut() closes it, so that every dial of the desktop is
// refused as on a computer that is away; restore() opens it again.
const fs = require("node:fs");
const net = require("node:net");

/** Whether a program of this computer listens on 127.0.0.1:port (Linux). It does not connect. */
function listening(port) {
  const wanted = "0100007F:" + port.toString(16).toUpperCase().padStart(4, "0");
  return fs
    .readFileSync("/proc/net/tcp", "utf8")
    .split("\n")
    .some((line) => {
      const [, local, , state] = line.trim().split(/\s+/);
      return local === wanted && state === "0A";
    });
}

/** A port of 127.0.0.1 nothing uses now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

class Forwarder {
  constructor({ address, port, peer, inner, log }) {
    Object.assign(this, { address, port, peer, inner, log });
    this.open = false;
    this.server = null;
    this.sockets = new Set();
    this.passed = 0;
    this.bytes = 0;
  }

  start() {
    this.open = true;
    // The desktop dials again every few seconds, also while the link is up, and takes a refused
    // connection as "not waiting for me". So this port is open exactly while the client waits.
    this.timer = setInterval(() => this.sync(), 40);
  }

  sync() {
    const want = this.open && listening(this.inner);
    if (want && !this.server) {
      const server = net.createServer((socket) => this.accept(socket));
      server.on("error", (error) => {
        this.log("the forwarder could not listen: " + error.code);
        if (this.server === server) this.server = null;
      });
      server.listen({ host: this.address, port: this.port, exclusive: true });
      this.server = server;
    } else if (!want && this.server) {
      this.server.close();
      this.server = null;
    }
  }

  accept(socket) {
    // As the product's own listener: only the paired desktop's address.
    if (!this.open || socket.remoteAddress !== this.peer) {
      socket.destroy();
      return;
    }
    const inner = net.connect({ host: "127.0.0.1", port: this.inner });
    this.passed += 1;
    const n = this.passed;
    let first = true;
    for (const [side, from, to] of [
      ["the desktop's", socket, inner],
      ["the client's", inner, socket],
    ]) {
      this.sockets.add(from);
      from.setNoDelay(true);
      from.on("data", (chunk) => (this.bytes += chunk.length));
      from.on("end", () => this.log("connection " + n + ": " + side + " side ended"));
      from.on("error", (error) =>
        this.log("connection " + n + ": " + side + " side failed: " + error.code),
      );
      from.on("close", () => {
        // Which side went first tells a cut of the test from a drop of its own.
        if (first)
          this.log(
            "connection " + n + ": " + side + " side closed first" + (this.open ? "" : ", cut"),
          );
        first = false;
        this.sockets.delete(from);
        to.destroy();
      });
      from.pipe(to);
    }
  }

  cut() {
    this.open = false;
    this.server?.close();
    this.server = null;
    for (const socket of [...this.sockets]) socket.destroy();
  }

  restore() {
    this.open = true;
  }

  stop() {
    clearInterval(this.timer);
    this.cut();
  }
}

module.exports = { Forwarder, freePort };
