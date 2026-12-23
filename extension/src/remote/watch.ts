// Events of desktop (docs/extension.md sections 5.3 and 15.5): the watch loop of section 5.2 on
// the remote connection, `journal.wait` with 1000 ms sent only while nothing else is queued, and
// `journal.since` from `lastOf(workspace)` stored per host, so every event committed on desktop
// while the link was down arrives once, in order. A Run's own events follow the gap rule of
// docs/remote.md section 4. No vscode import, so it runs against a fake link in tests.
import type { JournalEvent, JournalSince, Session, Workspace } from "../shared/journal";
import { REMOTE_WAIT_MS, RETRY_MS, WatchLoop, type WaitAnswer, type Watched } from "../watch";
import type { LinkStateName } from "./link";

/** What the remote watch needs of the link. */
export interface LinkLike {
  readonly state: LinkStateName;
  call(method: string, params: Record<string, unknown>): Promise<unknown>;
  /** Nothing in flight or queued: a `journal.wait` may go (section 15.2). */
  idle(): boolean;
  onChange(listener: () => void): () => void;
  onConnected(listener: () => void): () => void;
}

/** What is kept per host across reloads: `lastOf(workspace)` and the count of events received. */
export interface Progress {
  lastOf: Record<string, number>;
  received: number;
  /** The newest event of each workspace when its pages were last read to the end. */
  newest?: Record<string, number>;
}

export interface ProgressStore {
  get(): Progress | null;
  set(value: Progress): void;
}

export function memoryProgress(initial: Progress | null = null): ProgressStore {
  let value = initial;
  return {
    get: () => value,
    set: (next) => {
      value = next;
    },
  };
}

/**
 * Merges one `journal.since` page of a workspace into the stored `lastOf` values (section 5.3).
 * Records at or below the stored `seq` are duplicates of a repeated page and are dropped; an event
 * listed twice counts once; what is left comes in `seq` order and raises `lastOf`.
 */
export function mergeMissed<E extends { id: number; seq: number }>(
  lastOf: Readonly<Record<string, number>>,
  workspace: string,
  page: { events: readonly E[]; last: number },
): { lastOf: Record<string, number>; fresh: E[]; duplicates: number } {
  const stored = lastOf[workspace] ?? 0;
  const seen = new Set<number>();
  const fresh: E[] = [];
  let duplicates = 0;
  for (const event of [...page.events].sort((a, b) => a.seq - b.seq)) {
    if (event.seq <= stored || seen.has(event.id)) {
      duplicates += 1;
      continue;
    }
    seen.add(event.id);
    fresh.push(event);
  }
  const highest = fresh.reduce((max, event) => Math.max(max, event.seq), stored);
  return {
    lastOf: { ...lastOf, [workspace]: Math.max(stored, highest, page.last) },
    fresh,
    duplicates,
  };
}

/** The gap rule of a Run's events (docs/remote.md section 4, Reattach and events). */
export interface RunTrack {
  /** The highest contiguous applied per-run `seq`. */
  last: number;
  /** Gaps in a row. */
  gaps: number;
  /** Three gaps in a row: "Run history on desktop is incomplete." */
  incomplete: boolean;
}

export const GAPS_BEFORE_INCOMPLETE = 3;

/**
 * Applies only `seq = last + 1`, drops `seq ≤ last` (duplicate or late), and on `seq > last + 1`
 * stops and asks for a refetch from `last`. A page without a gap resets the count of gaps.
 */
export function applyRunEvents<E extends { seq: number }>(
  track: RunTrack,
  events: readonly E[],
): { track: RunTrack; applied: E[]; refetchFrom: number | null } {
  let last = track.last;
  const applied: E[] = [];
  for (const event of events) {
    if (event.seq <= last) continue;
    if (event.seq === last + 1) {
      applied.push(event);
      last = event.seq;
      continue;
    }
    const gaps = track.gaps + 1;
    return {
      track: { last, gaps, incomplete: track.incomplete || gaps >= GAPS_BEFORE_INCOMPLETE },
      applied,
      refetchFrom: last,
    };
  }
  return { track: { last, gaps: 0, incomplete: track.incomplete }, applied, refetchFrom: null };
}

/** The marker `Back at <at> after <away>. <missed> events you missed were loaded; none were lost.` */
export interface BackMarker {
  at: number;
  awayMs: number;
  missed: number;
  /** The highest `seq` loaded before the drop: the marker goes before the first event above it. */
  after: number;
}

export interface RemoteWatchOptions {
  link: LinkLike;
  store?: ProgressStore;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  /** The events of one page that were applied, in order (after duplicates were dropped). */
  onEvents?: (workspace: string, events: readonly JournalEvent[]) => void;
}

const SESSIONS_LIMIT = 500;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Desktop's workspaces and sessions as the window lists them, kept current by the remote watch
 * loop, with the counts of the `CONNECTION` region and the marker of the last return.
 */
export class RemoteWatch {
  readonly workspaces = new Map<string, Workspace>();
  /** The newest version of each session, per workspace. */
  readonly sessions = new Map<string, Map<number, Session>>();
  lastOf: Record<string, number>;
  received: number;
  /** The highest event ID of each workspace that was read to its end, and the events since then. */
  private newest: Record<string, number>;
  private readonly since = new Map<string, Set<number>>();
  /** Desktop's time of the newest event received. */
  lastEventAt: number | null = null;
  back: BackMarker | null = null;
  /** A pass is reading the pages a `journal.wait` answer named. */
  private catching = false;
  private ready = false;
  private stopped = false;
  private loading: Promise<void> | null = null;
  private lost: { at: number; seq: number } | null = null;
  private returning: { at: number; seq: number; lostAt: number; missed: number } | null = null;
  private previous: LinkStateName;
  private loop: WatchLoop<JournalSince> | null = null;
  private readonly unsubscribe: (() => void)[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly options: RemoteWatchOptions;
  private readonly now: () => number;

  constructor(options: RemoteWatchOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    const stored = options.store?.get();
    this.lastOf = { ...(stored?.lastOf ?? {}) };
    this.received = stored?.received ?? 0;
    this.newest = { ...(stored?.newest ?? {}) };
    this.previous = options.link.state;
  }

  /** Events of desktop may be waiting: the link is not connected, or a pass is reading pages. */
  get waiting(): boolean {
    return this.options.link.state !== "connected" || this.catching || !this.ready;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** The highest `seq` loaded from desktop over every workspace. */
  highest(): number {
    return Object.values(this.lastOf).reduce((max, value) => Math.max(max, value), 0);
  }

  start(): void {
    const { link } = this.options;
    this.unsubscribe.push(
      link.onChange(() => this.transition()),
      link.onConnected(() => {
        this.ready = false;
        void this.load();
      }),
    );
    if (link.state === "connected") void this.load();
    this.loop = new WatchLoop<JournalSince>({
      api: {
        wait: async (after, timeoutMs) => {
          const answer = (await link.call("journal.wait", { after, timeoutMs })) as WaitAnswer;
          // A workspace desktop opened since the list was read: read the list again first.
          if (answer.changed.some((id) => id !== "*" && !this.workspaces.has(id))) {
            await this.readWorkspaces();
            await this.readSessions();
          }
          this.catching = answer.changed.length > 0;
          return answer;
        },
        since: (workspace, after, limit) =>
          link.call("journal.since", { workspace, after, limit }) as Promise<JournalSince>,
      },
      watched: () => this.watched(),
      waitMs: REMOTE_WAIT_MS,
      idle: () => this.ready && link.idle(),
      sleep: this.options.sleep,
      now: this.now,
      onAnswer: () => this.passDone(),
      onFailure: (error) => this.options.log?.(`desktop watch: ${String(error)}`),
    });
    void this.loop.start();
  }

  stop(): void {
    this.stopped = true;
    this.loop?.stop();
    this.loop = null;
    for (const off of this.unsubscribe.splice(0)) off();
    this.listeners.clear();
  }

  /** A pass of the loop now, without waiting for the next wait to answer (after a write). */
  kick(): void {
    this.loop?.kick();
  }

  /** Waits until a pass of the loop has caught up with what desktop holds now. */
  async settled(timeoutMs = 10_000): Promise<void> {
    const end = this.now() + timeoutMs;
    while (this.waiting) {
      if (this.now() > end) throw new Error("desktop's events did not arrive in time.");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  private watched(): Watched<JournalSince>[] {
    return [...this.workspaces.keys()].map((id) => ({
      id,
      last: () => this.lastOf[id] ?? 0,
      apply: (page) => this.apply(id, page),
    }));
  }

  /** The link changed: a connected link that drops starts the away time; `hello` ends it. */
  private transition(): void {
    const state = this.options.link.state;
    const before = this.previous;
    this.previous = state;
    if (state === before) return;
    if (before === "connected" && state !== "connected") {
      this.lost = { at: this.now(), seq: this.highest() };
      this.ready = false;
    }
    if (state === "connected" && this.lost) {
      this.returning = { at: this.now(), seq: this.lost.seq, lostAt: this.lost.at, missed: 0 };
      this.lost = null;
    }
    this.changed();
  }

  /**
   * After `hello`: desktop's workspaces and the sessions of those not read in this run. No event is
   * asked for before they are here, so a read that fails is tried again for as long as the link is
   * connected, with the pauses of section 5.2.
   */
  private load(): Promise<void> {
    if (this.loading) return this.loading;
    const { link, log, sleep = pause } = this.options;
    this.loading = (async () => {
      for (let failures = 0; !this.ready && !this.stopped && link.state === "connected";) {
        try {
          await this.readWorkspaces();
          await this.readSessions();
          this.ready = true;
          this.loop?.kick();
        } catch (error) {
          log?.(`desktop watch: ${String(error)}`);
          await sleep(RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]!);
          failures += 1;
        }
      }
      this.loading = null;
      this.changed();
    })();
    return this.loading;
  }

  private async readWorkspaces(): Promise<void> {
    const result = (await this.options.link.call("journal.workspaces", {})) as {
      workspaces: Workspace[];
    };
    for (const workspace of result.workspaces) this.workspaces.set(workspace.id, workspace);
  }

  private readonly read = new Set<string>();

  private async readSessions(): Promise<void> {
    for (const id of this.workspaces.keys()) {
      if (this.read.has(id)) continue;
      const result = (await this.options.link.call("journal.sessions", {
        workspace: id,
        limit: SESSIONS_LIMIT,
      })) as { sessions: Session[] };
      this.read.add(id);
      this.mergeSessions(id, result.sessions);
    }
  }

  /** Adds a session read by itself; an older record of it changes nothing. */
  learn(session: Session): void {
    this.mergeSessions(session.workspace, [session]);
  }

  private mergeSessions(workspace: string, sessions: readonly Session[]): void {
    const known = this.sessions.get(workspace) ?? new Map<number, Session>();
    for (const session of sessions) {
      if ((known.get(session.id)?.seq ?? -1) > session.seq) continue;
      known.set(session.id, session);
    }
    this.sessions.set(workspace, known);
  }

  private apply(workspace: string, page: JournalSince): void {
    const merged = mergeMissed(this.lastOf, workspace, page);
    this.lastOf = merged.lastOf;
    const arrived = merged.fresh.filter((event) => this.isNew(workspace, event.id));
    this.received += arrived.length;
    for (const event of merged.fresh) this.lastEventAt = Math.max(this.lastEventAt ?? 0, event.at);
    if (this.returning)
      this.returning.missed += arrived.filter((e) => e.seq > this.returning!.seq).length;
    this.mergeSessions(workspace, page.sessions ?? []);
    if (merged.fresh.length > 0) this.options.onEvents?.(workspace, merged.fresh);
    this.keep();
    if (merged.fresh.length > 0 || (page.sessions?.length ?? 0) > 0) this.changed();
  }

  /**
   * Whether an event comes for the first time. Desktop sends one again when it stored something more
   * about it, as the end of a command: with a new `seq` and the ID it has. A page is in the order of
   * `seq`, so a new event can come after one with a higher ID, and only once every page was read is
   * each event up to the highest ID here.
   */
  private isNew(workspace: string, id: number): boolean {
    const since = this.since.get(workspace) ?? new Set<number>();
    if (id <= (this.newest[workspace] ?? 0) || since.has(id)) return false;
    this.since.set(workspace, since.add(id));
    return true;
  }

  private keep(): void {
    const { lastOf, received, newest } = this;
    this.options.store?.set({ lastOf, received, newest });
  }

  private passDone(): void {
    this.catching = false;
    if (this.since.size > 0) {
      for (const [workspace, ids] of this.since)
        this.newest = { ...this.newest, [workspace]: [...ids].reduce((a, b) => Math.max(a, b)) };
      this.since.clear();
      this.keep();
    }
    if (this.returning && this.options.link.state === "connected" && this.ready) {
      const back = this.returning;
      this.returning = null;
      this.back = {
        at: back.at,
        awayMs: Math.max(0, back.at - back.lostAt),
        missed: back.missed,
        after: back.seq,
      };
    }
    this.changed();
  }
}
