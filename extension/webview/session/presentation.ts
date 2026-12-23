import { ownLabel } from "../../src/format";
import type { Coded, JournalEvent, Session } from "../../src/shared/journal";
import type {
  FromWebview,
  HostView,
  RunRow,
  SessionRow,
  SessionWindowState,
} from "../../src/shared/messages";
import { checkResult, type Now, type Provenance } from "../../src/shared/session";
import { isRunning, runState, type RunState } from "../../src/shared/running";
import { fileOfTree } from "../../src/shared/tree";
import { plainLine } from "../../src/window/plainLine";
import { formatDate, formatNumber, t, tc } from "../l10n";
import { desktopFolder, holdsHome } from "../remote/presentation";
import { hostWords, personDid, revertTarget, titleWords } from "./hostWords";

export type Send = (message: FromWebview) => void;
export type Selected = NonNullable<SessionWindowState["selected"]>;
export type Start = NonNullable<SessionWindowState["start"]>;
export type Selection = { host: string; session: number };

export const EMPTY_FILTERS = { text: "", tool: "", host: "", state: "", workspace: "" };
export type Filters = typeof EMPTY_FILTERS;

/**
 * Whether a host gave no answer for the session the page names in place of its timeline (section
 * 6.10): until it answers, nothing that goes to it is offered, a new task included.
 */
export function hostSilent(state: Pick<SessionWindowState, "unreadable">, host: string): boolean {
  return state.unreadable?.silent === true && state.unreadable.host === host;
}

/** Agent sessions take messages and controls; a person or git session only shows what happened. */
export function isAgent(session: { actor: string }): boolean {
  return session.actor === "claude-code" || session.actor === "codex" || session.actor === "cursor";
}

/**
 * An idle session LEMON does not drive (observed or attached, its turn over): there is no turn to
 * pause or stop, so the header shows neither and the keys do nothing (N-P2-34). A driven idle
 * session can still be paused before its next turn (section 7.1).
 */
export function idleUnheld(
  session: Pick<Session, "state" | "control" | "process">,
  pending = 0,
): boolean {
  return (
    pending === 0 &&
    session.state === "idle" &&
    session.control !== "driven" &&
    session.process?.state !== "paused"
  );
}

/** Whether a session is over: it ended, or its process ended, failed or was cut off. */
export function isOver(session: Pick<Session, "state" | "process" | "now">): boolean {
  const state = runState(session);
  return state === "ended" || state === "failed";
}

/** Whether the turn is over and the agent said so with its final message: `Done`. */
function isDone(session: Pick<Session, "state" | "now">): boolean {
  return session.state === "idle" && session.now?.text.code === "now.done";
}

/**
 * Whether nothing LEMON has reaches the agent (section 4.13): LEMON neither drives the session nor is
 * attached to it, and none of its hooks has run in it, so the host refuses Pause, Stop and a message.
 */
export function outOfReach(session: Pick<Session, "actor" | "control" | "hooked">): boolean {
  return (
    isAgent(session) &&
    session.hooked === false &&
    session.control !== "driven" &&
    session.control !== "attached"
  );
}

/** Why, in the words of the host's refusal: the person can do something about hooks to trust. */
export function outOfReachReason(session: Pick<Session, "hooksMissing">): string {
  return t(session.hooksMissing ? "session.hooksMissing" : "session.noHooks");
}

/** What the header offers to hold or end a session, which the key hint bar and the keys follow. */
export interface SessionControls {
  /** `Pause` (or `Continue` while paused), with alt+p; null when the header shows neither. */
  hold: "pause" | "continue" | null;
  /** `Stop`. */
  stop: boolean;
  /** `Stop this turn`, with alt+x: there is a turn to stop, or a pause at the agent's hooks to end. */
  turn: boolean;
  /** `End session`: LEMON started the process. Without it `Stop` is no menu and stops the turn. */
  end?: true;
  /** `Resume session` of an ended, failed or interrupted agent session (no key). */
  resume: boolean;
  /** Pause and Stop are shown and off: nothing LEMON has reaches the agent (`outOfReach`). */
  off?: true;
}

/**
 * The header's controls of a session (section 6.4): Pause and Stop while an agent session runs,
 * waits or is paused; no Pause once its turn is done (N6-P2-8); Resume once it ended (Cursor has
 * none); nothing for an idle session LEMON does not drive (N-P2-34), nor for a person, git or
 * unlinked session, which has no agent turn. Of a session out of reach only `Continue` works. A pause
 * inside LEMON or the Codex daemon ended the turn; one at the hooks (section 4.13) holds it open.
 */
export function sessionControls(
  session: Pick<Session, "actor" | "tool" | "state" | "control" | "process" | "now" | "hooked">,
  pending = 0,
): SessionControls {
  const none: SessionControls = { hold: null, stop: false, turn: false, resume: false };
  if (!isAgent(session)) return none;
  if (isOver(session)) return { ...none, resume: session.tool !== "cursor" };
  if (idleUnheld(session, pending)) return none;
  const paused = session.state === "paused" || session.process?.state === "paused";
  if (outOfReach(session)) return { ...none, hold: paused ? "continue" : null, off: true };
  const done = pending === 0 && !paused && isDone(session);
  const turn = runState(session, pending) !== "idle" && session.process?.state !== "paused";
  const led = session.control === "driven";
  return {
    hold: paused ? "continue" : done ? null : "pause",
    stop: led || turn,
    turn,
    resume: false,
    ...(led ? { end: true } : {}),
  };
}

/** A tool in the person's language; an external one by the label it gave itself (section 3.1). */
export function toolName(tool: string): string {
  if (["claude-code", "codex", "cursor", "person", "git", "unknown"].includes(tool))
    return t(`session.tool.${tool}`);
  return ownLabel("other", tool) ?? t("session.tool.other");
}

/** The host's title of the session that holds MCP calls of no session (host/src/mcp/store.rs). */
const UNLINKED_TITLE = "Unlinked MCP calls";

/**
 * A session's title as the person reads it: the host's own words, but the session of unlinked MCP
 * calls in the person's language (K4-3), as the toast and the sidebar name it.
 */
export function sessionTitle(session: Pick<Session, "title" | "actor">): string {
  return session.actor === "other" && session.title === UNLINKED_TITLE
    ? t("session.unlinkedTitle")
    : titleWords(session);
}

/**
 * The agent a session's header and row name. An agent, person or git session is its own tool, and
 * one of an external tool is named by its label (section 3.1); a session of no agent (unlinked MCP
 * calls) names the agent of its waiting request, else of its newest request, as its approval card
 * does, and `unknown` when it has none to go by (N5-P2-4).
 */
export function agentOf(
  session: Pick<Session, "id" | "tool" | "actor">,
  selected?: Pick<Selected, "session" | "approvals"> | null,
): string {
  if (session.actor !== "other" || ownLabel(session.actor, session.tool)) return session.tool;
  const approvals = selected && selected.session.id === session.id ? selected.approvals : [];
  const asking =
    approvals.find((approval) => approval.state === "pending") ??
    [...approvals].sort((a, b) => b.requested - a.requested)[0];
  return asking?.tool ?? "unknown";
}

export function hostName(host: string): string {
  return t(host === "local" ? "session.host.local" : "session.host.remote");
}

export function connection(host: HostView): string {
  return host.state === "connected" && host.rttMs !== null
    ? t("session.connectedRtt", { ms: host.rttMs })
    : t(`session.${host.state}`);
}

export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return t("session.age.hours", { hours, minutes: minutes % 60 });
  if (minutes > 0) return t("session.age.minutes", { minutes, seconds: seconds % 60 });
  return t("session.age.seconds", { seconds });
}

/**
 * The age at the end of a list row (`session-live-*.png`). Under `RUNNING` it is how long the
 * session ran (`45s`, `6m`, `2 h`), the header's elapsed time in the row's scale, also for one that
 * ended or failed in the last ten minutes, whose state line says when it ended (N3-P1-5: a failed
 * row read `8s` since its end beside the header's `6m 4s`). Under `RECENT` it is when the session
 * ended (`2 h`, `Yesterday`, `Mon`, `Dec 3`).
 */
export function rowAge(
  session: Pick<Session, "started" | "ended">,
  now: number,
  group: SessionRow["group"] = "recent",
): string {
  const ran = group === "running" || session.ended === null;
  const since = ran ? session.started : (session.ended ?? session.started);
  const until = ran ? (session.ended ?? now) : now;
  const seconds = Math.max(0, Math.floor((until - since) / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (minutes < 1) return t("session.ago.seconds", { seconds });
  if (hours < 1) return t("session.ago.minutes", { minutes });
  if (ran) return t("session.ago.hours", { hours });
  const day = (at: number) => {
    const date = new Date(at);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  };
  const days = Math.round((day(now) - day(since)) / 86_400_000);
  if (days <= 0) return t("session.ago.hours", { hours });
  if (days === 1) return t("session.yesterday");
  if (days < 7) return formatDate(since, { weekday: "short" });
  return formatDate(since, { month: "short", day: "numeric" });
}

export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const digits = (value: number) =>
    formatNumber(value, { minimumIntegerDigits: 2, useGrouping: false });
  return `${digits(Math.floor(seconds / 60))}:${digits(seconds % 60)}`;
}

/**
 * The state of the header chip and the filter. A session that is over says so first: it waits for
 * nothing. An idle session whose turn ended with the agent's final message reads `done`, the word
 * its row and `DOING` say (`Done`, N5-P2-15); one idle without it reads `idle`.
 */
export function stateOf(session: Session, pending = 0): string {
  const process = session.process?.state;
  const over = isOver(session);
  if (process === "failed") return "failed";
  if (!over) {
    if (pending > 0 || process === "waiting") return "waiting";
    if (session.state === "paused" || process === "paused") return "paused";
  }
  if (session.verification.state === "failed") return "checkFailed";
  if (over) return "ended";
  if (isDone(session)) return "done";
  return session.state;
}

/**
 * The state a person reads (N4-P2-14): `stateOf`, with a session that waits only on questions as
 * `question`. One state has one wording on every screen: `Waiting for approval` and `Waiting for
 * your answer` in the header chip, the list row and the filter, as in the status bar's tooltip.
 */
export function readState(
  row: SessionRow,
  selected?: Pick<Selected, "host" | "session" | "approvals" | "questions"> | null,
): string {
  const state = stateOf(row.session, row.pending);
  if (state !== "waiting") return state;
  const on =
    waitingOn(row, selected) ?? (row.session.now?.activity === "question" ? "question" : null);
  return on === "question" ? "question" : state;
}

/** What waits for the person in a row: its requests, and the verify command its Run needs. */
const waits = (row: SessionRow): number => row.pending + (row.runWaits ? 1 : 0);

/**
 * The sessions a `RUNNING` heading counts as running (N4-P2-7): its rows that run by the one rule
 * of src/shared/running.ts, which the status bar's `<n> running` (extension/src/statusbar.ts) also
 * counts by, so the list and the status bar never disagree. An idle, paused, failed or ended row
 * stays listed under the heading (section 19.1), and the heading counts it by its state.
 */
export function liveCount(rows: readonly SessionRow[]): number {
  return rows.filter((row) => row.group === "running" && isRunning(row.session, waits(row))).length;
}

/**
 * A row's state as a heading counts it: the running rule's, with an idle session whose turn ended
 * with its final message counted as `done`, the word of its chip and row (N5-P2-15).
 */
export type GroupState = RunState | "done";

/** The order in which a heading counts its rows: what runs first, then the rest (N5-P2-1). */
export const RUN_STATES: readonly GroupState[] = [
  "running",
  "done",
  "idle",
  "paused",
  "failed",
  "ended",
];

/** How many rows of the `RUNNING` group are in each state a heading counts. */
export function groupCounts(rows: readonly SessionRow[]): Record<GroupState, number> {
  const counts: Record<GroupState, number> = {
    running: 0,
    done: 0,
    idle: 0,
    paused: 0,
    failed: 0,
    ended: 0,
  };
  for (const row of rows) {
    if (row.group !== "running") continue;
    const state = runState(row.session, waits(row));
    counts[state === "idle" && isDone(row.session) ? "done" : state] += 1;
  }
  return counts;
}

export const stateIcon: Record<string, string> = {
  done: "check",
  running: "sync",
  waiting: "shield",
  question: "question",
  checkFailed: "error",
  paused: "debug-pause",
  idle: "circle-outline",
  ended: "check",
  failed: "error",
};

/**
 * A host sentence for a place of one line: what the agent or the person wrote in it (its `text`, or
 * all of a sentence without a code) in plain words, without the marks of its Markdown. Commands and
 * paths stay as they are.
 */
export function plainCoded(coded: Coded): string {
  if (coded.code === "") return plainLine(coded.text) || coded.text;
  const { text } = coded.args;
  return tc(
    typeof text === "string" ? { ...coded, args: { ...coded.args, text: plainLine(text) } } : coded,
  );
}

export function doing(now: Now, at: number): string {
  if (now.activity === "command" && now.command) {
    // The seconds are the window's own. Whose command it is, the host's code says.
    const code = now.text.code === "now.subagentCommand" ? now.text.code : "now.command";
    return t(code, {
      command: now.command,
      seconds: Math.max(0, Math.floor((at - now.since) / 1000)),
    });
  }
  if (now.text.code === "now.done") return doneLine(now.text);
  return plainCoded(now.text);
}

/**
 * The DOING line of a session: what it does now; once it is over the state its chip says (N6-P2-8:
 * a failed session read `Failed` in its chip and `Ended` here), whatever its last record says.
 */
export function doingNow(session: Session, at: number): string {
  const { now } = session;
  const state = runState(session);
  if (state === "failed") return t("session.state.failed");
  if (state === "ended" && now?.activity !== "ended") return t("session.state.ended");
  return now ? doing(now, at) : t(`session.state.${session.state}`);
}

/**
 * What the agent said after a leading `Done` (P2-14): `Done! Added the limit.` gives `Added the
 * limit.`, `Done.` and `완료.` give nothing, and a line that does not open with the whole word
 * (`All done`, `Doneness …`) is kept as it is. The timeline's DONE row writes it after its kind.
 */
export function afterDone(said: string): string {
  const words = ["done", t("session.doneBare").toLocaleLowerCase()];
  const line = said.trim();
  for (const word of words) {
    if (!line.toLocaleLowerCase().startsWith(word)) continue;
    const after = line.slice(word.length);
    // Only the whole word: `Done.` and `Done: …`, not `Doner kebab`.
    if (after !== "" && !/^[\s.!:;,…—–-]/.test(after)) continue;
    return after.replace(/^[\s.!:;,…—–-]+/, "");
  }
  return line;
}

/**
 * `Done: <first line of the final message>` (section 6.4), without saying done twice (P2-14): a
 * first line that opens with the word itself (`Done.`, `Done! Added the limit.`, `완료.`) drops it,
 * and a line that is nothing more than that reads `Done`.
 */
export function doneLine(text: Now["text"]): string {
  const rest = afterDone(typeof text.args.text === "string" ? plainLine(text.args.text) : "");
  return rest ? t("now.done", { ...text.args, text: rest }) : t("session.doneBare");
}

/**
 * What a session waits on (N3-P2-1): `question` when every pending request is a question, else
 * `approval`; null when nothing waits. The selected session's requests are known one by one; for
 * another row, its `now` says whether the request is a question.
 */
export function waitingOn(
  row: SessionRow,
  selected?: Pick<Selected, "host" | "session" | "approvals" | "questions"> | null,
): "approval" | "question" | null {
  if (row.pending <= 0 || isOver(row.session)) return null;
  if (selected && selected.host === row.host && selected.session.id === row.session.id) {
    const approvals = selected.approvals.filter((item) => item.state === "pending").length;
    const questions = selected.questions.filter((item) => item.state === "pending").length;
    if (questions > 0 && approvals === 0) return "question";
    if (approvals > 0) return "approval";
  }
  return row.session.now?.activity === "question" ? "question" : "approval";
}

/** The tone of a row's state line: its icon always, its words too when the row is not selected. */
export type Tone = "warn" | "error" | "ok" | "plain";

/** The third line of a list row (section 6.3): its words, its icon and its tone. */
export interface RowOutcome {
  text: string;
  icon: string;
  tone: Tone;
}

/** The icon of what a session is doing now, by the activity of its `now` record. */
const ACTIVITY_ICON: Partial<Record<Now["activity"], string>> = {
  edit: "edit",
  read: "go-to-file",
  command: "sync",
  step: "sync",
  writing: "sync",
  thinking: "sync",
  approval: "shield",
  question: "question",
  paused: "debug-pause",
};

/**
 * A list row's outcome, first match wins: what it waits for (an approval, or an answer); paused;
 * reverted by the person; failed (`Failed · rate limit reached`, in the error tone, ahead of the
 * time it ended, N3-P1-5); ended in the last ten minutes (`Ended 3m ago`, `Ended just now`);
 * failed checks; passed checks; else what it is doing now. Each outcome has its own icon: the
 * revert `discard`, a turn the agent finished `check`, an end that says nothing of success a
 * neutral stop (N3-P2-4).
 */
export function rowOutcome(
  row: SessionRow,
  at: number,
  selected?: Pick<Selected, "host" | "session" | "approvals" | "questions"> | null,
): RowOutcome {
  const { session } = row;
  const waiting = waitingOn(row, selected);
  if (waiting === "question")
    return { text: t("session.waitingAnswer"), icon: "question", tone: "warn" };
  if (waiting === "approval") return { text: t("session.pending"), icon: "shield", tone: "warn" };
  if (session.state === "paused" || session.process?.state === "paused")
    return { text: t("now.paused"), icon: "debug-pause", tone: "plain" };
  // A revert of the session or its newest episode (section 6.3), ahead of its check outcome.
  if (session.now?.text.code === "now.reverted")
    return { text: tc(session.now.text), icon: "discard", tone: "plain" };
  if (session.process?.state === "failed") {
    const error = session.process.error;
    const line = typeof error?.args.line === "string" ? error.args.line.trim() : "";
    const reason = line || (error ? tc(error) : "");
    return {
      text: reason ? t("session.failedRow", { reason }) : t("session.state.failed"),
      icon: "error",
      tone: "error",
    };
  }
  if (session.ended !== null && row.group === "running") {
    const minutes = Math.max(0, Math.floor((at - session.ended) / 60_000));
    return {
      text: minutes === 0 ? t("session.endedJustNow") : t("session.endedAgo", { minutes }),
      icon: "stop-circle",
      tone: "plain",
    };
  }
  if (session.verification.state === "failed") {
    const count = session.verification.checks.filter(
      (check) => checkResult(check) === "failed",
    ).length;
    return {
      text: t("session.failedCount", { count: Math.max(1, count) }),
      icon: "error",
      tone: "error",
    };
  }
  if (session.state === "ended" && session.verification.state === "passed")
    return { text: t("session.passed"), icon: "pass", tone: "ok" };
  if (session.now && !(isOver(session) && session.now.activity !== "ended")) {
    const done = session.now.text.code === "now.done";
    return {
      text: doingNow(session, at),
      icon: done ? "check" : (ACTIVITY_ICON[session.now.activity] ?? stateIconOf(session)),
      tone: "plain",
    };
  }
  return {
    text: t(`session.state.${stateOf(session)}`),
    icon: stateIconOf(session),
    tone: "plain",
  };
}

/** A row's icon from its state alone: an end is neutral, not a success (N3-P2-4). */
function stateIconOf(session: Session): string {
  const state = stateOf(session);
  if (state === "ended") return "stop-circle";
  return stateIcon[state] ?? "circle-outline";
}

/** The DOING line's provenance: the host's, else (a host that sends none) read from the activity. */
export function doingSource(now: Now): Provenance {
  if (now.provenance) return now.provenance;
  const { activity } = now;
  if (activity === "step" || activity === "writing") return "claim";
  if (activity === "thinking") return "inference";
  return "fact";
}

export function rowDetails(
  row: SessionRow,
  at: number,
  selected?: Pick<Selected, "host" | "session" | "approvals" | "questions"> | null,
): string {
  return rowOutcome(row, at, selected).text;
}

export function rowKey(row: SessionRow): string {
  return `${row.host}:${row.session.id}`;
}

/** A folder a new task or a Run can go to. */
export interface TaskFolder {
  /** Its workspace on that host. */
  id: string;
  /** What tells it from the others: its name here, its whole path on desktop, the home as `~`. */
  label: string;
  root: string;
}

/** The folders of `host` a task can go to, projects first (a home folder on desktop is none). */
export function foldersOn(state: SessionWindowState, host: string): TaskFolder[] {
  const listed = state.workspaces.filter((item) => item.host === host);
  if (host === "local")
    return listed.map(({ workspace: { id, name, root } }) => ({
      id,
      root,
      label: listed.filter(({ workspace }) => workspace.name === name).length > 1 ? root : name,
    }));
  return listed
    .map(({ workspace: { id, root } }) => ({ id, root, label: desktopFolder(root) }))
    .sort((a, b) => Number(holdsHome(a.root)) - Number(holdsHome(b.root)));
}

/**
 * The folder a task on `host` goes to unless the person chooses another: `wanted` (that of the
 * selected session), else the only project there, else the only folder. With several none: the
 * person says which. A home folder on desktop, which an older LEMON could make a workspace of, is
 * no project: an agent would read and edit all the person has there.
 */
export function folderFor(
  state: SessionWindowState,
  host: string,
  wanted: string | undefined,
): string | undefined {
  const folders = foldersOn(state, host);
  if (folders.some(({ id }) => id === wanted)) return wanted;
  const projects = host === "local" ? folders : folders.filter(({ root }) => !holdsHome(root));
  const only = projects.length > 0 ? projects : folders;
  return only.length === 1 ? only[0]!.id : undefined;
}

export function workspaceName(state: SessionWindowState, host: string, workspace: string): string {
  return (
    state.workspaces.find((item) => item.host === host && item.workspace.id === workspace)
      ?.workspace.name ??
    state.start?.workspace ??
    workspace
  );
}

/** What the row of a Run is called (section 6.3): `Run #7 · CSV import dates`. */
export function runRowTitle({ number, title }: RunRow): string {
  return t("session.runTitle", { run: number, title: titleWords({ actor: "other", title }) });
}

/** One row of the session list: a session, or a Run with the rows of its agents' sessions. */
export interface ListEntry {
  key: string;
  run: RunRow | null;
  rows: SessionRow[];
  group: SessionRow["group"];
}

/** The Run each session of the list belongs to, by the session's row, where the list knows it. */
function runOfRow({
  runs = [],
}: Pick<SessionWindowState, "runs">): (row: SessionRow) => RunRow | undefined {
  const known = new Map(runs.map((run) => [`${run.host}:${run.run}`, run]));
  return ({ host, session }) => known.get(`${host}:${session.run}`);
}

/**
 * The rows of the list (section 6.3) from the sessions `shown` of it, those the filters keep: a Run
 * stands once, at the place of its first session, and with all of its agents while the filters keep
 * one of them. It is under `RUNNING` as long as one of its sessions is. The agents keep one order, as
 * on the Run's page, whichever of them worked last.
 */
export function listEntries(
  state: Pick<SessionWindowState, "sessions" | "runs">,
  shown: readonly SessionRow[],
): ListEntry[] {
  const kept = new Set(shown.map(rowKey));
  const runOf = runOfRow(state);
  const entries = new Map<string, ListEntry>();
  for (const row of state.sessions) {
    const run = runOf(row) ?? null;
    const key = run ? `${run.host}:run:${run.run}` : rowKey(row);
    const entry = entries.get(key);
    if (!entry) entries.set(key, { key, run, rows: [row], group: row.group });
    else {
      entry.rows.push(row);
      if (row.group === "running") entry.group = "running";
    }
  }
  for (const { rows } of entries.values()) rows.sort((a, b) => a.session.id - b.session.id);
  return [...entries.values()].filter(({ rows }) => rows.some((row) => kept.has(rowKey(row))));
}

export function filterRows(state: SessionWindowState, filters: Filters): SessionRow[] {
  const text = filters.text.trim().toLocaleLowerCase();
  const runOf = runOfRow(state);
  return state.sessions.filter((row) => {
    const { session, host } = row;
    // The title of a Run's row is each agent's too: who types it looks for that row.
    const run = runOf(row);
    return (
      (!filters.tool || filters.tool === session.tool) &&
      (!filters.host || filters.host === host) &&
      (!filters.state || filters.state === readState(row, state.selected)) &&
      (!filters.workspace || filters.workspace === session.workspace) &&
      (!text ||
        [
          session.title,
          run ? runRowTitle(run) : "",
          toolName(session.tool),
          workspaceName(state, host, session.workspace),
          rowDetails(row, state.now, state.selected),
        ].some((part) => part.toLocaleLowerCase().includes(text)))
    );
  });
}

/**
 * A file as a sentence names it: by its path alone in the session's own tree (`tree` undefined),
 * and with the worktree in front of it, or `in the main folder`, when an edit went to another
 * checkout, where the path alone would name a file nobody touched (section 3.3).
 */
export function fileName(path: string, tree: string | undefined): string {
  if (tree === undefined) return path;
  return tree ? fileOfTree(tree, path) : t("session.file.inMainFolder", { path });
}

/**
 * The line of a raw event in the person's language. The host's English `summary` is for logs and
 * the CLI; the timeline writes token counts and edit sizes from the event's detail with the
 * numbers of the language (`Used 27,616 tokens`, `+12 −3`), and a file the person saved as theirs.
 */
export function eventSummary(event: JournalEvent): string {
  const { detail } = event;
  // A command's row writes `Exit 3 · 0.1 s` under its sentence: the sentence leaves out its own
  // `(exit 3)`, `(passed)` or `(failed)`, the form a summary without an outcome has (P2-5).
  if (
    detail.kind === "command" &&
    detail.exitCode !== null &&
    event.summaryCode?.code.startsWith("summary.command.")
  ) {
    return tc({ ...event.summaryCode, args: { ...event.summaryCode.args, count: 0 } });
  }
  if (detail.kind === "edit" && event.actor === "person") {
    const path = fileName(detail.path, detail.tree);
    return revertEdit(event)
      ? t("session.event.reverted", { path, added: detail.added, removed: detail.removed })
      : t("session.event.personSaved", { path });
  }
  if (detail.kind === "edit") {
    return t("session.event.edited", {
      path: fileName(detail.path, detail.tree),
      added: detail.added,
      removed: detail.removed,
    });
  }
  if (detail.kind === "usage") {
    const count = detail.input + detail.output + detail.cacheRead + detail.cacheWrite;
    return detail.model
      ? t("session.event.usageModel", { count, model: detail.model })
      : t("session.event.usage", { count });
  }
  const code = event.summaryCode;
  if (!code) return hostWords(event) ?? event.summary;
  // A revert names what it undid in words of the host.
  return detail.kind === "revert" && typeof code.args.target === "string"
    ? tc({ ...code, args: { ...code.args, target: revertTarget(code.args.target) } })
    : tc(code);
}

/** The form of a command's sentence while it runs (`Running npm test`), after its outcomes 0 to 4. */
const RUNNING = 5;

/** `code` with the sentence of a command, and the one inside it (`… · noting a`), in that form. */
const whileRunning = (code: Coded): Coded => ({
  ...code,
  args: Object.fromEntries(
    Object.entries({ ...code.args, count: RUNNING }).map(([name, value]) => [
      name,
      name === "body" && value !== null && typeof value === "object"
        ? whileRunning(value as Coded)
        : value,
    ]),
  ),
});

/** What a session names and what the person has still to answer in it. */
type Asking = Pick<Selected, "session" | "events" | "approvals" | "questions">;

/** The commands whose end nobody reported yet (`Now.runs`): none of a session that does not run. */
const unended = ({ session }: Pick<Selected, "session">): readonly number[] =>
  session.state === "running" ? (session.now?.runs ?? []) : [];

/**
 * The calls that have not begun, by event: Claude Code tells every call of a message before it runs
 * the first, and runs them one after the other (section 3.3). So while the person has not answered a
 * request, what the agent named after it waits too; a sub-agent's calls wait for its own requests.
 */
function notBegun({ session, events, approvals, questions }: Asking): ReadonlySet<number> {
  const found = new Set<number>();
  if (session.tool !== "claude-code") return found;
  const agentOf = ({ detail }: JournalEvent) => ("subagent" in detail && detail.subagent) || null;
  const wait = (agent: string | null, isAfter: (event: JournalEvent) => boolean) => {
    for (const event of events) {
      const { kind } = event.detail;
      const isCall = kind === "command" || kind === "tool" || kind === "read";
      if (isCall && agentOf(event) === agent && isAfter(event)) found.add(event.id);
    }
  };
  for (const { id, state } of approvals) {
    if (state !== "pending") continue;
    const asked = events.find((e) => e.detail.kind === "approval" && e.detail.approval === id);
    // An edit has no event before it is made; the host holds the commands after it in its message.
    const call = events.find((e) => e.detail.kind !== "approval" && e.call === asked?.call);
    if (asked?.call && call) wait(agentOf(call), (event) => event.id > call.id);
  }
  for (const { state, asked } of questions)
    if (state === "pending" && asked !== undefined) wait(null, (event) => event.at >= asked);
  return found;
}

/** The calls that have not ended, by event: those that run and those that have not begun. */
export const openCalls = (selected: Asking): ReadonlySet<number> =>
  new Set([...unended(selected), ...notBegun(selected)]);

/** The most characters of a command that has not begun, as the host has them for one that waits. */
const NOT_BEGUN_MAX = 110;

/**
 * The events, with the commands whose end nobody reported yet as running: their row says
 * `Running npm test`, as `DOING` does, and `Ran npm test` once they ended or the session did
 * (section 6.4). One that waits for its approval keeps the words that say so, and one that stands
 * behind a request the person has not answered says `Not run yet: npm test`.
 */
export function withRunning(selected: Asking) {
  const { events } = selected;
  const runs = unended(selected);
  if (runs.length === 0) return events;
  const waits = notBegun(selected);
  return events.map((event) => {
    const { detail, summaryCode: code } = event;
    if (!runs.includes(event.id) || !code || !("count" in code.args)) return event;
    if (detail.kind !== "command" || !waits.has(event.id))
      return { ...event, summaryCode: whileRunning(code) };
    const line = Array.from(oneLine(detail.command));
    const command =
      line.length > NOT_BEGUN_MAX ? `${line.slice(0, NOT_BEGUN_MAX - 1).join("")}…` : line.join("");
    const text = `Not run yet: ${command}`;
    return { ...event, summaryCode: { code: "session.event.notBegun", args: { command }, text } };
  });
}

/** A line that opens a diff: nothing after it is the person's sentence. */
const DIFF_LINE =
  /^(?:diff --git |index [0-9a-f]+\.\.|--- \S|\+\+\+ \S|@@ .*@@|\*\*\* Begin Patch)/;

/**
 * The first paragraph of an instruction in one line, for a line that quotes it: never a diff or a
 * code block, whose lines run together say nothing there. An instruction that opens with code is
 * quoted from its first words after it; one that is nothing but code gives null.
 */
export function firstParagraph(text: string): string | null {
  const words: string[] = [];
  let fence: string | null = null;
  for (const line of text.split(/\r\n?|\n/)) {
    const mark = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    if (mark) {
      if (words.length > 0) break;
      if (fence === null) fence = mark;
      else if (mark.startsWith(fence)) fence = null;
      continue;
    }
    if (fence !== null) continue;
    if (DIFF_LINE.test(line)) break;
    if (line.trim() === "") {
      if (words.length > 0) break;
      continue;
    }
    words.push(line);
  }
  return words.length > 0 ? plainLine(words.join("\n")) || null : null;
}

/** The host's own words before the text it quotes in the summary of a reply or a prompt. */
const QUOTES = { message: "Replied: ", prompt: "Prompt: " } as const;

export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The words of a raw event's row. The host's summary of a reply or a prompt quotes its first 140
 * characters, so the summary and the text under it said the same words twice: the row says the
 * whole text once, after `Replied:` or `Prompt:`. `text` is what a summary in other words leaves
 * out, null when the row already says it all. What a sub-agent did says so before its words
 * (`Sub-agent: Ran npm test`), or it would read as the session's own.
 */
export function eventWords(event: JournalEvent): { summary: string; text: string | null } {
  const { detail } = event;
  // The sentence of an answer has both texts cut: here they stand whole (section 10.3).
  if (detail.kind === "approval" && detail.question && event.summaryCode) {
    const { question, answer } = detail;
    const args = { ...event.summaryCode.args, question, ...(answer ? { answer } : {}) };
    return { summary: tc({ ...event.summaryCode, args }), text: null };
  }
  const summary = eventSummary(event);
  if (detail.kind !== "message" && detail.kind !== "prompt") {
    const marked = "subagent" in detail && detail.subagent;
    return {
      summary: marked ? t("summary.message.subagent", { text: summary }) : summary,
      text: null,
    };
  }
  const code = event.summaryCode;
  if (typeof code?.args.text === "string")
    return { summary: tc({ ...code, args: { ...code.args, text: detail.text } }), text: null };
  if (!code && event.summary.startsWith(QUOTES[detail.kind]))
    return { summary: t(`session.event.${detail.kind}`, { text: detail.text }), text: null };
  return { summary, text: oneLine(summary).includes(oneLine(detail.text)) ? null : detail.text };
}

/**
 * The codicon of a raw event's row, by what it records: every kind has one that says what it is,
 * never the small dot that says nothing (N4-P2-10): a revert `discard`, a decision retired
 * `history`, the other decisions the `milestone` of DECISION.
 */
export function eventIcon(event: JournalEvent): string {
  const { detail } = event;
  switch (detail.kind) {
    case "prompt":
      return "account";
    case "message":
      return detail.subagent ? "type-hierarchy-sub" : "comment";
    case "read":
      return "go-to-file";
    case "edit":
      return "edit";
    case "command":
      return "terminal";
    case "commit":
      return "git-commit";
    case "usage":
      return "dashboard";
    case "revert":
      return "discard";
    case "decision":
      return detail.action === "retired" ? "history" : "milestone";
    case "tool":
      return "tools";
    case "approval":
      return "shield";
    case "risk":
      return "warning";
    case "session":
      return detail.phase === "paused"
        ? "debug-pause"
        : detail.phase === "start" || detail.phase === "resumed"
          ? "debug-start"
          : "debug-stop";
    case "model":
      return "hubot";
    case "subagent":
      return "type-hierarchy-sub";
    case "telemetry":
      return "pulse";
    default:
      return "circle-small";
  }
}

/** The edits of a revert are the person's too, but no save in VS Code: LEMON wrote the files. */
const revertEdit = (event: JournalEvent) => event.summary.startsWith("Reverted ");

/**
 * WHY of a person's own session (section 6.4): the person gave no prompt, so the line says what
 * they did last: `You saved src/app.ts in VS Code`, or `You reverted episode #14`.
 */
export function personWhy(selected: Pick<Selected, "session" | "events">): string | null {
  if (selected.session.actor !== "person") return null;
  const own = selected.events.filter(({ actor }) => actor === "person").reverse();
  const last = own.find(({ detail }) => detail.kind === "edit" || detail.kind === "revert");
  if (!last) return null;
  if (last.detail.kind === "edit" && !revertEdit(last))
    return personDid("saved", [fileName(last.detail.path, last.detail.tree)]);
  // The host stores a revert, then the edit of each file it wrote.
  const revert = own.find(({ detail, id }) => detail.kind === "revert" && id <= last.id);
  const target = revert?.episode === last.episode ? revert.summaryCode?.args.target : undefined;
  if (typeof target === "string") {
    const words = { target: revertTarget(target) };
    return /^(?:edit|session) /.test(target)
      ? t("session.event.personRevertedThe", words)
      : t("session.event.personReverted", words);
  }
  return last.detail.kind === "edit"
    ? personDid("reverted", [fileName(last.detail.path, last.detail.tree)])
    : null;
}
