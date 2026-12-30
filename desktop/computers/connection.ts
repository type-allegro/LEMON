// The connection to one paired computer (docs/remote.md section 4, docs/desktop.md section 10.9): its
// states, its waits, and the calls that go over it one after the other. Pure: `step` answers the next
// state and what is to be done, and computers.ts does it.
import { createHash } from "node:crypto";
import { MAX_FRAME } from "../host/client.ts";
import { longOf } from "../host/connections.ts";
import { isFields } from "../settings/settings.ts";

export const PROTOCOL = 1;
/**
 * For how long a call may wait for its answer before the connection counts as lost. One that takes
 * longer at the own host, as a push does, has the time it has there.
 */
export const CALL_MS = 35_000;
/** For how long a client may wait for the first answer of its host. */
export const HELLO_MS = 60_000;
/** The waits before the next client, the last one again and again. */
export const WAITS_MS: readonly number[] = [500, 1_000, 2_000, 4_000, 5_000];
/** How many calls wait behind the one that is asked, beside the rounds of the main process. */
export const MOST_WAITING = 32;

/**
 * `connecting`: it was not reached since it was paired or this window opened. `lost`: it was. Both try
 * again by themselves; `refused` and `incompatible` do not.
 */
export type Phase = "connecting" | "connected" | "lost" | "refused" | "incompatible";

/**
 * `waiting`: its host did not dial. `address`: this computer cannot listen where the pairing says.
 * `dropped`: the connection ended. `late`: an answer did not come. `key`: it did not prove its key.
 * `setup`: the client cannot use the pairing. `protocol`, `identity`: what `hello` said.
 */
export type Reason =
  "waiting" | "address" | "dropped" | "late" | "key" | "setup" | "protocol" | "identity";

/**
 * Whose a call is. `page`. `carrier`: one that an agent waits for. `round`: one of those that the
 * main process asks again and again (docs/inside.md section 9.3), which waits behind the others.
 */
export type Whose = "page" | "carrier" | "round";

interface Line {
  id: string;
  text: string;
}
/** A request with the time its answer may take. */
interface Timed extends Line {
  limit: number;
}
interface Call extends Timed {
  call: number;
  whose: Whose;
  /**
   * The page sent it with a `change`: the host does it once, however often it is asked. What the
   * carrier sent is not sent again: its agent has an answer by then.
   */
  isWrite: boolean;
}

export interface Connection {
  readonly ref: string;
  readonly phase: Phase;
  readonly reason: Reason | null;
  /** When its host answered last. */
  readonly seen: number | null;
  /** The number of the client that was started last. What an earlier one says does not count. */
  readonly client: number;
  readonly runs: boolean;
  /** The `hello` that is not answered yet. */
  readonly hello: string | null;
  /** The clients that ended since its host answered last. */
  readonly failures: number;
  /** What its host serves to this computer. */
  readonly methods: ReadonlySet<string>;
  /** The request that is asked now. Without `call` it is the write that is sent again. */
  readonly asked: Call | (Timed & { call: null }) | null;
  readonly waiting: readonly Call[];
  /** The write whose answer was lost with the connection. */
  readonly unsure: Timed | null;
  /** The IDs of its requests are this and a number. */
  readonly prefix: string;
  readonly requests: number;
}

export type Heard =
  /** It was paired, also anew. */
  | { is: "paired" }
  | {
      is: "call";
      call: number;
      method: string;
      params: Record<string, unknown>;
      /** Without it, the page's. */
      whose?: Whose;
    }
  | { is: "line"; client: number; text: string; at: number }
  /** `code` is null for a client that was ended from outside or could not be started. */
  | { is: "exit"; client: number; code: number | null }
  /** The time that was asked for is over. */
  | { is: "time" }
  /** It is not paired any more, or the window closes. */
  | { is: "over" };

/** Why a call is not asked, or has no answer. */
export type Refused = "away" | "unsupported" | "many" | "large" | "notJson";

export type Effect =
  /** Starts a client, whose first line is `text`. */
  | { do: "start"; client: number; text: string }
  | { do: "write"; client: number; text: string }
  /** Lets the client end by itself, or ends it at once. */
  | { do: "end" | "kill"; client: number }
  /** Tells when `ms` are over, in the place of what was asked for before. Null: does not tell. */
  | { do: "time"; ms: number | null }
  | { do: "answer"; call: number; reply: Reply }
  | { do: "refuse"; call: number; why: Refused };

export interface Step {
  state: Connection;
  effects: Effect[];
}

/** An answer of a host as it was sent. */
export type Reply =
  { ok: true; result: unknown } | { ok: false; message: string; data: Record<string, unknown> };

export const newConnection = (ref: string, prefix: string, seen: number | null): Connection => ({
  ref,
  phase: "connecting",
  reason: null,
  seen,
  client: 0,
  runs: false,
  hello: null,
  failures: 0,
  methods: new Set(),
  asked: null,
  waiting: [],
  unsure: null,
  prefix,
  requests: 0,
});

/** The name of a host by its key in hex (docs/remote.md, the terms at the top). */
export const refOf = (key: string): string =>
  `h-${createHash("sha256").update(Buffer.from(key, "hex")).digest("hex").slice(0, 16)}`;
export const isRef = (value: unknown): value is string =>
  typeof value === "string" && /^h-[0-9a-f]{16}$/.test(value);

/**
 * The paired computer that a call of the page names in its options, null for the host of this one, and
 * undefined for options that are none.
 */
export function computerIn(options: unknown): string | null | undefined {
  if (options === undefined || options === null) return null;
  if (!isFields(options) || Object.keys(options).some((name) => name !== "computer"))
    return undefined;
  const { computer } = options;
  if (computer === undefined) return null;
  return isRef(computer) ? computer : undefined;
}

function requestOf(id: string, method: string, params: Record<string, unknown>): Line {
  return { id, text: JSON.stringify({ jsonrpc: "2.0", protocol: PROTOCOL, id, method, params }) };
}

/** One line of a client. Null for a line that answers nothing. */
function replyIn(text: string): { id: string; reply: Reply } | null {
  let said: unknown;
  try {
    said = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isFields(said) || typeof said.id !== "string") return null;
  const { id, error, result } = said;
  if (!isFields(error)) return { id, reply: { ok: true, result } };
  const message = typeof error.message === "string" ? error.message : "";
  return { id, reply: { ok: false, message, data: isFields(error.data) ? error.data : {} } };
}

/** The methods of the host that said `hello`, or why this window cannot work with it. */
function served(reply: Reply, ref: string): Set<string> | "protocol" | "identity" {
  const hello = reply.ok && isFields(reply.result) ? reply.result : {};
  const { protocol, host, methods } = hello;
  if (protocol !== PROTOCOL || !Array.isArray(methods)) return "protocol";
  // The client let only the paired key in. This holds also when its file is another one by now.
  if (typeof host !== "string" || refOf(host) !== ref) return "identity";
  return new Set(methods.filter((method) => typeof method === "string"));
}

/** The exit codes of `lemonade-host client` that leave the computer to be tried again. */
const reasonOf = (code: number | null): Reason =>
  code === 2 ? "waiting" : code === 4 ? "address" : "dropped";

/** The state while a step changes it, and what the step wants done. */
class Turn {
  to: { -readonly [K in keyof Connection]: Connection[K] };
  readonly effects: Effect[] = [];

  constructor(before: Connection) {
    this.to = { ...before };
  }

  private nextId(): string {
    this.to.requests += 1;
    return `${this.to.prefix}-${this.to.requests}`;
  }

  /** Starts a client, whose `hello` is answered when its host is there. */
  begin(): void {
    const { to, effects } = this;
    const { id, text } = requestOf(this.nextId(), "hello", {});
    to.client += 1;
    to.runs = true;
    to.hello = id;
    effects.push({ do: "start", client: to.client, text }, { do: "time", ms: HELLO_MS });
  }

  /** The client goes, if one runs. */
  close(how: "end" | "kill"): void {
    const { to, effects } = this;
    if (to.runs) effects.push({ do: how, client: to.client });
    to.runs = false;
    to.hello = null;
  }

  /** No call waits for a client that is gone. */
  private release(): void {
    const { to, effects } = this;
    const { asked, waiting } = to;
    // What was sent again and lost again is not sent a third time: it can be what ends the connection.
    if (asked) to.unsure = asked.call !== null && asked.isWrite ? asked : null;
    for (const { call } of [...(asked ? [asked] : []), ...waiting])
      if (call !== null) effects.push({ do: "refuse", call, why: "away" });
    to.asked = null;
    to.waiting = [];
  }

  /** The client is gone, and the next one is started after a while. */
  lose(reason: Reason): void {
    const { to, effects } = this;
    this.release();
    if (to.phase === "connected") to.phase = "lost";
    to.reason = reason;
    const wait = WAITS_MS[Math.min(to.failures, WAITS_MS.length - 1)]!;
    to.failures += 1;
    effects.push({ do: "time", ms: wait });
  }

  /** Nothing is tried until the two are paired anew. */
  stop(phase: "refused" | "incompatible", reason: Reason): void {
    const { to, effects } = this;
    this.release();
    this.close("end");
    to.phase = phase;
    to.reason = reason;
    effects.push({ do: "time", ms: null });
  }

  /** From the beginning, with what the pairing says now. */
  renew(): void {
    const { to } = this;
    this.release();
    // One that waits for its host does not read that it is to end, and holds the port.
    this.close("kill");
    to.phase = "connecting";
    to.reason = null;
    to.failures = 0;
    this.begin();
  }

  over(): void {
    const { to, effects } = this;
    const isIdle = to.phase !== "connected";
    this.release();
    this.close(isIdle ? "kill" : "end");
    to.unsure = null;
    to.phase = "lost";
    effects.push({ do: "time", ms: null });
  }

  take(event: Extract<Heard, { is: "call" }>): void {
    const { to, effects } = this;
    const { call, method, params, whose = "page" } = event;
    const refuse = (why: Refused) => void effects.push({ do: "refuse", call, why });
    if (to.phase !== "connected") return refuse("away");
    if (!to.methods.has(method)) return refuse("unsupported");
    const first = to.waiting.filter((one) => one.whose !== "round");
    const rounds = to.waiting.slice(first.length);
    // Of the rounds each kind has one at most here, so they are not counted.
    if (to.asked && whose !== "round" && first.length >= MOST_WAITING) return refuse("many");
    let line: Line;
    try {
      line = requestOf(this.nextId(), method, params);
    } catch {
      return refuse("notJson");
    }
    if (Buffer.byteLength(line.text) >= MAX_FRAME) return refuse("large");
    const isWrite = whose === "page" && typeof params.change === "string";
    const limit = Math.max(CALL_MS, longOf(method) ?? 0);
    const next: Call = { ...line, call, whose, isWrite, limit };
    to.waiting = whose === "round" ? [...first, ...rounds, next] : [...first, next, ...rounds];
    if (!to.asked) this.ask();
  }

  /** The write that is unsure goes first, then what waits. */
  private ask(): void {
    const { to, effects } = this;
    const [next, ...rest] = to.waiting;
    if (to.unsure) to.asked = { ...to.unsure, call: null };
    else {
      to.asked = next ?? null;
      to.waiting = rest;
    }
    to.unsure = null;
    if (to.asked) effects.push({ do: "write", client: to.client, text: to.asked.text });
    effects.push({ do: "time", ms: to.asked?.limit ?? null });
  }

  hear({ text, at }: Extract<Heard, { is: "line" }>): void {
    const { to, effects } = this;
    const heard = replyIn(text);
    if (to.hello !== null) {
      if (heard?.id !== to.hello) return;
      const methods = served(heard.reply, to.ref);
      if (typeof methods === "string") return this.stop("incompatible", methods);
      Object.assign(to, { phase: "connected", reason: null, hello: null, failures: 0 });
      to.methods = methods;
      to.seen = at;
      return this.ask();
    }
    if (!to.asked) return;
    if (heard?.id !== to.asked.id) {
      // Out of step with its client: nothing it says can be given to a call any more.
      this.close("kill");
      return this.lose("dropped");
    }
    to.seen = at;
    const { call } = to.asked;
    if (call !== null) effects.push({ do: "answer", call, reply: heard.reply });
    this.ask();
  }

  exit(code: number | null): void {
    const { to } = this;
    to.runs = false;
    to.hello = null;
    if (code === 3) return this.stop("refused", "key");
    // One that was connected had a pairing it could use: Windows ends a killed program with 1.
    if (code === 1 && to.phase !== "connected") return this.stop("refused", "setup");
    this.lose(reasonOf(code));
  }

  time(): void {
    if (!this.to.runs) return this.begin();
    this.close("kill");
    this.lose("late");
  }
}

export function step(before: Connection, event: Heard): Step {
  const turn = new Turn(before);
  const isGone = "client" in event && (event.client !== before.client || !before.runs);
  if (!isGone)
    switch (event.is) {
      case "paired":
        turn.renew();
        break;
      case "call":
        turn.take(event);
        break;
      case "line":
        turn.hear(event);
        break;
      case "exit":
        turn.exit(event.code);
        break;
      case "time":
        turn.time();
        break;
      case "over":
        turn.over();
        break;
    }
  return { state: turn.to, effects: turn.effects };
}
