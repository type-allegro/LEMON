// A `lemonade-host client` child that reports how it ended: its exit code, its signal, what it wrote
// to stdout and what it wrote to stderr. tests/host.mjs has a Client that hides these, and it
// cannot pass --host, so the remote tests use this one. It never calls a model.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { binary, childEnv } from "./tools.mjs";

export class RemoteClient {
  /** `host` is a label or ref (`--host`). `link` is a profile path (`--link`). Neither: the local host. */
  constructor(root, { host, link, env } = {}) {
    const args = ["client", "--root", root];
    if (host) args.push("--host", host);
    if (link) args.push("--link", link);
    this.args = args;
    this.child = spawn(binary, args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: childEnv(env),
    });
    this.startedAt = Date.now();
    this.stdout = "";
    this.stderr = "";
    this.pending = new Map();
    this.exited = false;
    this.child.stdin.on("error", () => {});
    this.child.stderr.on("data", (data) => {
      this.stderr = (this.stderr + data).slice(-4096);
    });
    this.child.stdout.on("data", (data) => {
      this.stdout = (this.stdout + data).slice(-65536);
    });
    createInterface({ input: this.child.stdout }).on("line", (line) => this.#reply(line));
    /** Resolves with `{code, signal}` once the process has ended. */
    this.exit = new Promise((resolve) => {
      this.child.once("close", (code, signal) => {
        this.exited = true;
        for (const call of this.pending.values()) {
          clearTimeout(call.timer);
          call.reject(new Error(this.stderr.trim() || "The client ended"));
        }
        this.pending.clear();
        resolve({ code, signal });
      });
      this.child.once("error", () => this.child.emit("close", null, null));
    });
  }

  #reply(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const call = this.pending.get(message.id);
    if (!call) return;
    this.pending.delete(message.id);
    clearTimeout(call.timer);
    if (message.error) {
      const error = new Error(message.error.message);
      error.kind = message.error.data?.kind;
      error.data = message.error.data;
      call.reject(error);
    } else {
      call.resolve(message.result);
    }
  }

  /** The request line for one call. Sending the same line again is a resend. */
  static line(method, params = {}, id = randomUUID()) {
    return JSON.stringify({ jsonrpc: "2.0", id, protocol: 1, method, params });
  }

  /** Sends one request line and resolves with its result. Refusals reject with `.kind`. */
  send(line, timeout = 35000) {
    const { id, method } = JSON.parse(line);
    if (this.exited) return Promise.reject(new Error("The client ended"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("RPC timeout " + method));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(line + "\n");
    });
  }

  rpc(method, params = {}) {
    return this.send(RemoteClient.line(method, params));
  }

  /** Ends the process at once, as a crash would: nothing is flushed. */
  async kill() {
    if (!this.exited) this.child.kill("SIGKILL");
    return this.exit;
  }

  /** Closes stdin, which is the clean way out (exit 0), and waits. */
  async close() {
    if (this.exited) return this.exit;
    const fallback = setTimeout(() => this.child.kill("SIGKILL"), 3000);
    this.child.stdin.end();
    const result = await this.exit;
    clearTimeout(fallback);
    return result;
  }

  /** Waits for the process to end on its own, at most `timeout` ms. */
  async ended(timeout) {
    const guard = new Promise((resolve) => setTimeout(resolve, timeout, null));
    const result = await Promise.race([this.exit, guard]);
    if (result === null) {
      this.child.kill("SIGKILL");
      await this.exit;
      throw new Error("The client did not end within " + timeout + " ms");
    }
    return result;
  }
}
