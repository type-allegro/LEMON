// The `Impact` editor tab (`lemon.impact`, docs/extension.md sections 12.9 and 13.4) and
// `lemon.runRelatedTests`: calls `flow.impact` with `folder = the workspace folder`, shows the
// reverse call/import chain, and runs related tests in a VS Code terminal named `LEMON tests`.
import * as vscode from "vscode";
import type { Lemon } from "../extension";
import { tabIcon } from "../icons";
import { keyLabels } from "../l10n";
import { callFlow, flowRefusal } from "../mapView";
import { notify } from "../notify";
import { topOf } from "../paths";
import {
  hostCall,
  hostKnown,
  hostTitle,
  linkDown,
  onDesktop,
  onDesktopNews,
} from "../remote/route";
import type { ChangeEdit, ChangeScope, ChangesMethods } from "../shared/changes";
import { editStep } from "../shared/editStep";
import type { FlowImpact, FlowMethods } from "../shared/flow";
import { translateCoded } from "../shared/l10n";
import type { ImpactState, ToWebview } from "../shared/messages";
import { runInTerminal } from "../testsTerminal";
import { EpisodeDetails } from "../window/episodeDetails";
import { focusOnceReady } from "../window/focus";
import { htmlFor, pageOptions } from "../window/page";
import { hostMessage, hostReach, whileDown } from "../window/reach";
import {
  errorMessage,
  isNonEmptyStr,
  isNonNegInt,
  isStr,
  isValidDecideAction,
  isValidImpactLevel,
  openWorkspaceFile,
  parseScope,
} from "./validate";

export const IMPACT_VIEW_TYPE = "lemon.impact";

/** The most files `flow.impact` takes: a module of the map may hold as many. */
const MAX_PATHS = 1000;

/** The most episodes of `WHAT CHANGED IT` an Impact tab names the step of. */
const MAX_CHANGED_STEPS = 10;

/**
 * The newest edit of `paths` in `episode` among `edits`: the one `WHAT CHANGED IT` names the step
 * of (section 12.9, `changedBy.at`), by time, then by event.
 */
export function newestEditOf(
  edits: readonly ChangeEdit[],
  episode: number,
): Pick<ChangeEdit, "event" | "at"> | undefined {
  let newest: ChangeEdit | undefined;
  for (const edit of edits) {
    if (edit.episode !== episode) continue;
    if (!newest || edit.at > newest.at || (edit.at === newest.at && edit.event > newest.event)) {
      newest = edit;
    }
  }
  return newest;
}

export interface ImpactOpenRequest {
  host?: string;
  workspace: string;
  paths: string[];
  symbols?: string[];
  level?: "symbol" | "file" | "module";
  depth?: number;
  /** Whose change it is (section 13.1): what the place it was opened from shows. */
  scope?: ChangeScope;
}

interface SerializedImpact {
  host: string;
  workspace: string;
  paths: string[];
  symbols?: string[];
  level?: "symbol" | "file" | "module";
  depth?: number;
  scope?: ChangeScope;
}

export interface ImpactCallbacks {
  openChanges?: (req: { host: string; workspace: string; scope: ChangeScope }) => Promise<void>;
}

/** Runs related test commands in the terminal `LEMON tests` of the workspace's checkout. */
export function runTestsInTerminal(
  lemon: Lemon,
  workspace: string,
  commands: readonly string[],
): void {
  const clean = commands.map((c) => c.trim()).filter((c) => c.length > 0);
  if (clean.length === 0) {
    void notify.info(lemon.l10n.t("changes.error.noTests"));
    return;
  }
  const state = lemon.service.stateByWorkspace(workspace);
  const cwd = state ? topOf(state) : undefined;
  runInTerminal(lemon.l10n.t("changes.impact.terminalName"), cwd, clean);
}

export class ImpactPanels implements vscode.Disposable {
  private readonly panels = new Map<string, ImpactEntry>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private activeKey: string | null = null;

  constructor(
    private readonly lemon: Lemon,
    private readonly callbacks: ImpactCallbacks = {},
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

  async open(req: ImpactOpenRequest): Promise<void> {
    const host = req.host ?? "local";
    const key = `${host}:${req.workspace}:${req.paths.join(",")}`;
    const existing = this.panels.get(key);
    if (existing) {
      existing.updateTarget(req.paths, req.symbols, req.level, req.scope);
      existing.panel.reveal(undefined, false);
      await existing.refresh();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      IMPACT_VIEW_TYPE,
      hostTitle(this.lemon, host, this.lemon.l10n.t("changes.impact.tabTitle")),
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      { ...pageOptions(this.lemon.context.extensionUri), retainContextWhenHidden: true },
    );
    focusOnceReady(panel);
    this.adopt(panel, {
      host,
      workspace: req.workspace,
      paths: req.paths,
      symbols: req.symbols,
      level: req.level,
      depth: req.depth,
      scope: req.scope,
    });
  }

  adopt(panel: vscode.WebviewPanel, initial: SerializedImpact): void {
    panel.title = hostTitle(this.lemon, initial.host, this.lemon.l10n.t("changes.impact.tabTitle"));
    const key = `${initial.host}:${initial.workspace}:${initial.paths.join(",")}`;
    const entry = new ImpactEntry(this.lemon, panel, initial, this.callbacks, () => {
      this.panels.delete(key);
      if (this.activeKey === key) this.activeKey = null;
    });
    this.panels.set(key, entry);
    this.activeKey = key;
    panel.onDidChangeViewState(() => {
      if (panel.active) this.activeKey = key;
    });
    void entry.refresh();
  }

  serializer(): vscode.WebviewPanelSerializer {
    return {
      deserializeWebviewPanel: async (panel, state) => {
        const s =
          typeof state === "object" && state !== null ? (state as Record<string, unknown>) : null;
        const workspace =
          typeof s?.workspace === "string"
            ? s.workspace
            : (this.lemon.service.stateList().find((w) => w.id)?.id ?? "");
        const paths = Array.isArray(s?.paths)
          ? s.paths.filter((p): p is string => isNonEmptyStr(p))
          : [];
        if (!workspace || paths.length === 0) {
          panel.dispose();
          return;
        }
        this.adopt(panel, {
          host: typeof s?.host === "string" ? s.host : "local",
          workspace,
          paths,
          symbols: Array.isArray(s?.symbols)
            ? s.symbols.filter((sym): sym is string => isNonEmptyStr(sym, 200))
            : undefined,
          level: isValidImpactLevel(s?.level) ? s.level : undefined,
          scope: parseScope(s?.scope) ?? undefined,
        });
      },
    };
  }

  /** Commands of the active Impact tab, for `lemon.runRelatedTests`. */
  activeTests(): { workspace: string; commands: string[] } | null {
    const entry =
      (this.activeKey ? this.panels.get(this.activeKey) : null) ?? [...this.panels.values()][0];
    // Desktop's tests belong to desktop's checkout: no terminal here runs them.
    if (!entry?.lastState || onDesktop(entry.host)) return null;
    return { workspace: entry.workspace, commands: entry.lastState.impact.run };
  }

  lastState(): ImpactState | null {
    const entry =
      (this.activeKey ? this.panels.get(this.activeKey) : null) ?? [...this.panels.values()][0];
    return entry?.lastState ?? null;
  }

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

class ImpactEntry implements vscode.Disposable {
  private rev = 0;
  private ready = false;
  private refreshing = false;
  private refreshAgain = false;
  private disposed = false;
  host: string;
  workspace: string;
  paths: string[];
  symbols: string[] | undefined;
  level: "symbol" | "file" | "module" | undefined;
  depth: number | undefined;
  /** What the tab was opened on: the files, and whose change of them. */
  private opened: { paths: string[]; scope: ChangeScope | undefined };
  lastState: ImpactState | null = null;
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly details: EpisodeDetails;

  constructor(
    private readonly lemon: Lemon,
    readonly panel: vscode.WebviewPanel,
    initial: SerializedImpact,
    private readonly callbacks: ImpactCallbacks,
    onDispose: () => void,
  ) {
    this.details = new EpisodeDetails(lemon.service);
    this.host = initial.host;
    this.workspace = initial.workspace;
    this.paths = initial.paths;
    this.symbols = initial.symbols;
    this.level = initial.level;
    this.depth = initial.depth;
    this.opened = { paths: initial.paths, scope: initial.scope };

    const uri = lemon.context.extensionUri;
    panel.iconPath = tabIcon(uri);
    panel.webview.options = pageOptions(uri);
    panel.webview.html = htmlFor(panel.webview, uri, "impact", lemon.l10n.language);
    this.subscriptions.push(
      panel.webview.onDidReceiveMessage((m) => void this.receive(m)),
      panel.onDidDispose(() => {
        this.disposed = true;
        onDispose();
        for (const s of this.subscriptions) s.dispose();
      }),
    );
  }

  updateTarget(
    paths: string[],
    symbols?: string[],
    level?: "symbol" | "file" | "module",
    scope?: ChangeScope,
  ): void {
    this.paths = paths;
    this.symbols = symbols;
    this.level = level;
    this.opened = { paths, scope };
  }

  onLanguageChange(): void {
    if (this.disposed) return;
    this.panel.title = hostTitle(
      this.lemon,
      this.host,
      this.lemon.l10n.t("changes.impact.tabTitle"),
    );
    if (this.ready) void this.post(this.initMessage());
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
        } else {
          await this.refresh();
        }
        return;
      }
      case "impact": {
        if (
          !Array.isArray(m.paths) ||
          m.paths.length === 0 ||
          m.paths.length > MAX_PATHS ||
          !m.paths.every((p) => isNonEmptyStr(p))
        ) {
          return;
        }
        this.paths = m.paths as string[];
        this.symbols = Array.isArray(m.symbols)
          ? m.symbols.filter((s): s is string => isNonEmptyStr(s, 200))
          : undefined;
        this.level = isValidImpactLevel(m.level) ? m.level : undefined;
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
        );
        return;
      }
      case "openTab": {
        if (m.tab === "changes") {
          const scope = parseScope(m.scope) ?? { paths: this.paths };
          if (this.callbacks.openChanges) {
            await this.callbacks.openChanges({ host: this.host, workspace: this.workspace, scope });
          } else {
            await vscode.commands.executeCommand("lemon.openChanges", {
              workspace: this.workspace,
              scope,
            });
          }
        } else if (m.tab === "map") {
          // The map of the checkout the tab reads (section 15.4).
          const { host, workspace } = this;
          await vscode.commands.executeCommand("lemon.openMap", { host, workspace });
        }
        return;
      }
      case "runTests": {
        if (
          !Array.isArray(m.commands) ||
          m.commands.length === 0 ||
          m.commands.length > 20 ||
          !m.commands.every((c) => isNonEmptyStr(c, 2000))
        ) {
          return;
        }
        if (onDesktop(this.host)) {
          void notify.info(this.lemon.l10n.t("remote.testsOnDesktop"));
          return;
        }
        runTestsInTerminal(this.lemon, this.workspace, m.commands as string[]);
        return;
      }
      case "decide": {
        if (!isValidDecideAction(m.action) || !isNonNegInt(m.id)) return;
        // A decision's number is of the host the tab reads, and of its workspace.
        const decision = { host: this.host, workspace: this.workspace, id: m.id };
        if (m.action === "confirm") {
          await vscode.commands.executeCommand("lemon.confirmDecision", decision);
        } else if (m.action === "replace") {
          await vscode.commands.executeCommand("lemon.replaceDecision", decision);
        }
        return;
      }
      default:
        return;
    }
  }

  /** What the tab loaded is not current: `refresh` shows it with the reason. */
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
      const kept: ImpactState = { ...this.lastState, linkDown: true };
      if (this.ready) await this.post({ type: "state", rev: ++this.rev, state: kept });
      return;
    }
    if (!hostKnown(this.lemon, this.host)) {
      if (this.ready) {
        await this.post({
          type: "unavailable",
          reason: {
            code: "changes.error.noHost",
            args: {},
            text: this.lemon.l10n.t("changes.error.noHost"),
          },
        });
      }
      return;
    }
    // A folder of this computer means nothing to desktop's host.
    const ws = onDesktop(this.host)
      ? undefined
      : this.lemon.service.stateByWorkspace(this.workspace);
    const folder = ws?.folder.path;
    const { paths, opened } = this;
    const symbols = this.symbols && this.symbols.length > 0 ? this.symbols : undefined;
    // Another file than those the tab was opened on is not of that change.
    const scope = paths.every((p) => opened.paths.includes(p)) ? opened.scope : undefined;
    try {
      const impact = await this.readImpact({
        workspace: this.workspace,
        ...(folder ? { folder } : {}),
        paths,
        ...(symbols ? { symbols } : {}),
        ...(this.level ? { level: this.level } : {}),
        ...(this.depth !== undefined ? { depth: this.depth } : {}),
        ...(scope ? { scope } : {}),
      });
      if (this.disposed) return;
      const from = await this.buildFromOptions(impact);
      const changedSteps = await this.changedSteps(impact);
      const state: ImpactState = {
        now: Date.now(),
        host: this.host,
        workspace: this.workspace,
        impact,
        from,
        asked: { paths, ...(symbols ? { symbols } : {}) },
        ...(changedSteps ? { changedSteps } : {}),
      };
      this.lastState = state;
      if (this.ready) {
        await this.post({ type: "state", rev: ++this.rev, state });
      }
    } catch (error) {
      this.lemon.log.line(`Impact load failed: ${errorMessage(error)}`);
      if (this.ready) {
        await this.post({
          type: "unavailable",
          reason: flowRefusal(error) ?? {
            code: "changes.impact.error",
            args: { message: errorMessage(error) },
            text: this.lemon.l10n.t("changes.impact.error", { message: errorMessage(error) }),
          },
        });
      }
    }
  }

  /**
   * The step of the newest edit of the start in each episode of `WHAT CHANGED IT` (section 12.9):
   * the step Changes names for that edit (shared/editStep.ts, among the steps of its session), not
   * the step the host stored with the event, which is the session's step of the moment (its `Next`
   * as often as not). The edits come from one `changes.list` of the start's paths. Undefined when
   * the steps cannot be read here: desktop's episodes are not in this computer's journal, and a
   * host that does not answer leaves the host's step.
   */
  private async changedSteps(impact: FlowImpact): Promise<ImpactState["changedSteps"]> {
    const changedBy = (impact.changedBy ?? []).slice(0, MAX_CHANGED_STEPS);
    if (changedBy.length === 0 || onDesktop(this.host)) return undefined;
    const paths = [...new Set([impact.start.path, ...this.paths].filter((p) => p.length > 0))];
    let edits: ChangeEdit[];
    try {
      const list = await hostCall<ChangesMethods["changes.list"]["result"]>(
        this.lemon,
        this.host,
        "changes.list",
        { workspace: this.workspace, scope: { paths } },
      );
      edits = list.files.filter((f) => paths.includes(f.path)).flatMap((f) => f.edits);
    } catch {
      return undefined;
    }
    const catalog = this.lemon.l10n.catalog();
    const language = this.lemon.l10n.language;
    const out: NonNullable<ImpactState["changedSteps"]> = {};
    for (const by of changedBy) {
      const edit = newestEditOf(edits, by.episode);
      if (!edit) continue;
      let steps;
      try {
        steps = await this.details.sessionSteps(
          this.workspace,
          await this.details.get(this.workspace, by.episode),
        );
      } catch {
        continue;
      }
      const found = editStep(steps, { episode: by.episode, event: edit.event, at: edit.at }, (s) =>
        s.textCode ? translateCoded(catalog, s.textCode, language) : s.text,
      );
      if (found) out[by.episode] = found;
    }
    return out;
  }

  /**
   * `flow.impact` of the tab's host. One that refuses the request with its scope is asked again
   * without it: an older host takes none, and the journal may have dropped the episode.
   */
  private async readImpact(params: FlowMethods["flow.impact"]["params"]): Promise<FlowImpact> {
    const { scope, ...rest } = params;
    if (!scope) return this.askImpact(rest);
    try {
      return await this.askImpact(params);
    } catch (error) {
      const said = error as { answered?: unknown; kind?: unknown } | null;
      if (said?.answered !== true || (said.kind !== "invalid" && said.kind !== "not_found")) {
        throw error;
      }
      return this.askImpact(rest);
    }
  }

  /** Over desktop's link, or this computer's `flow.*` connection. */
  private askImpact(params: FlowMethods["flow.impact"]["params"]): Promise<FlowImpact> {
    if (onDesktop(this.host))
      return hostCall<FlowImpact>(this.lemon, this.host, "flow.impact", { ...params });
    const { flow } = this.lemon.service;
    if (!flow) return Promise.reject(new Error(this.lemon.l10n.t("changes.error.noHost")));
    return callFlow(flow, "flow.impact", params);
  }

  private async buildFromOptions(
    impact: FlowImpact,
  ): Promise<{ path: string; symbol: string | null }[]> {
    const out: { path: string; symbol: string | null }[] = [];
    const seen = new Set<string>();
    const add = (path: string, symbol: string | null) => {
      if (!path) return;
      const key = `${path}::${symbol ?? ""}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ path, symbol });
    };
    // Each file the tab is about, and below it what changed in it.
    for (const p of new Set([impact.start.path, ...this.paths, ...this.opened.paths])) {
      add(p, null);
      for (const s of impact.changedSymbols ?? []) if (s.path === p) add(p, s.symbol);
      if (p === impact.start.path) add(p, impact.start.symbol);
    }
    try {
      const recent = await hostCall<ChangesMethods["changes.list"]["result"]>(
        this.lemon,
        this.host,
        "changes.list",
        { workspace: this.workspace, scope: { since: Date.now() - 24 * 3_600_000 } },
      );
      for (const f of recent.files.slice(0, 20)) add(f.path, null);
    } catch {
      // Optional enrichment for the From picker.
    }
    return out;
  }

  dispose(): void {
    this.disposed = true;
    this.panel.dispose();
  }
}
