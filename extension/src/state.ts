// One in-memory state per workspace folder: sessions, episodes, decisions and the last events, in
// the shapes of docs/extension.md section 22.2.
import * as vscode from "vscode";
import type { Checkout } from "./paths";
import type {
  Decision,
  Episode,
  JournalEvent,
  JournalSince,
  Session,
  Workspace,
} from "./shared/journal";

export const MAX_EVENTS = 2000;

export interface FolderInfo {
  name: string;
  path: string;
  uri: vscode.Uri;
}

export interface StateChange {
  sessions: number[];
  episodes: number[];
  decisions: number[];
  events: JournalEvent[];
}

/** The parts of a `journal.since` page (section 22.1) the workspace state holds. */
export type SincePage = Pick<
  JournalSince,
  "events" | "sessions" | "episodes" | "decisions" | "last"
>;

export class WorkspaceState {
  private readonly emitter = new vscode.EventEmitter<StateChange>();
  readonly onDidChange: vscode.Event<StateChange> = this.emitter.event;
  workspace: Workspace | null = null;
  /** The checkout this folder is in (`checkoutOf`), once the host answered for it. */
  checkout: Checkout | null = null;
  /** Every session the host named, newest version of each. */
  readonly sessions = new Map<number, Session>();
  /** Every episode the host named, newest version of each. */
  readonly episodes = new Map<number, Episode>();
  readonly decisions = new Map<number, Decision>();
  /** The last events, oldest first by `seq`; one per `id`. */
  events: JournalEvent[] = [];
  /** `lastOf(workspace)` (section 5.3): the highest `seq` merged, the `after` of the next `journal.since`. */
  after = 0;

  constructor(readonly folder: FolderInfo) {}

  get id(): string | null {
    return this.workspace?.id ?? null;
  }

  /** Tree of this folder's checkout relative to the workspace root, "" for the main checkout. */
  get tree(): string {
    return this.checkout?.tree ?? "";
  }

  /** Replace what is stored with complete lists (initial load). Emits nothing. */
  load(sessions: Session[], episodes: Episode[], decisions: Decision[]): void {
    this.sessions.clear();
    this.episodes.clear();
    this.decisions.clear();
    this.events = [];
    for (const s of sessions) this.sessions.set(s.id, s);
    for (const e of episodes) this.episodes.set(e.id, e);
    for (const d of decisions) this.decisions.set(d.id, d);
  }

  /**
   * Merge a `journal.since` page. A record is applied only when its `seq` is above the one held
   * for it, so a page that arrives twice adds nothing (section 5.3). An event replaces the stored
   * one with the same `id` (section 22.2). Returns true when something changed.
   */
  apply(result: SincePage, emit = true): boolean {
    const sessions = newer(this.sessions, result.sessions);
    const episodes = newer(this.episodes, result.episodes);
    const decisions = newer(this.decisions, result.decisions);
    const held = new Map(this.events.map((e) => [e.id, e.seq]));
    const events = result.events.filter((e) => e.seq > (held.get(e.id) ?? 0));
    if (events.length > 0) {
      const ids = new Set(events.map((e) => e.id));
      this.events = this.events
        .filter((e) => !ids.has(e.id))
        .concat(events)
        .sort((a, b) => a.seq - b.seq);
      if (this.events.length > MAX_EVENTS) this.events = this.events.slice(-MAX_EVENTS);
    }
    this.after = Math.max(this.after, result.last);
    const changed =
      sessions.length > 0 || episodes.length > 0 || decisions.length > 0 || events.length > 0;
    if (changed && emit) this.emitter.fire({ sessions, episodes, decisions, events });
    return changed;
  }

  /** The `origin` of a session the host named, if it did. */
  originOf(session: number): string | undefined {
    return this.sessions.get(session)?.origin;
  }

  /** Store one decision the host just returned. */
  setDecision(d: Decision): void {
    const old = this.decisions.get(d.id);
    if (old && old.seq > d.seq) return;
    this.decisions.set(d.id, d);
    this.emitter.fire({ sessions: [], episodes: [], decisions: [d.id], events: [] });
  }

  fire(): void {
    this.emitter.fire({ sessions: [], episodes: [], decisions: [], events: [] });
  }

  sessionList(): Session[] {
    return [...this.sessions.values()];
  }

  episodeList(): Episode[] {
    return [...this.episodes.values()];
  }

  decisionList(): Decision[] {
    return [...this.decisions.values()];
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

/** Stores each record whose `seq` is above the held one; returns the IDs it stored. */
function newer<T extends { id: number; seq: number }>(held: Map<number, T>, list: T[]): number[] {
  const out: number[] = [];
  for (const r of list) {
    const old = held.get(r.id);
    if (!old || r.seq > old.seq) {
      held.set(r.id, r);
      out.push(r.id);
    }
  }
  return out;
}
