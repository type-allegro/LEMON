// The client connection manager of docs/remote.md section 4: one lemon-host child per host, one call
// in flight per host, a queue, uncertain writes, dispatch confirmation and remote.json. The decisions
// are made by the pure reducer in link-state.cts. This file only performs its effects.
// It imports nothing from Electron: main.cts passes startLocal in.
import { spawn as nodeSpawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  KEY_PATTERN,
  LOCAL_LABEL,
  MAX_STATE_BYTES,
  checkCall,
  defaultPort,
  emptyClientState,
  fingerprintFromHex,
  fingerprintOfRef,
  initial,
  isHostRef,
  isRecord,
  mergeSeen,
  offeredAddresses,
  parseClientState,
  refuse,
  scrub,
  step,
  view,
} from "./link-state.cjs";
import type { Effect, LinkEvent, LinkState } from "./link-state.cjs";
import type {
  BridgeReply,
  ClientMethod,
  ClientMethods,
  ClientState,
  Destination,
  HostRef,
  HostView,
  PairingCode,
  UncertainWrite,
} from "./shapes.cjs";

// ---- seams ----------------------------------------------------------------------------------

/** The time seam. Tests pass a fake that they advance by hand. */
export interface Clock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** The part of a child process that the manager uses. */
export interface ChildLike {
  readonly pid?: number | undefined;
  readonly stdin: {
    write(chunk: string): unknown;
    end(): unknown;
    on(event: "error", run: (error: unknown) => void): unknown;
  } | null;
  readonly stdout: { on(event: "data", run: (chunk: Buffer | string) => void): unknown } | null;
  readonly stderr: { on(event: "data", run: (chunk: Buffer | string) => void): unknown } | null;
  on(event: "close", run: (code: number | null, signal: string | null) => void): unknown;
  on(event: "error", run: (error: unknown) => void): unknown;
  kill(signal?: "SIGKILL" | "SIGTERM"): unknown;
}
/** What every child is spawned with: an argument array, no shell, no window. */
export interface SpawnOptions {
  stdio: ["pipe", "pipe", "pipe"];
  windowsHide: true;
  shell: false;
}
export type Spawn = (command: string, args: string[], options: SpawnOptions) => ChildLike;
const defaultSpawn: Spawn = (command, args, options) =>
  nodeSpawn(command, args, options) as unknown as ChildLike;

export interface HostsOptions {
  /** The lemon-host program. */
  binary: string;
  /** The host root: R in docs/remote.md. Profiles of paired hosts are R/hosts/h-*.json. */
  root: string;
  /** remote.json. */
  file: string;
  /** Start "lemon-host serve" for the local root. Called when the local client exits with code 5. */
  startLocal: () => Promise<unknown> | unknown;
  spawn?: Spawn;
  clock?: Clock;
  /** The IPv4 addresses of this computer. Defaults to the operating system's interfaces. */
  addresses?: () => string[];
}
export interface Hosts {
  /** Answers every request of the renderer's bridge. Resolves with a reply and never throws. */
  call(method: unknown, params: unknown, options?: unknown): Promise<BridgeReply>;
  /** Ends every child. The local serve keeps running. */
  close(): Promise<void>;
}

// ---- constants ------------------------------------------------------------------------------

const MAX_HOSTS = 8;
const MAX_PROFILE_BYTES = 4096;
const MAX_LINE = 16 * 1024 * 1024 + 4096;
const STDERR_BYTES = 512;
const PAIR_LIMIT_MS = 30_000;
const PAIR_OUTPUT_BYTES = 64 * 1024;
const MAX_CONFIRMED = 10_000;
const PROFILE_NAME = /^h-[0-9a-f]{16}\.json$/;

interface Profile {
  ref: HostRef;
  label: string;
  pinned: string | null;
  port: number | null;
  damaged: boolean;
}

function readProfile(root: string, name: string): Profile {
  const ref = name.slice(0, -5) as HostRef;
  const broken: Profile = { ref, label: ref, pinned: null, port: null, damaged: true };
  try {
    const path = join(root, "hosts", name);
    const info = statSync(path);
    if (!info.isFile() || info.size > MAX_PROFILE_BYTES) return broken;
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(raw)) return broken;
    const { name: label, peerKey, port } = raw;
    if (typeof label !== "string" || typeof peerKey !== "string" || !KEY_PATTERN.test(peerKey)) {
      return broken;
    }
    const digest = createHash("sha256").update(Buffer.from(peerKey, "hex")).digest("hex");
    if ("h-" + digest.slice(0, 16) !== ref) return broken;
    const size = Buffer.byteLength(label);
    if (size < 1 || size > 64) return broken;
    return {
      ref,
      label: scrub(label, 64) || ref,
      pinned: peerKey,
      port: typeof port === "number" && Number.isInteger(port) ? port : null,
      damaged: false,
    };
  } catch {
    return broken;
  }
}

function scanProfiles(root: string): Profile[] {
  let names: string[];
  try {
    names = readdirSync(join(root, "hosts"));
  } catch {
    return [];
  }
  return names
    .filter((name) => PROFILE_NAME.test(name))
    .sort()
    .slice(0, MAX_HOSTS)
    .map((name) => readProfile(root, name));
}

/** Read remote.json. A damaged or oversized file is set aside as <file>.damaged. */
function loadState(file: string): ClientState {
  try {
    const info = statSync(file);
    if (!info.isFile()) return emptyClientState();
    const parsed =
      info.size > MAX_STATE_BYTES ? null : parseClientState(readFileSync(file, "utf8"));
    if (parsed) return parsed;
    renameSync(file, file + ".damaged");
  } catch {
    // Missing, or not readable: start with the defaults and leave the file alone.
  }
  return emptyClientState();
}

// ---- the command line of lemon-host ---------------------------------------------------------

interface CliResult {
  code: number | null;
  out: string;
  err: string;
  failed: boolean;
}

function lastJson(out: string): Record<string, unknown> | null {
  const lines = out.split(/\r?\n/).filter((line) => line.trim() !== "");
  const last = lines[lines.length - 1];
  if (last === undefined) return null;
  try {
    const raw: unknown = JSON.parse(last);
    return isRecord(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** The sentence of a failed pair command: its JSON error, else the last line of stderr. */
function failureText(result: CliResult): string {
  const json = lastJson(result.out);
  const fromJson = json && (json.error ?? json.message);
  const lines = result.err.split(/\r?\n/).filter((line) => line.trim() !== "");
  const raw = typeof fromJson === "string" ? fromJson : (lines[lines.length - 1] ?? "");
  const text = scrub(raw.replace(/^LEMON host:\s*/, ""), 300);
  return text || "The LEMON host program refused the pairing.";
}

// ---- the manager ----------------------------------------------------------------------------

interface Child {
  gen: number;
  proc: ChildLike;
  decoder: StringDecoder;
  partial: string;
  stderr: Buffer;
  done: boolean;
  closed: Promise<void>;
  finish: () => void;
}
interface Entry {
  ref: HostRef;
  state: LinkState;
  port: number | null;
  children: Map<number, Child>;
  timers: Map<string, unknown>;
}

export function createHosts(options: HostsOptions): Hosts {
  const spawn = options.spawn ?? defaultSpawn;
  const clock = options.clock ?? realClock;
  const { binary, root, file } = options;
  const entries = new Map<HostRef, Entry>();
  const waiting = new Map<number, (reply: BridgeReply) => void>();
  const pairs = new Set<ChildLike>();
  const stored = loadState(file);
  let current: HostRef = "local";
  const confirmed: Record<string, Destination> = { ...stored.confirmed };
  let seen: Record<string, number> = { ...stored.seen };
  let lastSaved: string | null = null;
  let nextCall = 0;
  let closing = false;
  let draining = false;
  const inbox: Array<[Entry, LinkEvent]> = [];
  let identity: Promise<boolean> | null = null;

  // ---- remote.json ----

  function snapshot(): ClientState {
    const hosts: ClientState["hosts"] = {};
    const uncertain: Record<string, UncertainWrite> = {};
    for (const [ref, entry] of entries) {
      hosts[ref] = { autoConnect: entry.state.autoConnect };
      if (entry.state.uncertain) uncertain[ref] = entry.state.uncertain;
    }
    return { version: 1, current, hosts, seen, confirmed: { ...confirmed }, uncertain };
  }

  /** Write to a temporary file in the same folder, then rename. False when it could not be saved. */
  function save(): boolean {
    const text = JSON.stringify(snapshot());
    if (text === lastSaved) return true;
    const temporary = file + "." + randomBytes(4).toString("hex") + ".tmp";
    let descriptor: number | null = null;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      descriptor = openSync(temporary, "wx", 0o600);
      writeSync(descriptor, text);
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = null;
      renameSync(temporary, file);
      lastSaved = text;
      return true;
    } catch {
      if (descriptor !== null) {
        try {
          closeSync(descriptor);
        } catch {
          // Already closed.
        }
      }
      try {
        unlinkSync(temporary);
      } catch {
        // Never created.
      }
      return false;
    }
  }

  // ---- events and effects ----

  function dispatch(entry: Entry, event: LinkEvent): void {
    inbox.push([entry, event]);
    if (draining) return;
    draining = true;
    try {
      for (let next = inbox.shift(); next; next = inbox.shift()) {
        const [target, e] = next;
        const result = step(target.state, e);
        target.state = result.state;
        for (const effect of result.effects) perform(target, effect);
      }
    } finally {
      draining = false;
    }
  }
  const at = () => clock.now();

  function setTimer(entry: Entry, name: string, ms: number): void {
    clearTimer(entry, name);
    entry.timers.set(
      name,
      clock.setTimeout(() => {
        entry.timers.delete(name);
        dispatch(entry, { type: "timer", at: at(), name });
      }, ms),
    );
  }
  function clearTimer(entry: Entry, name: string): void {
    const handle = entry.timers.get(name);
    if (handle !== undefined) clock.clearTimeout(handle);
    entry.timers.delete(name);
  }

  function perform(entry: Entry, effect: Effect): void {
    switch (effect.type) {
      case "spawn":
        launch(entry, effect.gen, effect.hello);
        return;
      case "send": {
        const child = entry.children.get(effect.gen);
        if (effect.durable && !save()) {
          if (effect.callId !== null) {
            dispatch(entry, { type: "saveFailed", at: at(), callId: effect.callId });
          }
          return;
        }
        child?.proc.stdin?.write(effect.line + "\n");
        if (effect.store) {
          delete confirmed[effect.store.project];
          confirmed[effect.store.project] = effect.store.destination;
          const keys = Object.keys(confirmed);
          for (const old of keys.slice(0, Math.max(0, keys.length - MAX_CONFIRMED)))
            delete confirmed[old];
          save();
        }
        return;
      }
      case "endStdin":
        entry.children.get(effect.gen)?.proc.stdin?.end();
        return;
      case "kill":
        entry.children.get(effect.gen)?.proc.kill("SIGKILL");
        return;
      case "timer":
        setTimer(entry, effect.name, effect.ms);
        return;
      case "cancel":
        clearTimer(entry, effect.name);
        return;
      case "reply": {
        const resolve = waiting.get(effect.callId);
        waiting.delete(effect.callId);
        resolve?.(effect.reply);
        return;
      }
      case "save":
        save();
        return;
      case "startLocal":
        void Promise.resolve()
          .then(() => options.startLocal())
          .catch(() => undefined);
        return;
      case "pairRemove":
        return;
    }
  }

  // ---- children ----

  function isCurrent(entry: Entry, gen: number): boolean {
    return entry.state.gen === gen && entry.state.alive && !closing;
  }

  function runCli(args: string[]): Promise<CliResult> {
    return new Promise((resolve) => {
      let proc: ChildLike;
      try {
        proc = spawn(binary, args, {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          shell: false,
        });
      } catch {
        resolve({ code: null, out: "", err: "", failed: true });
        return;
      }
      pairs.add(proc);
      let out = "";
      let err = "";
      let over = false;
      let finished = false;
      let timer: unknown = undefined;
      const end = (code: number | null, failed: boolean) => {
        if (finished) return;
        finished = true;
        pairs.delete(proc);
        if (timer !== undefined) clock.clearTimeout(timer);
        resolve({ code, out, err, failed: failed || over });
      };
      const collect = (chunk: Buffer | string) => String(chunk);
      proc.stdout?.on("data", (chunk) => {
        if (out.length < PAIR_OUTPUT_BYTES) out += collect(chunk);
        else over = true;
      });
      proc.stderr?.on("data", (chunk) => {
        err = (err + collect(chunk)).slice(-STDERR_BYTES);
      });
      proc.stdin?.on("error", () => undefined);
      proc.stdin?.end();
      proc.on("error", () => end(null, true));
      proc.on("close", (code) => end(code, false));
      timer = clock.setTimeout(() => {
        proc.kill("SIGKILL");
        end(null, true);
      }, PAIR_LIMIT_MS);
    });
  }

  /** The local host's key, from "lemon-host identity". It is read once and then kept. */
  function ensureLocalKey(entry: Entry): Promise<boolean> {
    if (entry.state.pinned !== null) return Promise.resolve(true);
    identity ??= runCli(["identity", "--root", root]).then((result) => {
      identity = null;
      const key = result.out.trim().toLowerCase();
      if (result.code !== 0 || result.failed || !KEY_PATTERN.test(key)) return false;
      const digest = createHash("sha256").update(Buffer.from(key, "hex")).digest("hex");
      dispatch(entry, {
        type: "profile",
        at: at(),
        pinned: key,
        fingerprint: fingerprintFromHex(digest.slice(0, 16)),
      });
      return true;
    });
    return identity;
  }

  function launch(entry: Entry, gen: number, hello: string): void {
    const start = () => {
      if (!isCurrent(entry, gen)) return;
      const args =
        entry.ref === "local"
          ? ["client", "--root", root]
          : ["client", "--root", root, "--link", join(root, "hosts", entry.ref + ".json")];
      let proc: ChildLike;
      try {
        proc = spawn(binary, args, {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          shell: false,
        });
      } catch {
        dispatch(entry, { type: "exit", at: at(), gen, code: 1, stderr: "" });
        return;
      }
      let finish: () => void = () => undefined;
      const closed = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const child: Child = {
        gen,
        proc,
        decoder: new StringDecoder("utf8"),
        partial: "",
        stderr: Buffer.alloc(0),
        done: false,
        closed,
        finish,
      };
      entry.children.set(gen, child);
      const terminal = (code: number | null) => {
        if (child.done) return;
        child.done = true;
        clearTimer(entry, "kill:" + gen);
        entry.children.delete(gen);
        child.finish();
        dispatch(entry, {
          type: "exit",
          at: at(),
          gen,
          code,
          stderr: child.stderr.toString("utf8"),
        });
      };
      proc.stdin?.on("error", () => undefined);
      proc.stdout?.on("data", (chunk) => {
        if (child.done) return;
        child.partial += typeof chunk === "string" ? chunk : child.decoder.write(chunk);
        for (
          let index = child.partial.indexOf("\n");
          index >= 0;
          index = child.partial.indexOf("\n")
        ) {
          const text = child.partial.slice(0, index).replace(/\r$/, "");
          child.partial = child.partial.slice(index + 1);
          if (text !== "") dispatch(entry, { type: "line", at: at(), gen, text });
        }
        if (child.partial.length > MAX_LINE) {
          child.partial = "";
          proc.kill("SIGKILL");
        }
      });
      proc.stderr?.on("data", (chunk) => {
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        child.stderr = Buffer.concat([child.stderr, bytes]).subarray(-STDERR_BYTES);
      });
      proc.on("error", () => terminal(1));
      proc.on("close", (code) => terminal(code));
      proc.stdin?.write(hello + "\n");
    };
    if (entry.ref === "local" && entry.state.pinned === null) {
      void ensureLocalKey(entry).then((ok) => {
        if (!isCurrent(entry, gen)) return;
        if (ok) start();
        else dispatch(entry, { type: "exit", at: at(), gen, code: 5, stderr: "" });
      });
    } else {
      start();
    }
  }

  // ---- hosts ----

  function makeEntry(profile: Profile | null): Entry {
    const ref: HostRef = profile ? profile.ref : "local";
    const entry: Entry = {
      ref,
      port: profile?.port ?? null,
      children: new Map(),
      timers: new Map(),
      state: initial({
        ref,
        label: profile ? profile.label : LOCAL_LABEL,
        fingerprint: profile ? fingerprintOfRef(ref) : "",
        pinned: profile ? profile.pinned : null,
        session: "s" + randomBytes(5).toString("hex"),
        autoConnect: stored.hosts[ref]?.autoConnect ?? true,
        uncertain: stored.uncertain[ref] ?? null,
        damaged: profile?.damaged === true,
        now: at(),
      }),
    };
    entries.set(ref, entry);
    return entry;
  }

  function adopt(profile: Profile): Entry | null {
    if (entries.size - 1 >= MAX_HOSTS) return null;
    return makeEntry(profile);
  }

  /** Make the set of remote hosts match R/hosts. Returns the profiles found. */
  function rescan(): Map<string, Profile> {
    const found = new Map<string, Profile>();
    for (const profile of scanProfiles(root)) found.set(profile.ref, profile);
    for (const [ref, entry] of [...entries]) {
      if (ref === "local" || found.has(ref)) continue;
      dispatch(entry, { type: "unpair", at: at() });
      forget(ref);
    }
    for (const profile of found.values()) {
      const entry = entries.get(profile.ref);
      if (!entry) {
        const created = adopt(profile);
        if (created && created.state.autoConnect) dispatch(created, { type: "connect", at: at() });
        continue;
      }
      entry.port = profile.port;
      dispatch(entry, {
        type: "profile",
        at: at(),
        label: profile.label,
        pinned: profile.pinned,
        fingerprint: fingerprintOfRef(profile.ref),
        damaged: profile.damaged,
      });
    }
    return found;
  }

  function forget(ref: HostRef): void {
    entries.delete(ref);
    if (current === ref) current = "local";
    seen = Object.fromEntries(Object.entries(seen).filter(([key]) => !key.startsWith(ref + "/")));
    save();
  }

  function views(): HostView[] {
    return [...entries.values()]
      .filter((entry) => entry.state.phase === "running")
      .sort((x, y) => (x.ref === "local" ? -1 : y.ref === "local" ? 1 : x.ref < y.ref ? -1 : 1))
      .map((entry) => view(entry.state, entry.port));
  }

  // ---- hosts.* ----

  function lookup(ref: HostRef): Entry {
    const entry = entries.get(ref);
    if (!entry) throw new Error("unknown host");
    return entry;
  }

  async function clientCall(
    method: ClientMethod,
    params: Record<string, unknown>,
  ): Promise<BridgeReply> {
    const ok = (result: unknown): BridgeReply => ({ ok: true, result });
    type P<M extends ClientMethod> = ClientMethods[M][0];
    switch (method) {
      case "hosts.list":
        return ok({ hosts: views(), current });
      case "hosts.select": {
        current = (params as P<"hosts.select">).host;
        save();
        return ok({ current });
      }
      case "hosts.connect": {
        const entry = lookup((params as P<"hosts.connect">).host);
        const wasStopped = entry.state.state === "refused" || entry.state.state === "incompatible";
        if (entry.ref !== "local" && wasStopped) rescan();
        const target = entries.get(entry.ref);
        if (!target) return refuse("not_found", "Unknown host.");
        dispatch(target, { type: wasStopped ? "retry" : "connect", at: at() });
        return ok(view(target.state, target.port));
      }
      case "hosts.disconnect": {
        const entry = lookup((params as P<"hosts.disconnect">).host);
        dispatch(entry, { type: "disconnect", at: at() });
        return ok(view(entry.state, entry.port));
      }
      case "hosts.addresses":
        return ok({ addresses: addresses() });
      case "hosts.pairBegin":
        return pairBegin(params as P<"hosts.pairBegin">);
      case "hosts.pairFinish":
        return pairFinish(params as P<"hosts.pairFinish">);
      case "hosts.unpair":
        return unpair((params as P<"hosts.unpair">).host);
      case "hosts.seen": {
        const p = params as P<"hosts.seen">;
        const merged = mergeSeen(seen, p.host + "/" + p.run, p.seq);
        seen = merged.seen;
        if (merged.changed) save();
        return ok({ seq: merged.seq, previous: merged.previous });
      }
      case "hosts.destination": {
        const project = (params as P<"hosts.destination">).project;
        return ok({
          confirmed: Object.hasOwn(confirmed, project) ? (confirmed[project] ?? null) : null,
        });
      }
    }
  }

  function addresses(): string[] {
    if (options.addresses) return offeredAddresses(options.addresses());
    const found: string[] = [];
    for (const list of Object.values(networkInterfaces())) {
      for (const item of list ?? []) if (item.family === "IPv4") found.push(item.address);
    }
    return offeredAddresses(found);
  }

  async function pairBegin(p: ClientMethods["hosts.pairBegin"][0]): Promise<BridgeReply> {
    const used = [...entries.values()].flatMap((entry) =>
      entry.port === null ? [] : [entry.port],
    );
    const port = p.port ?? defaultPort(used);
    if (port === null) return refuse("invalid", "Every port from 47100 to 47107 is in use.");
    const result = await runCli([
      "pair",
      "code",
      "--root",
      root,
      "--address",
      p.address,
      "--port",
      String(port),
      "--json",
    ]);
    const json = lastJson(result.out);
    if (result.code === 0 && !result.failed && json) {
      const { code, fingerprint } = json;
      if (typeof code === "string" && code.length <= 200 && typeof fingerprint === "string") {
        const reply: PairingCode = {
          code,
          fingerprint: scrub(fingerprint, 32),
          address: p.address,
          port,
        };
        return { ok: true, result: reply };
      }
    }
    return result.failed || result.code === 0
      ? refuse("internal", "The LEMON host program could not make a pairing code.")
      : refuse("invalid", failureText(result));
  }

  async function pairFinish(p: ClientMethods["hosts.pairFinish"][0]): Promise<BridgeReply> {
    const args = [
      "pair",
      "add",
      "--root",
      root,
      "--name",
      p.name.trim(),
      "--code",
      p.code,
      "--expect",
      "host",
    ];
    if (p.replace === true) args.push("--replace");
    args.push("--json");
    const result = await runCli(args);
    if (result.failed) return refuse("internal", "The LEMON host program could not pair.");
    if (result.code !== 0) return refuse("invalid", failureText(result));
    const json = lastJson(result.out);
    const named = json && typeof json.ref === "string" && isHostRef(json.ref) ? json.ref : null;
    const before = new Set(entries.keys());
    // Pair Again replaces the host that has this label. When that host is the current one, the
    // renewed host stays current: the user did not choose another host.
    const replaced =
      p.replace === true &&
      current !== "local" &&
      entries.get(current)?.state.label.toLowerCase() === p.name.trim().toLowerCase()
        ? current
        : null;
    rescan();
    const ref = named ?? [...entries.keys()].find((key) => !before.has(key)) ?? null;
    const entry = ref ? entries.get(ref) : undefined;
    if (!entry)
      return refuse("internal", "The host was paired, but it is not listed. Restart LEMON.");
    if (replaced !== null && !entries.has(replaced) && current !== entry.ref) {
      current = entry.ref;
      save();
    }
    if (before.has(entry.ref)) dispatch(entry, { type: "paired", at: at() });
    else if (entry.state.state === "idle") dispatch(entry, { type: "connect", at: at() });
    return { ok: true, result: view(entry.state, entry.port) };
  }

  async function unpair(ref: HostRef): Promise<BridgeReply> {
    if (ref === "local") return refuse("invalid", "This computer's own host cannot be removed.");
    const entry = lookup(ref);
    dispatch(entry, { type: "unpair", at: at() });
    const result = await runCli(["pair", "remove", "--root", root, "--name", ref, "--json"]);
    forget(ref);
    if (result.failed || result.code !== 0) {
      return refuse(
        "internal",
        "The host was disconnected, but its pairing file could not be removed.",
      );
    }
    return { ok: true, result: { removed: ref } };
  }

  // ---- calls ----

  async function call(
    method: unknown,
    params: unknown,
    callOptions?: unknown,
  ): Promise<BridgeReply> {
    try {
      const checked = checkCall(method, params, callOptions, {
        known: (ref) => entries.has(ref as HostRef),
        current,
        addresses: addresses(),
        usedPorts: [...entries.values()].flatMap((entry) =>
          entry.port === null ? [] : [entry.port],
        ),
        labels: [...entries.values()].map((entry) => entry.state.label),
      });
      if (!checked.ok) return checked.refusal;
      if (checked.route === "client") return await clientCall(checked.method, checked.params);
      const entry = entries.get(checked.host);
      if (!entry) return refuse("not_found", "Unknown host.");
      const project = checked.params.project;
      const previous =
        typeof project === "string" && Object.hasOwn(confirmed, project)
          ? (confirmed[project] ?? null)
          : null;
      return await new Promise<BridgeReply>((resolve) => {
        const callId = ++nextCall;
        waiting.set(callId, resolve);
        dispatch(entry, {
          type: "call",
          at: at(),
          callId,
          method: checked.method,
          params: checked.params,
          confirm: checked.confirm,
          previous,
        });
      });
    } catch {
      return refuse("internal", "The request failed.");
    }
  }

  async function close(): Promise<void> {
    closing = true;
    const ending: Array<Promise<void>> = [];
    for (const entry of entries.values()) {
      for (const child of entry.children.values()) ending.push(child.closed);
      dispatch(entry, { type: "quit", at: at() });
    }
    for (const proc of pairs) proc.kill("SIGKILL");
    await Promise.all(ending);
  }

  // ---- start ----

  makeEntry(null);
  for (const profile of scanProfiles(root)) adopt(profile);
  if (Object.hasOwn(stored.hosts, stored.current) && entries.has(stored.current))
    current = stored.current;
  for (const entry of entries.values()) {
    if (entry.state.autoConnect) dispatch(entry, { type: "connect", at: at() });
  }
  return { call, close };
}
