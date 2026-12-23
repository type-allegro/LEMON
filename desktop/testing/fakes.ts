// Test doubles for desktop/hosts.cts: a clock that only moves when the test says so, and a spawn
// that starts the stand-in program instead of lemon-host. Nothing here is used by product code.
import { spawn as nodeSpawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import type { Clock, ChildLike, Spawn, SpawnOptions } from "../hosts.cts";
import { run as runStandIn } from "./standin-core.mjs";

export class FakeClock implements Clock {
  private time = Date.now();
  private nextId = 1;
  private readonly timers = new Map<number, { due: number; run: () => void }>();
  now(): number {
    return this.time;
  }
  setTimeout(run: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timers.set(id, { due: this.time + ms, run });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  /** Move the clock forward and run every timer that falls due, earliest first. */
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      let next: [number, { due: number; run: () => void }] | null = null;
      for (const entry of this.timers)
        if (entry[1].due <= end && (!next || entry[1].due < next[1].due)) next = entry;
      if (!next) break;
      this.timers.delete(next[0]);
      this.time = Math.max(this.time, next[1].due);
      next[1].run();
    }
    this.time = end;
  }
  /** Milliseconds until the next timer runs, or null when none is set. */
  nextDelay(): number | null {
    let due: number | null = null;
    for (const timer of this.timers.values()) if (due === null || timer.due < due) due = timer.due;
    return due === null ? null : due - this.time;
  }
  get pending(): number {
    return this.timers.size;
  }
}

const STANDIN = fileURLToPath(new URL("./standin.mjs", import.meta.url));

/** What the stand-in does. See the top of standin.mjs. */
export interface Plan {
  /**
   * Run this stand-in as an operating system process. By default it runs inside the test process:
   * the same program (standin-core.mjs) on in-memory streams, because a process takes seconds to
   * start on a busy machine and most tests do not look at the process. A test that proves that a
   * child really ended (its pid is gone) sets this.
   */
  real?: boolean;
  key?: string;
  exit?: number;
  exitAfterMs?: number;
  exitCode?: number;
  exitAfterHello?: boolean;
  stderr?: string;
  silent?: boolean;
  protocol?: number;
  methods?: string[];
  helloError?: string;
  clockOffsetMs?: number;
  dropReply?: boolean;
  ignoreStdin?: boolean;
  identityExit?: number;
  pair?: { exit?: number; stderr?: string; key?: string };
}
export interface Plans {
  /** One plan per spawned client, in order (the last one repeats), or a function of its arguments. */
  client?: Plan[] | ((args: string[], index: number) => Plan);
  identity?: Plan;
  pair?: Plan;
}
export interface Spawned {
  command: string;
  args: string[];
  options: SpawnOptions;
  pid: number | undefined;
}

/**
 * A stand-in that runs inside the test process: what a child process is to the manager (three
 * streams, a close event with the exit code, kill), without the process. It has no pid.
 */
class InProcessChild implements ChildLike {
  readonly pid = undefined;
  private readonly events = new EventEmitter();
  private readonly outEvents = new EventEmitter();
  private readonly errEvents = new EventEmitter();
  private readonly input = new PassThrough();
  private readonly timers = new Set<NodeJS.Timeout>();
  private ended = false;
  readonly stdin = {
    write: (chunk: string): unknown => (this.ended ? false : this.input.write(chunk)),
    end: (): unknown => this.input.end(),
    on: (): unknown => undefined,
  };
  readonly stdout = {
    on: (event: "data", run: (chunk: Buffer | string) => void): unknown =>
      this.outEvents.on(event, run),
  };
  readonly stderr = {
    on: (event: "data", run: (chunk: Buffer | string) => void): unknown =>
      this.errEvents.on(event, run),
  };

  constructor(
    args: string[],
    plan: Plan,
    private readonly done: (child: InProcessChild) => void,
  ) {
    const write = (events: EventEmitter) => (text: string, written?: () => void) => {
      // Like a pipe: the reader hears it later, and in the order written.
      setImmediate(() => {
        if (events.listenerCount("data") > 0) events.emit("data", Buffer.from(text));
        written?.();
      });
    };
    const timer =
      (make: typeof setTimeout | typeof setInterval) => (run: () => void, ms: number) => {
        const handle = make(run, ms);
        this.timers.add(handle);
        return handle;
      };
    runStandIn({
      argv: args,
      plan: plan as Record<string, unknown>,
      input: this.input,
      out: write(this.outEvents),
      err: write(this.errEvents),
      exit: (code) => this.finish(code, null),
      setTimeout: timer(setTimeout),
      setInterval: timer(setInterval),
    });
  }

  on(event: string, run: (...args: never[]) => void): unknown {
    return this.events.on(event, run as (...args: unknown[]) => void);
  }

  kill(): unknown {
    this.finish(null, "SIGKILL");
    return true;
  }

  private finish(code: number | null, signal: string | null): void {
    if (this.ended) return;
    this.ended = true;
    for (const timer of this.timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    this.input.destroy();
    // After the output that was written before it.
    setImmediate(() => {
      this.events.emit("close", code, signal);
      this.done(this);
    });
  }
}

/** A Spawn that runs the stand-in with the plan for that command. It records every call. */
export function standInSpawn(plans: Plans): {
  spawn: Spawn;
  calls: Spawned[];
  clients: () => Spawned[];
  /** How many stand-ins that run inside the test have not ended yet. */
  running: () => number;
} {
  const calls: Spawned[] = [];
  const inside = new Set<InProcessChild>();
  let clients = 0;
  const spawn: Spawn = (command, args, options) => {
    const kind = args[0];
    let plan: Plan = {};
    if (kind === "client") {
      const list = plans.client ?? [{}];
      plan =
        typeof list === "function"
          ? list(args, clients)
          : (list[Math.min(clients, list.length - 1)] ?? {});
      clients += 1;
    } else if (kind === "identity") {
      plan = plans.identity ?? {};
    } else if (kind === "pair") {
      plan = plans.pair ?? {};
    }
    if (!plan.real) {
      const child = new InProcessChild(args, plan, (ended) => inside.delete(ended));
      inside.add(child);
      calls.push({ command, args, options, pid: undefined });
      return child;
    }
    const proc = nodeSpawn(process.execPath, [STANDIN, ...args], {
      stdio: options.stdio,
      windowsHide: options.windowsHide,
      env: { ...process.env, STANDIN_PLAN: JSON.stringify(plan) },
    });
    calls.push({ command, args, options, pid: proc.pid });
    return proc as unknown as ChildLike;
  };
  return {
    spawn,
    calls,
    clients: () => calls.filter((c) => c.args[0] === "client"),
    running: () => inside.size,
  };
}
