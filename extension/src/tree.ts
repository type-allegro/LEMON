// The native Sessions and Decisions trees (docs/extension.md section 6.7).
import * as vscode from "vscode";
import { localizer, onDidChangeLanguage } from "./codelens";
import { actorLabel, ageLabel, plainTitle, sessionTitle, type Localizer } from "./format";
import { decisionContext, groupDecisions, type DecisionGroup } from "./model";
import { activeRemote } from "./remote";
import type { LemonService } from "./service";
import type { Actor, Decision, Episode } from "./shared/journal";
import type { CodeRun } from "./shared/coderun";
import { bindLocalizedTitle, type L10n, type Language } from "./l10n";
import type { SessionRow, SessionWindowState } from "./shared/messages";
import { isRunning } from "./shared/running";
import type { SessionWindow } from "./window";
import { buildRows, uniqueWorkspaces } from "./window/journal";

export class DecisionItem extends vscode.TreeItem {
  constructor(
    readonly decisionId: number,
    label: string,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
  }
}

export class GroupItem extends vscode.TreeItem {
  constructor(
    label: string,
    collapsible: vscode.TreeItemCollapsibleState,
    readonly group: string,
    readonly members: Decision[],
  ) {
    super(label, collapsible);
    this.contextValue = "lemon.group";
  }
}

export type LemonTreeItem = DecisionItem | GroupItem;

const openEpisode = (id: number, title: string): vscode.Command => ({
  command: "lemon.openEpisode",
  title,
  arguments: [id],
});

/**
 * Who decided: `you` for the person, else the tool's name, in LEMON's language (section 6.13).
 * `tool` is the tool of the decision's session.
 */
function who(l: Localizer, d: Decision, tool: string | undefined): string {
  return d.actor === "person" ? l.t("tree.decision.you") : actorLabel(l, d.actor, tool);
}

/**
 * One decision. `episode`, `superseded` and the `tool` of its session are looked up by the caller
 * when known. Every word of
 * the row, its description and its tooltip comes from `l` (section 6.13).
 */
export function decisionItem(
  l: Localizer,
  d: Decision,
  now: number,
  episode?: Episode,
  superseded?: Decision,
  tool?: string,
): DecisionItem {
  const item = new DecisionItem(d.id, `${d.key}: ${d.value}`);
  item.id = `decision:${d.id}`;
  const status = l.t(`tree.decision.status.${d.status}`);
  // The group already says `Needs you` and `Current`: the row keeps its width for the decision
  // itself and adds only who decided and, in `<n> more`, what became of it. The episode, the age
  // and what it replaced are in the tooltip.
  const settled = d.status === "replaced" || d.status === "retired";
  const writer = who(l, d, tool);
  item.description = settled ? `${status} · ${writer}` : writer;
  const detail: string[] = [status, writer];
  if (episode) detail.push(l.t("editor.lens.number", { number: episode.number }));
  detail.push(ageLabel(l, d.created, now));
  if (superseded && (d.status === "decided" || d.status === "confirmed")) {
    detail.push(l.t("tree.decision.replaces", { value: superseded.value }));
  }
  item.contextValue = decisionContext(d);
  switch (d.status) {
    case "assumption":
      item.iconPath = new vscode.ThemeIcon("warning", new vscode.ThemeColor("lemon.assumption"));
      break;
    case "decided":
    case "confirmed":
      // The green of what passed on every page (section 6.10); testing.iconPassed is a mint that a
      // light side bar hardly shows.
      item.iconPath = new vscode.ThemeIcon(
        "check",
        new vscode.ThemeColor("gitDecoration.addedResourceForeground"),
      );
      break;
    case "replaced":
      item.iconPath = new vscode.ThemeIcon("history", new vscode.ThemeColor("disabledForeground"));
      break;
    default:
      item.iconPath = new vscode.ThemeIcon("archive", new vscode.ThemeColor("disabledForeground"));
  }
  const tip = new vscode.MarkdownString();
  tip.appendText(`${d.key}: ${d.value}\n${detail.join(" · ")}`);
  if (d.rationale) tip.appendText(`\n${d.rationale}`);
  if (d.paths.length > 0) tip.appendText(`\n${d.paths.join(", ")}`);
  item.tooltip = tip;
  // To where it was decided: its event, in its episode (section 6.4).
  const { session, episode: of, event } = d;
  if (of !== null) {
    const title = l.t("tree.decision.open");
    item.command =
      session === null || event === null
        ? openEpisode(of, title)
        : {
            command: "lemon.openSessionWindow",
            title,
            arguments: [{ selection: { host: "local", session }, target: { event } }],
          };
  }
  return item;
}

/**
 * The root a tree provider served last: which request it was (counted per provider) and the language
 * of its words. VS Code has no event for a painted tree; the rows it draws are the ones the provider
 * returned for the root, so the screenshots wait for this and not for a fixed time.
 */
export interface TreeServed {
  seq: number;
  /** The language of the rows; null when the localizer does not name one. */
  language: Language | null;
}

abstract class Base<T extends vscode.TreeItem>
  implements vscode.TreeDataProvider<T>, vscode.Disposable
{
  protected readonly emitter = new vscode.EventEmitter<T | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly subscriptions: vscode.Disposable[] = [];
  private pending: NodeJS.Timeout | null = null;
  private clock: NodeJS.Timeout;
  visible = true;
  /** The last getChildren of the root; undefined before the first. */
  served: TreeServed | undefined;

  constructor(
    protected readonly service: LemonService,
    protected readonly now: () => number = Date.now,
  ) {
    this.subscriptions.push(service.onDidChange(() => this.refresh()));
    // Elapsed times and ages move on their own.
    this.clock = setInterval(() => {
      if (this.visible) this.emitter.fire(undefined);
    }, 30_000);
    this.clock.unref?.();
  }

  refresh(): void {
    if (this.pending) return;
    this.pending = setTimeout(() => {
      this.pending = null;
      this.emitter.fire(undefined);
    }, 50);
  }

  getTreeItem(item: T): vscode.TreeItem {
    return item;
  }

  /** The root was served, in the language of `l`. */
  protected markServed(l: Localizer): void {
    this.served = { seq: (this.served?.seq ?? 0) + 1, language: l.language ?? null };
  }

  abstract getChildren(item?: T): T[];

  dispose(): void {
    if (this.pending) clearTimeout(this.pending);
    clearInterval(this.clock);
    for (const s of this.subscriptions) s.dispose();
    this.emitter.dispose();
  }
}

export class DecisionsProvider extends Base<LemonTreeItem> {
  private readonly changes: { dispose(): void } | undefined;

  /**
   * `l10n` is the extension's localizer: the tree rebuilds when the language changes. Without it
   * the rows speak with the localizer the editor surfaces use, and the tree follows the language
   * event of ./codelens.ts.
   */
  constructor(
    service: LemonService,
    private readonly l10n?: L10n,
    now?: () => number,
  ) {
    super(service, now);
    const refresh = () => this.refresh();
    this.changes = l10n ? l10n.onDidChange(refresh) : onDidChangeLanguage(refresh);
  }

  private words(): Localizer {
    return this.l10n ?? localizer();
  }

  getChildren(item?: LemonTreeItem): LemonTreeItem[] {
    const now = this.now();
    const l = this.words();
    if (item instanceof GroupItem) {
      return item.members.map((d) => {
        const found = this.service.findDecision(d.id);
        const episode = d.episode !== null ? found?.state.episodes.get(d.episode) : undefined;
        const superseded =
          d.supersedes !== null ? found?.state.decisions.get(d.supersedes) : undefined;
        const session = d.session !== null ? found?.state.sessions?.get(d.session) : undefined;
        return decisionItem(l, d, now, episode, superseded, session?.tool);
      });
    }
    if (item) return [];
    const groups = groupDecisions(this.service.allDecisions());
    const out: LemonTreeItem[] = [];
    for (const key of ["needs", "current", "history"] as DecisionGroup[]) {
      const members = groups[key];
      if (members.length === 0) continue;
      // `Needs you`, `Current`, then `<n> more` (section 6.7).
      const group = new GroupItem(
        key === "history"
          ? l.t("tree.decisions.history", { count: members.length })
          : l.t(`tree.decisions.${key}`),
        key === "history"
          ? vscode.TreeItemCollapsibleState.Collapsed
          : vscode.TreeItemCollapsibleState.Expanded,
        key,
        members,
      );
      group.id = `decisions:${key}`;
      if (key !== "history") group.description = String(members.length);
      out.push(group);
    }
    this.markServed(l);
    return out;
  }

  /** Number of assumptions that need a person. */
  assumptions(): number {
    return this.service.allDecisions().filter((d) => d.status === "assumption").length;
  }

  override dispose(): void {
    this.changes?.dispose();
    super.dispose();
  }
}

/** The compact age of the Sessions rows: `now`, `2m`, `3h`, `4d`. */
export function shortAge(l: Localizer, from: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - from) / 60_000));
  if (minutes < 1) return l.t("tree.age.now");
  if (minutes < 60) return l.t("tree.age.minutes", { count: minutes });
  if (minutes < 24 * 60) return l.t("tree.age.hours", { count: Math.floor(minutes / 60) });
  return l.t("tree.age.days", { count: Math.floor(minutes / (24 * 60)) });
}

/**
 * The one letter of an agent: Claude Code `C`, Codex `X`, Cursor `U` (`sidebar-live-*.png`), and
 * the `?` of the window's mark for a session no agent is known of.
 */
export function agentLetter(actor: Actor): string {
  switch (actor) {
    case "claude-code":
      return "C";
    case "codex":
      return "X";
    case "cursor":
      return "U";
    default:
      return "?";
  }
}

/**
 * What a row's icon shows of its state. Only a state that runs, waits, is paused or failed has a
 * badge: `ended` has none and its icon is drawn faded, `plain` is the agent's letter alone (an idle
 * session: nothing runs), and `filled` is the letter on a box in the agent's color, for a list
 * whose selected row has a strong color of its own (the quick pick of the import).
 */
export type RowState = "waiting" | "paused" | "failed" | "running" | "ended" | "plain" | "filled";
type Badge = Exclude<RowState, "ended" | "plain" | "filled">;

/**
 * The colors of the contributed `lemon.*` agent colors (package.json `colors`) for the two theme
 * kinds a tree icon can name: a data icon cannot take a theme color, so the same hex values are
 * written here; the tests compare them with the manifest.
 */
export const AGENT_HEX: Record<"claude-code" | "codex" | "cursor" | "other", [string, string]> = {
  "claude-code": ["#D97757", "#B4532F"],
  codex: ["#19C37D", "#0D8353"],
  cursor: ["#8B8BF5", "#5A55D6"],
  other: ["#9D9D9D", "#616161"],
};

const BADGE_HEX: Record<Badge, [string, string]> = {
  waiting: ["#CCA700", "#BF8803"],
  paused: ["#9D9D9D", "#616161"],
  failed: ["#F14C4C", "#C72E2E"],
  running: ["#3FB950", "#1A7F37"],
};

/** The glyph inside a badge, drawn in white on its colored disc. */
const BADGE_GLYPH: Record<Badge, string> = {
  waiting: '<path d="M11.5 9.3l2 .8v1.5c0 1.1-.9 1.8-2 2.3-1.1-.5-2-1.2-2-2.3v-1.5z" fill="#fff"/>',
  paused: '<path d="M10.2 9.6v3.8M12.8 9.6v3.8" stroke="#fff" stroke-width="1.1"/>',
  failed: '<path d="M10 10l3 3M13 10l-3 3" stroke="#fff" stroke-width="1.1"/>',
  running: '<circle cx="11.5" cy="11.5" r="1.4" fill="#fff"/>',
};

/** The letter and the edge of a filled box, dark and light: they read on it and on a selected row. */
const FILLED_INK: [string, string] = ["#1E1E1E", "#FFFFFF"];

/** The SVG of one agent's icon for one theme kind: its letter in a box, a state badge at the corner. */
export function agentIconSvg(actor: Actor, state: RowState, kind: 0 | 1): string {
  const key = actor === "claude-code" || actor === "codex" || actor === "cursor" ? actor : "other";
  const color = AGENT_HEX[key][kind];
  const filled = state === "filled";
  const ink = filled ? FILLED_INK[kind] : color;
  const badge =
    state === "ended" || state === "plain" || state === "filled"
      ? ""
      : `<circle cx="11.5" cy="11.5" r="4.2" fill="${BADGE_HEX[state][kind]}"/>${BADGE_GLYPH[state]}`;
  const body =
    `<rect x="0.75" y="0.75" width="12.5" height="12.5" rx="2.5" fill="${filled ? color : "none"}" stroke="${ink}" stroke-width="1.2"/>` +
    `<text x="7" y="10.4" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-size="9" font-weight="700" text-anchor="middle" fill="${ink}">${agentLetter(actor)}</text>`;
  const opacity = state === "ended" ? ' opacity="0.55"' : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><g${opacity}>${body}</g>${badge}</svg>`;
}

const svgUri = (svg: string) =>
  vscode.Uri.parse(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`);

/** The icon of an agent row: the agent's letter, with a badge for its state. */
export function agentIcon(actor: Actor, state: RowState): { light: vscode.Uri; dark: vscode.Uri } {
  return {
    dark: svgUri(agentIconSvg(actor, state, 0)),
    light: svgUri(agentIconSvg(actor, state, 1)),
  };
}

/** The session the window shows, with its requests; null while it shows none. */
type Selected = Pick<
  NonNullable<SessionWindowState["selected"]>,
  "host" | "session" | "approvals" | "questions"
> | null;

/** What the window holds of the row's session, when it is the one it shows. */
function shown(row: SessionRow, selected: Selected | undefined): Selected {
  return selected && selected.host === row.host && selected.session.id === row.session.id
    ? selected
    : null;
}

/**
 * The agent of a row, by the rule of the window (`agentOf` of webview/session/presentation.ts): a
 * session of no agent (unlinked MCP calls) has the agent of its waiting request, else of its newest
 * one, as far as the window holds its requests.
 */
function rowAgent(row: SessionRow, selected?: Selected): Actor {
  if (row.session.actor !== "other") return row.session.actor;
  const approvals = shown(row, selected)?.approvals ?? [];
  const asking =
    approvals.find((approval) => approval.state === "pending") ??
    [...approvals].sort((a, b) => b.requested - a.requested)[0];
  return asking?.tool ?? "other";
}

/** The states a row's words tell apart: `tree.<state>`, where `failed` is a failed check. */
export type StateKey =
  | "waiting"
  | "question"
  | "needsVerify"
  | "processFailed"
  | "paused"
  | "failed"
  | "done"
  | SessionRow["session"]["state"];

/**
 * What names a row's state, by the rule of the window's chip and filter (`readState` of
 * webview/session/presentation.ts), so that one state has one word in the sidebar, the status bar
 * and the window: a request that waits, a Run that waits for a verify command (section 14.4), a
 * process that failed, a pause, failed checks, a turn that ended with the agent's final message
 * (`done`), else the session's own state.
 */
export function stateKey(row: SessionRow, selected?: Selected): StateKey {
  const { session } = row;
  const process = session.process?.state;
  if (row.pending > 0 || process === "waiting") {
    const held = shown(row, selected);
    const waits = (items: readonly { state: string }[] | undefined) =>
      (items ?? []).some((item) => item.state === "pending");
    if (waits(held?.approvals)) return "waiting";
    return waits(held?.questions) || session.now?.activity === "question" ? "question" : "waiting";
  }
  if (row.runWaits) return "needsVerify";
  if (process === "failed") return "processFailed";
  if (session.state === "paused" || process === "paused") return "paused";
  if (session.verification.state === "failed") return "failed";
  if (session.state === "idle" && session.now?.text.code === "now.done") return "done";
  return session.state;
}

/** The badge of each state; an idle session, done or not, runs nothing and has none. */
const STATE_BADGE: Record<StateKey, RowState> = {
  waiting: "waiting",
  question: "waiting",
  needsVerify: "waiting",
  processFailed: "failed",
  paused: "paused",
  failed: "failed",
  done: "plain",
  idle: "plain",
  running: "running",
  ended: "ended",
};

/**
 * One session row: the agent's letter icon with a state badge, `#<n> · <age> · <state>`
 * (`#14 · 3m · Running`) before its title so rows with the same title tell apart (section 6.10:
 * no meaning by color alone). `<n>` is the number of its newest episode; without one the age leads
 * (`3m · Idle`). A desktop session keeps its state and adds `desktop` after it; an ended row
 * says how long ago it ended (`#9 · 2h · Ended`). `selected` is the session the window shows, whose
 * requests say the agent of a session of no agent.
 */
export function sessionItem(
  row: SessionRow,
  l10n: L10n,
  now: number,
  selected?: Selected,
): vscode.TreeItem {
  const { session, host } = row;
  const state = stateKey(row, selected);
  // An ended session whose checks failed says both: it no longer runs, and what it left.
  const word = [
    ...(state === "failed" && session.state === "ended" ? [l10n.t("tree.ended")] : []),
    l10n.t(`tree.${state}`),
  ].join(" · ");
  const summary = [
    ...(typeof session.number === "number" ? [`#${session.number}`] : []),
    shortAge(l10n, session.ended ?? session.started, now),
    word,
    ...(host !== "local" ? [l10n.t("tree.desktop")] : []),
  ].join(" · ");
  // VS Code truncates the description after the label. Keep the state, age and identity visible.
  const item = new vscode.TreeItem(summary);
  item.id = `session:${host}:${session.id}`;
  item.contextValue = "lemon.session";
  const title = sessionTitle(l10n, session.title);
  item.description = title;
  const agent = rowAgent(row, selected);
  item.iconPath = agentIcon(agent, STATE_BADGE[state]);
  item.command = {
    title: l10n.t("tree.open"),
    command: "lemon.openSessionWindow",
    arguments: [{ selection: { host, session: session.id } }],
  };
  const name = agent === "other" ? actorLabel(l10n, agent, session.tool) : actorLabel(l10n, agent);
  item.tooltip = `${title}\n${name} · ${summary}`;
  return item;
}

/**
 * The number of a Run: from its host's list of Runs, else from the window's state, which knows it
 * before this view has asked (and in a captured scene, where nobody asks). Null when neither does.
 */
export function runNumber(
  run: string,
  known: RunInfo | undefined,
  numbers: SessionWindowState["runNumbers"],
): string | null {
  const number = known?.number ?? numbers?.[run];
  if (number !== undefined) return String(number);
  return /^\d+$/.test(run) ? run : null;
}

/** `Run #7 · Fix CSV import dates`; a Run the host has not told the number of reads `Run · <title>`. */
export function runTitle(l10n: L10n, run: string | null, title: string): string {
  return run && /^\d+$/.test(run)
    ? l10n.t("tree.runTitle", { run, title })
    : l10n.t("tree.runUntitled", { title });
}

/** A Run and the sessions of its agents under it (`Run #7 · …  2 agents`). */
export class RunItem extends vscode.TreeItem {
  constructor(
    readonly run: string,
    label: string,
    description: string,
    readonly members: vscode.TreeItem[],
    open: vscode.Command,
  ) {
    super(label, vscode.TreeItemCollapsibleState.Expanded);
    this.id = `run:${run}`;
    this.description = description;
    this.iconPath = new vscode.ThemeIcon("git-merge");
    this.contextValue = "lemon.run";
    this.command = open;
    this.tooltip = `${label}\n${description}`;
  }
}

/**
 * The number and title of a Run, as `coderun.list` gives them, and whether it waits for the person
 * to set a verify command (its block `needsVerify`, section 14.4).
 */
export type RunInfo = Pick<CodeRun, "number" | "title"> & { waits?: boolean };

/** How often a Run without a verify command is asked for while its agents are at rest. */
const RUN_WAIT_POLL_MS = 3_000;

const RUN_OVER: ReadonlySet<string> = new Set(["approved", "rejected", "cancelled", "superseded"]);

/**
 * The number and title of each Run the rows name, by Run ID, as the Run's host told them: one store
 * for the Sessions view, the session window and the status bar, so that all name a Run alike. The
 * host is asked once, and again only for an open Run without a verify command whose agents are at
 * rest: that one waits for the person, and nothing in its sessions says so.
 */
export class RunNames {
  readonly known = new Map<string, RunInfo>();
  private readonly asked = new Set<string>();
  /** The open Runs without a verify command, and those of them whose agents are at rest. */
  private readonly unverified = new Set<string>();
  private readonly resting = new Map<string, { host: string; workspace: string }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly emitter = new vscode.EventEmitter<void>();
  /** A host told the number of a Run, or that it waits for the person or no longer does. */
  readonly onDidChange = this.emitter.event;

  constructor(private readonly service: Pick<LemonService, "client">) {}

  /** Asks for the numbers of the Runs the rows name, once per Run until its host answers. */
  learn(rows: readonly SessionRow[]): void {
    this.watch(rows);
    const wanted = new Map<string, { host: string; workspace: string; runs: string[] }>();
    for (const { host, session } of rows) {
      const { run, workspace } = session;
      if (run === null || this.known.has(run) || this.asked.has(run) || /^\d+$/.test(run)) continue;
      const key = `${host}\n${workspace}`;
      const group = wanted.get(key) ?? { host, workspace, runs: [] };
      group.runs.push(run);
      this.asked.add(run);
      wanted.set(key, group);
    }
    for (const { host, workspace, runs } of wanted.values()) {
      void this.ask(host, workspace)
        .then(() => this.emitter.fire())
        .catch(() => {
          // Asked again at the next refresh; the row reads `Run · <title>` meanwhile.
          for (const run of runs) this.asked.delete(run);
        });
    }
  }

  /** Marks the rows of a Run that waits for a verify command: every count and word reads it. */
  mark(rows: readonly SessionRow[]): void {
    for (const row of rows) {
      if (row.session.run !== null && this.known.get(row.session.run)?.waits) row.runWaits = true;
      else delete row.runWaits;
    }
  }

  /** Reads the Runs of a workspace; whether what the rows say of one of them changed. */
  private async ask(host: string, workspace: string): Promise<boolean> {
    // A Run of desktop is known to desktop's host only.
    const client = host === "local" ? this.service.client : activeRemote()?.client();
    if (!client) throw new Error("The host is not connected.");
    const answer = await client.call("coderun.list", { workspace, limit: 50 }, 5_000);
    let changed = false;
    for (const run of (answer as { runs?: CodeRun[] })?.runs ?? []) {
      const waits = run.block === "needsVerify";
      if ((this.known.get(run.id)?.waits ?? false) !== waits) changed = true;
      this.known.set(run.id, {
        number: run.number,
        title: run.title,
        ...(waits ? { waits } : {}),
      });
      if (run.verify === null && !RUN_OVER.has(run.state)) this.unverified.add(run.id);
      else {
        this.unverified.delete(run.id);
        this.resting.delete(run.id);
      }
    }
    return changed;
  }

  /** Keeps which Runs are asked for again, and asks while there is one. */
  private watch(rows: readonly SessionRow[]): void {
    const working = new Set(
      rows.flatMap(({ session, pending }) =>
        session.run !== null && isRunning(session, pending) ? [session.run] : [],
      ),
    );
    for (const { host, session } of rows) {
      const { run, workspace } = session;
      if (run === null || !this.unverified.has(run)) continue;
      if (working.has(run)) this.resting.delete(run);
      else this.resting.set(run, { host, workspace });
    }
    if (this.resting.size > 0 && !this.timer) {
      this.timer = setInterval(() => void this.poll(), RUN_WAIT_POLL_MS);
      this.timer.unref?.();
    } else if (this.resting.size === 0) this.stop();
  }

  private async poll(): Promise<void> {
    const places = new Map(
      [...this.resting.values()].map((place) => [`${place.host}\n${place.workspace}`, place]),
    );
    const changed = await Promise.all(
      [...places.values()].map(({ host, workspace }) =>
        // A host that does not answer is asked again at the next turn.
        this.ask(host, workspace).catch(() => false),
      ),
    );
    if (this.resting.size === 0) this.stop();
    if (changed.includes(true)) this.emitter.fire();
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

const runNames = new WeakMap<object, RunNames>();

/** The Run names of a service: the Sessions view and the status bar of a window share them. */
export function runNamesOf(service: Pick<LemonService, "client">): RunNames {
  const names = runNames.get(service) ?? new RunNames(service);
  runNames.set(service, names);
  return names;
}

/**
 * The rows of one group as tree items: a Run's sessions stand under one `Run #<n> · <title>` row
 * at the place of the Run's first row, every other session is a row of its own.
 */
export function groupItems(
  rows: readonly SessionRow[],
  l10n: L10n,
  now: number,
  info: ReadonlyMap<string, RunInfo> = new Map(),
  selected?: Selected,
  numbers?: SessionWindowState["runNumbers"],
): vscode.TreeItem[] {
  const out: (vscode.TreeItem | string)[] = [];
  const runs = new Map<string, SessionRow[]>();
  for (const row of rows) {
    const key = row.session.run;
    if (key === null) {
      out.push(sessionItem(row, l10n, now, selected));
      continue;
    }
    const members = runs.get(key);
    if (members) {
      members.push(row);
      continue;
    }
    runs.set(key, [row]);
    out.push(key);
  }
  return out.map((entry) => {
    if (typeof entry !== "string") return entry;
    const members = runs.get(entry)!;
    const known = info.get(entry);
    const number = runNumber(entry, known, numbers);
    const title = plainTitle(known?.title ?? members[0]!.session.title);
    const age = runAge(members, l10n, now);
    // The Run's row says what the Run waits for; the rows of its agents keep their own state.
    const children = members.map((row) =>
      sessionItem({ ...row, runWaits: false }, l10n, now, selected),
    );
    const count = l10n.t("tree.agents", { count: members.length });
    const words = [age].filter(Boolean);
    const keys = ["waiting", "question", "needsVerify", "processFailed", "failed"] as const;
    for (const key of keys)
      if (members.some((row) => stateKey(row, selected) === key)) words.push(l10n.t(`tree.${key}`));
    const state = words.length > 1 ? words.join(" · ") : [...words, count].join(" · ");
    const item = new RunItem(entry, runTitle(l10n, number, state), title, children, {
      title: l10n.t("tree.open"),
      command: "lemon.openRun",
      arguments: [entry],
    });
    item.tooltip = `${runTitle(l10n, number, title)}\n${words.join(" · ")} · ${count}`;
    return item;
  });
}

/** How long a Run has run, from its first session: every Run row and agent row carries it. */
function runAge(rows: readonly SessionRow[], l10n: L10n, now: number): string | null {
  const live = rows.filter((row) => row.session.ended === null);
  if (live.length === 0)
    return shortAge(
      l10n,
      Math.max(...rows.map((row) => row.session.ended ?? row.session.updated)),
      now,
    );
  return shortAge(l10n, Math.min(...live.map((row) => row.session.started)), now);
}

class RecentSessions extends vscode.TreeItem {
  constructor(
    readonly rows: SessionRow[],
    l10n: L10n,
  ) {
    super(l10n.t("tree.recent", { count: rows.length }), vscode.TreeItemCollapsibleState.Collapsed);
    this.id = "sessions:recent";
  }
}

/**
 * Keeps a sidebar view's title in LEMON's language, now and after each language change: VS Code
 * reads the package.nls name in its own display language, which `lemon.language` may override
 * (section 6.13).
 */
export function localizedTitle(
  view: { title?: string },
  l10n: L10n,
  key: string,
): vscode.Disposable {
  return bindLocalizedTitle(l10n, view, key);
}

export class SessionsProvider extends Base<vscode.TreeItem> {
  private readonly disposeChanges: () => void;
  private readonly windowChange: vscode.Disposable;
  private readonly runs: RunNames;
  private readonly runsChange: vscode.Disposable;

  constructor(
    service: LemonService,
    private readonly window: SessionWindow,
    private readonly l10n: L10n,
  ) {
    super(service);
    this.runs = runNamesOf(service);
    this.runsChange = this.runs.onDidChange(() => this.refresh());
    const change = l10n.onDidChange(() => this.refresh());
    this.disposeChanges = () => change.dispose();
    this.windowChange = window.onDidChange(() => {
      if (this.visible) this.refresh();
    });
  }

  getChildren(item?: vscode.TreeItem): vscode.TreeItem[] {
    // Captured synthetic states use their own clock, as the session window does.
    const now = this.window.capturing ? this.window.state.now : this.now();
    const { selected, runNumbers } = this.window.state;
    const known = this.runs.known;
    if (item instanceof RecentSessions)
      return groupItems(item.rows, this.l10n, now, known, selected, runNumbers);
    if (item instanceof RunItem) return item.members;
    if (item) return [];
    const current = this.window.state.sessions;
    const rows = current.length
      ? current
      : buildRows(uniqueWorkspaces(this.service.stateList()), new Map(), now);
    if (!current.length) this.runs.mark(rows);
    const recent = rows.filter((row) => row.group === "recent");
    const running = groupItems(
      rows.filter((row) => row.group === "running"),
      this.l10n,
      now,
      known,
      selected,
      runNumbers,
    );
    this.runs.learn(rows);
    this.markServed(this.l10n);
    return recent.length > 0 ? [...running, new RecentSessions(recent, this.l10n)] : running;
  }

  override dispose(): void {
    this.windowChange.dispose();
    this.runsChange.dispose();
    this.disposeChanges();
    super.dispose();
  }
}
