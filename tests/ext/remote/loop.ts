// The watch loop (docs/extension.md section 5.2): one `journal.wait` at a time on the watch
// connection, then `journal.since` for each workspace the wait named, merged into the state of
// the views. Pure, so the loop runs against a fake client in tests.
//
// A host without `journal.wait` is served by the contract 1 poll through the same loop: the wait
// is replaced by a pause of 1000 ms while the window is focused and 5000 ms otherwise.

/** `timeoutMs` of a wait on a local connection. */
export const WAIT_MS = 20_000;
/** `timeoutMs` on a remote connection (section 5.1). */
export const REMOTE_WAIT_MS = 1000;
/** Events asked of one `journal.since`; a page of this size is followed by another. */
export const PAGE = 1000;
/** The pauses between the retries of a failed call; the last one repeats. */
export const RETRY_MS: readonly number[] = [250, 1000, 2000];
/** The host counts as unreachable after this long without an answer. */
export const UNREACHABLE_AFTER_MS = 3000;
/** The state is posted to the views at most once per this long. */
export const POST_EVERY_MS = 50;
export const POLL_FOCUSED_MS = 1000;
export const POLL_UNFOCUSED_MS = 5000;
/** How long an idle remote connection is looked at again (see `WatchOptions.idle`). */
const IDLE_RECHECK_MS = 50;

export interface WaitAnswer {
  seq: number;
  changed: string[];
}

/** What the loop needs of a `journal.since` result. */
export interface Page {
  events: readonly unknown[];
  last: number;
}

/** The two calls of the loop on one connection. */
export interface WatchApi<P extends Page = Page> {
  wait(after: number, timeoutMs: number): Promise<WaitAnswer>;
  since(workspace: string, after: number, limit: number): Promise<P>;
}

/** A workspace the window shows. */
export interface Watched<P extends Page = Page> {
  id: string;
  /** `lastOf(workspace)`: the highest `seq` merged, stored per host. */
  last(): number;
  /** Merges a page and raises `last`. */
  apply(page: P): void;
}

export interface WatchOptions<P extends Page> {
  api: WatchApi<P>;
  /** The workspaces the window shows, now. */
  watched: () => Iterable<Watched<P>>;
  /** `timeoutMs` of each wait: `WAIT_MS` (default) or `REMOTE_WAIT_MS`. */
  waitMs?: number;
  /** Poll instead of waiting (a host without `journal.wait`): the pause between two passes. */
  poll?: () => number;
  /** False while the connection serves another call (a remote connection); the loop looks again. */
  idle?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** A pass ended with an answer. */
  onAnswer?: () => void;
  /** A call failed. `silentMs` is the time since the last answer; `attempt` counts from 1. */
  onFailure?: (error: unknown, silentMs: number, attempt: number) => void;
  /** Runs before the first pass after a failure; a throw counts as a failure. */
  onReconnect?: () => Promise<void>;
}

/**
 * Reads every page after what each target has, one workspace after the other. A page of
 * `PAGE` events is followed by the next one. Returns the number of pages read.
 */
export async function catchUp<P extends Page>(
  api: Pick<WatchApi<P>, "since">,
  targets: Iterable<Watched<P>>,
): Promise<number> {
  let pages = 0;
  for (const target of targets) {
    for (;;) {
      const before = target.last();
      const page = await api.since(target.id, before, PAGE);
      pages += 1;
      target.apply(page);
      // A full page that moved nothing would repeat for ever.
      if (page.events.length < PAGE || target.last() <= before) break;
    }
  }
  return pages;
}

const real = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class WatchLoop<P extends Page> {
  private stopped = false;
  private last = 0;
  private failures = 0;
  private reconnect = false;
  /** The next pass is the first after a start or a failure: the poll does not pause before it. */
  private catching = true;
  private lastAnswer: number;
  private wake: (() => void) | null = null;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  /** Resolves when `stop` has ended the loop. */
  done: Promise<void> = Promise.resolve();

  private readonly options: WatchOptions<P>;

  constructor(options: WatchOptions<P>) {
    this.options = options;
    this.sleep = options.sleep ?? real;
    this.now = options.now ?? Date.now;
    this.lastAnswer = this.now();
  }

  /** Starts the loop. It runs until `stop`. */
  start(): Promise<void> {
    this.lastAnswer = this.now();
    this.done = this.run();
    return this.done;
  }

  stop(): void {
    this.stopped = true;
    this.wake?.();
  }

  /** Ends a pause of the poll at once. */
  kick(): void {
    this.wake?.();
  }

  /** A pause that `stop` and `kick` cut short. */
  private async nap(ms: number): Promise<void> {
    await Promise.race([
      this.sleep(ms),
      new Promise<void>((resolve) => {
        this.wake = resolve;
      }),
    ]);
    this.wake = null;
  }

  private async answer(): Promise<WaitAnswer> {
    const { api, poll, idle, waitMs } = this.options;
    if (poll) {
      if (!this.catching) await this.nap(poll());
      return { seq: this.last, changed: ["*"] };
    }
    while (idle && !idle() && !this.stopped) await this.nap(IDLE_RECHECK_MS);
    return api.wait(this.last, waitMs ?? WAIT_MS);
  }

  private async run(): Promise<void> {
    const { api, watched, onAnswer, onFailure, onReconnect } = this.options;
    while (!this.stopped) {
      try {
        if (this.reconnect) {
          await onReconnect?.();
          this.reconnect = false;
        }
        const answer = await this.answer();
        if (this.stopped) break;
        // The host answered, however long the wait took.
        this.lastAnswer = this.now();
        const all = answer.changed.includes("*");
        const targets = [...watched()].filter((w) => all || answer.changed.includes(w.id));
        await catchUp(api, targets);
        if (this.stopped) break;
        this.last = answer.seq;
        this.catching = false;
        this.failures = 0;
        this.lastAnswer = this.now();
        onAnswer?.();
      } catch (error) {
        if (this.stopped) break;
        this.failures += 1;
        // The next pass starts from what each workspace has stored (section 5.3).
        this.last = 0;
        this.catching = true;
        this.reconnect = true;
        onFailure?.(error, this.now() - this.lastAnswer, this.failures);
        const pause = RETRY_MS[Math.min(this.failures, RETRY_MS.length) - 1] ?? 2000;
        await this.nap(pause);
      }
    }
  }
}

/**
 * Runs `fn` at most once per `everyMs`: the first call of a quiet period runs at once, the calls
 * of a busy one run together when the period ends (section 5.2).
 */
export class Coalescer {
  private lastRun = Number.NEGATIVE_INFINITY;
  private timer: ReturnType<typeof setTimeout> | null = null;

  private readonly fn: () => void;
  private readonly everyMs: number;
  private readonly now: () => number;

  constructor(fn: () => void, everyMs: number = POST_EVERY_MS, now: () => number = Date.now) {
    this.fn = fn;
    this.everyMs = everyMs;
    this.now = now;
  }

  poke(): void {
    if (this.timer) return;
    const wait = this.lastRun + this.everyMs - this.now();
    if (wait <= 0) {
      this.run();
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run();
    }, wait);
  }

  private run(): void {
    this.lastRun = this.now();
    this.fn();
  }

  /**
   * What `fn` shows is read anew from here on: a run that still waits would show the same again.
   * Never at the end of such a read, which may have missed what was poked while it ran.
   */
  drop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  dispose(): void {
    this.drop();
  }
}
