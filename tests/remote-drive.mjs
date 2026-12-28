#!/usr/bin/env node
// The driver of the two-machine procedure (docs/remote.md, section 8). It runs a synthetic run on a
// paired host, detaches, and reattaches the way the client connection manager does (section 4),
// and it prints the evidence lines of the procedure. It needs the lemonade-host binary of the same
// commit (target/debug, or LEMON_TEST_HOST) and a paired host. It starts no host and calls no model:
// the run uses the local stand-in workers of docs/runtime.md, section 9.
//
//   node tests/remote-drive.mjs start  --root R --host L --state S [--seconds N] [--give-up S]
//   node tests/remote-drive.mjs attach --root R --host L --state S [--follow] [--give-up S]
//
// Output, one line each:
//   CONNECTED host=<ref> protocol=1 started=<ms>    the host answered hello (started is its start time)
//   RUN <id> SEQ <n>                                 start: the run and the last event seq it holds
//   EVENTS <a>..<b> NEW <n> DUPLICATES <n> GAPS <n>  events applied by one poll (an empty range: none)
//   LOST <reason>                                    waiting, address, starting, dropped or timeout
//   REFUSED <reason>                                 key, setup, protocol or identity: no retry
//   RESULT <disposition>                             the settled state of the run
// The exit code is the one of `lemonade-host client` (0, 1 setup, 2 waiting, 3 key, 4 address, 5 starting,
// 6 dropped). `--give-up S` exits 2 after S seconds without a connection.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRun } from "./remote/runs.mjs";

/** Ends the program with this exit code. */
export class Exit extends Error {
  constructor(code, message = "") {
    super(message);
    this.code = code;
  }
}

/** The link was lost: the reason is the word after LOST. */
class Lost extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

/** The client says it will never connect (key, setup) or the host is not the one pinned. */
class Refused extends Error {
  constructor(reason, code) {
    super(reason);
    this.reason = reason;
    this.code = code;
  }
}

const POLL_MS = 2000;
/** One call may take this long, then the child is killed (docs/remote.md, section 4). */
const CALL_TIMEOUT_MS = 35000;
/** Between respawns: 0.5, 1, 2, 4 s and then 5 s. */
const BACKOFF_MS = [500, 1000, 2000, 4000, 5000];
/** Three gaps in a row, and the history is called incomplete. */
const MAX_GAPS = 3;
/** The states a run keeps until a user acts: nothing more happens on its own. */
const SETTLED = new Set([
  "paused",
  "blocked",
  "interrupted",
  "verified",
  "approved",
  "rejected",
  "cancelled",
  "superseded",
]);
/** `lemonade-host client` exit codes that mean the link was lost and may come back. */
const LOST_CODES = new Map([
  [2, "waiting"],
  [4, "address"],
  [5, "starting"],
  [6, "dropped"],
]);

export const USAGE = `Usage: node tests/remote-drive.mjs <start|attach> --root R --host L --state S [options]

Steps of docs/remote.md, section 8, that name this driver:
  5   start  --root R --host L --state S --seconds N
        Connects, starts a synthetic run (stand-in workers), prints CONNECTED and RUN <id> SEQ <n>,
        saves the seq to the state file and exits. That exit is the detach. The length of the run is
        the host's own: start the host with LEMON_STAND_IN_HOLD_MS (docs/remote.md, section 10,
        item 4). N (1 to 600) is only recorded in the state file.
  7   attach --root R --host L --state S
        Reconnects, reads the events after the stored seq, prints EVENTS and RESULT, and exits.
  8   attach --follow --root R --host L --state S
        Keeps following the run through losses and host restarts until it is interrupted.
        A call that gets no answer in 35 s kills the client child with SIGKILL and starts a new one at once.
 10   attach again after the follow was stopped: it resumes after the stored seq.
 11   attach after the host's key changed: REFUSED key, exit 3, no retry.
 12   attach --give-up 60
        Exits 2 after 60 seconds without a connection, printing only LOST lines.

Options:
  --root R       the client's data folder (the one that was paired)
  --host L       the label or ref of the paired host
  --state S      the state file: JSON with the project, run and highest applied seq of the run
  --seconds N    start only: the intended length of the run, 1 to 600; recorded, not sent
  --follow       attach only: do not exit when the run has settled
  --give-up S    exit 2 after S seconds without a connection
  --help         this text

Lines: CONNECTED host=<ref> protocol=1 started=<ms>, RUN <id> SEQ <n>,
EVENTS <a>..<b> NEW <n> DUPLICATES <n> GAPS <n>, LOST <reason>, REFUSED <reason>, RESULT <disposition>.
Exit codes: 0 done, 1 setup, 2 waiting or given up, 3 key, 4 address, 5 starting, 6 dropped.
The lemonade-host binary is target/debug/lemonade-host next to this script's repository, or LEMON_TEST_HOST.
`;

function whole(text, name, low, high) {
  if (!/^\d+$/.test(text) || Number(text) < low || Number(text) > high) {
    throw new Exit(1, `Option ${name} takes a whole number from ${low} to ${high}.`);
  }
  return Number(text);
}

/** The command and options of one invocation. Every refusal is an `Exit` with a sentence. */
export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    return { command: "help" };
  }
  if (command !== "start" && command !== "attach") {
    throw new Exit(1, "Use start or attach. --help lists the steps.");
  }
  const options = { command };
  const values = { "--root": "root", "--host": "host", "--state": "state" };
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i];
    if (name === "--help" || name === "-h") return { command: "help" };
    if (name === "--follow" && command === "attach") {
      options.follow = true;
    } else if (name in values) {
      if (rest[i + 1] === undefined) throw new Exit(1, `Option ${name} needs a value.`);
      options[values[name]] = rest[++i];
    } else if (name === "--seconds" && command === "start") {
      options.seconds = whole(rest[++i] ?? "", name, 1, 600);
    } else if (name === "--give-up") {
      options.giveUp = whole(rest[++i] ?? "", name, 1, 86400);
    } else {
      throw new Exit(1, `Unknown option ${String(name).slice(0, 24)}.`);
    }
  }
  for (const name of Object.keys(values)) {
    if (options[values[name]] === undefined) throw new Exit(1, `Option ${name} is required.`);
  }
  return options;
}

/** The lemonade-host binary: LEMON_TEST_HOST, else target/debug in this script's repository. */
export function hostBinary(env = process.env) {
  if (env.LEMON_TEST_HOST) return env.LEMON_TEST_HOST;
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  return join(
    root,
    "target",
    "debug",
    process.platform === "win32" ? "lemonade-host.exe" : "lemonade-host",
  );
}

/** The paired host named by a label (ignoring case) or ref: its ref and pinned key. */
export function pairedHost(bin, root, name) {
  const listed = spawnSync(bin, ["pair", "list", "--root", root, "--json"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (listed.error || listed.status !== 0) {
    throw new Exit(1, "The paired hosts of this root could not be read.");
  }
  const { hosts } = JSON.parse(listed.stdout);
  const wanted = name.trim().toLowerCase();
  const found =
    hosts.find((host) => host.ref === wanted) ??
    hosts.find((host) => host.label.toLowerCase() === wanted);
  if (!found) throw new Exit(1, "No paired device has that name.");
  const file = JSON.parse(readFileSync(join(root, "hosts", found.ref + ".json"), "utf8"));
  return { ref: found.ref, label: found.label, key: file.peerKey };
}

// -------------------------------------------------------------------------- the state file

/** The state file: the run, and the highest event seq that was applied. */
export function readState(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Exit(1, "There is no state file. Run start first.");
  }
  try {
    const state = JSON.parse(text);
    if (
      typeof state.project === "string" &&
      typeof state.run === "string" &&
      Number.isInteger(state.seq)
    ) {
      return state;
    }
  } catch {
    // The sentence below covers a damaged file as well.
  }
  throw new Exit(1, "The state file is not a state file of this driver.");
}

/** Writes through a temporary file and a rename, so a reader never sees half of it. */
export function saveState(path, state) {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(state) + "\n", { mode: 0o600 });
  renameSync(temporary, path);
}

// ------------------------------------------------------------------------------ events

/**
 * Applies one page of events the way the renderer does (docs/remote.md, section 4): only
 * `seq = last + 1` counts, `seq ≤ last` is a duplicate or late, and a jump past `last + 1` is a
 * gap, which stops the page so that the caller fetches again from `last`.
 */
export function applyEvents(state, events) {
  const applied = { first: null, last: null, new: 0, duplicates: 0, gap: false };
  for (const event of events) {
    if (event.seq <= state.seq) {
      applied.duplicates += 1;
    } else if (event.seq === state.seq + 1) {
      state.seq = event.seq;
      applied.first ??= event.seq;
      applied.last = event.seq;
      applied.new += 1;
    } else {
      applied.gap = true;
      break;
    }
  }
  return applied;
}

// ----------------------------------------------------------------- the connection manager

/**
 * One `lemonade-host client` child and its calls. A call that gets no answer within `timeout`
 * kills the child with SIGKILL. A child that ends loses the link at once, with the reason of its
 * exit code.
 */
class Session {
  constructor(child, timeout) {
    this.child = child;
    this.timeout = timeout;
    this.pending = new Map();
    this.ended = false;
    this.diagnostics = "";
    /** Rejects with `Lost` or `Refused` as soon as the child ends, unless `close` ended it. */
    this.lost = new Promise((_, reject) => {
      this.fail = reject;
    });
    this.lost.catch(() => {});
    child.stdin.on("error", () => {});
    child.stderr?.on("data", (data) => {
      this.diagnostics = (this.diagnostics + data).slice(-512);
    });
    createInterface({ input: child.stdout }).on("line", (line) => this.#reply(line));
    child.once("error", () => this.#end(1, null));
    child.once("close", (code, signal) => this.#end(code, signal));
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
      call.reject(error);
    } else {
      call.resolve(message.result);
    }
  }

  #end(code, signal) {
    if (this.ended) return;
    this.ended = true;
    let failure;
    if (this.closing) failure = new Lost("closed");
    else if (code === 3) failure = new Refused("key", 3);
    else if (code === 1 && !signal) failure = new Refused("setup", 1);
    else failure = new Lost(LOST_CODES.get(code) ?? "dropped");
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(failure);
    }
    this.pending.clear();
    this.fail(failure);
  }

  /** One request. Rejects with `.kind` for a refusal, or `Lost` when the link goes. */
  call(method, params = {}) {
    if (this.ended) return this.lost.then(() => undefined);
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.timedOut = true;
        this.kill();
        reject(new Lost("timeout"));
      }, this.timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, protocol: 1, method, params }) + "\n",
      );
    });
  }

  /** A pause that the loss of the link interrupts. */
  async sleep(ms) {
    await Promise.race([delay(ms), this.lost]);
    if (this.timedOut) throw new Lost("timeout");
  }

  /** Closes stdin, and kills the child after 1.5 s. */
  async close() {
    this.closing = true;
    if (this.ended) return;
    const killer = setTimeout(() => this.child.kill("SIGKILL"), 1500);
    this.child.stdin.end();
    await this.lost.catch(() => {});
    clearTimeout(killer);
  }

  kill() {
    this.closing = true;
    if (!this.killed) this.child.kill("SIGKILL");
    this.killed = true;
  }
}

/**
 * Connects like the client connection manager of docs/remote.md, section 4: it spawns
 * `lemonade-host client`, sends `hello` at once, and is connected when the answer has protocol 1 and the
 * pinned key. Any loss respawns the child after 0.5, 1, 2, 4 and then 5 s, and a timeout respawns it
 * at once. Exit 3 and exit 1 (and a host that is not the pinned one) end the program without a retry.
 */
export class Connection {
  constructor({
    bin,
    root,
    host,
    out,
    timeout = CALL_TIMEOUT_MS,
    backoff = BACKOFF_MS,
    giveUp = null,
    start = (args) =>
      spawn(bin, args, {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
      }),
  }) {
    Object.assign(this, { root, host, out, timeout, backoff, giveUp, start });
    this.session = null;
    this.stopped = false;
  }

  /** Ends the program with exit 0 at the next chance. */
  stop() {
    this.stopped = true;
    this.session?.kill();
  }

  /**
   * Runs `body(session)` on a connection, and again on the next one whenever the link is lost,
   * until the body returns. `session.call` and `session.sleep` throw `Lost` when it goes.
   */
  async run(body) {
    let failures = 0;
    let deadline = this.giveUp === null ? null : Date.now() + this.giveUp * 1000;
    for (;;) {
      if (this.stopped) throw new Exit(0);
      if (deadline !== null && Date.now() >= deadline) throw new Exit(2);
      const child = this.start(["client", "--root", this.root, "--host", this.host.ref]);
      const session = (this.session = new Session(child, this.timeout));
      let wait = 0;
      try {
        const hello = await this.#hello(session, deadline);
        failures = 0;
        deadline = null;
        this.out(
          `CONNECTED host=${this.host.ref} protocol=${hello.protocol} started=${hello.started}`,
        );
        const result = await body(session);
        await session.close();
        return result;
      } catch (error) {
        session.kill();
        if (this.stopped) throw new Exit(0);
        if (error instanceof Refused) {
          this.out(`REFUSED ${error.reason}`);
          throw new Exit(error.code);
        }
        if (!(error instanceof Lost)) throw error;
        this.out(`LOST ${error.reason}`);
        if (this.giveUp !== null && deadline === null) deadline = Date.now() + this.giveUp * 1000;
        // A call that timed out was killed at once; its replacement starts at once as well.
        wait =
          error.reason === "timeout"
            ? 0
            : this.backoff[Math.min(failures, this.backoff.length - 1)];
        failures += 1;
      }
      if (wait > 0) await delay(wait);
    }
  }

  async #hello(session, deadline) {
    const waits = [session.call("hello"), session.lost];
    // The give-up timer is cancelled when hello answers. Left pending, it would keep the program
    // alive until the give-up time although its work is done.
    const giveUp = new AbortController();
    if (deadline !== null) {
      waits.push(
        delay(Math.max(0, deadline - Date.now()), undefined, { signal: giveUp.signal }).then(() => {
          throw new Exit(2);
        }),
      );
    }
    try {
      const hello = await Promise.race(waits);
      if (hello.protocol !== 1) throw new Refused("protocol", 1);
      if (hello.host !== this.host.key) throw new Refused("identity", 1);
      return hello;
    } finally {
      giveUp.abort();
    }
  }
}

// ---------------------------------------------------------------------------- the commands

/** Polls the run once: every event after the stored seq, then the run's state. */
async function poll(session, state, host, out) {
  let first = null;
  let last = null;
  let counts = { new: 0, duplicates: 0, gaps: 0 };
  let inARow = 0;
  for (;;) {
    const page = await session.call("run.events", {
      project: state.project,
      run: state.run,
      after: state.seq,
      limit: 1000,
    });
    const applied = applyEvents(state, page.events);
    counts.new += applied.new;
    counts.duplicates += applied.duplicates;
    first ??= applied.first;
    last = applied.last ?? last;
    if (applied.gap) {
      counts.gaps += 1;
      inARow += 1;
      if (inARow >= MAX_GAPS) {
        throw new Exit(1, `Run history on ${host.label} is incomplete.`);
      }
      continue;
    }
    inARow = 0;
    saveState(state.file, state.saved());
    if (page.more) continue;
    // The run's state is read after its events, so an event cannot be hidden behind it.
    const view = await session.call("run.show", { project: state.project, run: state.run });
    if (view.run.lastSeq > state.seq) continue;
    if (counts.new + counts.duplicates + counts.gaps > 0) {
      out(
        `EVENTS ${first}..${last} NEW ${counts.new} DUPLICATES ${counts.duplicates} GAPS ${counts.gaps}`,
      );
    }
    return { counts, state: view.run.state };
  }
}

/** The state of one run with its file, in a shape that polls can save. */
function runState(file, fields) {
  const state = { ...fields, file };
  state.saved = () => ({
    project: state.project,
    run: state.run,
    seq: state.seq,
    host: state.host,
    seconds: state.seconds,
  });
  return state;
}

async function startCommand(connection, options, out) {
  const command = "drive-" + randomUUID();
  // A call that was answered is not asked again after a reconnect, which would make a second project.
  const answered = new Map();
  const state = await connection.run(async (session) => {
    const call = async (method, params) => {
      const key = JSON.stringify([method, params]);
      if (!answered.has(key)) answered.set(key, await session.call(method, params));
      return answered.get(key);
    };
    const made = await createRun(call, { command });
    const fresh = runState(options.state, {
      project: made.project,
      run: made.run,
      seq: 0,
      host: connection.host.ref,
      seconds: options.seconds ?? null,
    });
    await poll(session, fresh, connection.host, () => {});
    return fresh;
  });
  out(`RUN ${state.run} SEQ ${state.seq}`);
}

async function attachCommand(connection, options, out) {
  const stored = readState(options.state);
  const state = runState(options.state, { ...stored, host: stored.host ?? connection.host.ref });
  let shown = null;
  let printed = false;
  const show = (line) => {
    printed = true;
    out(line);
  };
  await connection.run(async (session) => {
    for (;;) {
      const polled = await poll(session, state, connection.host, show);
      if (SETTLED.has(polled.state) && polled.state !== shown) {
        if (!printed) show(`EVENTS ${state.seq + 1}..${state.seq} NEW 0 DUPLICATES 0 GAPS 0`);
        shown = polled.state;
        out(`RESULT ${polled.state}`);
      } else if (!SETTLED.has(polled.state)) {
        shown = null;
      }
      if (!options.follow && SETTLED.has(polled.state)) return;
      await session.sleep(POLL_MS);
    }
  });
}

/** Runs one invocation and returns the exit code. */
export async function main(argv, { out = (line) => process.stdout.write(line + "\n"), err } = {}) {
  const fail = err ?? ((line) => process.stderr.write(line + "\n"));
  let connection;
  try {
    const options = parseArgs(argv);
    if (options.command === "help") {
      out(USAGE.trimEnd());
      return 0;
    }
    const bin = hostBinary();
    const host = pairedHost(bin, options.root, options.host);
    connection = new Connection({
      bin,
      root: options.root,
      host,
      out,
      giveUp: options.giveUp ?? null,
    });
    const stop = () => connection.stop();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    if (options.command === "start") await startCommand(connection, options, out);
    else await attachCommand(connection, options, out);
    return 0;
  } catch (error) {
    if (error instanceof Exit) {
      if (error.message) fail(error.message);
      return error.code;
    }
    if (error?.kind) {
      fail(`The host refused: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
