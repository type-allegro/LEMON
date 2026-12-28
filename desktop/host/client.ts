// The link to `lemonade-host client --root <root>` (docs/extension.md section 3, docs/protocol.md).
// One child, one request line in, one reply line out, strictly in order. A request is never sent
// twice, except after exit code 5 ("no host"), where the host cannot have seen it, and, on a
// connection that carries reads alone (`askAgain`), once more after the connection ended.
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { Coded } from "../../shared/journal.ts";
import { startHidden } from "../background.ts";
import { isHostScript } from "./paths.ts";
import { inWords, refusalOf, refusalText } from "./refusal.ts";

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

/** A rejection with the protocol's error kind. `answered` is true when the host sent it. */
export class HostError extends Error {
  readonly kind: ErrorKind;
  readonly answered: boolean;
  /** The code of a refusal a person reads (docs/extension.md section 6.13), null for the others. */
  readonly code: string | null;
  readonly args: Coded["args"];
  constructor(
    kind: ErrorKind,
    message: string,
    answered = false,
    code: string | null = null,
    args: Coded["args"] = {},
  ) {
    super(message);
    this.name = "HostError";
    this.kind = kind;
    this.answered = answered;
    this.code = code;
    this.args = args;
  }
}

/** The request reached nobody: no host runs for the data folder, or none could even be looked for. */
export class NobodyError extends HostError {
  constructor(
    message = inWords("map.hostUnreachable", "LEMON’s background program cannot be reached."),
  ) {
    super("internal", message);
  }
}

/** The refusal of a request on a connection that this window closed. */
export const closedError = () =>
  new HostError(
    "internal",
    inWords("host.error.closed", "The connection to LEMON’s background program is closed."),
  );

const lateText = () =>
  inWords("host.error.late", "LEMON’s background program did not answer in time.");

export const MAX_FRAME = 16 * 1024 * 1024;
/** Exit code of `lemonade-host client` when no host runs for the root. */
export const EXIT_NO_HOST = 5;
/** The one when the host it was connected with is gone. With any other it was not connected yet. */
const EXIT_DROPPED = 6;

export interface HostCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * How to run the host program with `extra` arguments. A development stand-in ending in .js or .mjs
 * runs with this program's own executable as a Node interpreter (ELECTRON_RUN_AS_NODE=1).
 */
export function hostCommand(
  binary: string,
  extra: string[],
  execPath: string = process.execPath,
  baseEnv: NodeJS.ProcessEnv = process.env,
): HostCommand {
  if (isHostScript(binary)) {
    return {
      command: execPath,
      args: [binary, ...extra],
      env: { ...baseEnv, ELECTRON_RUN_AS_NODE: "1" },
    };
  }
  return { command: binary, args: extra, env: { ...baseEnv } };
}

/** The part of a child process the client uses. */
export interface ChildLike {
  stdin: Writable | null;
  stdout: Readable | null;
  stderr: Readable | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  once(
    event: "close",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): this;
  once(event: "error", listener: (error: Error) => void): this;
}

export type SpawnFn = (command: string, args: string[], env: NodeJS.ProcessEnv) => ChildLike;

const defaultSpawn: SpawnFn = (command, args, env) =>
  startHidden(command, args, { stdio: ["pipe", "pipe", "pipe"], env });

export type LinkState = "connected" | "unreachable";

export interface ClientOptions {
  binary: string;
  root: string;
  log?: (line: string) => void;
  spawn?: SpawnFn;
  /** Called on exit code 5, at most once per `serveIntervalMs`. */
  startServe?: () => Promise<void>;
  /** False: a request is refused when no host runs, and does not wait for one. */
  patient?: boolean;
  now?: () => number;
  execPath?: string;
  /**
   * A request whose connection ended while it waited is asked once more on the next connection.
   * Only for a connection that carries reads alone: the host may have served the first one.
   */
  askAgain?: boolean;
  /** First delay after a failure, doubled up to `maxBackoffMs`. */
  backoffMs?: number;
  maxBackoffMs?: number;
  serveIntervalMs?: number;
}

type Outcome =
  | { type: "reply"; line: string }
  | { type: "exit"; code: number | null }
  | { type: "error"; message: string; isStarted: boolean }
  | { type: "timeout" };

interface Waiter {
  child: ChildLike;
  id: string;
  settle: (outcome: Outcome) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class HostClient {
  private readonly binary: string;
  private readonly root: string;
  private readonly log: (line: string) => void;
  private readonly spawnFn: SpawnFn;
  private readonly startServe: (() => Promise<void>) | undefined;
  private readonly now: () => number;
  private readonly execPath: string;
  private readonly askAgain: boolean;
  private readonly patient: boolean;
  private readonly backoffStart: number;
  private readonly backoffMax: number;
  private readonly serveInterval: number;
  private child: ChildLike | null = null;
  private waiter: Waiter | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private failures = 0;
  private nextSpawnAt = 0;
  private lastServe = Number.NEGATIVE_INFINITY;
  private closed = false;
  private counter = 0;
  private readonly prefix = randomBytes(4).toString("hex");
  private listeners: ((state: LinkState) => void)[] = [];
  private state: LinkState | null = null;
  /** How many `serve` starts this client made. */
  serveStarts = 0;
  /** How many child processes this client spawned. */
  spawns = 0;

  constructor(options: ClientOptions) {
    this.binary = options.binary;
    this.root = options.root;
    this.log = options.log ?? (() => undefined);
    this.spawnFn = options.spawn ?? defaultSpawn;
    this.startServe = options.startServe;
    this.now = options.now ?? Date.now;
    this.execPath = options.execPath ?? process.execPath;
    this.askAgain = options.askAgain ?? false;
    this.patient = options.patient ?? true;
    this.backoffStart = options.backoffMs ?? 250;
    this.backoffMax = options.maxBackoffMs ?? 5000;
    this.serveInterval = options.serveIntervalMs ?? 10_000;
  }

  /** Listen to changes between a reachable and an unreachable host. */
  onState(listener: (state: LinkState) => void): void {
    this.listeners.push(listener);
  }

  private setState(state: LinkState): void {
    if (this.state === state) return;
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }

  /** Queue one request. Resolves with the result; rejects with a HostError. */
  call(method: string, params: Record<string, unknown>, timeoutMs = 15_000): Promise<unknown> {
    const run = this.tail.then(() => this.exchange(method, params, timeoutMs));
    this.tail = run.catch(() => undefined);
    return run;
  }

  private nextId(): string {
    this.counter += 1;
    return `ext-${this.prefix}-${this.counter}`;
  }

  private async exchange(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    const id = this.nextId();
    let frame: string;
    try {
      frame = JSON.stringify({ jsonrpc: "2.0", protocol: 1, id, method, params });
    } catch {
      throw new HostError(
        "invalid",
        inWords("host.error.notJson", "The request cannot be written as JSON."),
      );
    }
    if (Buffer.byteLength(frame) >= MAX_FRAME) {
      throw new HostError("invalid", inWords("host.error.tooLarge", "The request is too large."));
    }
    const deadline = this.now() + timeoutMs;
    let again = this.askAgain;
    for (;;) {
      if (this.closed) throw closedError();
      if (!this.child) {
        const wait = this.nextSpawnAt - this.now();
        if (wait > 0) {
          if (this.now() + wait >= deadline)
            return this.unreachable(
              inWords("map.hostUnreachable", "LEMON’s background program cannot be reached."),
            );
          await sleep(wait);
          continue;
        }
      }
      const left = deadline - this.now();
      if (left <= 0) return this.unreachable(lateText());
      const outcome = await this.attempt(frame, id, left);
      if (outcome.type === "reply") return this.reply(outcome.line, id);
      if (outcome.type === "timeout") {
        return this.unreachable(lateText());
      }
      if (outcome.type === "error") {
        const { message, isStarted } = outcome;
        return this.unreachable(isStarted ? message : new NobodyError(message));
      }
      if (outcome.code === EXIT_NO_HOST) {
        // The client never reached a host, so this request was not seen. Retry it after the backoff.
        if (this.patient) continue;
        return this.unreachable(new NobodyError());
      }
      if (again) {
        again = false;
        continue;
      }
      const code = String(outcome.code);
      const text = `The connection to LEMON's background program closed (exit ${code}).`;
      const why = inWords("host.error.exit", text, { code });
      // Without a code it was ended from outside, wherever it was.
      const wasConnected = outcome.code === null || outcome.code === EXIT_DROPPED;
      return this.unreachable(wasConnected ? why : new NobodyError(why));
    }
  }

  private unreachable(why: string | HostError): never {
    this.setState("unreachable");
    throw typeof why === "string" ? new HostError("internal", why) : why;
  }

  private reply(line: string, id: string): unknown {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.dropChild();
      return this.unreachable(
        inWords(
          "host.error.unreadable",
          "LEMON’s background program sent a reply that could not be read.",
        ),
      );
    }
    if (!isRecord(message) || message.id !== id) {
      this.dropChild();
      return this.unreachable(
        inWords("host.error.unexpected", "LEMON’s background program sent an unexpected reply."),
      );
    }
    this.failures = 0;
    this.setState("connected");
    if (isRecord(message.error)) {
      const data = isRecord(message.error.data) ? message.error.data : {};
      const kind = typeof data.kind === "string" && KINDS.has(data.kind) ? data.kind : "internal";
      const text =
        typeof message.error.message === "string" ? message.error.message.slice(0, 2000) : "";
      const { code, args } = refusalOf(data);
      throw new HostError(
        kind as ErrorKind,
        refusalText(data, text) ||
          inWords("host.error.refused", "LEMON’s background program refused this."),
        true,
        code,
        args,
      );
    }
    return message.result;
  }

  private backoff(): number {
    return Math.min(this.backoffMax, this.backoffStart * 2 ** Math.max(0, this.failures - 1));
  }

  private failed(): void {
    this.failures += 1;
    this.nextSpawnAt = this.now() + this.backoff();
  }

  private ensureChild(): ChildLike {
    if (this.child) return this.child;
    const spec = hostCommand(this.binary, ["client", "--root", this.root], this.execPath);
    const child = this.spawnFn(spec.command, spec.args, spec.env);
    this.spawns += 1;
    this.child = child;
    if (child.stdout) {
      createInterface({ input: child.stdout }).on("line", (line) => {
        const waiter = this.waiter;
        if (waiter && waiter.child === child) waiter.settle({ type: "reply", line });
      });
    }
    child.stderr?.on("data", (data: Buffer) => {
      const text = data.toString("utf8").trim();
      if (text) this.log(`host: ${text.slice(0, 500)}`);
    });
    child.stdin?.on("error", () => undefined);
    child.once("error", (error) => this.gone(child, null, error.message));
    child.once("close", (code) => this.gone(child, code, null));
    return child;
  }

  private gone(child: ChildLike, code: number | null, error: string | null): void {
    if (this.child !== child) return;
    this.child = null;
    const waiter = this.waiter;
    if (code !== 0 || (waiter && waiter.child === child)) this.failed();
    if (code === EXIT_NO_HOST) this.hostMissing();
    if (waiter && waiter.child === child) {
      waiter.settle(
        error === null
          ? { type: "exit", code }
          : { type: "error", message: error, isStarted: false },
      );
    }
  }

  private hostMissing(): void {
    const at = this.now();
    if (!this.startServe || at - this.lastServe < this.serveInterval) return;
    this.lastServe = at;
    this.serveStarts += 1;
    this.startServe().catch((error: unknown) => {
      this.log(
        `The host could not be started: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  private dropChild(): void {
    const child = this.child;
    this.child = null;
    this.failed();
    child?.kill();
  }

  private attempt(frame: string, id: string, timeoutMs: number): Promise<Outcome> {
    return new Promise<Outcome>((resolve) => {
      let child: ChildLike;
      try {
        child = this.ensureChild();
      } catch (error) {
        this.failed();
        resolve({
          type: "error",
          isStarted: false,
          message: inWords(
            "host.error.notStarted",
            `LEMON's background program could not be started: ${String(error)}`,
            { reason: String(error) },
          ),
        });
        return;
      }
      const timer = setTimeout(() => {
        this.waiter = null;
        this.dropChild();
        resolve({ type: "timeout" });
      }, timeoutMs);
      this.waiter = {
        child,
        id,
        settle: (outcome) => {
          clearTimeout(timer);
          if (this.waiter?.id === id) this.waiter = null;
          resolve(outcome);
        },
      };
      child.stdin?.write(frame + "\n");
    });
  }

  /**
   * Close the connection and wait for the child to exit. `atOnce` does not wait for an answer that
   * is on its way: for a connection whose requests change nothing.
   */
  async close(atOnce = false): Promise<void> {
    this.closed = true;
    const child = this.child;
    this.child = null;
    this.waiter?.settle({ type: "error", message: closedError().message, isStarted: true });
    if (!child) return;
    const done = new Promise<void>((resolve) => {
      child.once("close", () => resolve());
      child.once("error", () => resolve());
    });
    const fallback = setTimeout(() => child.kill(), atOnce ? 0 : 1500);
    fallback.unref?.();
    child.stdin?.end();
    await Promise.race([done, sleep(3000)]);
    clearTimeout(fallback);
  }
}

/** What a request goes through: a connection, or the connections of the session commands. */
export type Calls = Pick<HostClient, "call">;

/** A start waits for the agent's own start: the host's client gives an answer up after 30 s. */
const AGENT_TIMEOUT_MS = 35_000;
/** An open connection answers `hello` at once; a command does not wait longer for one. */
const PREPARE_TIMEOUT_MS = 5_000;

/**
 * The session commands of a window (docs/extension.md section 2.3). A start, a resume or a message
 * waits for its agent, so it goes on a connection of its own and the command connection goes on
 * with the window's reads. One such connection is kept, open since the window sent its first state
 * (`prepare`); a command that finds it waiting gets
 * another one, which ends with its answer. The commands of one session keep their order. A stop
 * waits for none of them: it goes at once, on the command connection, and what the window has not
 * sent to that session by then is refused.
 */
export class SessionCalls {
  private kept: HostClient | null = null;
  private readonly open = new Set<HostClient>();
  private readonly tails = new Map<number, Promise<unknown>>();
  private readonly stops = new Map<number, number>();
  /** The connection that `prepare` opens: a command that comes meanwhile waits for it. */
  private preparing: Promise<void> | null = null;
  private closed = false;
  private readonly command: Calls;
  private readonly make: () => HostClient;

  constructor(command: Calls, make: () => HostClient) {
    this.command = command;
    this.make = make;
  }

  call(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = AGENT_TIMEOUT_MS,
  ): Promise<unknown> {
    const session = typeof params.session === "number" ? params.session : null;
    // A new session has no command before it.
    if (session === null) return this.send(method, params, timeoutMs, () => false);
    const stops = this.stops.get(session) ?? 0;
    if (method === "session.stop") {
      this.stops.set(session, stops + 1);
      return this.command.call(method, params);
    }
    const stopped = () => (this.stops.get(session) ?? 0) !== stops;
    const run = (this.tails.get(session) ?? Promise.resolve()).then(() =>
      this.send(method, params, timeoutMs, stopped),
    );
    const tail = run
      .catch(() => undefined)
      .then(() => {
        if (this.tails.get(session) === tail) this.tails.delete(session);
      });
    this.tails.set(session, tail);
    return run;
  }

  /**
   * Opens the connection before the first command, so that this command does not wait for the
   * start of a process. Once only, and without a word when it fails: the first command opens one.
   */
  prepare(): void {
    if (this.closed || this.preparing || this.open.size > 0) return;
    const client = this.make();
    this.open.add(client);
    this.preparing = client.call("hello", {}, PREPARE_TIMEOUT_MS).then(
      () => this.back(client),
      () => {
        this.open.delete(client);
        void client.close();
      },
    );
  }

  private async send(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    stopped: () => boolean,
  ): Promise<unknown> {
    if (!this.kept && this.preparing) await this.preparing;
    if (this.closed) throw closedError();
    let client = this.kept;
    this.kept = null;
    try {
      if (!client) {
        client = this.make();
        this.open.add(client);
        // Its child takes a moment to connect, and a stop sent meanwhile must not be overtaken by
        // a message that would then resume the session.
        await client.call("hello", {}, timeoutMs);
      }
      if (stopped()) {
        const code = "session.refused.stopped";
        const text = inWords(code, "The agent was stopped before this was done.");
        throw new HostError("invalid", text, true, code);
      }
      return await client.call(method, params, timeoutMs);
    } finally {
      if (client) this.back(client);
    }
  }

  /** A connection has its answer: one is kept for the next command. */
  private back(client: HostClient): void {
    if (!this.closed && !this.kept) {
      this.kept = client;
      return;
    }
    this.open.delete(client);
    void client.close();
  }

  close(): void {
    this.closed = true;
    this.kept = null;
    for (const client of this.open) void client.close();
    this.open.clear();
  }
}
