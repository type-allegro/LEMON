import type { HostClient } from "../client";
import { computeOverlays, OVERLAY_NOW_MS, type OverlayInputs } from "../mapView";
import { estimateUsd, type PriceTable } from "../prices";
import type { ChangeFile } from "../shared/changes";
import type { CodeRun } from "../shared/coderun";
import type { FlowGraph } from "../shared/flow";
import type { LemonMethod, Params, Result } from "../shared/host";
import type { Actor, JournalEvent, Session, ShownEdit } from "../shared/journal";
import type { MapOverlays, RunRow, SessionRow, SessionWindowState } from "../shared/messages";
import { topOf } from "../paths";
import { isRunning, runState } from "../shared/running";
import type { RiskSignal } from "../shared/session";
import { fileOfTree, treeOfEdit } from "../shared/tree";
import type { WorkspaceState } from "../state";

export const RECENT_MS = 10 * 60_000;
export const EVENT_PAGE = 500;
export const AGENTS = new Set<Actor>(["claude-code", "codex", "cursor"]);

export type SessionDetails = Result<"journal.session">;
export type Selection = { host: string; session: number };

export const emptyOverlays = (): MapOverlays => ({
  editing: [],
  reading: [],
  path: null,
  checks: [],
  decisions: [],
  changed: [],
  runs: [],
  desktop: [],
  approvals: [],
});

/** What LEMON holds of a whole folder, and the checkout its map draws. */
export type FolderRecords = Pick<OverlayInputs, "sessions" | "events" | "tree" | "top">;

/** The records the sidebar's map of an opened folder is drawn from. */
export function recordsOf(state: WorkspaceState | undefined): FolderRecords | null {
  // A state read before its first events has none yet.
  if (!state?.events) return null;
  const { events, tree } = state;
  return { sessions: [...state.sessions.values()], events, tree, top: topOf(state) };
}

/**
 * What the map of the window shows, by the rules of the Project Map tab (docs/extension.md section
 * 12.7), so the two maps of one moment agree (G8-DEMO-2 item 1): the rings, the path and the rest
 * are those of the selected session, and there are none without one. The checks come from the whole
 * `folder`, as in the sidebar: another session, or the person, may have changed the code since.
 */
export function overlayFor(
  graph: FlowGraph,
  detail: SessionDetails | null,
  folder: FolderRecords | null,
  now: number = Date.now(),
): MapOverlays {
  const shown = detail ? sessionOverlays(graph, detail, folder?.tree, now) : emptyOverlays();
  return folder ? { ...shown, ...folderChecks(graph, folder, now) } : shown;
}

/**
 * The checks computed last from a list of events: the window builds a state many times a second
 * while an agent works, most of them without a new event, and a merge makes a new list.
 */
const computed = new WeakMap<
  FolderRecords["events"],
  { graph: FlowGraph; sessions: number; minute: number; marks: FolderMarks }
>();

type FolderMarks = Pick<MapOverlays, "checks" | "tests">;

function folderChecks(
  graph: FlowGraph,
  { sessions, events, tree, top }: FolderRecords,
  now: number,
): FolderMarks {
  // By the minute, as the checks of the last hour count.
  const minute = Math.floor(now / 60_000);
  const last = computed.get(events);
  if (last?.graph === graph && last.sessions === sessions.length && last.minute === minute)
    return last.marks;
  const { checks, tests } = computeOverlays({
    graph,
    now,
    activity: "hour",
    sessions,
    episodes: [],
    events,
    decisions: [],
    tree,
    top,
  });
  const marks = { checks, tests };
  computed.set(events, { graph, sessions: sessions.length, minute, marks });
  return marks;
}

function sessionOverlays(
  graph: FlowGraph,
  detail: SessionDetails,
  tree: string | undefined,
  now: number,
): MapOverlays {
  const { session, episodes, events, decisions, approvals } = detail;
  return computeOverlays({
    graph,
    now,
    activity: "hour",
    sessions: [session],
    episodes,
    events,
    decisions: decisions ?? [],
    approvals: approvals ?? [],
    selectedSession: session.id,
    tree,
  });
}

export function call<M extends LemonMethod>(
  client: Pick<HostClient, "call">,
  method: M,
  params: Params<M>,
): Promise<Result<M>> {
  return client.call(method, params as Record<string, unknown>) as Promise<Result<M>>;
}

export function optional<M extends LemonMethod>(
  client: Pick<HostClient, "call">,
  method: M,
  params: Params<M>,
): Promise<Result<M> | null> {
  return call(client, method, params).catch(() => null);
}

export function uniqueWorkspaces(states: WorkspaceState[]): WorkspaceState[] {
  const seen = new Set<string>();
  return states.filter((state) => {
    const id = state.id;
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** Local midnight of the day of `now`: `today` of section 17.3 starts there. */
export function startOfDay(now: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * What the sessions of one billing cost in a `usage.show` result (`today on desktop: $2.05`, section
 * 17.3), each as its own line says it: what was billed, else the estimate at the price table; for a
 * subscription the estimate. `unpriced` counts those with a model that has no price, which the sum
 * leaves out. Null when there is no figure to show.
 */
export function dayCost(
  result: Result<"usage.show">,
  prices: PriceTable,
  billing: "api" | "subscription",
): { costUsd: number; unpriced: number } | null {
  const costs = result.bySession
    .filter(({ usage }) => usage.billing === billing)
    .map(({ usage }) => ({
      used: usage.models.length > 0,
      cost: (billing === "api" ? usage.costUsd : null) ?? estimateUsd(prices, usage.models),
    }));
  const priced = costs.flatMap(({ cost }) => (cost === null ? [] : [cost]));
  const unpriced = costs.filter(({ used, cost }) => used && cost === null).length;
  if (priced.length === 0 && (unpriced > 0 || billing === "subscription")) return null;
  return { costUsd: priced.reduce((sum, cost) => sum + cost, 0), unpriced };
}

/** Whether a session is over: it ended, or its process ended, failed or was cut off. */
function over(session: Pick<Session, "state" | "process" | "now">): boolean {
  const state = runState(session);
  return state === "ended" || state === "failed";
}

/**
 * 1 while a session waits for the person (an approval, a question, a waiting process), else 0. A
 * session that is over waits for nothing: the record of an older host, such as desktop's, can still
 * say that it does, because that one ended the request only after the session.
 */
export function pendingOf(session: Pick<Session, "state" | "process" | "now">): number {
  if (over(session)) return 0;
  return session.process?.state === "waiting" ||
    session.now?.activity === "approval" ||
    session.now?.activity === "question"
    ? 1
    : 0;
}

/** The session as it is now: one that is over and still says it waits reads as the host's `Ended`. */
export function settled(session: Session): Session {
  const { now } = session;
  if (!now || (now.activity !== "approval" && now.activity !== "question") || !over(session))
    return session;
  return {
    ...session,
    now: {
      ...now,
      activity: "ended",
      since: session.ended ?? session.updated,
      text: { code: "now.ended", args: {}, text: "Ended" },
      provenance: "fact",
    },
  };
}

/**
 * Whether a session is a row of the session list (section 6.3): an agent's session always; a
 * session of no agent (LEMON's `Unlinked MCP calls`) while a request of it waits, so the request
 * is answered from a row of the list and the list does not read empty beside it (N5-P1-2). A
 * person's `Your edits` and a git session have no request and are no row.
 */
export function listedSession(
  session: Pick<Session, "actor" | "state" | "process" | "now">,
): boolean {
  return AGENTS.has(session.actor) || pendingOf(session) > 0;
}

export function buildRows(
  states: WorkspaceState[],
  initial: ReadonlyMap<string, Session[]>,
  now: number,
): SessionRow[] {
  const rows = new Map<number, Session>();
  for (const state of states) {
    if (!state.id) continue;
    const history = initial.get(state.id);
    const records = [...(history ?? []), ...state.sessions.values()];
    for (const session of records) {
      if ((rows.get(session.id)?.seq ?? -1) > session.seq) continue;
      rows.set(session.id, session);
    }
  }
  // Listed by the newest record of each session: an older record that waited lists nothing.
  return Array.from(rows.values(), settled)
    .filter(listedSession)
    .map((session): SessionRow => ({
      host: "local",
      session,
      pending: pendingOf(session),
      group:
        session.state !== "ended" || now - (session.ended ?? session.updated) < RECENT_MS
          ? "running"
          : "recent",
    }))
    .sort((a, b) => {
      const rank = (row: SessionRow) =>
        row.group === "recent" ? 2 : row.session.state === "ended" ? 1 : 0;
      return (
        rank(a) - rank(b) || b.session.updated - a.session.updated || b.session.id - a.session.id
      );
    });
}

/** What a host says of a Run (`coderun.list`) that its row of the session list shows. */
export type RunTitle = Pick<CodeRun, "number" | "title">;

/**
 * The Runs of the listed sessions (section 6.3), by what the host of each said of it. A Run its host
 * does not know, or has not told yet, gives no row: its sessions stay plain rows.
 */
export function runRows(
  rows: readonly Pick<SessionRow, "host" | "session">[],
  runs: ReadonlyMap<string, RunTitle | null>,
): RunRow[] {
  const out = new Map<string, RunRow>();
  for (const { host, session } of rows) {
    const known = session.run === null ? null : runs.get(session.run);
    if (session.run !== null && known)
      out.set(`${host}\n${session.run}`, { host, run: session.run, ...known });
  }
  return [...out.values()];
}

/**
 * The row of a selected session the list leaves out (the person's `Your edits`, a git session):
 * it still opens when a terminal command (section 4.11), a revert or an episode link selects it.
 */
export function unlistedRow(
  states: WorkspaceState[],
  initial: ReadonlyMap<string, Session[]>,
  selection: Selection,
): SessionRow | undefined {
  if (selection.host !== "local") return undefined;
  for (const state of states) {
    const session =
      state.sessions.get(selection.session) ??
      (state.id ? initial.get(state.id)?.find((item) => item.id === selection.session) : undefined);
    if (session)
      return {
        host: "local",
        session: settled(session),
        pending: 0,
        group: session.state === "ended" ? "recent" : "running",
      };
  }
  return undefined;
}

/** How many requests of the session wait on the person in what was read of it. */
const waiting = (detail: Pick<SessionDetails, "approvals" | "questions">): number =>
  [...detail.approvals, ...detail.questions].filter((item) => item.state === "pending").length;

/**
 * Whether the edit the window shows is being made now (`EDITING NOW`, else `EDITED`; section 6.4),
 * by the rule of the map's rings: the session runs and the edit is at most 10 s old. It is also the
 * newest edit of the session, WHERE names its file, and no prompt and no command came after it.
 */
export function isEditedNow(
  detail: Pick<SessionDetails, "session" | "events" | "approvals" | "questions">,
  edit: Pick<ShownEdit, "event" | "at" | "path" | "tree">,
  now: number,
): boolean {
  const where = detail.session.now?.where;
  return (
    isRunning(detail.session, waiting(detail)) &&
    edit.at >= now - OVERLAY_NOW_MS &&
    where?.path === edit.path &&
    treeOfEdit(where, detail.session) === edit.tree &&
    !detail.events.some(
      ({ id, detail: { kind } }) =>
        id > edit.event && (kind === "edit" || kind === "prompt" || kind === "command"),
    )
  );
}

/** The first and the last line of a unified diff in the file as it is after it, null without one. */
function linesOf(diff: string | null): [number, number] | null {
  const heads = [...(diff ?? "").matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)]
    .map(([, start, count]) => ({ start: Number(start), count: Number(count ?? 1) }))
    .filter(({ count }) => count > 0);
  const last = heads.at(-1);
  return heads[0] && last ? [heads[0].start, last.start + last.count - 1] : null;
}

/** The edit of the timeline's `EDITING NOW` row; none from a host that does not send it. */
function editingOf(
  detail: SessionDetails,
  now: number,
): NonNullable<SessionWindowState["selected"]>["editingNow"] {
  const { editing } = detail;
  if (!editing) return null;
  return {
    ...editing,
    now: isEditedNow(detail, editing, now),
    live: isRunning(detail.session, waiting(detail)),
    lines: linesOf(editing.diff),
  };
}

type ChangedFile = NonNullable<SessionWindowState["selected"]>["changes"][number];

/** The files a session changed as `changes.list` answered, and the newest edit it counted. */
export interface KnownChanges {
  files: ReadonlyMap<string, ChangedFile>;
  through: number;
}

/**
 * `CHANGES` of a whole session from the host's answer for its scope; `renamed` are those of its files
 * that were moved. A file that somebody else changed meanwhile has no edit of the session and is
 * none of its files.
 */
export function knownChanges(
  listed: readonly ChangeFile[],
  renamed: readonly ChangeFile[] = [],
): KnownChanges {
  const own = listed.filter((file) => file.edits.length > 0);
  return {
    files: new Map(
      own.map((file) => {
        const { path, tree, added, removed } = file;
        const status = renamed.includes(file) ? "renamed" : file.status;
        return [fileOfTree(tree, path), { path, tree, added, removed, status }];
      }),
    ),
    through: own.reduce(
      (newest, { edits }) => edits.reduce((last, { event }) => Math.max(last, event), newest),
      0,
    ),
  };
}

/**
 * The files of the session with their lines, in the order it first changed them. The loaded events are
 * its newest ones alone (`EVENT_PAGE`), so they only add the edits the host's answer does not count
 * yet; until there is an answer they are all there is, and a file whose status has not come reads
 * as modified.
 */
function changesOf(
  { events, session }: Pick<SessionDetails, "events" | "session">,
  known: KnownChanges | null,
): ChangedFile[] {
  const files = new Map(known?.files);
  for (const { id, detail } of events) {
    if (detail.kind !== "edit" || (known && id <= known.through)) continue;
    const { path } = detail;
    const tree = treeOfEdit(detail, session);
    const file = fileOfTree(tree, path);
    const { added = 0, removed = 0, status = "modified" } = files.get(file) ?? {};
    files.set(file, {
      path,
      tree,
      added: added + detail.added,
      removed: removed + detail.removed,
      status,
    });
  }
  return [...files.values()];
}

/** The selected session as the page gets it; `known` is what the host said of its changed files. */
export function detailState(
  detail: SessionDetails,
  follow: boolean,
  hasEarlier: boolean,
  known: KnownChanges | null = null,
  now: number = Date.now(),
): NonNullable<SessionWindowState["selected"]> {
  const risks = new Map<string, RiskSignal>();
  for (const event of detail.events) {
    const change = event.detail;
    if (change.kind === "risk") risks.set(change.signal.id, change.signal);
  }
  for (const approval of detail.approvals)
    for (const risk of approval.risk) risks.set(risk.id, risk);
  // A request of a session that is over can no longer be answered: it reads as the host leaves it.
  const closed = over(detail.session);
  const left = <T extends { state: string }>(items: T[]): T[] =>
    closed
      ? items.map((item) => (item.state === "pending" ? { ...item, state: "expired" } : item))
      : items;
  const { editing: _, ...read } = detail;
  return {
    ...read,
    session: settled(detail.session),
    approvals: left(detail.approvals),
    questions: left(detail.questions),
    host: "local",
    usage: detail.session.usage,
    // The host has them all; an older one leaves those of the events that are here.
    risk: detail.signals ?? [...risks.values()],
    editingNow: editingOf(detail, now),
    changes: changesOf(detail, known),
    uncertain: null,
    hasEarlier,
    follow,
  };
}

export function joinEvents(older: JournalEvent[], newer: JournalEvent[]): JournalEvent[] {
  const events = new Map(older.map((event) => [event.id, event]));
  for (const event of newer)
    if ((events.get(event.id)?.seq ?? 0) <= event.seq) events.set(event.id, event);
  return Array.from(events.values()).sort((a, b) => a.id - b.id);
}
