// The link from the Electron main process to the local LEMON host.
// Requests go through a "lemon-host client --root <dir>" child: one JSON line in, one line out,
// strictly in order. One request is in flight at a time. A request is never sent twice.
import { spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, mkdirSync, openSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

export type ErrorKind =
  "invalid" | "not_found" | "stale" | "conflict" | "unsupported" | "damaged" | "internal";
const KINDS: ReadonlySet<string> = new Set([
  "invalid",
  "not_found",
  "stale",
  "conflict",
  "unsupported",
  "damaged",
  "internal",
]);

/** A rejection with the protocol's error kind. */
export class HostError extends Error {
  readonly kind: ErrorKind;
  /** True when the host itself sent this error, false for local and transport failures. */
  readonly answered: boolean;
  constructor(kind: ErrorKind, message: string, answered = false) {
    super(message);
    this.name = "HostError";
    this.kind = kind;
    this.answered = answered;
  }
}

export const MAX_FRAME = 16 * 1024 * 1024;
const REQUEST_TIMEOUT = 30_000;
const START_TIMEOUT = 10_000;

interface Pending {
  id: string;
  child: ChildProcess;
  resolve: (value: unknown) => void;
  reject: (error: HostError) => void;
  timer: NodeJS.Timeout;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class HostLink {
  readonly binary: string;
  readonly root: string;
  private child: ChildProcess | null = null;
  private pending: Pending | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(binary: string, root: string) {
    this.binary = binary;
    this.root = root;
  }

  /** Queue one request. Resolves with the host's result or rejects with a HostError. */
  call(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = REQUEST_TIMEOUT,
  ): Promise<unknown> {
    const result = this.tail.then(() => this.exchange(method, params, timeoutMs));
    this.tail = result.catch(() => undefined);
    return result;
  }

  private exchange(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = "r-" + randomUUID();
      let frame: string;
      try {
        frame = JSON.stringify({ jsonrpc: "2.0", protocol: 1, id, method, params });
      } catch {
        reject(new HostError("invalid", "The request cannot be written as JSON."));
        return;
      }
      if (Buffer.byteLength(frame) >= MAX_FRAME) {
        reject(new HostError("invalid", "The request is too large. Narrow the selection."));
        return;
      }
      let child: ChildProcess;
      try {
        child = this.connect();
      } catch {
        reject(new HostError("internal", "The LEMON host program could not be started."));
        return;
      }
      const timer = setTimeout(
        () => this.fail(new HostError("internal", "The host did not answer in time.")),
        timeoutMs,
      );
      this.pending = { id, child, resolve, reject, timer };
      child.stdin?.write(frame + "\n");
    });
  }

  private connect(): ChildProcess {
    if (this.child) return this.child;
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const child = spawn(this.binary, ["client", "--root", this.root], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    this.child = child;
    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (this.child === child) this.reply(line);
    });
    child.stdin!.on("error", () => undefined);
    child.once("error", () => this.gone(child));
    child.once("close", () => this.gone(child));
    return child;
  }

  private settle(): Pending | null {
    const pending = this.pending;
    if (pending) clearTimeout(pending.timer);
    this.pending = null;
    return pending;
  }

  private gone(child: ChildProcess): void {
    if (this.child === child) this.child = null;
    if (this.pending?.child === child) {
      this.settle()?.reject(new HostError("internal", "The connection to the host closed."));
    }
  }

  /** Drop the connection and reject the request in flight. The next call reconnects. */
  private fail(error: HostError): void {
    const child = this.child;
    this.child = null;
    this.settle()?.reject(error);
    child?.kill();
  }

  private reply(line: string): void {
    const pending = this.pending;
    if (!pending) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return this.fail(new HostError("internal", "The host sent a reply that could not be read."));
    }
    if (!isRecord(message) || message.id !== pending.id) {
      return this.fail(new HostError("internal", "The host sent an unexpected reply."));
    }
    this.settle();
    if (isRecord(message.error)) {
      const data = isRecord(message.error.data) ? message.error.data : {};
      const kind = typeof data.kind === "string" && KINDS.has(data.kind) ? data.kind : "internal";
      const text =
        typeof message.error.message === "string" ? message.error.message.slice(0, 2000) : "";
      pending.reject(
        new HostError(kind as ErrorKind, text || "The host refused the request.", true),
      );
    } else {
      pending.resolve(message.result);
    }
  }

  /** Reject the request in flight, if any, by dropping the connection. */
  abandon(): void {
    if (this.pending) this.fail(new HostError("internal", "The window was closed."));
  }

  /** Drop the connection without waiting. */
  reset(): void {
    this.fail(new HostError("internal", "The connection to the host was reset."));
  }

  /** Close the connection and wait for the bridge child to exit. */
  async close(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.settle()?.reject(new HostError("internal", "The connection to the host closed."));
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const done = new Promise<void>((resolve) => child.once("close", () => resolve()));
    const fallback = setTimeout(() => child.kill(), 1500);
    child.stdin?.end();
    await done;
    clearTimeout(fallback);
  }

  /** After shutdown: wait until no host answers on this root any more. */
  async waitUntilGone(ms: number): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      this.reset();
      try {
        await this.call("hello", {}, 1500);
      } catch {
        // Nothing answers. The process leaves a moment after its socket.
        await delay(250);
        return;
      }
      await delay(100);
    }
  }
}

/**
 * Standard streams of the detached host. Chromium leaves many descriptors inheritable, and a host
 * that kept them would hold the window's pipes and files for as long as it lives. On Unix every
 * descriptor up to 1023 is therefore replaced by /dev/null in the child.
 */
function quietStdio(): { stdio: StdioOptions; done: () => void } {
  if (process.platform === "win32") return { stdio: "ignore", done: () => undefined };
  const nul = openSync("/dev/null", "r+");
  return { stdio: Array.from({ length: 1024 }, () => nul), done: () => closeSync(nul) };
}

type Probe = "up" | "down" | HostError;

async function probe(link: HostLink): Promise<Probe> {
  try {
    const info = await link.call("hello", {}, 3000);
    if (isRecord(info) && info.protocol === 1) return "up";
    return new HostError("unsupported", "The running LEMON host does not speak protocol 1.");
  } catch (error) {
    if (error instanceof HostError && error.kind !== "internal") return error;
    return "down";
  }
}

/** Start "serve" detached on Unix. Returns a function that tells whether it has stopped. */
function startUnix(link: HostLink): () => boolean {
  let stopped = false;
  const quiet = quietStdio();
  try {
    const server = spawn(link.binary, ["serve", "--root", link.root], {
      detached: true,
      stdio: quiet.stdio,
      windowsHide: true,
    });
    server.once("error", () => {
      stopped = true;
    });
    server.once("exit", () => {
      stopped = true;
    });
    server.unref();
  } finally {
    quiet.done();
  }
  return () => stopped;
}

/**
 * Windows starts a child with every inheritable handle of this process, whatever "stdio" says:
 * libuv calls CreateProcess with handle inheritance on. The window's own standard handles are
 * inheritable, so a host started with spawn() keeps the pipes of whoever started the window open
 * for as long as it lives (a launcher or test that waits for the end of the output never
 * returns). `lemon-host start` (docs/extension.md section 2.3) starts "serve" with no handle of
 * its caller, detached and hidden, prints the process ID of "serve" and ends at once, so what it
 * inherited closes with it.
 */
function startWindows(link: HostLink): Promise<() => boolean> {
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error("The LEMON host program could not be started."));
    let output = "";
    const helper = spawn(link.binary, ["start", "--root", link.root], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const timer = setTimeout(() => helper.kill(), START_TIMEOUT);
    helper.stdout.on("data", (data: Buffer) => {
      output += data.toString("utf8");
    });
    helper.once("error", () => {
      clearTimeout(timer);
      failed();
    });
    helper.once("close", (code) => {
      clearTimeout(timer);
      const pid = Number(output.trim());
      if (code !== 0 || !Number.isInteger(pid) || pid <= 0) return failed();
      resolve(() => {
        try {
          process.kill(pid, 0);
          return false;
        } catch (error) {
          return (error as NodeJS.ErrnoException).code === "ESRCH";
        }
      });
    });
  });
}

/**
 * Make sure a host answers hello on the link's root. Starts "lemon-host serve" detached when none
 * answers, so the host outlives the window. Rejects with a path-free reason after 10 seconds.
 */
export async function startHost(link: HostLink): Promise<void> {
  try {
    await ensureHost(link);
  } finally {
    // The probe's connection is not kept: the connection manager holds the one the window uses.
    await link.close();
  }
}

async function ensureHost(link: HostLink): Promise<void> {
  const first = await probe(link);
  if (first instanceof HostError) throw new Error(first.message);
  if (first === "up") return;
  // The descriptor trick below hides the error of a program that cannot be executed, so look first.
  try {
    accessSync(link.binary, constants.X_OK);
  } catch {
    throw new Error("The LEMON host program was not found.");
  }
  const stopped = process.platform === "win32" ? await startWindows(link) : startUnix(link);
  const end = Date.now() + START_TIMEOUT;
  while (Date.now() < end) {
    await delay(100);
    const answer = await probe(link);
    if (answer === "up") return;
    if (answer instanceof HostError) throw new Error(answer.message);
    if (stopped()) throw new Error("The LEMON host stopped right after it started.");
  }
  throw new Error("The LEMON host did not answer within 10 seconds.");
}
