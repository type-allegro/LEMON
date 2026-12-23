// Reads the LEMON host of the demo's own data folder (tests/ext/demo.mjs) through
// `lemon-host client`, as the extension does: what the journal and the Runs hold is the proof of
// what the frames show. It only reads; everything the demo changes goes through the window.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

/** The host program of the installed extension. */
export function hostBinary(extensions) {
  const target = `${process.platform}-${process.arch === "arm64" ? "arm64" : "x64"}`;
  const folder = readdirSync(extensions).find((n) => n.startsWith("type-allegro.lemon-vscode-"));
  const path = folder && join(extensions, folder, "bin", target, "lemon-host");
  if (!path || !existsSync(path)) throw new Error(`No lemon-host in ${extensions}.`);
  return path;
}

const READS =
  /^(hello|journal\.(workspaces|sessions|session|episodes|episode|since|blame|decisions|status)|session\.(list|show)|approval\.(list|rules)|question\.list|coderun\.(list|show|events)|changes\.(list|file)|usage\.show|flow\.(status|graph|impact|find|node))$/;

export class Host {
  constructor(binary, root, env) {
    Object.assign(this, { binary, root, env });
    this.pending = new Map();
    this.child = null;
  }

  open() {
    if (this.child) return;
    const child = spawn(this.binary, ["client", "--root", this.root], {
      env: this.env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.child = child;
    child.stdin.on("error", () => undefined);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      const call = this.pending.get(message.id);
      if (!call) return;
      this.pending.delete(message.id);
      if (message.error) call.reject(new Error(message.error.message));
      else call.resolve(message.result);
    });
    child.once("close", () => {
      this.child = null;
      for (const call of this.pending.values()) call.reject(new Error("The host closed."));
      this.pending.clear();
    });
  }

  read(method, params = {}) {
    if (!READS.test(method)) return Promise.reject(new Error(`${method} is not a read.`));
    return this.call(method, params);
  }

  /** Any call. Only the stand-in desktop of desktop.mjs uses it: the person at that computer. */
  call(method, params = {}) {
    this.open();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} did not answer.`));
      }, 20_000);
      const settle = (fn) => (value) => (clearTimeout(timer), fn(value));
      this.pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, protocol: 1, method, params }) + "\n",
      );
    });
  }

  close() {
    this.child?.stdin.end();
    this.child?.kill();
  }

  /** Stops the host of this data folder: it is detached and outlives VS Code. */
  stop() {
    this.close();
    return spawnSync(this.binary, ["stop", "--root", this.root], {
      env: this.env,
      encoding: "utf8",
      timeout: 20_000,
    });
  }
}
