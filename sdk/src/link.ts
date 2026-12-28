// The process side of the SDK: one `lemonade-host client` child, one JSON line in and one line out
// (docs/protocol.md), and the rules of docs/extension.md section 2.3 for a host that is not
// running (exit code 5: start `serve` detached and connect again).
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readSync, unlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

/** The protocol version of the line protocol. */
export const PROTOCOL = 1;

/** A refusal of the host, or the reason the host could not be reached. */
export class LemonError extends Error {
  /**
   * `dropped` (the connection ended), `nohost` (no host could be started), `link` (a paired
   * host could not be reached), `timeout`, `closed`, `nobinary`, or the `kind` of a refusal of
   * the host (`invalid`, `not_found`, `conflict`, `unsupported`, ...).
   */
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "LemonError";
    this.code = code;
  }
}

export interface ConnectOptions {
  /** The data folder of the host. Default: `LEMONADE_ROOT`, else the default folder of the OS. */
  root?: string;
  /** `local` (default) or the name of a paired host such as `desktop`. */
  host?: "local" | "desktop" | (string & {});
  /** The program that acts as `lemonade-host`. Default: `<root>/bin/lemonade-host[.exe]`. */
  binary?: string;
  /** Arguments that come before `client` or `serve` (for a host run by another program). */
  binaryArgs?: string[];
  /** The environment of the host processes. Default: this process's. */
  env?: NodeJS.ProcessEnv;
  /** How long one request may take beyond its own wait. Default 35 s. */
  requestTimeoutMs?: number;
  /** How long to wait for a host that this client starts. Default 20 s. */
  startTimeoutMs?: number;
}

/** The folder of the data when none is given (docs/extension.md section 2.2). */
export function defaultRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LEMONADE_ROOT) return env.LEMONADE_ROOT;
  if (process.platform === "win32") {
    return join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "lemonade");
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "lemonade");
  }
  return join(env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "lemonade");
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** One running `lemonade-host client` child. */
export class Peer {
  readonly child: ChildProcess;
  /** The exit code, once the child ended. */
  exitCode: number | null | undefined = undefined;
  /** The last of what the child wrote to stderr. */
  diagnostics = "";
  private readonly pending = new Map<string, Pending>();
  private next = 0;
  private readonly ended: Promise<void>;

  constructor(child: ChildProcess, onEnd: (peer: Peer) => void) {
    this.child = child;
    child.stderr?.on("data", (data: Buffer) => {
      this.diagnostics = (this.diagnostics + data.toString("utf8")).slice(-512);
    });
    child.stdin?.on("error", () => {});
    createInterface({ input: child.stdout! }).on("line", (line) => this.receive(line));
    this.ended = new Promise((resolve) => {
      const finish = (code: number | null) => {
        if (this.exitCode !== undefined) return;
        this.exitCode = code;
        this.failAll(new LemonError("The LEMON host connection dropped.", "dropped"));
        onEnd(this);
        resolve();
      };
      child.once("close", finish);
      child.once("error", () => finish(null));
    });
  }

  get closed(): boolean {
    return this.exitCode !== undefined;
  }

  /** Resolves when the child ended. */
  whenEnded(): Promise<void> {
    return this.ended;
  }

  send(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new LemonError("The LEMON host connection dropped.", "dropped"));
    }
    const id = `sdk-${++this.next}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new LemonError(`The LEMON host did not answer ${method}.`, "timeout"));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const line = JSON.stringify({ jsonrpc: "2.0", id, protocol: PROTOCOL, method, params });
      this.child.stdin?.write(`${line}\n`, (error) => {
        if (error) this.failAll(new LemonError("The LEMON host connection dropped.", "dropped"));
      });
    });
  }

  private receive(line: string): void {
    let message: {
      id?: unknown;
      result?: unknown;
      error?: { message?: string; data?: { kind?: string } };
    };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return;
    }
    if (typeof message.id !== "string") return;
    const call = this.pending.get(message.id);
    if (!call) return;
    this.pending.delete(message.id);
    clearTimeout(call.timer);
    if (message.error) {
      call.reject(
        new LemonError(
          message.error.message ?? "The LEMON host refused.",
          message.error.data?.kind ?? "error",
        ),
      );
    } else {
      call.resolve(message.result);
    }
  }

  private failAll(error: Error): void {
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    this.pending.clear();
  }

  /** Ends the child: its stdin closes, and it is killed if it does not leave within 1.5 s. */
  close(): void {
    this.failAll(new LemonError("The connection to the LEMON host was closed.", "closed"));
    if (this.closed) return;
    const timer = setTimeout(() => this.child.kill(), 1500);
    timer.unref();
    this.child.stdin?.end();
    void this.ended.then(() => clearTimeout(timer));
  }
}

/** How long a host that another process is starting may still take after our own `serve` ended. */
const GONE_WITHIN_MS = 3000;

/**
 * Where `serve` writes why it ends: a file whose name is gone at once, never a pipe. The host
 * outlives this process, and a line it writes to a pipe nobody reads would fail it.
 */
class Said {
  /** What goes into the `stdio` of the child. */
  readonly target: number | "ignore";
  private open: boolean;

  constructor() {
    const path = join(tmpdir(), `lemon-serve-${randomUUID()}.txt`);
    let target: number | "ignore" = "ignore";
    try {
      target = openSync(path, "wx+", 0o600);
      unlinkSync(path);
    } catch {
      // Without the file the host starts as well, and only its reason is missing.
    }
    this.target = target;
    this.open = target !== "ignore";
  }

  /** The last line of a `serve` that ended, without the name of the program. */
  lastLine(): string {
    if (!this.open || this.target === "ignore") return "";
    const data = Buffer.alloc(64 * 1024);
    let text: string;
    try {
      text = data.toString("utf8", 0, readSync(this.target, data, 0, data.length, 0));
    } catch {
      return "";
    }
    const line = text.trim().split("\n").at(-1) ?? "";
    return line
      .replace(/^LEMON host: /, "")
      .trim()
      .slice(0, 400);
  }

  /** This process's own hold of the file; the host keeps its. */
  close(): void {
    if (this.open && this.target !== "ignore") closeSync(this.target);
    this.open = false;
  }
}

/** Starts and restarts the child of one connection. */
export class Spawner {
  readonly root: string;
  readonly remote: string | null;
  private readonly binary: string;
  private readonly binaryArgs: string[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly startTimeoutMs: number;
  private started = false;
  /** The `serve` this client started, once it ended by itself: when, and what it said last. */
  private ended: { at: number; said: string } | null = null;
  private said: Said | null = null;

  constructor(options: ConnectOptions) {
    this.env = options.env ?? process.env;
    this.root = options.root ?? defaultRoot(this.env);
    this.remote = options.host && options.host !== "local" ? options.host : null;
    this.binary =
      options.binary ??
      join(this.root, "bin", process.platform === "win32" ? "lemonade-host.exe" : "lemonade-host");
    this.binaryArgs = options.binaryArgs ?? [];
    this.startTimeoutMs = options.startTimeoutMs ?? 20_000;
  }

  private spawnClient(onEnd: (peer: Peer) => void): Peer {
    const args = [...this.binaryArgs, "client", "--root", this.root];
    if (this.remote) args.push("--host", this.remote);
    const child = spawn(this.binary, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: this.env,
    });
    return new Peer(child, onEnd);
  }

  /** `serve`, detached: it outlives this process and this client connects to it. */
  private startHost(): void {
    this.started = true;
    const said = new Said();
    this.said = said;
    const child = spawn(this.binary, [...this.binaryArgs, "serve", "--root", this.root], {
      detached: true,
      stdio: ["ignore", "ignore", said.target],
      windowsHide: true,
      env: this.env,
    });
    child.once("error", () => said.close());
    child.once("exit", () => {
      this.ended = { at: Date.now(), said: said.lastLine() };
      said.close();
    });
    child.unref();
  }

  /** No host runs for the root, with the reason of the `serve` this client started. */
  private noHost(): LemonError {
    const reason = this.ended?.said.replace(/\.$/, "");
    return new LemonError(
      reason
        ? `No LEMON host could be started in ${this.root}: ${reason}.`
        : "No LEMON host could be started.",
      "nohost",
    );
  }

  /**
   * A connected child: one that answered `hello`. A local child that exits with code 5 means no
   * host runs, so the host is started once and the connection retried until it answers, or until
   * the `serve` that was started has ended.
   */
  async connect(onEnd: (peer: Peer) => void, helloTimeoutMs = 10_000): Promise<Peer> {
    const begun = Date.now();
    for (;;) {
      const peer = this.spawnClient(onEnd);
      try {
        await peer.send("hello", {}, helloTimeoutMs);
        this.said?.close();
        return peer;
      } catch (error) {
        await Promise.race([peer.whenEnded(), delay(500)]);
        peer.close();
        const exit = peer.exitCode;
        if (exit === 5 && !this.remote) {
          if (!this.started) this.startHost();
          // The `serve` of this call has ended, and no other process brought a host up either.
          const ended = this.ended && this.ended.at >= begun ? this.ended.at : null;
          const gone = ended !== null && Date.now() - ended > GONE_WITHIN_MS;
          if (gone || Date.now() - begun > this.startTimeoutMs) throw this.noHost();
          await delay(100);
          continue;
        }
        if (peer.child.pid === undefined) {
          throw new LemonError(`The LEMON host program was not found: ${this.binary}`, "nobinary");
        }
        const said = peer.diagnostics.trim().split("\n")[0] ?? "";
        if (exit !== undefined && exit !== null && said) {
          throw new LemonError(said, this.remote ? "link" : "unreachable");
        }
        throw error instanceof LemonError ? error : new LemonError(String(error), "unreachable");
      }
    }
  }
}
