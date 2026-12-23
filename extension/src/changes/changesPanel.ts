// The `Changes` editor tab (`lemon.changes`, docs/extension.md sections 6.1 and 13.1–13.3).
// One webview panel per target, restored by its serializer, live-updated on host changes and
// language changes without a reload.
import { basename } from "node:path";
import * as vscode from "vscode";
import { HostError } from "../client";
import { openDiff, type VersionContent } from "../diff";
import { desktopDetails } from "../editor";
import type { Lemon } from "../extension";
import { agentNumber, ownLabel, plainTitle, titleWords } from "../format";
import { tabIcon } from "../icons";
import { keyLabels, type L10n } from "../l10n";
import { notify } from "../notify";
import { topOf } from "../paths";
import { RemoteError } from "../remote/link";
import {
  hostCall,
  hostKnown,
  hostTitle,
  linkDown,
  onDesktop,
  onDesktopNews,
  unknownToHost,
} from "../remote/route";
import { handleRunMessage } from "../runs";
import type {
  ChangeFile,
  ChangeFileDetail,
  ChangeScope,
  ChangesMethods,
  RevertTarget,
} from "../shared/changes";
import type { CodeRun } from "../shared/coderun";
import { editStep } from "../shared/editStep";
import type { Actor, Check, Coded, JournalEvent, JournalMethods } from "../shared/journal";
import { translateCoded } from "../shared/l10n";
import {
  MESSAGE_LIMITS,
  type ChangesState,
  type FailedCheck,
  type ToWebview,
} from "../shared/messages";
import { checkResult } from "../shared/session";
import { timeOfDay } from "../shared/time";
import { EpisodeDetails } from "../window/episodeDetails";
import { focusOnceReady } from "../window/focus";
import { htmlFor, pageOptions } from "../window/page";
import { plainLine } from "../window/plainLine";
import { hostMessage, hostReach, whileDown } from "../window/reach";
import {
  errorMessage,
  isNonEmptyStr,
  isNonNegInt,
  isStr,
  isValidCheckFilter,
  openWorkspaceFile,
  parseRevertTarget,
  parseScope,
} from "./validate";

export const CHANGES_VIEW_TYPE = "lemon.changes";
export const CHANGES_DIFF_SCHEME = "lemon-changes";

/**
 * The two sides of `Open diff editor` for a file that a scope changed in several edits: the texts of
 * `changes.file`. One stored version shows only its own edit (../diff.ts).
 */
class ChangesDiffContent implements vscode.TextDocumentContentProvider {
  private readonly texts = new Map<string, string>();
  private made = 0;

  put(path: string, text: string): vscode.Uri {
    if (this.texts.size >= 40) this.texts.delete(this.texts.keys().next().value as string);
    const key = String(++this.made);
    this.texts.set(key, text);
    return vscode.Uri.from({ scheme: CHANGES_DIFF_SCHEME, path: `/${path}`, query: key });
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.texts.get(uri.query) ?? "";
  }
}

export const changesDiffContent = new ChangesDiffContent();

export interface ChangesOpenRequest {
  host?: string;
  workspace: string;
  scope: ChangeScope;
  file?: string;
}

interface SerializedChanges {
  host: string;
  workspace: string;
  scope: ChangeScope;
  who?: string;
  checks?: string;
  file?: string;
}

/**
 * The title of a Changes tab: it names its scope, so the tabs of an episode, of a Run and of a
 * session are told apart (`Changes · Run #7`, `Changes · Episode #14`, `Changes · Session`;
 * section 13.1). `number` is the episode's or the Run's number when the caller knows it; else the
 * service's record, else the ID.
 */
export function scopeTabTitle(
  lemon: Lemon,
  host: string,
  workspace: string,
  scope: ChangeScope,
  number?: number,
): string {
  const l = lemon.l10n;
  let title = l.t("changes.tabTitle");
  if ("episode" in scope) {
    const known = lemon.service.stateByWorkspace(workspace)?.episodes.get(scope.episode)?.number;
    title = l.t("changes.tabTitle.episode", { number: number ?? known ?? scope.episode });
  } else if ("run" in scope) {
    title = l.t("changes.tabTitle.run", { number: number ?? scope.run });
  } else if ("session" in scope) {
    title = l.t("changes.tabTitle.session");
  }
  return hostTitle(lemon, host, title);
}

function scopeKey(scope: ChangeScope): string {
  if ("episode" in scope) return `ep:${scope.episode}`;
  if ("session" in scope) return `sess:${scope.session}`;
  if ("run" in scope) return `run:${scope.run}`;
  if ("since" in scope) return `since:${scope.since}:${scope.until ?? ""}`;
  if ("node" in scope) return `node:${scope.node}`;
  return `paths:${scope.paths.join(",")}`;
}

function fileKey(file: Pick<ChangeFile, "tree" | "path">): string {
  return file.tree ? `${file.tree}/${file.path}` : file.path;
}

/** A title before a separator: without the full stop of its sentence; `...` stays. */
function withoutStop(title: string): string {
  return title.trim().replace(/(?<!\.)\.$/, "");
}

/**
 * The turn's instruction in plain words, after the session's title when that is not the same
 * instruction. The host cuts a title it takes from an instruction and ends it with `…`, so the two
 * are compared without it.
 */
export function turnTitle(session: string, instruction: string): string {
  const plain = (text: string) => withoutStop(plainLine(text) || text);
  const [of, turn] = [plain(session), plain(instruction)];
  return turn.startsWith(of.replace(/\s*…$/, "")) ? turn : `${of} · ${turn}`;
}

/** Who made changes; an external tool by the label it gave itself (section 3.1). */
function actorDisplay(l10n: Pick<L10n, "t">, actor: string, tool?: string): string {
  switch (actor) {
    case "claude-code":
      return "Claude Code";
    case "codex":
      return "Codex";
    case "cursor":
      return "Cursor";
    case "person":
    case "git":
    case "other":
      return ownLabel(actor, tool) ?? l10n.t(`changes.actor.${actor}`);
    default:
      return actor;
  }
}

/** What the summary says of a Run that ended without an apply. */
const RUN_ENDED: Record<string, string> = {
  rejected: "run.summary.rejected",
  cancelled: "run.summary.cancelled",
  superseded: "run.summary.superseded",
};

/**
 * The summary of a Run's Changes tab (docs/extension.md section 13.1): its number, title, agents,
 * base and whether it was applied. The applied part comes from the extension bundle in the chosen
 * language; the webview writes the rest from its catalog.
 */
export function runSummary(run: CodeRun, l10n: Pick<L10n, "t">): Coded {
  const agents = run.agents
    .map((a) =>
      l10n.t("changes.summary.agent", { tool: actorDisplay(l10n, a.tool), letter: a.letter }),
    )
    .join(", ");
  // The base is a branch and the commit it was at (`base.head` is that commit, `base.commit` the
  // snapshot LEMON made of the folder); a detached HEAD has no branch.
  const branch = run.base.branch || l10n.t("changes.summary.detached");
  const commit = run.base.head.slice(0, 7);
  const title = withoutStop(plainTitle(run.title));
  const ended = RUN_ENDED[run.state];
  const left = run.applied?.rest?.length ?? 0;
  const applied = run.applied
    ? left > 0
      ? l10n.t("run.summary.appliedPart", { branch, count: left })
      : l10n.t("run.summary.applied", { branch })
    : l10n.t(ended ?? "changes.summary.notApplied");
  const merged = run.merge.commit !== null;
  return {
    code: merged ? "changes.summary.run" : "changes.summary.runWorking",
    args: {
      number: run.number,
      title,
      agents,
      branch,
      commit,
      applied,
    },
    text: `Run #${run.number} · ${title} · ${agents} · ${merged ? "merged result" : "not merged yet,"} against ${branch} at ${commit} · ${applied}`,
  };
}

function formatRange(start: number, end: number | null, lang: string): string {
  const a = timeOfDay(start, lang);
  if (end === null || end <= start) return a;
  return `${a}–${timeOfDay(end, lang)}`;
}

/** The most episodes a Changes tab asks the host for the steps of. */
const MAX_STEP_EPISODES = 30;

/** The newest events of a session the failed checks are looked for in (`journal.session`). */
const CHECK_EVENTS = 500;
/** The most lines, and characters, of a failed check's output the detail shows (section 13.1). */
export const CHECK_OUTPUT_LINES = 6;
const CHECK_OUTPUT_CHARS = 1200;

/** The end of a check's output: its last non-empty lines, at most `CHECK_OUTPUT_LINES`. */
export function outputTail(output: string): string {
  const lines = output.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  const tail = lines.slice(-CHECK_OUTPUT_LINES).join("\n");
  return tail.length > CHECK_OUTPUT_CHARS ? `…${tail.slice(-CHECK_OUTPUT_CHARS)}` : tail;
}

/**
 * The checks whose newest run since the session's newest edit failed, among `events` (a session's
 * newest events, oldest first), the way the host judges a file's `verification.now` (section 13.1,
 * host/src/changes/view.rs): a change the command scan stored counts at the command that made it,
 * each distinct command counts by its newest run, and the failed ones are returned in the order of
 * those runs. `judged` is the host's own list for the session (`verification.checks`): it leaves out
 * a failure that a later pass covers (section 3.1), and so does this one.
 */
export function failedChecksOf(
  events: readonly JournalEvent[],
  judged?: readonly Check[],
): FailedCheck[] {
  const commands = new Map(events.filter((e) => e.kind === "command").map((e) => [e.id, e]));
  let newestEdit = 0;
  for (const event of events) {
    if (event.detail.kind !== "edit") continue;
    const via = event.detail.via;
    const place = via !== undefined && via < event.id && commands.has(via) ? via : event.id;
    newestEdit = Math.max(newestEdit, place);
  }
  // A covered failure always stands beside the pass that covers it: an empty list covers nothing.
  const counts = judged?.length ? new Set(judged.map((check) => check.event)) : null;
  const newest = new Map<string, Extract<JournalEvent["detail"], { kind: "command" }>>();
  for (const event of events) {
    if (event.id <= newestEdit || event.detail.kind !== "command" || !event.detail.check) continue;
    // A run whose result nobody told says nothing: the one before it stands.
    if (checkResult(event.detail) === "untold") continue;
    const command = event.detail.command.trim();
    newest.delete(command);
    if (counts && !counts.has(event.id)) continue;
    newest.set(command, event.detail);
  }
  return [...newest.entries()]
    .filter(([, detail]) => checkResult(detail) === "failed")
    .map(([command, detail]) => ({
      command,
      exitCode: detail.exitCode,
      output: outputTail(detail.output),
    }));
}

export interface ChangesCallbacks {
  onActiveState?: (state: ChangesState | null, scopeNumber?: number) => void;
  content?: VersionContent;
  openImpact?: (req: {
    host: string;
    workspace: string;
    paths: string[];
    symbols?: string[];
    scope: ChangeScope;
  }) => Promise<void>;
  /** `scope`: what the tab shows, which the Revert tab goes back to. */
  openRevert?: (req: {
    host: string;
    workspace: string;
    target: RevertTarget;
    scope: ChangeScope;
  }) => Promise<void>;
}

export class ChangesPanels implements vscode.Disposable {
  private readonly panels = new Map<string, ChangesEntry>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private activeKey: string | null = null;

  constructor(
    private readonly lemon: Lemon,
    private readonly callbacks: ChangesCallbacks = {},
  ) {
    this.subscriptions.push(
      lemon.service.onDidChange(() => {
        for (const entry of this.panels.values()) void entry.refresh();
      }),
      hostReach(lemon).onDidChange(() => {
        for (const entry of this.panels.values()) void entry.refresh();
      }),
      // Desktop's tabs follow desktop's link and events (section 15.4).
      onDesktopNews(() => {
        for (const entry of this.panels.values()) if (onDesktop(entry.host)) void entry.refresh();
      }),
    );
    const l10nSub = lemon.l10n.onDidChange(() => {
      for (const entry of this.panels.values()) entry.onLanguageChange();
    });
    this.subscriptions.push(new vscode.Disposable(() => l10nSub.dispose()));
  }

  /** Opens or reveals the Changes tab for `req`. */
  async open(req: ChangesOpenRequest): Promise<void> {
    const host = req.host ?? "local";
    const key = `${host}:${req.workspace}:${scopeKey(req.scope)}`;
    const existing = this.panels.get(key);
    if (existing) {
      if (req.file) existing.selectedPath = req.file;
      existing.panel.reveal(undefined, false);
      await existing.refresh();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      CHANGES_VIEW_TYPE,
      scopeTabTitle(this.lemon, host, req.workspace, req.scope),
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      { ...pageOptions(this.lemon.context.extensionUri), retainContextWhenHidden: true },
    );
    focusOnceReady(panel);
    this.adopt(panel, { host, workspace: req.workspace, scope: req.scope, file: req.file });
  }

  /** Adopts a newly created or serializer-restored panel. */
  adopt(panel: vscode.WebviewPanel, initial: SerializedChanges): void {
    panel.title = scopeTabTitle(this.lemon, initial.host, initial.workspace, initial.scope);
    const key = `${initial.host}:${initial.workspace}:${scopeKey(initial.scope)}`;
    const entry = new ChangesEntry(this.lemon, panel, initial, this.callbacks, () => {
      this.panels.delete(key);
      if (this.activeKey === key) {
        this.activeKey = null;
        this.callbacks.onActiveState?.(null);
      }
    });
    this.panels.set(key, entry);
    this.activeKey = key;
    panel.onDidChangeViewState(() => {
      if (panel.active) {
        this.activeKey = key;
        entry.publishActiveState();
      } else if (this.activeKey === key) {
        this.callbacks.onActiveState?.(null);
      }
    });
    void entry.refresh();
  }

  /** Serializer for `vscode.window.registerWebviewPanelSerializer`. */
  serializer(): vscode.WebviewPanelSerializer {
    return {
      deserializeWebviewPanel: async (panel, state) => {
        const s =
          typeof state === "object" && state !== null ? (state as Record<string, unknown>) : null;
        const workspace = typeof s?.workspace === "string" ? s.workspace : this.defaultWorkspace();
        const scope = parseScope(s?.scope) ?? this.defaultScope(workspace);
        if (!workspace || !scope) {
          panel.dispose();
          return;
        }
        this.adopt(panel, {
          host: typeof s?.host === "string" ? s.host : "local",
          workspace,
          scope,
          who: typeof s?.who === "string" ? s.who : "everyone",
          checks: typeof s?.checks === "string" ? s.checks : "any",
          file: typeof s?.file === "string" ? s.file : undefined,
        });
      },
    };
  }

  defaultWorkspace(): string | null {
    return this.lemon.service.stateList().find((s) => s.id)?.id ?? null;
  }

  defaultScope(workspace: string | null): ChangeScope | null {
    if (!workspace) return null;
    const state = this.lemon.service.stateByWorkspace(workspace);
    if (!state) return null;
    const sessions = [...state.sessions.values()].sort((a, b) => b.updated - a.updated);
    if (sessions[0]) {
      const epId = sessions[0].episodes[sessions[0].episodes.length - 1];
      return epId !== undefined ? { episode: epId } : { session: sessions[0].id };
    }
    const eps = state.episodeList().sort((a, b) => b.started - a.started || b.id - a.id);
    if (eps[0]) return { episode: eps[0].id };
    return { since: 0 };
  }

  /** Active panel's last state (for e2e tests). */
  lastState(): ChangesState | null {
    const entry =
      (this.activeKey ? this.panels.get(this.activeKey) : null) ?? [...this.panels.values()][0];
    return entry?.lastState ?? null;
  }

  /** Feeds a message to the active panel as if the webview posted it (for e2e tests). */
  async receive(message: unknown): Promise<void> {
    const entry =
      (this.activeKey ? this.panels.get(this.activeKey) : null) ?? [...this.panels.values()][0];
    if (entry) await entry.receive(message);
  }

  dispose(): void {
    for (const entry of [...this.panels.values()]) entry.dispose();
    this.panels.clear();
    for (const s of this.subscriptions) s.dispose();
  }
}

class ChangesEntry implements vscode.Disposable {
  private rev = 0;
  private ready = false;
  private refreshing = false;
  private refreshAgain = false;
  private disposed = false;
  host: string;
  workspace: string;
  scope: ChangeScope;
  who: string;
  checks: string;
  selectedPath: string | null;
  checked: string[] | null = null;
  /** The paths of a Run's files the person unchecked: `Apply` takes all others, also later ones. */
  private readonly leftOut = new Set<string>();
  lastState: ChangesState | null = null;
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly details: EpisodeDetails;
  /** The number of the scope's episode or Run, once the host listed its changes. */
  private scopeNumber: number | undefined;

  constructor(
    private readonly lemon: Lemon,
    readonly panel: vscode.WebviewPanel,
    initial: SerializedChanges,
    private readonly callbacks: ChangesCallbacks,
    onDispose: () => void,
  ) {
    // The steps of the edits come from the host the tab reads.
    this.details = onDesktop(initial.host) ? desktopDetails() : new EpisodeDetails(lemon.service);
    this.host = initial.host;
    this.workspace = initial.workspace;
    this.scope = initial.scope;
    this.who = initial.who ?? "everyone";
    this.checks = initial.checks ?? "any";
    this.selectedPath = initial.file ?? null;

    const uri = lemon.context.extensionUri;
    panel.iconPath = tabIcon(uri);
    panel.webview.options = pageOptions(uri);
    panel.webview.html = htmlFor(panel.webview, uri, "changes", lemon.l10n.language);
    this.subscriptions.push(
      panel.webview.onDidReceiveMessage((m) => void this.receive(m)),
      panel.onDidDispose(() => {
        this.disposed = true;
        onDispose();
        for (const s of this.subscriptions) s.dispose();
      }),
    );
  }

  private tabTitle(): string {
    return scopeTabTitle(this.lemon, this.host, this.workspace, this.scope, this.scopeNumber);
  }

  publishActiveState(): void {
    if (this.panel.active) this.callbacks.onActiveState?.(this.lastState, this.scopeNumber);
  }

  onLanguageChange(): void {
    if (this.disposed) return;
    this.panel.title = this.tabTitle();
    if (this.ready) {
      void this.post(this.initMessage());
      void this.refresh();
    }
  }

  private initMessage(): ToWebview {
    return {
      type: "init",
      language: this.lemon.l10n.language,
      catalog: this.lemon.l10n.catalog(),
      keys: keyLabels(process.platform),
    };
  }

  private async post(message: ToWebview): Promise<void> {
    if (this.disposed) return;
    await this.panel.webview.postMessage(message);
  }

  async receive(raw: unknown): Promise<void> {
    if (hostMessage(this.lemon, raw)) return;
    if (typeof raw !== "object" || raw === null) return;
    const m = raw as Record<string, unknown>;
    switch (m.type) {
      case "ready": {
        this.ready = true;
        await this.post(this.initMessage());
        // A page that loads again while its host does not answer gets its writes off with the state.
        if (this.lastState && !this.hostDown()) {
          await this.post({ type: "state", rev: ++this.rev, state: this.lastState });
        } else if (!this.refreshing) {
          await this.refresh();
        }
        // A load already in flight posts its state when it lands, since the page is ready now.
        return;
      }
      case "changes": {
        const nextScope = parseScope(m.scope);
        if (!nextScope) return;
        const scopeChanged = scopeKey(nextScope) !== scopeKey(this.scope);
        this.scope = nextScope;
        if (isStr(m.who, 100)) this.who = m.who || "everyone";
        if (isValidCheckFilter(m.checks)) this.checks = m.checks || "any";
        if (m.file !== undefined) {
          this.selectedPath = isNonEmptyStr(m.file, 2 * MESSAGE_LIMITS.path) ? m.file : null;
        } else if (scopeChanged) {
          this.selectedPath = null;
        }
        if (Array.isArray(m.checked)) {
          // The page sends the names of files it shows, however many: nothing else is kept, and
          // never an earlier selection in place of this one.
          const listed = this.lastState && new Set(this.lastState.files.map(fileKey));
          const checked = m.checked.filter(
            (p): p is string =>
              isNonEmptyStr(p, 2 * MESSAGE_LIMITS.path) && (!listed || listed.has(p)),
          );
          if (!this.leaveOut(new Set(checked))) this.checked = checked;
        } else if (scopeChanged) {
          this.checked = null;
        }
        if (scopeChanged) this.leftOut.clear();
        await this.refresh();
        return;
      }
      case "openFile": {
        if (!isNonEmptyStr(m.path) || !isStr(m.tree)) return;
        const line = isNonNegInt(m.line) ? m.line : undefined;
        await openWorkspaceFile(
          this.lemon.service,
          this.lemon.l10n,
          this.workspace,
          m.tree,
          m.path,
          line,
          this.host,
          [...new Set(this.lastState?.files.map((f) => f.tree))],
        );
        return;
      }
      case "showDiff": {
        if (!isNonNegInt(m.version)) return;
        const whole = this.lastState?.selected;
        if (whole && whole.head === m.version && whole.edits.length > 1) {
          const { path, status, baseText, headText } = whole;
          const { l10n } = this.lemon;
          // Only a file that was not there has an empty side. Of any other the diff would show the
          // whole text as added or removed.
          const noBase = baseText === null && status !== "added";
          if (noBase || (headText === null && status !== "deleted")) {
            const never = noBase && whole.base === null && !whole.run;
            void notify.info(l10n.t(never ? "editor.version.noBefore" : "editor.version.noDiff"));
            return;
          }
          const name = path.split("/").pop() ?? path;
          await vscode.commands.executeCommand(
            "vscode.diff",
            changesDiffContent.put(path, baseText ?? ""),
            changesDiffContent.put(path, headText ?? ""),
            l10n.t("changes.diffTitle", { name, count: whole.edits.length }),
            { preview: true },
          );
          return;
        }
        if (this.callbacks.content) {
          await openDiff(this.callbacks.content, this.workspace, m.version, undefined, this.host);
        } else {
          await vscode.commands.executeCommand("lemon.showDiff", m.version, this.workspace);
        }
        return;
      }
      case "openTab": {
        if (m.tab === "impact") {
          const paths = Array.isArray(m.paths)
            ? m.paths.filter((p): p is string => isNonEmptyStr(p))
            : [];
          const symbols = Array.isArray(m.symbols)
            ? m.symbols.filter((s): s is string => isNonEmptyStr(s, 200))
            : undefined;
          if (paths.length > 0 && this.callbacks.openImpact) {
            await this.callbacks.openImpact({
              host: this.host,
              workspace: this.workspace,
              paths,
              symbols,
              scope: this.scope,
            });
          } else if (paths.length > 0) {
            await vscode.commands.executeCommand("lemon.showImpact", {
              workspace: this.workspace,
              paths,
              symbols,
              scope: this.scope,
            });
          }
        } else if (m.tab === "map") {
          // The map of the checkout the tab reads (section 15.4).
          const { host, workspace } = this;
          await vscode.commands.executeCommand("lemon.openMap", { host, workspace });
        } else if (m.tab === "run" && isNonEmptyStr(m.run, 200)) {
          await vscode.commands.executeCommand(
            "lemon.openRun",
            // A Run ID counts per host: desktop's Run opens from desktop.
            onDesktop(this.host)
              ? { host: this.host, workspace: this.workspace, run: m.run }
              : m.run,
          );
        }
        return;
      }
      case "select": {
        // `Open session` of an empty session scope (section 13.1): the session window on it.
        if (!isNonNegInt(m.session)) return;
        await vscode.commands.executeCommand("lemon.openSessionWindow", {
          selection: { host: this.host, session: m.session },
        });
        return;
      }
      case "revertPreview": {
        const target = parseRevertTarget(m.target);
        if (!target) return;
        if (this.callbacks.openRevert) {
          const { host, workspace, scope } = this;
          await this.callbacks.openRevert({ host, workspace, target, scope });
        } else {
          await vscode.commands.executeCommand("lemon.revertEpisode", {
            host: this.host,
            workspace: this.workspace,
            target,
          });
        }
        return;
      }
      // A Run's `Discard Run` and `Apply to main…` (section 14.7): the Runs module validates the
      // message, confirms, and sends the one command.
      case "runAction":
      case "runResolve":
      case "runPreview":
      case "runApprove": {
        await handleRunMessage(this.lemon, m);
        await this.refresh();
        return;
      }
      default:
        return;
    }
  }

  /**
   * Keeps which of the listed files the person left out of a Run that is not applied. A file the
   * Run changes later, or one a filter hides, was never unchecked and stays in.
   */
  private leaveOut(checked: ReadonlySet<string>): boolean {
    const shown = this.lastState;
    if (!("run" in this.scope) || !shown?.run || shown.run.applied) return false;
    if (scopeKey(shown.scope) !== scopeKey(this.scope)) return false;
    for (const file of shown.files) {
      if (checked.has(fileKey(file)) || checked.has(file.path)) this.leftOut.delete(file.path);
      else this.leftOut.add(file.path);
    }
    return true;
  }

  /** What the tab loaded is not current: `refresh` shows it with the reason and its writes off. */
  private hostDown(): boolean {
    return linkDown(this.host) || Boolean(whileDown(this.lemon, this.host, this.lastState));
  }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    if (this.refreshing) {
      this.refreshAgain = true;
      return;
    }
    this.refreshing = true;
    try {
      do {
        this.refreshAgain = false;
        await this.loadAndPost();
      } while (this.refreshAgain && !this.disposed);
    } finally {
      this.refreshing = false;
    }
  }

  private async loadAndPost(): Promise<void> {
    // While this computer's host does not answer the tab keeps what it loaded, as not current,
    // under the host notice, or shows the notice alone (section 6.10).
    const down = whileDown(this.lemon, this.host, this.lastState);
    if (down) {
      const message: ToWebview =
        "state" in down ? { type: "state", rev: ++this.rev, state: down.state } : down.message;
      if (this.ready) await this.post(message);
      return;
    }
    // While desktop's link is down the tab keeps what it loaded, with its writes off.
    if (linkDown(this.host) && this.lastState) {
      const kept: ChangesState = { ...this.lastState, linkDown: true };
      if (this.ready) await this.post({ type: "state", rev: ++this.rev, state: kept });
      return;
    }
    if (!hostKnown(this.lemon, this.host)) {
      await this.unavailable();
      return;
    }
    const who = this.who && this.who !== "everyone" ? { who: this.who } : {};
    try {
      const list = await hostCall<ChangesMethods["changes.list"]["result"]>(
        this.lemon,
        this.host,
        "changes.list",
        {
          workspace: this.workspace,
          scope: this.scope,
          ...who,
          ...(this.checks && this.checks !== "any" ? { checks: this.checks } : {}),
        },
      );
      if (this.disposed) return;

      // By the name with its tree first: two checkouts can have a file of the same path.
      const selectedFile =
        list.files.find((f) => fileKey(f) === this.selectedPath) ??
        list.files.find((f) => f.path === this.selectedPath) ??
        list.files[0] ??
        null;
      this.selectedPath = selectedFile ? fileKey(selectedFile) : null;

      let selected: ChangesState["selected"] = null;
      if (selectedFile) {
        try {
          selected = await this.detail(fileKey(selectedFile), who);
        } catch {
          selected = { ...selectedFile, baseText: null, headText: null };
        }
      }

      // Default checked set: all revertable attributed files in this scope.
      const validKeys = new Set(
        list.files
          .filter(
            (f) =>
              f.revertable === true &&
              !(
                ("session" in this.scope || "since" in this.scope) &&
                f.confidence.level === "unattributed"
              ),
          )
          .map((f) => fileKey(f)),
      );
      const checked =
        this.checked !== null ? this.checked.filter((k) => validKeys.has(k)) : [...validKeys];
      this.checked = checked;

      const run = await this.loadRun();
      if (this.disposed) return;
      // Nothing of a Run is in the folder before it is applied, so nothing can be reverted: its
      // files are chosen for `Apply`. Once applied, the tab starts over with every file checked.
      const chosen =
        run && !run.applied
          ? list.files.filter((f) => !this.leftOut.has(f.path)).map((f) => fileKey(f))
          : checked;
      if ("run" in this.scope && validKeys.size === 0) this.checked = null;
      this.scopeNumber = undefined;
      if ("run" in this.scope) this.scopeNumber = run?.number;
      else if ("episode" in this.scope) {
        const id = this.scope.episode;
        this.scopeNumber =
          list.files.flatMap((f) => f.edits).find((e) => e.episode === id)?.number ?? undefined;
      }
      const title = this.tabTitle();
      if (this.panel.title !== title) this.panel.title = title;
      const scopes = this.availableScopes(list.files, run);
      const summary = this.buildSummary(list.files, list.totals, run);
      const writer = this.summaryWriter(list.files);

      const editSteps = await this.editSteps(list.files);
      const failedChecks = await this.failedChecks(list.files, run);
      if (this.disposed) return;

      const state: ChangesState = {
        now: Date.now(),
        host: this.host,
        workspace: this.workspace,
        scope: this.scope,
        scopes,
        who: this.who,
        checks: this.checks,
        summary,
        ...(writer ? { summaryActor: writer.actor } : {}),
        files: list.files,
        groups: list.groups,
        selected,
        checked: chosen,
        run,
        editSteps,
        failedChecks,
      };
      this.lastState = state;
      this.publishActiveState();
      if (this.ready) {
        await this.post({ type: "state", rev: ++this.rev, state });
      }
    } catch (error) {
      if (this.disposed) return;
      this.lemon.log.line(`Changes load failed: ${errorMessage(error)}`);
      await this.unavailable(error);
    }
  }

  /**
   * The listed file with its texts, by the same filter as the list. An older host does not know the
   * filter here and refuses the call: then the detail is of every edit of the scope.
   */
  private async detail(path: string, who: { who?: string }): Promise<ChangeFileDetail> {
    const ask = (filter: { who?: string }) =>
      hostCall<ChangeFileDetail>(this.lemon, this.host, "changes.file", {
        workspace: this.workspace,
        scope: this.scope,
        ...filter,
        path,
      });
    try {
      return await ask(who);
    } catch (error) {
      if (!who.who || !unknownToHost(error)) throw error;
      return ask({});
    }
  }

  private async unavailable(error?: unknown): Promise<void> {
    this.lastState = null;
    this.publishActiveState();
    if (!this.ready) return;
    const message =
      (error instanceof HostError || error instanceof RemoteError) && error.answered
        ? error.message.trim()
        : "";
    const code = message ? "changes.error.requestRefused" : "changes.error.noAnswer";
    const args: Record<string, string> = message ? { message } : {};
    await this.post({
      type: "unavailable",
      reason: { code, args, text: this.lemon.l10n.t(code, args) },
    });
  }

  /** Who the summary names: the writer of the scope, else of its first edit. */
  private summaryWriter(files: ChangeFile[]): { actor: Actor; tool?: string } | undefined {
    const ws = this.lemon.service.stateByWorkspace(this.workspace);
    const scope = this.scope;
    const episode = "episode" in scope ? ws?.episodes.get(scope.episode) : undefined;
    const session =
      "session" in scope
        ? ws?.sessions.get(scope.session)
        : "episode" in scope
          ? [...(ws?.sessions.values() ?? [])].find((s) => s.episodes.includes(scope.episode))
          : undefined;
    const actor = episode?.actor ?? session?.actor;
    if (actor === undefined) return files.flatMap((file) => file.edits)[0];
    return { actor, ...(session ? { tool: session.tool } : {}) };
  }

  /**
   * The step of each edit of the listed files (shared/editStep.ts, the one the CodeLens names), by
   * the edit's event ID, among the steps of the edit's session: a plan stated in an earlier episode
   * stays the session's plan (section 9.1). An episode the host cannot give is left out: its rows
   * show the step the host stored with the edit.
   */
  private async editSteps(files: ChangeFile[]): Promise<NonNullable<ChangesState["editSteps"]>> {
    const episodes = new Set<number>();
    for (const file of files) {
      for (const edit of file.edits) if (edit.episode !== null) episodes.add(edit.episode);
    }
    const out: NonNullable<ChangesState["editSteps"]> = {};
    const catalog = this.lemon.l10n.catalog();
    const language = this.lemon.l10n.language;
    for (const id of [...episodes].slice(0, MAX_STEP_EPISODES)) {
      let steps;
      try {
        steps = await this.details.sessionSteps(
          this.workspace,
          await this.details.get(this.workspace, id),
        );
      } catch {
        continue;
      }
      for (const file of files) {
        for (const edit of file.edits) {
          if (edit.episode !== id) continue;
          const found = editStep(steps, { episode: id, event: edit.event, at: edit.at }, (step) =>
            step.textCode ? translateCoded(catalog, step.textCode, language) : step.text,
          );
          if (found) out[edit.event] = found;
        }
      }
    }
    return out;
  }

  /**
   * The checks that failed after each listed file's last change, for the row and the detail
   * (section 13.1): for a file whose check state is failed, the failed checks of the session of its
   * newest edit (`failedChecksOf` over the session's newest events); for a Run not yet applied, the
   * Run's own verification of the merged tree when it failed. A session the host cannot give is
   * left out: its rows keep the check chip alone.
   */
  private async failedChecks(
    files: ChangeFile[],
    run: CodeRun | null,
  ): Promise<NonNullable<ChangesState["failedChecks"]>> {
    const out: NonNullable<ChangesState["failedChecks"]> = {};
    const failing = files.filter(
      (f) =>
        f.verification.now === "failed" && f.verification.text.code !== "changes.check.conflict",
    );
    if (failing.length === 0) return out;
    if (run && !run.applied) {
      const v = run.verification;
      if (v && !v.passed) {
        const check: FailedCheck = {
          command: v.command,
          exitCode: v.exitCode,
          output: outputTail(v.output),
        };
        for (const file of failing) out[fileKey(file)] = [check];
      }
      return out;
    }
    const bySession = new Map<number, ChangeFile[]>();
    for (const file of failing) {
      const last = file.edits[file.edits.length - 1];
      if (!last) continue;
      bySession.set(last.session, [...(bySession.get(last.session) ?? []), file]);
    }
    for (const [session, list] of [...bySession].slice(0, MAX_STEP_EPISODES)) {
      let shown: JournalMethods["journal.session"]["result"];
      try {
        shown = await hostCall<JournalMethods["journal.session"]["result"]>(
          this.lemon,
          this.host,
          "journal.session",
          { workspace: this.workspace, id: session, limit: CHECK_EVENTS },
        );
      } catch {
        continue;
      }
      const checks = failedChecksOf(shown.events, shown.session.verification.checks);
      if (checks.length === 0) continue;
      for (const file of list) out[fileKey(file)] = checks;
    }
    return out;
  }

  private async loadRun(): Promise<CodeRun | null> {
    if (!("run" in this.scope)) return null;
    try {
      return await hostCall<CodeRun>(this.lemon, this.host, "coderun.show", {
        run: this.scope.run,
      });
    } catch {
      return null;
    }
  }

  private availableScopes(files: ChangeFile[], run: CodeRun | null): ChangeScope[] {
    const out: ChangeScope[] = [];
    const seen = new Set<string>();
    const push = (s: ChangeScope) => {
      const k = scopeKey(s);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(s);
      }
    };
    const ws = this.lemon.service.stateByWorkspace(this.workspace);
    const firstEdit = files.flatMap((f) => f.edits)[0];
    if ("episode" in this.scope) {
      push(this.scope);
      const sessionId = firstEdit?.session;
      if (sessionId !== undefined) {
        const sess = ws?.sessions.get(sessionId);
        if (sess?.run) push({ run: sess.run });
        push({ session: sessionId });
      }
    } else if ("session" in this.scope) {
      const sess = ws?.sessions.get(this.scope.session);
      const latestEp = sess?.episodes[sess.episodes.length - 1] ?? firstEdit?.episode ?? undefined;
      if (latestEp !== undefined) push({ episode: latestEp });
      if (sess?.run) push({ run: sess.run });
      push(this.scope);
    } else if ("run" in this.scope) {
      const firstEp = firstEdit?.episode;
      if (firstEp !== null && firstEp !== undefined) push({ episode: firstEp });
      push(this.scope);
      const firstSess = run?.agents[0]?.session ?? firstEdit?.session;
      if (firstSess !== null && firstSess !== undefined) push({ session: firstSess });
    } else {
      push(this.scope);
    }
    return out;
  }

  private buildSummary(
    files: ChangeFile[],
    totals: { files: number; added: number; removed: number },
    run: CodeRun | null,
  ): Coded {
    const ws = this.lemon.service.stateByWorkspace(this.workspace);
    // The files are named from the top of the checkout, and so is where they were changed.
    const wsName = ws?.checkout?.inside ? basename(topOf(ws)) : (ws?.folder.name ?? this.workspace);
    const lang = this.lemon.l10n.language;
    const edits = files.flatMap((f) => f.edits);
    const firstEdit = edits[0];
    const lastEdit = edits[edits.length - 1];
    const { l10n } = this.lemon;
    const writer = this.summaryWriter(files);
    const tool = actorDisplay(l10n, writer?.actor ?? "other", writer?.tool);
    const titleOf = (of: { actor: Actor; title: string } | undefined) =>
      of ? titleWords(l10n, of) : null;
    const asked = firstEdit?.instruction ? plainTitle(firstEdit.instruction) : null;

    if ("run" in this.scope && run) return runSummary(run, this.lemon.l10n);

    if ("episode" in this.scope) {
      const epId = this.scope.episode;
      const sess = ws
        ? [...ws.sessions.values()].find((s) => s.episodes.includes(epId))
        : undefined;
      const known = ws?.episodes.get(epId);
      const ep = sess ? undefined : known;
      const title = turnTitle(
        titleOf(sess) ?? "",
        asked ||
          titleOf(sess) ||
          titleOf(ep) ||
          agentNumber(l10n, tool, firstEdit?.number ?? known?.number),
      );
      const range = formatRange(
        firstEdit?.at ?? sess?.started ?? ep?.started ?? Date.now(),
        lastEdit?.at ?? sess?.ended ?? ep?.ended ?? null,
        lang,
      );
      return {
        code: "changes.summary.episode",
        args: {
          tool,
          title,
          range,
          count: totals.files,
          added: totals.added,
          removed: totals.removed,
          workspace: wsName,
        },
        text: `${tool} · ${title} · ${range} · ${totals.files} files, +${totals.added} −${totals.removed} · applied directly in ${wsName}`,
      };
    }

    if ("session" in this.scope) {
      const sess = ws?.sessions.get(this.scope.session);
      const title = withoutStop(titleOf(sess) || asked || agentNumber(l10n, tool, sess?.number));
      const range = formatRange(
        sess?.started ?? firstEdit?.at ?? Date.now(),
        sess?.ended ?? lastEdit?.at ?? null,
        lang,
      );
      const epCount =
        sess?.episodes.length ??
        new Set(edits.map((e) => e.episode).filter((e): e is number => e !== null)).size;
      const episodesText = `${epCount} ${epCount === 1 ? "episode" : "episodes"}`;
      return {
        code: "changes.summary.session",
        args: {
          tool,
          title,
          range,
          episodes: epCount,
          count: totals.files,
        },
        text: `${tool} session · ${title} · ${range} · ${episodesText} · ${totals.files} files`,
      };
    }

    return {
      code: "changes.summary.scope",
      args: {
        count: totals.files,
        added: totals.added,
        removed: totals.removed,
        workspace: wsName,
      },
      text: `${totals.files} files, +${totals.added} −${totals.removed} in ${wsName}`,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.panel.dispose();
  }
}
