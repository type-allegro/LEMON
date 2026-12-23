// The pure core of the client connection manager (docs/remote.md section 4).
// No Node or Electron import, no timer, no I/O. step(state, event) returns the next state and a list
// of effects as data. desktop/hosts.cts performs the effects: it spawns children, writes lines, runs
// timers, saves remote.json and answers callers. Every event that needs the time carries it as at.
import type {
  BridgeReply,
  ClientErrorData,
  ClientErrorKind,
  ClientMethod,
  ClientState,
  ConnectionReason,
  ConnectionState,
  Destination,
  DispatchMethod,
  ErrorKind,
  Fingerprint,
  HostRef,
  HostView,
  Reconciled,
  UncertainWrite,
} from "./shapes.cjs";
import { CLIENT_METHODS, ERROR_KINDS } from "./shapes.cjs";

// ---- bounds ---------------------------------------------------------------------------------

export const PROTOCOL = 1;
/** One call may wait this long for its reply before the link counts as lost. */
export const CALL_LIMIT_MS = 35_000;
/** A child that has not answered hello after this long is killed and respawned. */
export const HELLO_LIMIT_MS = 60_000;
/** After stdin is closed a child that is still alive is killed. */
export const KILL_AFTER_MS = 1_500;
/** The local serve is started at most this often. */
export const SERVE_INTERVAL_MS = 10_000;
/** Calls waiting behind the one in flight. */
export const MAX_WAITING = 32;
/** Params serialize to at most this many bytes, so a request stays under the 16 MiB frame. */
export const MAX_PARAMS_BYTES = 16 * 1024 * 1024 - 1024;
/** The largest remote.json that is read. Params of one uncertain write are the bulk of it. */
export const MAX_STATE_BYTES = 17 * 1024 * 1024;
/** The most run counters that are kept. The oldest are dropped first. */
export const MAX_SEEN = 10_000;
export const BACKOFF_MS: readonly number[] = [500, 1000, 2000, 4000, 5000];
/** The label of the local host. */
export const LOCAL_LABEL = "This computer";

/** 0.5, 1, 2, 4 seconds and then 5 seconds for every further respawn. */
export function backoffMs(attempt: number): number {
  const index = Math.min(Math.max(0, Math.floor(attempt)), BACKOFF_MS.length - 1);
  return BACKOFF_MS[index] ?? 5000;
}

/** The methods docs/protocol.md and docs/runtime.md put on the bridge. shutdown is deliberately missing. */
export const ALLOWED_METHODS: ReadonlySet<string> = new Set([
  "hello",
  "host.status",
  "project.list",
  "project.create",
  "project.open",
  "project.edit",
  "project.propose",
  "project.impact",
  "project.confirm",
  "project.revert",
  "project.history",
  "project.change",
  "project.export",
  "context.preview",
  "run.list",
  "run.show",
  "run.events",
  "run.packet",
  "run.artifact",
  "run.start",
  "run.pause",
  "run.resume",
  "run.cancel",
  "run.retry",
  "run.assign",
  "run.approve",
  "run.reject",
  "run.recheck",
]);
const DISPATCH: ReadonlySet<string> = new Set<DispatchMethod>(["run.start", "run.assign"]);
const CLIENT_SET: ReadonlySet<string> = new Set<string>(CLIENT_METHODS);

// ---- small helpers --------------------------------------------------------------------------

const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const METHOD_PATTERN = /^[a-z][A-Za-z]*(\.[a-z][A-Za-z]*)*$/;
const HOST_PATTERN = /^(local|h-[0-9a-f]{16})$/;
const FINGERPRINT_PATTERN = /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/;
const TARGET_PATTERN = /^[A-Za-z0-9._/-]{1,110}$/;
const KEY_PATTERN = /^[0-9a-f]{64}$/;
const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}
export const isHostRef = (value: unknown): value is HostRef =>
  typeof value === "string" && HOST_PATTERN.test(value);
export const isFingerprint = (value: unknown): value is Fingerprint =>
  typeof value === "string" && FINGERPRINT_PATTERN.test(value);
export const isId = (value: unknown): value is string =>
  typeof value === "string" && ID_PATTERN.test(value);
const isSafeCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isErrorKind = (value: unknown): value is ErrorKind =>
  typeof value === "string" && (ERROR_KINDS as readonly string[]).includes(value);
const POISON = new Set(["__proto__", "constructor", "prototype"]);

/** "3F2A-9C11-77D0-1B4E" from 16 hex digits, in any case. */
export function fingerprintFromHex(hex16: string): Fingerprint {
  const up = hex16.toUpperCase();
  return [0, 4, 8, 12].map((i) => up.slice(i, i + 4)).join("-");
}
/** The fingerprint of "h-" plus 16 hex digits. */
export function fingerprintOfRef(ref: string): Fingerprint {
  return fingerprintFromHex(ref.slice(2));
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

// ---- text that reaches the renderer ---------------------------------------------------------

/**
 * Remove what must never reach the renderer from text that came from a child or a host: pairing
 * codes, long hex runs (keys), IP addresses with a port and file paths. Control characters become
 * spaces. The result has at most max characters, cut from the end.
 */
export function scrub(text: string, max = 2000): string {
  const clean = text
    .replace(/\blemon[ch]\d[0-9a-f\s-]{8,}/gi, "<code>")
    .replace(/\b[0-9a-f]{32,}\b/gi, "<key>")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g, "<address>")
    .replace(/\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b/gi, "<address>")
    .replace(
      /(?<![\w:])(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,5})?(?![\w:])/gi,
      "<address>",
    )
    .replace(/[A-Za-z]:[\\/][^\s"'<>|]*/g, "<path>")
    .replace(/\\\\[^\s"'<>|]+/g, "<path>")
    .replace(/(?<![\w.:/~-])~?\/(?:[\w.@+-]+\/)*[\w.@+-]+\/?/g, "<path>")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? clean.slice(clean.length - max) : clean;
}

const SENTENCE: Record<string, string> = {
  idle: "Disconnected.",
  connecting: "Connecting.",
  "connecting/waiting": "Waiting for the host to connect.",
  "connecting/address": "The listen address is not available on this computer. Connecting again.",
  "connecting/starting": "Starting the local host.",
  "connecting/dropped": "The connection dropped. Connecting again.",
  "connecting/timeout": "The host did not answer in time. Connecting again.",
  connected: "Connected.",
  lost: "The connection was lost. Trying again.",
  "lost/waiting": "The host is away. Trying again.",
  "lost/address": "The listen address is not available on this computer. Trying again.",
  "lost/starting": "The local host is not running. Starting it.",
  "lost/dropped": "The connection dropped. Trying again.",
  "lost/timeout": "The host did not answer in time. Trying again.",
  "refused/key":
    "The host did not prove the paired key. If LEMON on the host was reinstalled or rotated its key, pair again.",
  "refused/setup": "The pairing on this computer is not valid. Pair again.",
  "incompatible/protocol":
    "The host does not speak this version of the LEMON protocol. Update the older LEMON.",
  "incompatible/identity": "A different host answered than the one that was paired. Pair again.",
};
/** The English sentence for a state and reason. It never names a key, an address or a path. */
export function describe(state: ConnectionState, reason: ConnectionReason | null): string {
  return SENTENCE[state + "/" + reason] ?? SENTENCE[state] ?? "Not connected.";
}
/** "L's clock differs by N min." when the offset is above 120 s, else null. Display only. */
export function clockNote(label: string, offsetMs: number | null): string | null {
  if (offsetMs === null || Math.abs(offsetMs) <= 120_000) return null;
  return label + "'s clock differs by " + Math.round(Math.abs(offsetMs) / 60_000) + " min.";
}

// ---- refusals -------------------------------------------------------------------------------

export type Refusal = Extract<BridgeReply, { ok: false }>;
export function refuse(kind: ClientErrorKind, message: string, data?: ClientErrorData): Refusal {
  return { ok: false, error: data ? { message, kind, data } : { message, kind } };
}

// ---- destinations ---------------------------------------------------------------------------

function assignee(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const { provider, model } = value;
  if (typeof provider !== "string" || !/^[A-Za-z0-9._-]{1,32}$/.test(provider)) return null;
  if (model === undefined || model === null) return provider;
  if (typeof model !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(model)) return null;
  const text = provider + "/" + model;
  return TARGET_PATTERN.test(text) ? text : null;
}

/**
 * Where a dispatching call goes: the host's fingerprint and the sorted, distinct assignees named by
 * the params (implementation and regression of run.start, assignment of run.assign). Null when the
 * method does not dispatch or the params do not name their assignees.
 */
export function destinationOf(
  method: string,
  params: Record<string, unknown>,
  fingerprint: Fingerprint,
): Destination | null {
  if (!DISPATCH.has(method)) return null;
  const named =
    method === "run.start"
      ? [assignee(params.implementation), assignee(params.regression)]
      : [assignee(params.assignment)];
  if (named.some((n) => n === null)) return null;
  const targets = [...new Set(named as string[])].sort();
  return { host: fingerprint, targets };
}
export function sameDestination(a: Destination | null, b: Destination | null): boolean {
  if (!a || !b) return false;
  return (
    a.host === b.host &&
    a.targets.length === b.targets.length &&
    a.targets.every((target, index) => target === b.targets[index])
  );
}
/** True when the user has to confirm: the destination is not the stored one and not the one in confirm. */
export function needsConfirmation(
  destination: Destination,
  previous: Destination | null,
  confirm: Destination | null | undefined,
): boolean {
  return !sameDestination(destination, previous) && !sameDestination(destination, confirm ?? null);
}
const isDestination = (value: unknown): value is Destination =>
  isRecord(value) &&
  isFingerprint(value.host) &&
  Array.isArray(value.targets) &&
  value.targets.length >= 1 &&
  value.targets.length <= 4 &&
  value.targets.every((t) => typeof t === "string" && TARGET_PATTERN.test(t));

// ---- seen -----------------------------------------------------------------------------------

/**
 * hosts.seen: the stored value is a maximum. Without seq it only reads. A lower or equal seq changes
 * nothing. The oldest entries are dropped when more than MAX_SEEN are kept.
 */
export function mergeSeen(
  seen: Readonly<Record<string, number>>,
  key: string,
  seq: number | undefined,
): { seen: Record<string, number>; seq: number; previous: number | null; changed: boolean } {
  const previous = Object.hasOwn(seen, key) ? (seen[key] ?? null) : null;
  if (seq === undefined) return { seen: { ...seen }, seq: previous ?? 0, previous, changed: false };
  const next = previous === null ? seq : Math.max(previous, seq);
  if (next === previous) return { seen: { ...seen }, seq: next, previous, changed: false };
  const merged: Record<string, number> = { ...seen };
  delete merged[key];
  merged[key] = next;
  const keys = Object.keys(merged);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_SEEN))) delete merged[old];
  return { seen: merged, seq: next, previous, changed: true };
}

// ---- remote.json ----------------------------------------------------------------------------

export function emptyClientState(): ClientState {
  return { version: 1, current: "local", hosts: {}, seen: {}, confirmed: {}, uncertain: {} };
}

function recordOf<T>(
  value: unknown,
  accept: (item: unknown, key: string) => item is T,
  max: number,
): Record<string, T> | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length > max) return null;
  const out: Record<string, T> = {};
  for (const key of keys) {
    const item = value[key];
    if (POISON.has(key) || !accept(item, key)) return null;
    out[key] = item;
  }
  return out;
}

const isUncertain = (value: unknown): value is UncertainWrite =>
  isRecord(value) &&
  isId(value.id) &&
  typeof value.method === "string" &&
  METHOD_PATTERN.test(value.method) &&
  isPlainObject(value.params) &&
  typeof value.key === "string" &&
  isId(value.key) &&
  isSafeCount(value.sentAt);

/** Parse remote.json. Null when it is not valid JSON of the documented shape. */
export function parseClientState(text: string): ClientState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.version !== 1 || !isHostRef(raw.current)) return null;
  const hosts = recordOf(
    raw.hosts,
    (item): item is { autoConnect: boolean } =>
      isRecord(item) && typeof item.autoConnect === "boolean",
    64,
  );
  const seen = recordOf(raw.seen, (item): item is number => isSafeCount(item), MAX_SEEN);
  const confirmed = recordOf(
    raw.confirmed,
    (item, key): item is Destination => isId(key) && isDestination(item),
    10_000,
  );
  const uncertain = recordOf(
    raw.uncertain,
    (item, key): item is UncertainWrite => isHostRef(key) && isUncertain(item),
    16,
  );
  if (!hosts || !seen || !confirmed || !uncertain) return null;
  const clean: Record<string, { autoConnect: boolean }> = {};
  for (const [key, value] of Object.entries(hosts)) {
    if (!isHostRef(key)) return null;
    clean[key] = { autoConnect: value.autoConnect };
  }
  return { version: 1, current: raw.current, hosts: clean, seen, confirmed, uncertain };
}

// ---- validation of calls --------------------------------------------------------------------

export interface CallContext {
  /** True for local and every paired host. */
  known(ref: string): boolean;
  current: HostRef;
  /** What hosts.addresses returns, for pairBegin. */
  addresses: readonly string[];
  /** Ports the other hosts use, for pairBegin. */
  usedPorts: readonly number[];
  /** Labels in use, for pairBegin. */
  labels: readonly string[];
}
export type Checked =
  | { ok: false; refusal: Refusal }
  | { ok: true; route: "client"; method: ClientMethod; params: Record<string, unknown> }
  | {
      ok: true;
      route: "host";
      host: HostRef;
      method: string;
      params: Record<string, unknown>;
      confirm: Destination | null;
    };
const bad = (kind: ClientErrorKind, message: string): { ok: false; refusal: Refusal } => ({
  ok: false,
  refusal: refuse(kind, message),
});

/** The lowest free port from 47100 to 47107, or null when all eight are taken. */
export function defaultPort(used: readonly number[]): number | null {
  for (let port = 47100; port <= 47107; port += 1) if (!used.includes(port)) return port;
  return null;
}

/** IPv4 classes of wire::allowed, in the order the app offers them. Null when LEMON does not use it. */
export function addressRank(address: string): 0 | 1 | 2 | null {
  const match = IPV4_PATTERN.exec(address);
  if (!match) return null;
  const [a, b, c, d] = match.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((n) => n > 255)) return null;
  if (a === 100 && b >= 64 && b <= 127) return 0;
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 1;
  if (a === 127) return 2;
  return null;
}
/** Sort addresses: tailnet first, then private, then loopback. Drops what LEMON does not use. */
export function offeredAddresses(found: readonly string[]): string[] {
  return [...new Set(found)]
    .filter((address) => addressRank(address) !== null)
    .sort((x, y) => (addressRank(x) ?? 9) - (addressRank(y) ?? 9) || (x < y ? -1 : x > y ? 1 : 0));
}

function checkLabel(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  const size = byteLength(trimmed);
  return size >= 1 && size <= 64 && !CONTROL.test(trimmed) ? trimmed : null;
}

function exactKeys(params: Record<string, unknown>, required: string[], optional: string[] = []) {
  const keys = Object.keys(params);
  if (keys.some((key) => !required.includes(key) && !optional.includes(key)))
    return "Unknown parameter.";
  if (required.some((key) => !keys.includes(key) || params[key] === undefined)) {
    return "A parameter is missing.";
  }
  return null;
}

function checkClientParams(
  method: ClientMethod,
  params: Record<string, unknown>,
  ctx: CallContext,
): Refusal | null {
  const fail = (message: string, kind: ClientErrorKind = "invalid") => refuse(kind, message);
  const hostParam = (): Refusal | null => {
    if (!isHostRef(params.host)) return fail("The host is not valid.");
    return ctx.known(params.host) ? null : fail("Unknown host.", "not_found");
  };
  const shape = (required: string[], optional: string[] = []) => {
    const problem = exactKeys(params, required, optional);
    return problem ? fail(problem) : null;
  };
  switch (method) {
    case "hosts.list":
    case "hosts.addresses":
      return shape([]);
    case "hosts.select":
    case "hosts.connect":
    case "hosts.disconnect":
    case "hosts.unpair":
      return shape(["host"]) ?? hostParam();
    case "hosts.destination":
      return (
        shape(["project"]) ?? (isId(params.project) ? null : fail("The project is not valid."))
      );
    case "hosts.seen": {
      const shaped = shape(["host", "run"], ["seq"]) ?? hostParam();
      if (shaped) return shaped;
      if (!isId(params.run)) return fail("The run is not valid.");
      if (params.seq !== undefined && !isSafeCount(params.seq))
        return fail("The sequence is not valid.");
      return null;
    }
    case "hosts.pairBegin": {
      const shaped = shape(["name", "address"], ["port"]);
      if (shaped) return shaped;
      const name = checkLabel(params.name);
      if (name === null) return fail("The name must be 1 to 64 bytes without control characters.");
      const lower = name.toLowerCase();
      if (ctx.labels.some((label) => label.toLowerCase() === lower)) {
        return fail("A host with this name already exists.");
      }
      if (typeof params.address !== "string" || !ctx.addresses.includes(params.address)) {
        return fail("This address is not one of this computer's addresses.");
      }
      if (params.port !== undefined) {
        const port = params.port;
        if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535) {
          return fail("The port must be a whole number from 1024 to 65535.");
        }
        if (ctx.usedPorts.includes(port)) return fail("Another host already uses this port.");
      } else if (defaultPort(ctx.usedPorts) === null) {
        return fail("Every port from 47100 to 47107 is in use. Choose another port.");
      }
      return null;
    }
    case "hosts.pairFinish": {
      const shaped = shape(["name", "code"], ["replace"]);
      if (shaped) return shaped;
      if (checkLabel(params.name) === null) {
        return fail("The name must be 1 to 64 bytes without control characters.");
      }
      const code = params.code;
      if (
        typeof code !== "string" ||
        code.length < 1 ||
        code.length > 200 ||
        !/^[A-Za-z0-9\s-]+$/.test(code)
      ) {
        return fail("The pairing code is not valid.");
      }
      if (params.replace !== undefined && typeof params.replace !== "boolean") {
        return fail("The replace flag is not valid.");
      }
      return null;
    }
  }
}

/**
 * The first three checks of docs/remote.md section 4, in order, for a call from the renderer:
 * method syntax, params, and options with a known host. A hosts.* method is then also checked
 * against its own params. The host's state, its method list and the dispatch confirmation belong to
 * step() because they depend on one host's state.
 */
export function checkCall(
  method: unknown,
  params: unknown,
  options: unknown,
  ctx: CallContext,
): Checked {
  if (typeof method !== "string" || method.length > 64 || !METHOD_PATTERN.test(method)) {
    return bad("invalid", "The method name is not valid.");
  }
  if (!isPlainObject(params)) return bad("invalid", "Params must be an object.");
  let json: string | undefined;
  try {
    json = JSON.stringify(params);
  } catch {
    json = undefined;
  }
  if (json === undefined) return bad("invalid", "The params cannot be written as JSON.");
  if (json.length * 3 > MAX_PARAMS_BYTES && byteLength(json) > MAX_PARAMS_BYTES) {
    return bad("invalid", "The request is too large. Narrow the selection.");
  }
  let confirm: Destination | null = null;
  let host: HostRef = ctx.current;
  if (options !== undefined) {
    if (!isPlainObject(options)) return bad("invalid", "Options must be an object.");
    if (Object.keys(options).some((key) => key !== "host" && key !== "confirm")) {
      return bad("invalid", "Unknown option.");
    }
    if (options.host !== undefined) {
      if (!isHostRef(options.host)) return bad("invalid", "The host is not valid.");
      if (!ctx.known(options.host)) return bad("not_found", "Unknown host.");
      host = options.host;
    }
    if (options.confirm !== undefined) {
      if (!isDestination(options.confirm) || Object.keys(options.confirm).length !== 2) {
        return bad("invalid", "The confirmation is not valid.");
      }
      confirm = { host: options.confirm.host, targets: [...options.confirm.targets] };
    }
  }
  if (CLIENT_SET.has(method)) {
    const refusal = checkClientParams(method as ClientMethod, params, ctx);
    if (refusal) return { ok: false, refusal };
    return { ok: true, route: "client", method: method as ClientMethod, params };
  }
  return { ok: true, route: "host", host, method, params, confirm };
}

// ---- the wire -------------------------------------------------------------------------------

/** One request line without its line break. The same inputs always give the same bytes. */
export function requestLine(id: string, method: string, params: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: "2.0", protocol: PROTOCOL, id, method, params });
}

export type Parsed =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; message: string; kind: ErrorKind }
  | { id: null };
/** Read one reply line. A line that is not a reply to some request has id null. */
export function parseReply(text: string): Parsed {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { id: null };
  }
  if (!isRecord(raw) || typeof raw.id !== "string") return { id: null };
  if (isRecord(raw.error)) {
    const data = isRecord(raw.error.data) ? raw.error.data : {};
    const message = typeof raw.error.message === "string" ? scrub(raw.error.message) : "";
    return {
      id: raw.id,
      ok: false,
      message: message || "The host refused the request.",
      kind: isErrorKind(data.kind) ? data.kind : "internal",
    };
  }
  if ("result" in raw) return { id: raw.id, ok: true, result: raw.result };
  return { id: null };
}

interface HelloInfo {
  os: string | null;
  version: string | null;
  methods: string[];
  time: number | null;
}
/** Connected needs protocol 1 and the pinned key. A reply that is not a hello is a protocol problem. */
export function checkHello(
  parsed: Parsed,
  pinned: string | null,
): { ok: true; info: HelloInfo } | { ok: false; reason: "protocol" | "identity" } {
  if (parsed.id === null || !parsed.ok) return { ok: false, reason: "protocol" };
  const r = parsed.result;
  if (!isRecord(r) || r.protocol !== PROTOCOL) return { ok: false, reason: "protocol" };
  if (!Array.isArray(r.methods) || !r.methods.every((m) => typeof m === "string")) {
    return { ok: false, reason: "protocol" };
  }
  if (typeof r.host !== "string" || pinned === null || r.host.toLowerCase() !== pinned) {
    return { ok: false, reason: "identity" };
  }
  return {
    ok: true,
    info: {
      os: typeof r.os === "string" ? scrub(r.os, 64) : null,
      version: typeof r.version === "string" ? scrub(r.version, 64) : null,
      methods: [...(r.methods as string[])].sort(),
      time: typeof r.time === "number" && Number.isFinite(r.time) ? r.time : null,
    },
  };
}
export { KEY_PATTERN };

// ---- the state of one host ------------------------------------------------------------------

interface Pending {
  callId: number;
  method: string;
  params: Record<string, unknown>;
  write: boolean;
  key: string | null;
  store: { project: string; destination: Destination } | null;
}
type Inflight =
  | (Pending & { kind: "call"; id: string })
  | { kind: "repeat"; id: string; method: string; key: string };

export interface LinkState {
  readonly ref: HostRef;
  readonly local: boolean;
  readonly session: string;
  label: string;
  fingerprint: Fingerprint;
  /** The key the host must show in hello, lower-case hex. Null until known. */
  pinned: string | null;
  /** The profile is damaged: the host is refused (setup) and nothing is spawned. */
  damaged: boolean;
  phase: "running" | "removed" | "quit";
  state: ConnectionState;
  reason: ConnectionReason | null;
  detail: string;
  since: number;
  lastConnected: number | null;
  autoConnect: boolean;
  /** Number of the current child. A child's events carry it, and older ones are ignored. */
  gen: number;
  alive: boolean;
  /** Counter for request IDs: session plus this number. */
  seq: number;
  helloId: string | null;
  helloSentAt: number;
  /** Respawns since the last accepted hello. */
  backoff: number;
  lastServeAt: number | null;
  os: string | null;
  version: string | null;
  protocol: number | null;
  clockOffsetMs: number | null;
  methods: string[];
  inflight: Inflight | null;
  queue: Pending[];
  uncertain: UncertainWrite | null;
  reconciled: Reconciled | null;
}

export interface LinkConfig {
  ref: HostRef;
  label: string;
  fingerprint: Fingerprint;
  pinned: string | null;
  /** Letters, digits, "_" and "-". Request IDs are this plus a counter. */
  session: string;
  autoConnect: boolean;
  uncertain: UncertainWrite | null;
  damaged?: boolean;
  now: number;
}

export function initial(config: LinkConfig): LinkState {
  const damaged = config.damaged === true;
  return {
    ref: config.ref,
    local: config.ref === "local",
    session: config.session,
    label: config.label,
    fingerprint: config.fingerprint,
    pinned: config.pinned === null ? null : config.pinned.toLowerCase(),
    damaged,
    phase: "running",
    state: damaged ? "refused" : "idle",
    reason: damaged ? "setup" : null,
    detail: damaged ? describe("refused", "setup") : describe("idle", null),
    since: config.now,
    lastConnected: null,
    autoConnect: config.autoConnect,
    gen: 0,
    alive: false,
    seq: 0,
    helloId: null,
    helloSentAt: 0,
    backoff: 0,
    lastServeAt: null,
    os: null,
    version: null,
    protocol: null,
    clockOffsetMs: null,
    methods: [],
    inflight: null,
    queue: [],
    uncertain: config.uncertain,
    reconciled: null,
  };
}

/** What hosts.list returns for this host. port is the TCP port this computer listens on for it. */
export function view(s: LinkState, port: number | null = null): HostView {
  const note = s.state === "connected" ? clockNote(s.label, s.clockOffsetMs) : null;
  return {
    ref: s.ref,
    label: s.label,
    local: s.local,
    fingerprint: s.fingerprint,
    state: s.state,
    reason: s.reason,
    detail: note ? s.detail + " " + note : s.detail,
    since: s.since,
    lastConnected: s.lastConnected,
    os: s.os,
    version: s.version,
    protocol: s.protocol,
    clockOffsetMs: s.clockOffsetMs,
    methods: [...s.methods],
    autoConnect: s.autoConnect,
    uncertain: s.uncertain
      ? { method: s.uncertain.method, key: s.uncertain.key, sentAt: s.uncertain.sentAt }
      : null,
    reconciled: s.reconciled,
    port,
  };
}

// ---- events and effects ---------------------------------------------------------------------

export type LinkEvent =
  /** The user pressed Connect, or the app started with autoConnect. */
  | { type: "connect"; at: number }
  /** The user pressed Retry. */
  | { type: "retry"; at: number }
  /** Pair again succeeded: connect again with the new profile. */
  | { type: "paired"; at: number }
  | { type: "disconnect"; at: number }
  | { type: "unpair"; at: number }
  | { type: "quit"; at: number }
  /** The child of generation gen ended. code is null for a signal. stderr is its last 512 bytes. */
  | { type: "exit"; at: number; gen: number; code: number | null; stderr: string }
  /** One line the child wrote to stdout. */
  | { type: "line"; at: number; gen: number; text: string }
  /** A timer named by an effect ran out. */
  | { type: "timer"; at: number; name: string }
  | {
      type: "call";
      at: number;
      callId: number;
      method: string;
      params: Record<string, unknown>;
      confirm: Destination | null;
      /** confirmed[params.project] */
      previous: Destination | null;
    }
  /** The durable save before a write failed, so the line was not written. */
  | { type: "saveFailed"; at: number; callId: number }
  /** The profile was read again, or the local key became known. */
  | {
      type: "profile";
      at: number;
      label?: string;
      pinned?: string | null;
      fingerprint?: Fingerprint;
      damaged?: boolean;
    };

export type Effect =
  /** Spawn child number gen and write hello to its stdin at once. */
  | { type: "spawn"; gen: number; hello: string }
  /**
   * Write one request line to child gen. With durable, remote.json is saved first and the line is
   * not written when that fails (the host then gets saveFailed). store is saved after the write.
   */
  | {
      type: "send";
      gen: number;
      line: string;
      callId: number | null;
      durable: boolean;
      store: { project: string; destination: Destination } | null;
    }
  | { type: "endStdin"; gen: number }
  | { type: "kill"; gen: number }
  /** Start, or restart, the timer with this name. */
  | { type: "timer"; name: string; ms: number }
  | { type: "cancel"; name: string }
  | { type: "reply"; callId: number; reply: BridgeReply }
  /** Write remote.json. */
  | { type: "save" }
  | { type: "startLocal" }
  | { type: "pairRemove" };

export interface Step {
  state: LinkState;
  effects: Effect[];
}

const AWAY = "The host is not connected.";
const SAVE_FAILED = "LEMON could not save its state, so the request was not sent.";
const killTimer = (gen: number) => "kill:" + gen;

const reasonOf = (code: number | null): ConnectionReason => {
  switch (code) {
    case 2:
      return "waiting";
    case 4:
      return "address";
    case 5:
      return "starting";
    default:
      return "dropped";
  }
};

function moved(
  s: LinkState,
  at: number,
  state: ConnectionState,
  reason: ConnectionReason | null,
  tail = "",
): LinkState {
  const text = describe(state, reason);
  return {
    ...s,
    state,
    reason,
    detail: tail ? text + " " + tail : text,
    since: state === s.state ? s.since : at,
  };
}

/** Reject what is in flight and queued with away. The in-flight write keeps its uncertain entry. */
function dropCalls(s: LinkState, state: ConnectionState): Step {
  const effects: Effect[] = [];
  const data = (extra?: ClientErrorData): ClientErrorData => ({ host: s.ref, state, ...extra });
  const flying = s.inflight;
  if (flying) effects.push({ type: "cancel", name: "call" });
  if (flying && flying.kind === "call") {
    const uncertain =
      flying.write && flying.key !== null ? { method: flying.method, key: flying.key } : undefined;
    effects.push({
      type: "reply",
      callId: flying.callId,
      reply: refuse("away", AWAY, data(uncertain ? { uncertain } : undefined)),
    });
  }
  for (const waiting of s.queue) {
    effects.push({ type: "reply", callId: waiting.callId, reply: refuse("away", AWAY, data()) });
  }
  return { state: { ...s, inflight: null, queue: [] }, effects };
}

/** Close the child's stdin and kill it when it is still there after KILL_AFTER_MS. */
function closeChild(s: LinkState): Step {
  if (!s.alive) return { state: s, effects: [] };
  return {
    state: { ...s, alive: false },
    effects: [
      { type: "endStdin", gen: s.gen },
      { type: "timer", name: killTimer(s.gen), ms: KILL_AFTER_MS },
    ],
  };
}

function killChild(s: LinkState): Step {
  if (!s.alive) return { state: s, effects: [] };
  return { state: { ...s, alive: false }, effects: [{ type: "kill", gen: s.gen }] };
}

const stopTimers: Effect[] = [
  { type: "cancel", name: "hello" },
  { type: "cancel", name: "respawn" },
  { type: "cancel", name: "call" },
];

function combine(first: Step, ...rest: Array<(s: LinkState) => Step | LinkState>): Step {
  let state = first.state;
  const effects = [...first.effects];
  for (const next of rest) {
    const result = next(state);
    if ("effects" in result) {
      state = result.state;
      effects.push(...result.effects);
    } else {
      state = result;
    }
  }
  return { state, effects };
}

/** Spawn a child and write hello to it at once. The state becomes the given one. */
function launch(
  s: LinkState,
  at: number,
  state: ConnectionState,
  reason: ConnectionReason | null,
): Step {
  const seq = s.seq + 1;
  const gen = s.gen + 1;
  const helloId = s.session + "-" + seq;
  const next = moved({ ...s, gen, seq, alive: true, helloId, helloSentAt: at }, at, state, reason);
  return {
    state: next,
    effects: [
      { type: "spawn", gen, hello: requestLine(helloId, "hello", {}) },
      { type: "timer", name: "hello", ms: HELLO_LIMIT_MS },
    ],
  };
}

function scheduleRespawn(s: LinkState, at: number, code: number | null): Step {
  const effects: Effect[] = [{ type: "timer", name: "respawn", ms: backoffMs(s.backoff) }];
  let lastServeAt = s.lastServeAt;
  if (code === 5 && s.local && (lastServeAt === null || at - lastServeAt >= SERVE_INTERVAL_MS)) {
    effects.push({ type: "startLocal" });
    lastServeAt = at;
  }
  return { state: { ...s, backoff: s.backoff + 1, lastServeAt }, effects };
}

function refusedByDamage(s: LinkState, at: number): Step {
  return { state: moved(s, at, "refused", "setup"), effects: [] };
}

function pump(s: LinkState, at: number): Step {
  if (s.state !== "connected" || s.inflight || s.queue.length === 0)
    return { state: s, effects: [] };
  const [next, ...rest] = s.queue;
  if (!next) return { state: s, effects: [] };
  const seq = s.seq + 1;
  const id = s.session + "-" + seq;
  const line = requestLine(id, next.method, next.params);
  const uncertain =
    next.write && next.key !== null
      ? { id, method: next.method, params: next.params, key: next.key, sentAt: at }
      : s.uncertain;
  return {
    state: { ...s, seq, queue: rest, inflight: { ...next, kind: "call", id }, uncertain },
    effects: [
      {
        type: "send",
        gen: s.gen,
        line,
        callId: next.callId,
        durable: next.write,
        store: next.store,
      },
      { type: "timer", name: "call", ms: CALL_LIMIT_MS },
    ],
  };
}

function stateRefusal(s: LinkState): Refusal {
  const kind: ClientErrorKind =
    s.state === "refused" ? "refused" : s.state === "incompatible" ? "incompatible" : "away";
  const message =
    kind === "refused"
      ? "The host did not prove the paired key."
      : kind === "incompatible"
        ? "The host does not speak this version of the LEMON protocol."
        : AWAY;
  return refuse(kind, message, { host: s.ref, state: s.state });
}

function admit(s: LinkState, e: Extract<LinkEvent, { type: "call" }>): Step {
  const reject = (reply: Refusal): Step => ({
    state: s,
    effects: [{ type: "reply", callId: e.callId, reply }],
  });
  if (s.state !== "connected" || s.phase !== "running") return reject(stateRefusal(s));
  if (!ALLOWED_METHODS.has(e.method) || !s.methods.includes(e.method)) {
    return reject(refuse("unsupported", "This method is not available."));
  }
  let store: Pending["store"] = null;
  if (DISPATCH.has(e.method)) {
    const destination = destinationOf(e.method, e.params, s.fingerprint);
    const project = e.params.project;
    if (destination === null || !isId(project)) {
      return reject(refuse("invalid", "The request does not say who will run it."));
    }
    if (needsConfirmation(destination, e.previous, e.confirm)) {
      return reject(
        refuse("unconfirmed", "The destination of this run has not been confirmed.", {
          destination,
          previous: e.previous,
        }),
      );
    }
    if (sameDestination(destination, e.confirm)) store = { project, destination };
  }
  if (s.inflight !== null && s.queue.length >= MAX_WAITING) {
    return reject(refuse("invalid", "Too many pending requests."));
  }
  const write = typeof e.params.change === "string" || typeof e.params.command === "string";
  const key =
    typeof e.params.change === "string"
      ? e.params.change
      : typeof e.params.command === "string"
        ? e.params.command
        : null;
  const pending: Pending = {
    callId: e.callId,
    method: e.method,
    params: e.params,
    write,
    key,
    store,
  };
  return pump({ ...s, queue: [...s.queue, pending] }, e.at);
}

function onHello(s: LinkState, e: Extract<LinkEvent, { type: "line" }>): Step {
  const parsed = parseReply(e.text);
  const checked = checkHello(parsed, s.pinned);
  if (!checked.ok) {
    return combine(
      {
        state: moved({ ...s, helloId: null }, e.at, "incompatible", checked.reason),
        effects: [...stopTimers],
      },
      closeChild,
    );
  }
  const { info } = checked;
  const offset = info.time === null ? null : Math.round(info.time - (s.helloSentAt + e.at) / 2);
  const connected: LinkState = {
    ...moved(s, e.at, "connected", null),
    helloId: null,
    backoff: 0,
    lastConnected: e.at,
    os: info.os,
    version: info.version,
    protocol: PROTOCOL,
    clockOffsetMs: offset,
    methods: info.methods,
  };
  const effects: Effect[] = [{ type: "cancel", name: "hello" }];
  const repeat = connected.uncertain;
  if (!repeat) return { state: connected, effects };
  effects.push(
    {
      type: "send",
      gen: connected.gen,
      line: requestLine(repeat.id, repeat.method, repeat.params),
      callId: null,
      durable: false,
      store: null,
    },
    { type: "timer", name: "call", ms: CALL_LIMIT_MS },
  );
  return {
    state: {
      ...connected,
      inflight: { kind: "repeat", id: repeat.id, method: repeat.method, key: repeat.key },
    },
    effects,
  };
}

function onReply(s: LinkState, e: Extract<LinkEvent, { type: "line" }>): Step {
  const flying = s.inflight;
  const parsed = parseReply(e.text);
  if (!flying) return { state: s, effects: [] };
  if (parsed.id !== flying.id) {
    // Out of step with the child: nothing it says can be trusted any more.
    return combine(
      dropCalls(s, "lost"),
      (x) => moved(x, e.at, "lost", "dropped"),
      killChild,
      (x) => scheduleRespawn(x, e.at, null),
    );
  }
  const effects: Effect[] = [{ type: "cancel", name: "call" }];
  let next: LinkState = { ...s, inflight: null };
  if (flying.kind === "call") {
    const reply: BridgeReply = parsed.ok
      ? { ok: true, result: parsed.result }
      : { ok: false, error: { message: parsed.message, kind: parsed.kind } };
    effects.push({ type: "reply", callId: flying.callId, reply });
    if (flying.write) {
      next = { ...next, uncertain: null };
      effects.push({ type: "save" });
    }
  } else {
    next = {
      ...next,
      uncertain: null,
      reconciled: {
        method: flying.method,
        key: flying.key,
        outcome: parsed.ok ? "applied" : "refused",
        kind: parsed.ok ? null : parsed.kind,
        message: parsed.ok ? "The request was applied." : parsed.message,
        at: e.at,
      },
    };
    effects.push({ type: "save" });
  }
  return combine({ state: next, effects }, (x) => pump(x, e.at));
}

function lose(
  s: LinkState,
  at: number,
  reason: ConnectionReason,
  code: number | null,
  tail = "",
): Step {
  return combine(
    dropCalls(s, "lost"),
    (x) => moved(x, at, "lost", reason, tail),
    (x) => scheduleRespawn(x, at, code),
  );
}

/**
 * The reducer. One host, one event, the next state and the effects to perform, in order. Events of
 * a removed or quit host change nothing, except that a pending kill timer still kills.
 */
export function step(s: LinkState, e: LinkEvent): Step {
  const same: Step = { state: s, effects: [] };
  if (e.type === "timer" && e.name.startsWith("kill:")) {
    const gen = Number(e.name.slice(5));
    return { state: s, effects: Number.isInteger(gen) ? [{ type: "kill", gen }] : [] };
  }
  if (e.type === "profile") {
    return {
      state: {
        ...s,
        label: e.label ?? s.label,
        pinned:
          e.pinned === undefined ? s.pinned : e.pinned === null ? null : e.pinned.toLowerCase(),
        fingerprint: e.fingerprint ?? s.fingerprint,
        damaged: e.damaged ?? s.damaged,
      },
      effects: [],
    };
  }
  if (s.phase !== "running") {
    if (e.type === "call")
      return { state: s, effects: [{ type: "reply", callId: e.callId, reply: stateRefusal(s) }] };
    return same;
  }
  switch (e.type) {
    case "connect": {
      if (s.state !== "idle") return same;
      const base = { ...s, autoConnect: true, backoff: 0 };
      const result = s.damaged
        ? refusedByDamage(base, e.at)
        : launch(base, e.at, "connecting", null);
      return { state: result.state, effects: [{ type: "save" }, ...result.effects] };
    }
    case "retry":
    case "paired": {
      if (s.state === "refused" || s.state === "incompatible") {
        const base = { ...s, backoff: 0 };
        return s.damaged ? refusedByDamage(base, e.at) : launch(base, e.at, "connecting", null);
      }
      if (e.type === "retry" || s.state === "idle") return same;
      // Pair again while connecting, connected or lost: start over with the new profile.
      return combine(
        dropCalls(s, "connecting"),
        (x) => ({ state: { ...x, backoff: 0 }, effects: [...stopTimers] }),
        closeChild,
        (x) => (x.damaged ? refusedByDamage(x, e.at) : launch(x, e.at, "connecting", null)),
      );
    }
    case "disconnect": {
      if (s.state === "idle") {
        return { state: { ...s, autoConnect: false }, effects: [{ type: "save" }] };
      }
      return combine(
        dropCalls(s, "idle"),
        (x) => ({
          state: { ...moved(x, e.at, "idle", null), autoConnect: false, backoff: 0, helloId: null },
          effects: [...stopTimers, { type: "save" }],
        }),
        closeChild,
      );
    }
    case "unpair": {
      const entry = s.uncertain;
      return combine(
        dropCalls(s, s.state),
        (x) => ({
          state: {
            ...x,
            phase: "removed",
            uncertain: null,
            reconciled: entry
              ? {
                  method: entry.method,
                  key: entry.key,
                  outcome: "unknown",
                  kind: null,
                  message: "The host was removed before it answered.",
                  at: e.at,
                }
              : x.reconciled,
          },
          effects: [...stopTimers, { type: "save" }, { type: "pairRemove" }],
        }),
        closeChild,
      );
    }
    case "quit": {
      return combine(
        dropCalls(s, s.state),
        (x) => ({ state: { ...x, phase: "quit" }, effects: [...stopTimers] }),
        closeChild,
      );
    }
    case "call":
      return admit(s, e);
    case "saveFailed": {
      const flying = s.inflight;
      if (!flying || flying.kind !== "call" || flying.callId !== e.callId) return same;
      return combine(
        {
          state: { ...s, inflight: null, uncertain: flying.write ? null : s.uncertain },
          effects: [
            { type: "cancel", name: "call" },
            { type: "reply", callId: flying.callId, reply: refuse("internal", SAVE_FAILED) },
          ],
        },
        (x) => pump(x, e.at),
      );
    }
    case "timer": {
      switch (e.name) {
        case "respawn": {
          if (s.alive || (s.state !== "connecting" && s.state !== "lost")) return same;
          return s.damaged ? refusedByDamage(s, e.at) : launch(s, e.at, s.state, s.reason);
        }
        case "hello": {
          if (s.state !== "connecting" && s.state !== "lost") return same;
          return combine(
            killChild(s),
            (x) => moved({ ...x, helloId: null }, e.at, x.state, "timeout"),
            (x) => scheduleRespawn(x, e.at, null),
          );
        }
        case "call": {
          if (s.state !== "connected" || !s.inflight) return same;
          return combine(killChild(s), (x) => lose(x, e.at, "timeout", null));
        }
        default:
          return same;
      }
    }
    case "exit": {
      if (e.gen !== s.gen || !s.alive) return same;
      const gone: LinkState = { ...s, alive: false, helloId: null };
      const tail = scrub(e.stderr, 200);
      if (s.state === "idle" || s.state === "refused" || s.state === "incompatible") {
        return { state: gone, effects: [] };
      }
      // A child that answered hello has passed its setup. If it ends with 1 after that, it was
      // ended from outside (Windows ends a killed process with 1): a loss, not a refusal.
      const code = e.code === 1 && s.state === "connected" ? null : e.code;
      if (code === 1 || code === 3) {
        const reason = code === 3 ? "key" : "setup";
        return combine(
          dropCalls(gone, "refused"),
          (x) => moved(x, e.at, "refused", reason, tail),
          (x) => ({ state: x, effects: [...stopTimers] }),
        );
      }
      const reason = reasonOf(code);
      if (s.state === "connected") {
        return combine({ state: gone, effects: [{ type: "cancel", name: "call" }] }, (x) =>
          lose(x, e.at, reason, code, tail),
        );
      }
      return combine(
        { state: gone, effects: [{ type: "cancel", name: "hello" }] },
        (x) => moved(x, e.at, x.state, reason, tail),
        (x) => scheduleRespawn(x, e.at, code),
      );
    }
    case "line": {
      if (e.gen !== s.gen || !s.alive) return same;
      if ((s.state === "connecting" || s.state === "lost") && s.helloId !== null) {
        const parsed = parseReply(e.text);
        if (parsed.id === s.helloId) return onHello(s, e);
        return same;
      }
      if (s.state === "connected") return onReply(s, e);
      return same;
    }
  }
}
