// The remote connection to desktop (docs/extension.md section 15.2): the client connection
// manager of docs/remote.md section 4, ported for the extension (the desktop app's code is not
// imported). `reduce` is the table of that section as a pure function; `RemoteLink` runs it
// against one `lemon-host client --root <root> --host desktop` child with its backoff, its call
// queue and the uncertain-write replay. No vscode import, so it runs in tests and in Node.
import { createHash, randomBytes } from "node:crypto";
import { spawn as nodeSpawn } from "node:child_process";
import { createInterface } from "node:readline";
import { hostCommand, type ChildLike, type SpawnFn } from "../client";
import { inWords, refusalCode, refusalText } from "../refusal";

/** The states of section 4; `removed` ends a host (unpaired). */
export type LinkStateName =
  "idle" | "connecting" | "connected" | "lost" | "refused" | "incompatible" | "removed";

/**
 * Why a link is not connected: the exit codes of `lemon-host client` (`ClientExit`), `timeout`
 * (no first `hello` in 60 s, or a call that passed 35 s), and the two `hello` refusals.
 */
export type LinkReason =
  | "setup"
  | "waiting"
  | "key"
  | "address"
  | "starting"
  | "dropped"
  | "timeout"
  | "protocol"
  | "identity";

export interface LinkModel {
  state: LinkStateName;
  reason: LinkReason | null;
  /** Respawns since the link was last connected: the backoff step and the banner's attempt. */
  failures: number;
  /** When the connected link was lost (the person's clock), until it connects again. */
  lostAt: number | null;
  /** When the next respawn is due, while one is scheduled. */
  retryAt: number | null;
  /** Whether the current child answered `hello`. */
  answered: boolean;
  autoConnect: boolean;
  /** When `serve` was last started on exit 5, at most every 10 s. */
  lastServe: number;
}

export type LinkEvent =
  | { type: "connect" }
  | { type: "hello"; ok: true }
  | { type: "hello"; ok: false; reason: "protocol" | "identity" }
  | { type: "exit"; code: number }
  | { type: "firstHelloTimeout" }
  | { type: "callTimeout" }
  | { type: "disconnect" }
  | { type: "retry" }
  | { type: "paired" }
  | { type: "unpair" }
  | { type: "quit" };

export type LinkEffect =
  /** Spawn the child and write `hello` at once. */
  | { type: "spawn" }
  /** Spawn the child after `delayMs` (the backoff). */
  | { type: "respawn"; delayMs: number }
  /** Exit 5: no local host runs for the root; start `serve`. */
  | { type: "startServe" }
  /** `hello` answered: send the uncertain write first, then the queue. */
  | { type: "flush" }
  /** Reject the call in flight and the queued calls with kind `away`. */
  | { type: "rejectAll" }
  /** Close the child's input and kill it after 1.5 s. */
  | { type: "close" }
  /** Run `pair remove` for this host. */
  | { type: "pairRemove" }
  /** Forget the uncertain write: its outcome is unknown. */
  | { type: "dropUncertain" };

/** The pauses between respawns: 0.5, 1, 2, 4 s and then 5 s (section 4). */
export const BACKOFF_MS: readonly number[] = [500, 1000, 2000, 4000, 5000];
export const FIRST_HELLO_MS = 60_000;
export const CALL_MS = 35_000;
export const MAX_QUEUED = 32;
/**
 * The pace of the requests: desktop's host takes 20 a second after a burst of 40 from one
 * connection (host/src/transport/bucket.rs) and refuses the rest. The link stays under both.
 */
export const CALLS_PER_SECOND = 18;
export const CALL_BURST = 36;
export const SERVE_EVERY_MS = 10_000;
export const KILL_AFTER_MS = 1500;

const REASON_OF_EXIT: Record<number, LinkReason> = {
  1: "setup",
  2: "waiting",
  3: "key",
  4: "address",
  5: "starting",
  6: "dropped",
};

export function initialModel(autoConnect = true): LinkModel {
  return {
    state: "idle",
    reason: null,
    failures: 0,
    lostAt: null,
    retryAt: null,
    answered: false,
    autoConnect,
    lastServe: Number.NEGATIVE_INFINITY,
  };
}

export function backoffMs(failures: number): number {
  return BACKOFF_MS[Math.min(Math.max(failures, 1), BACKOFF_MS.length) - 1] ?? 5000;
}

/** The next respawn: one more failure, its backoff, and when it is due. */
function respawn(model: LinkModel, now: number, effects: LinkEffect[]): LinkModel {
  const failures = model.failures + 1;
  const delayMs = backoffMs(failures);
  effects.push({ type: "respawn", delayMs });
  return { ...model, failures, retryAt: now + delayMs, answered: false };
}

/**
 * One row of the table of docs/remote.md section 4. Pairs the table does not name change nothing.
 * `Retry now` while connecting or lost (docs/extension.md section 15.4) spawns at once.
 */
export function reduce(
  model: LinkModel,
  event: LinkEvent,
  now: number,
): { model: LinkModel; effects: LinkEffect[] } {
  const effects: LinkEffect[] = [];
  const done = (next: LinkModel) => ({ model: next, effects });
  const { state } = model;
  switch (event.type) {
    case "connect":
      if (state !== "idle") return done(model);
      effects.push({ type: "spawn" });
      return done({ ...model, state: "connecting", reason: null, retryAt: null, answered: false });
    case "hello":
      if (state !== "connecting" && state !== "lost") return done(model);
      if (event.ok) {
        effects.push({ type: "flush" });
        return done({
          ...model,
          state: "connected",
          reason: null,
          failures: 0,
          lostAt: null,
          retryAt: null,
          answered: true,
        });
      }
      effects.push({ type: "close" });
      return done({ ...model, state: "incompatible", reason: event.reason, retryAt: null });
    case "exit": {
      const code = event.code;
      if (
        state === "idle" ||
        state === "refused" ||
        state === "incompatible" ||
        state === "removed"
      )
        return done(model);
      if (code === 3 || (code === 1 && !model.answered)) {
        return done({
          ...model,
          state: "refused",
          reason: code === 3 ? "key" : "setup",
          retryAt: null,
        });
      }
      if (state === "connected") {
        // Exit 1 after `hello`: the setup had passed, so the child was ended from outside.
        effects.push({ type: "rejectAll" });
        const lost = {
          ...model,
          state: "lost" as const,
          reason:
            REASON_OF_EXIT[code] === "setup" ? "dropped" : (REASON_OF_EXIT[code] ?? "dropped"),
          lostAt: now,
          failures: 0,
        };
        return done(respawn(lost, now, effects));
      }
      if (code === 2 || code === 4 || code === 5 || code === 6) {
        let next: LinkModel = { ...model, reason: REASON_OF_EXIT[code] ?? null };
        if (code === 5 && state === "connecting" && now - model.lastServe >= SERVE_EVERY_MS) {
          effects.push({ type: "startServe" });
          next = { ...next, lastServe: now };
        }
        return done(respawn(next, now, effects));
      }
      return done(model);
    }
    case "firstHelloTimeout":
      if (state !== "connecting") return done(model);
      return done(respawn({ ...model, reason: "timeout" }, now, effects));
    case "callTimeout":
      if (state !== "connected") return done(model);
      effects.push({ type: "rejectAll" });
      return done(
        respawn(
          { ...model, state: "lost", reason: "timeout", lostAt: now, failures: 0 },
          now,
          effects,
        ),
      );
    case "disconnect":
      if (state === "idle" || state === "removed") return done(model);
      effects.push({ type: "close" });
      return done({
        ...model,
        state: "idle",
        reason: null,
        retryAt: null,
        answered: false,
        autoConnect: false,
      });
    case "retry":
    case "paired":
      if (state === "refused" || state === "incompatible") {
        effects.push({ type: "spawn" });
        return done({
          ...model,
          state: "connecting",
          reason: null,
          retryAt: null,
          answered: false,
        });
      }
      if (event.type === "retry" && (state === "connecting" || state === "lost")) {
        effects.push({ type: "spawn" });
        return done({ ...model, retryAt: null, answered: false });
      }
      if (event.type === "retry" && state === "idle")
        return reduce(model, { type: "connect" }, now);
      return done(model);
    case "unpair":
      if (state === "removed") return done(model);
      effects.push({ type: "close" }, { type: "pairRemove" }, { type: "dropUncertain" });
      return done({ ...model, state: "removed", retryAt: null, answered: false });
    case "quit":
      effects.push({ type: "close" });
      return done(model);
  }
}

/** A refusal or failure of a remote call: the kinds of the protocol plus `away`, `refused`, `incompatible`. */
export class RemoteError extends Error {
  readonly kind: string;
  readonly data: Record<string, unknown>;
  /** True when desktop's host sent the refusal. */
  readonly answered: boolean;
  constructor(kind: string, message: string, data: Record<string, unknown> = {}, answered = false) {
    super(message);
    this.name = "RemoteError";
    this.kind = kind;
    this.data = data;
    this.answered = answered;
  }
}

/** The one write whose reply was lost (docs/remote.md section 4, Writes), kept across restarts. */
export interface UncertainWrite {
  id: string;
  method: string;
  params: Record<string, unknown>;
  /** The `change` or `command` ID. */
  key: string;
  sentAt: number;
}

/** The answer to the uncertain write after the next `hello`: `HostView.reconciled`. */
export interface Reconciled {
  method: string;
  key: string;
  params: Record<string, unknown>;
  outcome: "applied" | "refused";
  reason: string | null;
  /** The code of desktop's refusal (docs/extension.md section 6.13). */
  code: string | null;
  /** What desktop answered to an applied write, such as the Run a start made; else null. */
  result: unknown;
  at: number;
}

export interface UncertainStore {
  get(): UncertainWrite | null;
  set(value: UncertainWrite | null): void;
}

export function memoryStore(initial: UncertainWrite | null = null): UncertainStore {
  let value = initial;
  return {
    get: () => value,
    set: (next) => {
      value = next;
    },
  };
}

/** A write is a call whose params have a string `change` or `command`. */
export function writeKey(params: Record<string, unknown>): string | null {
  if (typeof params.change === "string") return params.change;
  if (typeof params.command === "string") return params.command;
  return null;
}

/** `h-` plus the first 16 hex digits of SHA-256 of the key: the host's ref (docs/remote.md). */
export function refOf(peerKeyHex: string): string {
  return `h-${createHash("sha256").update(Buffer.from(peerKeyHex, "hex")).digest("hex").slice(0, 16)}`;
}

/** The same 16 digits in upper case, in groups of four: `3F2A-9C11-77D0-1B4E`. */
export function fingerprintOf(peerKeyHex: string): string {
  const digits = refOf(peerKeyHex).slice(2).toUpperCase();
  return digits.match(/.{4}/g)?.join("-") ?? digits;
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

const defaultSpawn: SpawnFn = (command, args, env) =>
  nodeSpawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env });

export interface RemoteLinkOptions {
  binary: string;
  root: string;
  /** The label or ref `client --host` takes: always `desktop` in the extension. */
  host: string;
  /** The pinned key of the profile (`peerKey`): `hello.host` must equal it. */
  peerKey: string;
  spawn?: SpawnFn;
  execPath?: string;
  now?: () => number;
  timers?: Timers;
  store?: UncertainStore;
  log?: (line: string) => void;
  startServe?: () => Promise<void>;
  /** Runs `pair remove` for the unpair row. */
  pairRemove?: () => Promise<void>;
  autoConnect?: boolean;
}

interface Pending {
  id: string;
  method: string;
  params: Record<string, unknown>;
  key: string | null;
  /** When it was written to the child. */
  at?: number;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  /** The uncertain write sent again after `hello`: its answer becomes `reconciled`. */
  replay?: UncertainWrite;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Round trips kept for `Connected · 23 ms`: the smallest of the newest few. */
const RTT_SAMPLES = 8;

/** The clock is asked again, up to this often and a second apart, until a round trip was short. */
const CLOCK_TRIES = 4;
const CLOCK_AGAIN_MS = 1000;
const CLOCK_SHORT_MS = 300;

/**
 * One paired host. `call` sends one request at a time in order; a host that is not connected
 * rejects at once. Listeners hear every change of state and what became of a write. An answer
 * alone is no news: a desktop tab that reads again on news would read without end.
 */
export class RemoteLink {
  readonly ref: string;
  readonly fingerprint: string;
  model: LinkModel;
  /** `hello.methods` of the last connection. */
  methods: string[] = [];
  /** `time − (sent + received) / 2` of `askClock`, display only (docs/remote.md section 6). */
  clockOffsetMs: number | null = null;
  /** The round trip it was measured over on this connection. */
  private clockTook = Infinity;
  /** `hello.started`: a new value means desktop's host restarted. */
  started: number | null = null;
  reconciled: Reconciled | null = null;
  /** The last 512 bytes of the child's stderr. */
  detail = "";
  spawns = 0;
  private readonly options: RemoteLinkOptions;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly store: UncertainStore;
  private readonly spawnFn: SpawnFn;
  private child: ChildLike | null = null;
  private generation = 0;
  private queue: Pending[] = [];
  private inflight: Pending | null = null;
  private callTimer: unknown = null;
  private helloTimer: unknown = null;
  private respawnTimer: unknown = null;
  /** The requests the pace allows now, as of `pacedAt`, and the timer of the one that waits. */
  private allowed = CALL_BURST;
  private pacedAt = 0;
  private paceTimer: unknown = null;
  private helloId: string | null = null;
  private replaying = false;
  /** Set by `dispose`: the state stays as it was, but nothing answers a call any more. */
  private ended = false;
  private counter = 0;
  private readonly prefix = randomBytes(4).toString("hex");
  private readonly rtts: number[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly connectedListeners = new Set<() => void>();

  constructor(options: RemoteLinkOptions) {
    this.options = options;
    this.ref = refOf(options.peerKey);
    this.fingerprint = fingerprintOf(options.peerKey);
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? realTimers;
    this.store = options.store ?? memoryStore();
    this.spawnFn = options.spawn ?? defaultSpawn;
    this.model = initialModel(options.autoConnect ?? true);
  }

  get state(): LinkStateName {
    return this.model.state;
  }

  /** The smallest recent round trip, in milliseconds, or null before the first. */
  get rttMs(): number | null {
    return this.rtts.length ? Math.min(...this.rtts) : null;
  }

  /**
   * The write whose reply was lost, until desktop answers it. One that is on its way over a link
   * that stands was not sent before a drop.
   */
  get uncertain(): UncertainWrite | null {
    return this.model.state === "connected" && !this.replaying ? null : this.store.get();
  }

  /** Nothing is in flight or queued: the watch loop may send its `journal.wait` (section 15.2). */
  idle(): boolean {
    return (
      this.model.state === "connected" &&
      !this.inflight &&
      this.queue.length === 0 &&
      !this.replaying
    );
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runs each time `hello` is answered. */
  onConnected(listener: () => void): () => void {
    this.connectedListeners.add(listener);
    return () => this.connectedListeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** Starts the link when `autoConnect` allows it (the extension's start). */
  start(): void {
    if (this.model.autoConnect) this.dispatch({ type: "connect" });
  }

  connect(): void {
    this.dispatch({ type: "connect" });
  }

  /** `Retry now` (alt+r, section 15.4), or Retry after a refusal. */
  retry(): void {
    this.dispatch({ type: "retry" });
  }

  paired(): void {
    this.dispatch({ type: "paired" });
  }

  disconnect(): void {
    this.dispatch({ type: "disconnect" });
  }

  unpair(): void {
    this.dispatch({ type: "unpair" });
  }

  /** The extension ends: every child closes; `autoConnect` is unchanged. */
  dispose(): void {
    this.dispatch({ type: "quit" });
    this.listeners.clear();
    this.connectedListeners.clear();
  }

  /** Ends like `dispose` and resolves once the child has ended (the extension's deactivation). */
  async shutdown(): Promise<void> {
    const child = this.child;
    const ended = child
      ? new Promise<void>((resolve) => child.once("close", () => resolve()))
      : Promise.resolve();
    this.dispose();
    await ended;
  }

  /** Feeds one event through the table and runs its effects. */
  dispatch(event: LinkEvent): void {
    const before = this.model;
    const { model, effects } = reduce(before, event, this.now());
    this.model = model;
    if (model.state !== before.state)
      this.options.log?.(
        `desktop link: ${before.state} -> ${model.state}${model.reason ? ` (${model.reason})` : ""}`,
      );
    for (const effect of effects) this.run(effect);
    // Only a connected link answers. Whatever ended this one, no call waits for a child that is gone:
    // the session window reads desktop inside its refresh, so one such call would stop it for good.
    if (event.type === "quit") this.ended = true;
    if (this.ended || model.state !== "connected") this.rejectAll();
    this.changed();
  }

  private run(effect: LinkEffect): void {
    switch (effect.type) {
      case "spawn":
        this.cancelRespawn();
        this.spawn();
        return;
      case "respawn":
        this.cancelRespawn();
        this.respawnTimer = this.timers.set(() => {
          this.respawnTimer = null;
          if (this.model.state === "connecting" || this.model.state === "lost") this.spawn();
        }, effect.delayMs);
        return;
      case "startServe":
        this.options.startServe?.().catch((error: unknown) => {
          this.options.log?.(`desktop link: serve did not start: ${String(error)}`);
        });
        return;
      case "flush":
        this.flush();
        return;
      case "rejectAll":
        this.rejectAll();
        return;
      case "close":
        this.cancelRespawn();
        this.closeChild();
        return;
      case "pairRemove":
        this.options.pairRemove?.().catch((error: unknown) => {
          this.options.log?.(`desktop link: pair remove failed: ${String(error)}`);
        });
        return;
      case "dropUncertain":
        this.store.set(null);
        return;
    }
  }

  private cancelRespawn(): void {
    if (this.respawnTimer !== null) this.timers.clear(this.respawnTimer);
    this.respawnTimer = null;
  }

  private nextId(): string {
    this.counter += 1;
    return `ext-${this.prefix}-r${this.counter}`;
  }

  private spawn(): void {
    this.closeChild(true);
    const generation = ++this.generation;
    const spec = hostCommand(
      this.options.binary,
      ["client", "--root", this.options.root, "--host", this.options.host],
      this.options.execPath,
    );
    let child: ChildLike;
    try {
      child = this.spawnFn(spec.command, spec.args, spec.env);
    } catch (error) {
      this.detail = String(error).slice(-512);
      this.timers.set(() => this.exited(generation, 1), 0);
      return;
    }
    this.spawns += 1;
    this.child = child;
    child.stdin?.on("error", () => undefined);
    if (child.stdout) {
      createInterface({ input: child.stdout }).on("line", (line) => {
        if (generation === this.generation) this.line(line);
      });
    }
    child.stderr?.on("data", (data: Buffer) => {
      this.detail = (this.detail + data.toString("utf8")).slice(-512);
    });
    child.once("error", (error) => {
      this.detail = (this.detail + error.message).slice(-512);
      this.exited(generation, 1);
    });
    child.once("close", (code) => this.exited(generation, code ?? 6));
    // A new connection has its whole burst; `hello` is the first request of it.
    this.allowed = CALL_BURST - 1;
    this.pacedAt = this.now();
    this.helloId = this.nextId();
    this.write(child, this.helloId, "hello", {});
    if (this.helloTimer !== null) this.timers.clear(this.helloTimer);
    this.helloTimer = this.timers.set(() => {
      this.helloTimer = null;
      if (generation !== this.generation || this.model.answered) return;
      if (this.model.state === "connecting") {
        this.closeChild(true);
        this.dispatch({ type: "firstHelloTimeout" });
      }
    }, FIRST_HELLO_MS);
  }

  private write(
    child: ChildLike,
    id: string,
    method: string,
    params: Record<string, unknown>,
  ): void {
    child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", protocol: 1, id, method, params }) + "\n");
  }

  private exited(generation: number, code: number): void {
    if (generation !== this.generation) return;
    this.child = null;
    this.helloId = null;
    if (this.helloTimer !== null) this.timers.clear(this.helloTimer);
    this.helloTimer = null;
    this.stopCallTimer();
    this.dispatch({ type: "exit", code });
  }

  /** Closes the current child; with `now` it is killed at once (a timeout, a respawn). */
  private closeChild(now = false): void {
    const child = this.child;
    this.generation += 1;
    this.child = null;
    this.helloId = null;
    this.stopCallTimer();
    if (!child) return;
    if (now) {
      child.kill();
      return;
    }
    child.stdin?.end();
    this.timers.set(() => child.kill(), KILL_AFTER_MS);
  }

  private line(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    if (message.id !== undefined && message.id === this.helloId) {
      this.helloAnswer(message);
      return;
    }
    const pending = this.inflight;
    if (!pending || message.id !== pending.id) return;
    this.inflight = null;
    this.stopCallTimer();
    if (pending.method !== "journal.wait" && pending.at !== undefined)
      this.sample(this.now() - pending.at);
    const write = pending.key !== null || pending.replay !== undefined;
    if (pending.key !== null) this.store.set(null);
    if (isRecord(message.error)) {
      const data = isRecord(message.error.data) ? message.error.data : {};
      const kind = typeof data.kind === "string" ? data.kind : "internal";
      const text =
        typeof message.error.message === "string" && message.error.message
          ? refusalText(data, message.error.message.slice(0, 2000))
          : inWords("remote.error.refused", "desktop refused the request.");
      if (pending.replay) this.reconcile(pending.replay, "refused", text, refusalCode(data));
      pending.reject(new RemoteError(kind, text, data, true));
    } else {
      if (pending.replay)
        this.reconcile(pending.replay, "applied", null, null, message.result ?? null);
      pending.resolve(message.result);
    }
    if (pending.replay) this.replaying = false;
    this.pump();
    if (write) this.changed();
  }

  private sample(ms: number): void {
    this.rtts.push(Math.max(0, Math.round(ms)));
    if (this.rtts.length > RTT_SAMPLES) this.rtts.shift();
  }

  private reconcile(
    write: UncertainWrite,
    outcome: "applied" | "refused",
    reason: string | null,
    code: string | null = null,
    result: unknown = null,
  ): void {
    this.reconciled = {
      method: write.method,
      key: write.key,
      params: write.params,
      outcome,
      reason,
      code,
      result,
      at: this.now(),
    };
  }

  /**
   * Asks desktop for its time, before anything else that waits. The `hello` that opens a
   * connection waits in the client until desktop dials, up to 18 s: its answer says nothing about
   * the clocks. Of the answers to these the one of the shortest round trip counts.
   */
  private askClock(left = CLOCK_TRIES): void {
    const { generation } = this;
    const asked: Pending = {
      id: this.nextId(),
      method: "hello",
      params: {},
      key: null,
      resolve: (result) => {
        const received = this.now();
        const sent = asked.at ?? received;
        if (
          isRecord(result) &&
          typeof result.time === "number" &&
          received - sent < this.clockTook
        ) {
          this.clockTook = received - sent;
          const offset = Math.round(result.time - (sent + received) / 2);
          if (offset !== this.clockOffsetMs) {
            this.clockOffsetMs = offset;
            this.changed();
          }
        }
        if (this.clockTook <= CLOCK_SHORT_MS || left <= 1) return;
        this.timers.set(() => {
          if (generation !== this.generation) return;
          this.askClock(left - 1);
          this.pump();
        }, CLOCK_AGAIN_MS);
      },
      reject: () => undefined,
    };
    this.queue.unshift(asked);
  }

  private helloAnswer(message: Record<string, unknown>): void {
    this.helloId = null;
    if (this.helloTimer !== null) this.timers.clear(this.helloTimer);
    this.helloTimer = null;
    const result = isRecord(message.result) ? message.result : null;
    if (!result || result.protocol !== 1) {
      this.dispatch({ type: "hello", ok: false, reason: "protocol" });
      return;
    }
    if (result.host !== this.options.peerKey) {
      this.dispatch({ type: "hello", ok: false, reason: "identity" });
      return;
    }
    this.methods = Array.isArray(result.methods)
      ? result.methods.filter((m): m is string => typeof m === "string")
      : [];
    if (typeof result.started === "number") this.started = result.started;
    this.clockTook = Infinity;
    this.askClock();
    this.dispatch({ type: "hello", ok: true });
    for (const listener of this.connectedListeners) listener();
  }

  /** `hello` answered: the uncertain write goes first, verbatim, then the queue. */
  private flush(): void {
    const stored = this.store.get();
    if (stored && this.child) {
      this.replaying = true;
      this.send({
        id: stored.id,
        method: stored.method,
        params: stored.params,
        key: stored.key,
        resolve: () => undefined,
        reject: () => undefined,
        replay: stored,
      });
      return;
    }
    this.pump();
  }

  /**
   * Sends one request. Rejects at once while the host is not connected (`refused` or
   * `incompatible` in those states, `away` in the others), with `data { host, state }`. Every
   * call has 35 s (docs/remote.md section 6); `_timeoutMs` keeps the signature of `HostClient.call`.
   */
  call(method: string, params: Record<string, unknown>, _timeoutMs?: number): Promise<unknown> {
    const state = this.model.state;
    if (state !== "connected" || this.ended) {
      const kind = state === "refused" || state === "incompatible" ? state : "away";
      const is = state === "removed" ? "not paired" : state === "connected" ? "closed" : state;
      return Promise.reject(
        new RemoteError(kind, inWords(`remote.error.state.${state}`, `desktop is ${is}.`), {
          host: this.ref,
          state,
        }),
      );
    }
    if (this.queue.length >= MAX_QUEUED)
      return Promise.reject(
        new RemoteError("invalid", inWords("remote.error.queueFull", "Too many pending requests.")),
      );
    return new Promise((resolve, reject) => {
      this.queue.push({
        id: this.nextId(),
        method,
        params,
        key: writeKey(params),
        resolve,
        reject,
      });
      this.pump();
    });
  }

  private pump(): void {
    if (this.model.state !== "connected" || this.inflight || this.replaying || !this.child) return;
    if (this.queue.length === 0 || this.paceTimer !== null) return;
    this.refill();
    if (this.allowed < 1) {
      this.paceTimer = this.timers.set(
        () => {
          this.paceTimer = null;
          this.pump();
        },
        Math.ceil(((1 - this.allowed) * 1000) / CALLS_PER_SECOND),
      );
      return;
    }
    this.send(this.queue.shift()!);
  }

  private refill(): void {
    const now = this.now();
    const grown = (Math.max(0, now - this.pacedAt) * CALLS_PER_SECOND) / 1000;
    this.allowed = Math.min(CALL_BURST, this.allowed + grown);
    this.pacedAt = now;
  }

  private send(pending: Pending): void {
    const child = this.child;
    if (!child) return;
    this.refill();
    this.allowed -= 1;
    pending.at = this.now();
    this.inflight = pending;
    if (pending.key !== null && !pending.replay) {
      this.store.set({
        id: pending.id,
        method: pending.method,
        params: pending.params,
        key: pending.key,
        sentAt: this.now(),
      });
    }
    this.write(child, pending.id, pending.method, pending.params);
    const generation = this.generation;
    this.callTimer = this.timers.set(() => {
      this.callTimer = null;
      if (generation !== this.generation || this.inflight !== pending) return;
      // A call that passed 35 s: the link counts as lost and the child is ended.
      this.closeChild(true);
      this.dispatch({ type: "callTimeout" });
    }, CALL_MS);
  }

  private stopCallTimer(): void {
    if (this.callTimer !== null) this.timers.clear(this.callTimer);
    this.callTimer = null;
  }

  private rejectAll(): void {
    const sent = this.inflight;
    const pending = [...(sent ? [sent] : []), ...this.queue];
    this.inflight = null;
    this.queue = [];
    this.replaying = false;
    if (this.paceTimer !== null) this.timers.clear(this.paceTimer);
    this.paceTimer = null;
    const dropped = inWords("remote.error.dropped", "The connection to desktop dropped.");
    for (const call of pending) {
      if (call.replay) continue;
      // Only the write that was sent is uncertain; a queued one never left this computer.
      const uncertain =
        call === sent && call.key !== null ? { method: call.method, key: call.key } : undefined;
      call.reject(
        new RemoteError("away", dropped, {
          host: this.ref,
          state: this.model.state,
          ...(uncertain ? { uncertain } : {}),
        }),
      );
    }
  }
}
