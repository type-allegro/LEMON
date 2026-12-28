// A stand-in for `lemonade-host` for the unit tests of the SDK (docs/extension.md section 21.4, O7),
// run inside the test's own process. `fakeSpawn(spawn)` is the `spawn` the SDK gets in those tests:
// a spawn of `<node> <FAKE> client --root <root> [--host <name>]` or `<node> <FAKE> serve --root
// <root>` is answered by a child made here, with the stdin, stdout, stderr, exit code and events of
// a process, and every other spawn goes to the real `spawn`.
//
// It was a program, `node fake-host.mjs`. Starting node takes 50 ms on an idle machine and seconds
// on one that compiles on every core, and a test of the start and reconnect rules starts three or
// four children: under load those tests outlasted their 5 s. A child made here starts at once, so a
// test takes the time of the SDK's own work. The real child process is covered by
// sdk/test/real.test.mjs against the real host.
//
// The state of the host is in the folder named by FAKE_DIR, so that every child the SDK starts sees
// the same host:
//   requests.jsonl  one line per request the host received, appended
//   serving         exists once `serve` ran: without it `client` exits 5 (no host)
//   events.json     the events journal.since returns, each with a `seq`
//   drop-once       exists: the next request ends the child without an answer (a dropped link)
//   never-answer    exists: requests of `journal.status` are read and not answered
import type { ChildProcess, spawn as realSpawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

/** The path the SDK is told to run with node, as `binaryArgs: [FAKE]`. */
export const FAKE = resolve(import.meta.dirname, "fake-host");

type Spawn = typeof realSpawn;
type Event = { seq: number; kind: string; summary: string };
type Params = Record<string, unknown> & {
  after?: number;
  limit?: number;
  root?: string;
  workspace?: string;
  timeoutMs?: number;
  events?: unknown[];
  arguments?: { line?: number };
};
type Request = { id: string; method: string; params: Params };

let pids = 70_000;

/** How many children `fakeSpawn` made here, and how many spawns it passed to the real `spawn`. */
export const started = { here: 0, real: 0 };

/** A child of the fake host: what the SDK reads of a `ChildProcess`. */
class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = ++pids;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  private ended = false;

  get running(): boolean {
    return !this.ended;
  }

  /** Ends the child as a process ends: its output closes, then `exit` and `close`. */
  end(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.ended) return;
    this.ended = true;
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    // A write to a process that ended fails (EPIPE), and nothing reads what is written.
    this.stdin.destroy();
    setImmediate(() => {
      this.emit("exit", code, signal);
      this.emit("close", code, signal);
    });
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.end(null, signal);
    return true;
  }

  ref(): void {}
  unref(): void {}
}

/** `spawn` with the fake host's children made in this process. */
export function fakeSpawn(spawn: Spawn): Spawn {
  return ((command: string, args?: readonly string[], options?: { env?: NodeJS.ProcessEnv }) => {
    if (args?.[0] !== FAKE) {
      started.real++;
      return (spawn as (...a: unknown[]) => ChildProcess)(command, args, options);
    }
    started.here++;
    const child = new FakeChild();
    // Started after the caller attached its listeners, as a process answers no sooner.
    setImmediate(() => run(child, args.slice(1), options?.env ?? process.env));
    return child as unknown as ChildProcess;
  }) as Spawn;
}

function run(child: FakeChild, argv: string[], env: NodeJS.ProcessEnv): void {
  const dir = env.FAKE_DIR ?? "";
  const file = (name: string) => join(dir, name);
  const [command, ...rest] = argv;
  const flag = (name: string) => rest[rest.indexOf(name) + 1];

  if (command === "serve") {
    writeFileSync(file("serving"), "1");
    return child.end(0);
  }
  if (command !== "client") return child.end(2);
  if (!existsSync(file("serving"))) {
    child.stderr.write("The LEMON host is not running.\n");
    return child.end(5);
  }
  appendFileSync(file("starts.jsonl"), `${JSON.stringify({ args: rest })}\n`);

  const events = (): Event[] =>
    existsSync(file("events.json"))
      ? (JSON.parse(readFileSync(file("events.json"), "utf8")) as Event[])
      : [];
  const top = () => events().reduce((n, e) => Math.max(n, e.seq), 0);
  const root = flag("--root");
  const workspace = { id: "w1", root: env.FAKE_WORKSPACE ?? root, name: "w", seq: 0 };

  const answer = (method: string, params: Params): unknown => {
    switch (method) {
      case "hello":
        return {
          protocol: 1,
          host: "fake",
          remote: false,
          os: "test",
          version: "0",
          time: 0,
          started: 0,
          methods: [],
        };
      case "journal.status":
        return {
          seq: top(),
          spoolPending: 0,
          spoolBad: 0,
          workspaces: 1,
          transcripts: 0,
          daemon: "absent",
          otlp: null,
          schema: 3,
        };
      case "journal.open":
        return { ...workspace, root: params.root };
      case "journal.workspaces":
        return { workspaces: [workspace] };
      case "journal.sessions":
        return {
          sessions: [{ id: 1, workspace: params.workspace, actor: "other", title: "Session s1" }],
        };
      case "journal.decisions":
        return { decisions: [] };
      case "journal.since": {
        const after = params.after ?? 0;
        const all = events().filter((e) => e.seq > after);
        const page = all.slice(0, params.limit);
        const more = all.length > page.length;
        return {
          events: page,
          sessions: [],
          episodes: [],
          decisions: [],
          steps: [],
          approvals: [],
          questions: [],
          runs: [],
          flow: null,
          last: more ? (page.at(-1)?.seq ?? after) : Math.max(after, top()),
        };
      }
      case "journal.ingest":
        return { session: 1, episode: 1, stored: params.events?.length ?? 0 };
      case "mcp.call":
        return params.arguments?.line === 99
          ? { error: "That file cannot be read." }
          : {
              known: true,
              unattributed: false,
              actor: "other",
              episode: null,
              at: 1,
              confidence: null,
              prompt: null,
              message: null,
              steps: [],
              decisions: [],
            };
      default:
        return undefined;
    }
  };

  const reply = (message: Record<string, unknown>) => {
    if (child.running) child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };

  // A process ends when its input has ended and nothing it started is still waiting.
  let waiting = 0;
  let closed = false;
  const settle = () => {
    if (closed && waiting === 0) child.end(0);
  };

  const handle = async (line: string) => {
    const request = JSON.parse(line) as Request;
    appendFileSync(file("requests.jsonl"), `${line}\n`);
    if (request.method !== "hello" && existsSync(file("drop-once"))) {
      rmSync(file("drop-once"));
      return child.end(0);
    }
    if (request.method === "journal.status" && existsSync(file("never-answer"))) return;
    if (request.method === "journal.wait") {
      const after = request.params.after ?? 0;
      const end = Date.now() + Math.min(request.params.timeoutMs ?? 0, 300);
      while (child.running && top() <= after && Date.now() < end) await delay(20);
      return reply({
        id: request.id,
        result: { seq: top(), changed: top() > after ? ["w1"] : [] },
      });
    }
    const result = answer(request.method, request.params);
    if (result === undefined) {
      return reply({
        id: request.id,
        error: {
          code: -32601,
          message: `${request.method} is not available.`,
          data: { kind: "unsupported" },
        },
      });
    }
    reply({ id: request.id, result });
  };

  const lines = createInterface({ input: child.stdin });
  lines.on("line", (line) => {
    if (!child.running) return;
    waiting++;
    void handle(line).finally(() => {
      waiting--;
      settle();
    });
  });
  lines.on("close", () => {
    closed = true;
    settle();
  });
}
