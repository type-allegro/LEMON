// The `Project Map` editor tab, `lemon.mapPanel` (docs/extension.md sections 6.1, 12.8 and 23):
// one panel per workspace, restored by its serializer, over `flow.graph`, `flow.node`, `flow.find`,
// `flow.refresh` and `flow.status`, always passing `folder` = the VS Code workspace folder.
// The controller is pure (no vscode import required to test) and wrapped by `MapPanels`.
import { posix, resolve, win32 } from "node:path";
import * as vscode from "vscode";
import { openWorkspaceFile, parseRevertTarget } from "./changes/validate";
import { activeVersions, openDiff } from "./diff";
import type { Lemon } from "./extension";
import { tabIcon } from "./icons";
import { keyLabels } from "./l10n";
import { foundNotice, limitNotice, MAX_BOXES } from "./mapLimit";
import {
  activityCutoff,
  callFlow,
  computeOverlays,
  emptyOverlays,
  fetchLiveExtras,
  isMapActivity,
  mapFailure,
  overlaysHold,
  pickWorkspaceState,
  type MapActivity,
} from "./mapView";
import { notify } from "./notify";
import { relativeInside, rootOf, topOf, type Platform } from "./paths";
import { activeRemote, REMOTE_HOST } from "./remote";
import {
  hostCall,
  hostTitle,
  linkDown,
  onDesktop,
  onDidChangeRemote,
  refusedWhileDown,
} from "./remote/route";
import { activeRevertPanels } from "./revert";
import type { RevertTarget } from "./shared/changes";
import type { CodeRun } from "./shared/coderun";
import type { FlowGraph, FlowLevel, FlowMethods, FlowNodeResult } from "./shared/flow";
import type {
  Coded,
  DecideAction,
  Decision,
  Episode,
  JournalEvent,
  JournalMethods,
  Session,
  Workspace,
} from "./shared/journal";
import type {
  FromWebview,
  HostReach,
  MapTabState,
  TimelineTarget,
  ToWebview,
} from "./shared/messages";
import type { Approval } from "./shared/session";
import { WorkspaceState } from "./state";
import { catchUp, Coalescer } from "./watch";
import { focusOnceReady } from "./window/focus";
import { htmlFor, pageOptions } from "./window/page";
import { showTab, tabsOf } from "./window/tabs";
import { HOST_NOT_RUNNING, hostMessage, hostReach, reachOf } from "./window/reach";

export const MAP_PANEL_VIEW_TYPE = "lemon.mapPanel";
export const MAP_PANEL_COMMANDS = ["lemon.openMap", "lemon.findInMap"] as const;
/** Maximum visible boxes on the map before opening is refused (section 12.8). */
export const MAX_VISIBLE_NODES = MAX_BOXES;

const FLOW_LEVELS: readonly FlowLevel[] = ["cluster", "folder", "module", "file"];
const DECIDE_ACTIONS: readonly DecideAction[] = ["create", "confirm", "replace", "retire"];
const OPEN_TABS = new Set(["map", "changes", "impact", "run"]);
const INDEXING_POLL_MS = 400;
/** How far back the first read of desktop's events goes, as the window's own (section 5.3). */
const DESKTOP_EVENTS = 4000;

export function isFlowLevel(value: unknown): value is FlowLevel {
  return typeof value === "string" && (FLOW_LEVELS as readonly string[]).includes(value);
}

const isStr = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const isNonEmptyStr = (v: unknown, max: number): v is string => isStr(v, max) && v.length > 0;
const isNonNegInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0;

/** Where a link inside a session leads (section 6.4), or null for anything else. */
export function timelineTarget(value: unknown): TimelineTarget | null {
  const { event, episode, request } = (value ?? {}) as Record<string, unknown>;
  if (isNonNegInt(event)) return { event };
  if (isNonNegInt(episode)) return { episode };
  return isNonEmptyStr(request, 200) ? { request } : null;
}

/** Validates an untrusted message from the Project Map tab webview (section 23.3). */
export function parseMapPanelMessage(raw: unknown): FromWebview | null {
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case "ready":
      return { type: "ready" };
    case "mapLevel":
      return isFlowLevel(m.level) ? { type: "mapLevel", level: m.level } : null;
    case "mapOpen":
    case "mapClose":
      if (!isStr(m.host, 200) || !isNonEmptyStr(m.workspace, 200) || !isNonEmptyStr(m.node, 4200)) {
        return null;
      }
      return { type: m.type, host: m.host, workspace: m.workspace, node: m.node };
    case "mapSelect":
      if (!isStr(m.host, 200) || !isNonEmptyStr(m.workspace, 200)) return null;
      if (m.node !== null && !isNonEmptyStr(m.node, 4200)) return null;
      return { type: "mapSelect", host: m.host, workspace: m.workspace, node: m.node };
    case "mapOptions": {
      const out: Extract<FromWebview, { type: "mapOptions" }> = { type: "mapOptions" };
      if (m.path !== undefined) {
        if (typeof m.path !== "boolean") return null;
        out.path = m.path;
      }
      if (m.checks !== undefined) {
        if (typeof m.checks !== "boolean") return null;
        out.checks = m.checks;
      }
      if (m.decisions !== undefined) {
        if (typeof m.decisions !== "boolean") return null;
        out.decisions = m.decisions;
      }
      if (m.external !== undefined) {
        if (typeof m.external !== "boolean") return null;
        out.external = m.external;
      }
      if (m.typeOnly !== undefined) {
        if (typeof m.typeOnly !== "boolean") return null;
        out.typeOnly = m.typeOnly;
      }
      if (m.activity !== undefined) {
        if (!isMapActivity(m.activity)) return null;
        out.activity = m.activity;
      }
      return out;
    }
    case "mapFind":
      if (!isStr(m.host, 200) || !isNonEmptyStr(m.workspace, 200) || !isStr(m.query, 500)) {
        return null;
      }
      return { type: "mapFind", host: m.host, workspace: m.workspace, query: m.query };
    case "mapRefresh":
      if (!isStr(m.host, 200) || !isNonEmptyStr(m.workspace, 200)) return null;
      return { type: "mapRefresh", host: m.host, workspace: m.workspace };
    case "mapEditExclude":
      return { type: "mapEditExclude" };
    case "openFile":
      if (
        !isStr(m.host, 200) ||
        !isNonEmptyStr(m.workspace, 200) ||
        !isStr(m.tree, 1000) ||
        !isNonEmptyStr(m.path, 1000)
      ) {
        return null;
      }
      if (m.line !== undefined && !isNonNegInt(m.line)) return null;
      return {
        type: "openFile",
        host: m.host,
        workspace: m.workspace,
        tree: m.tree,
        path: m.path,
        ...(m.line !== undefined ? { line: m.line } : {}),
      };
    case "showDiff":
      if (!isStr(m.host, 200) || !isNonEmptyStr(m.workspace, 200) || !isNonNegInt(m.version)) {
        return null;
      }
      return { type: "showDiff", host: m.host, workspace: m.workspace, version: m.version };
    case "openTab": {
      if (
        typeof m.tab !== "string" ||
        !OPEN_TABS.has(m.tab) ||
        !isStr(m.host, 200) ||
        !isNonEmptyStr(m.workspace, 200)
      ) {
        return null;
      }
      const tab = m.tab as "map" | "changes" | "impact" | "run";
      const out: Extract<FromWebview, { type: "openTab" }> = {
        type: "openTab",
        tab,
        host: m.host,
        workspace: m.workspace,
      };
      if (m.node !== undefined) {
        if (!isNonEmptyStr(m.node, 4200)) return null;
        out.node = m.node;
      }
      if (m.paths !== undefined) {
        if (
          !Array.isArray(m.paths) ||
          m.paths.length > 1000 ||
          !m.paths.every((p) => isNonEmptyStr(p, 1000))
        ) {
          return null;
        }
        out.paths = m.paths;
      }
      if (m.symbols !== undefined) {
        if (
          !Array.isArray(m.symbols) ||
          m.symbols.length > 100 ||
          !m.symbols.every((s) => isNonEmptyStr(s, 200))
        ) {
          return null;
        }
        out.symbols = m.symbols;
      }
      if (m.scope !== undefined && typeof m.scope === "object" && m.scope !== null) {
        out.scope = m.scope as Extract<FromWebview, { type: "openTab" }>["scope"];
      }
      if (m.run !== undefined) {
        if (!isNonEmptyStr(m.run, 200)) return null;
        out.run = m.run;
      }
      return out;
    }
    case "revertPreview":
      if (
        !isStr(m.host, 200) ||
        !isNonEmptyStr(m.workspace, 200) ||
        typeof m.target !== "object" ||
        m.target === null
      ) {
        return null;
      }
      return {
        type: "revertPreview",
        host: m.host,
        workspace: m.workspace,
        target: m.target as RevertTarget,
      };
    case "runTests":
      if (
        !isStr(m.host, 200) ||
        !isNonEmptyStr(m.workspace, 200) ||
        !Array.isArray(m.commands) ||
        m.commands.length === 0 ||
        m.commands.length > 20 ||
        !m.commands.every((c) => isNonEmptyStr(c, 1000))
      ) {
        return null;
      }
      return { type: "runTests", host: m.host, workspace: m.workspace, commands: m.commands };
    case "reveal":
      if (!isNonEmptyStr(m.workspace, 200) || !isStr(m.path, 1000)) return null;
      return { type: "reveal", workspace: m.workspace, path: m.path };
    case "decide":
      if (
        !isStr(m.host, 200) ||
        !isNonEmptyStr(m.workspace, 200) ||
        typeof m.action !== "string" ||
        !(DECIDE_ACTIONS as readonly string[]).includes(m.action)
      ) {
        return null;
      }
      if (m.id !== undefined && !isNonNegInt(m.id)) return null;
      return {
        type: "decide",
        host: m.host,
        workspace: m.workspace,
        action: m.action as DecideAction,
        ...(m.id !== undefined ? { id: m.id } : {}),
        ...(isStr(m.key, 200) ? { key: m.key } : {}),
        ...(isStr(m.value, 2000) ? { value: m.value } : {}),
        ...(isStr(m.rationale, 2000) ? { rationale: m.rationale } : {}),
      };
    case "select":
      if (!isStr(m.host, 200)) return null;
      if (m.session !== null && !isNonNegInt(m.session)) return null;
      if (m.target !== undefined && !timelineTarget(m.target)) return null;
      return {
        type: "select",
        host: m.host,
        session: m.session,
        ...(m.target === undefined ? {} : { target: timelineTarget(m.target)! }),
      };
    case "command":
      if (!isNonEmptyStr(m.command, 200) || !m.command.startsWith("lemon.")) return null;
      return { type: "command", command: m.command };
    default:
      return null;
  }
}

/** Counts visible (non-open-container) boxes in a FlowGraph. */
export function visibleBoxCount(graph: FlowGraph): number {
  return graph.nodes.filter((n) => !n.open).length;
}

/** Resolves a workspace-relative path safely inside `root`, or returns null if it escapes. */
export function safeWorkspacePath(
  root: string,
  relPath: string,
  platform: Platform,
): string | null {
  if (relPath === "") return root;
  if (relPath.includes("\0")) return null;
  const paths = platform === "win32" ? win32 : posix;
  const full = paths.isAbsolute(relPath) ? relPath : paths.resolve(root, relPath);
  return relativeInside(root, full, platform) === null ? null : full;
}

/** What `MapPanelController` needs from the extension; unit tests supply fakes. */
export interface MapPanelEnv {
  readonly host: string;
  readonly workspace: string;
  platform: Platform;
  workspaceRecord(): Workspace | null;
  /** The VS Code workspace folder path (always passed as `folder` to every `flow.*` call). */
  folder(): string;
  /** The top of the checkout that folder is in: the paths of the map start here. */
  top(): string;
  /** The tree of that checkout, as the journal names it; "" (and without it) for the main one. */
  tree?(): string;
  unavailable(): Coded | null;
  /** This computer's host while it does not answer (section 6.10); undefined while it does. */
  reach?(): HostReach | undefined;
  /** Why desktop cannot be asked now (section 15.4); null while it can, and for this computer. */
  away?(): Coded | null;
  init(): Extract<ToWebview, { type: "init" }>;
  /** `wanted` is asked when its turn comes: a graph the tab moved on from is not read then. */
  graph(
    params: {
      workspace: string;
      folder: string;
      level: FlowLevel;
      open: string[];
      external: boolean;
      typeOnly: boolean;
      activity: MapActivity;
    },
    wanted?: () => boolean,
  ): Promise<FlowGraph>;
  node(params: { workspace: string; folder: string; node: string }): Promise<FlowNodeResult>;
  find(params: { workspace: string; folder: string; query: string; limit: number }): Promise<{
    matches: { node: string; path: string; symbol: string | null; line: number | null }[];
  }>;
  refresh(params: {
    workspace: string;
    folder: string;
  }): Promise<{ revision: number; changed: number; ms: number }>;
  status(params: { workspace: string; folder: string }): Promise<{
    revision: number;
    files: number;
    generated: number;
    indexing: { done: number; total: number } | null;
  }>;
  journalData(): Promise<{
    sessions: Session[];
    episodes: Episode[];
    events: JournalEvent[];
    decisions: Decision[];
    approvals: Approval[];
    runs: CodeRun[];
  }>;
  /** The journal state the window holds now, merged by the watch loop (section 5.2): no host call. */
  journalLocal(): {
    sessions: Session[];
    episodes: Episode[];
    events: JournalEvent[];
    decisions: Decision[];
  };
  /** The session whose agent path the map draws; without it, the newest one of the workspace. */
  selectedSession?(): number | null;
  post(message: ToWebview): PromiseLike<unknown>;
  openFile(tree: string, path: string, line?: number): PromiseLike<unknown>;
  showDiff(version: number): PromiseLike<unknown>;
  reveal(path: string): PromiseLike<unknown>;
  /** Where `reveal` shows a path of this computer. */
  revealsIn?(path: string): "explorer" | "system";
  openTab(message: Extract<FromWebview, { type: "openTab" }>): PromiseLike<unknown>;
  revertPreview(target: RevertTarget): PromiseLike<unknown>;
  runTests(commands: string[]): PromiseLike<unknown>;
  decide(message: Extract<FromWebview, { type: "decide" }>): PromiseLike<unknown>;
  selectSession(session: number | null, target?: TimelineTarget): PromiseLike<unknown>;
  editExclude(): PromiseLike<unknown>;
  runCommand(command: string): PromiseLike<unknown>;
  now(): number;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

export interface MapPanelOptions {
  level?: FlowLevel;
  node?: string | null;
  open?: string[];
  activity?: MapActivity;
  toggles?: MapTabState["toggles"];
  external?: boolean;
  typeOnly?: boolean;
}

/** Pure controller of one Project Map editor tab (docs/extension.md sections 12.8 and 23). */
export class MapPanelController {
  ready = false;
  level: FlowLevel;
  readonly open = new Set<string>();
  selected: string | null = null;
  toggles = { path: true, checks: true, decisions: true };
  external = false;
  typeOnly = true;
  activity: MapActivity = "hour";
  find: MapTabState["find"] = null;
  notice: Coded | null = null;
  /** The last `state` or `unavailable` message sent to the webview, for tests. */
  last: ToWebview | null = null;

  private rev = 0;
  /**
   * Raised by every change of what the tab shows (selection, level, open boxes, options, Find,
   * notice). A build that started before a change is not posted: the build after it is.
   */
  private version = 0;
  /** Raised by every selection; a slower `flow.node` of an older selection is dropped. */
  private selectToken = 0;
  /** A node was chosen before the webview was ready (a restored tab, `lemon.openMap` on a node). */
  private revealPending = false;
  /** `push` calls so far, and the newest call that a posted build covers. */
  private requested = 0;
  private covered = 0;
  /** Each `push` waiting for the build that covers it: it resolves once that build is posted. */
  private waiters: { upTo: number; resolve: () => void }[] = [];
  /** The `version` the posted state shows; overlays are drawn again on it only while it is current. */
  private postedVersion = -1;
  /** Pending approvals and Runs of the newest build, for overlays drawn between builds. */
  private extras: { approvals: Approval[]; runs: CodeRun[] } = { approvals: [], runs: [] };
  /** The graph a caller already fetched for the next build. */
  private prefetched: FlowGraph | undefined;
  private draining: Promise<void> | null = null;
  private lastGraph: FlowGraph | null = null;
  private lastNode: FlowNodeResult | null = null;
  private levelChosen = false;
  private indexTimer: unknown = null;
  /** Draws the overlays again when the oldest `now` ring leaves its 10 s. */
  private ringTimer: unknown = null;
  private disposed = false;

  constructor(
    private readonly env: MapPanelEnv,
    initial: MapPanelOptions = {},
  ) {
    this.level = initial.level ?? "module";
    if (initial.level) this.levelChosen = true;
    for (const id of initial.open ?? []) this.open.add(id);
    if (initial.node) {
      this.selected = initial.node;
      this.revealPending = true;
    }
    if (initial.activity) this.activity = initial.activity;
    if (initial.toggles) this.toggles = { ...initial.toggles };
    if (initial.external !== undefined) this.external = initial.external;
    if (initial.typeOnly !== undefined) this.typeOnly = initial.typeOnly;
  }

  /** What the map shows, for another page to open as this one is (`Open in tab`). */
  view(): MapPanelOptions {
    return {
      level: this.level,
      open: [...this.open],
      node: this.selected,
      activity: this.activity,
      toggles: { ...this.toggles },
      external: this.external,
      typeOnly: this.typeOnly,
    };
  }

  /** Shows what another page showed: its level, open boxes, marks and selection. */
  async showView(view: MapPanelOptions): Promise<void> {
    if (view.level) {
      this.level = view.level;
      this.levelChosen = true;
    }
    if (view.open) {
      this.open.clear();
      for (const id of view.open) this.open.add(id);
    }
    if (view.activity) this.activity = view.activity;
    if (view.toggles) this.toggles = { ...view.toggles };
    if (view.external !== undefined) this.external = view.external;
    if (view.typeOnly !== undefined) this.typeOnly = view.typeOnly;
    this.changed();
    if (view.node) await this.focusNode(view.node);
    else await this.selectNode(null);
  }

  /** Serialized presentation state for panel restoration (section 6.1). */
  snapshot() {
    return {
      workspace: this.env.workspace,
      folder: this.env.folder(),
      level: this.level,
      open: [...this.open],
      selected: this.selected,
      activity: this.activity,
    };
  }

  async receive(raw: unknown): Promise<void> {
    const message = parseMapPanelMessage(raw);
    if (!message || this.disposed) return;
    switch (message.type) {
      case "ready":
        this.ready = true;
        await this.sendInit();
        // A selection made through the tab is already shown: a repeated `ready` only resends it.
        if (this.selected !== null && this.revealPending) await this.selectNode(this.selected);
        else await this.push();
        return;
      case "mapLevel":
        this.level = message.level;
        this.levelChosen = true;
        this.open.clear();
        this.notice = null;
        this.changed();
        await this.push();
        return;
      case "mapOpen":
        await this.openBox(message.node);
        return;
      case "mapClose":
        this.open.delete(message.node);
        this.notice = null;
        this.changed();
        await this.push();
        return;
      case "mapSelect":
        await this.selectNode(message.node);
        return;
      case "mapOptions":
        if (message.path !== undefined) this.toggles = { ...this.toggles, path: message.path };
        if (message.checks !== undefined)
          this.toggles = { ...this.toggles, checks: message.checks };
        if (message.decisions !== undefined)
          this.toggles = { ...this.toggles, decisions: message.decisions };
        if (message.external !== undefined) this.external = message.external;
        if (message.typeOnly !== undefined) this.typeOnly = message.typeOnly;
        if (message.activity !== undefined && isMapActivity(message.activity)) {
          this.activity = message.activity;
        }
        this.changed();
        await this.push();
        return;
      case "mapFind":
        await this.runFind(message.query);
        return;
      case "mapRefresh":
        await this.runRefresh();
        return;
      case "mapEditExclude":
        await this.env.editExclude();
        return;
      case "openFile":
        await this.env.openFile(message.tree, message.path, message.line);
        return;
      case "showDiff":
        await this.env.showDiff(message.version);
        return;
      case "reveal": {
        // A folder of desktop is not on this computer: the tab says so.
        if (this.env.host !== "local") {
          await this.env.reveal(message.path);
          return;
        }
        const full = safeWorkspacePath(this.env.top(), message.path, this.env.platform);
        if (full !== null) await this.env.reveal(full);
        return;
      }
      case "openTab":
        await this.env.openTab(message);
        return;
      case "revertPreview":
        await this.env.revertPreview(message.target);
        return;
      case "runTests":
        await this.env.runTests(message.commands);
        return;
      case "decide":
        await this.env.decide(message);
        await this.push();
        return;
      case "select":
        await this.env.selectSession(message.session, message.target);
        return;
      case "command":
        if (message.command === "lemon.refresh") {
          await this.runRefresh();
        } else {
          await this.env.runCommand(message.command);
        }
        return;
      default:
        return;
    }
  }

  /** Focuses a specific node (e.g., from sidebar click or Find), opening closed ancestors. */
  async focusNode(node: string): Promise<void> {
    if (!this.ready) {
      this.selected = node;
      this.revealPending = true;
      this.changed();
      return;
    }
    await this.selectNode(node);
    await this.env.post({ type: "focus", target: { node } });
  }

  async sendFindKey(): Promise<void> {
    if (!this.ready || this.disposed) return;
    await this.env.post({ type: "key", command: "find" });
  }

  async languageChanged(): Promise<void> {
    if (!this.ready || this.disposed) return;
    await this.sendInit();
  }

  private changed(): void {
    this.version += 1;
  }

  private async sendInit(): Promise<void> {
    await this.env.post(this.env.init());
  }

  private async openBox(node: string): Promise<void> {
    const prevOpen = new Set(this.open);
    this.open.add(node);
    this.notice = null;
    this.changed();
    const version = this.version;
    const folder = this.env.folder();
    try {
      const candidate = await this.env.graph(
        {
          workspace: this.env.workspace,
          folder,
          level: this.level,
          open: [...this.open],
          external: this.external,
          typeOnly: this.typeOnly,
          ...this.activityWindow(),
        },
        () => this.version === version && !this.disposed,
      );
      // The tab changed while the graph was read: build from what it shows now.
      if (this.version !== version) {
        await this.push();
        return;
      }
      if (visibleBoxCount(candidate) > MAX_VISIBLE_NODES) {
        this.open.clear();
        for (const id of prevOpen) this.open.add(id);
        const parts = candidate.nodes.filter((n) => n.parent === node).length;
        this.notice = limitNotice(candidate, node, visibleBoxCount(candidate), parts);
        this.changed();
        await this.push();
        return;
      }
      this.lastGraph = candidate;
      await this.push(candidate);
    } catch {
      if (this.version === version) {
        this.open.clear();
        for (const id of prevOpen) this.open.add(id);
        this.changed();
      }
      await this.push();
    }
  }

  private async selectNode(node: string | null): Promise<void> {
    const token = ++this.selectToken;
    this.selected = node;
    this.revealPending = false;
    this.notice = null;
    this.changed();
    if (node === null) {
      this.lastNode = null;
      await this.push();
      return;
    }
    // A newer selection took over while this one read the host: wait for the state that shows it.
    const superseded = () => this.selectToken !== token || this.disposed;
    const folder = this.env.folder();
    try {
      const detail = await this.env.node({ workspace: this.env.workspace, folder, node });
      if (superseded()) return await this.push();
      this.lastNode = detail;
      // If the selected node is inside a closed cluster, folder, or module (e.g. chosen from Find),
      // walk its parents upward and open every container on the path to it (section 12.6, P14).
      const visible = this.lastGraph?.nodes.some((n) => n.id === node && !n.open) ?? false;
      if (!visible) {
        const ancestors = await this.collectAncestors(detail.node.parent, folder);
        if (superseded()) return await this.push();
        if (ancestors.length > 0) {
          const prevOpen = new Set(this.open);
          for (const a of ancestors) this.open.add(a);
          this.changed();
          const version = this.version;
          const candidate = await this.env.graph(
            {
              workspace: this.env.workspace,
              folder,
              level: this.level,
              open: [...this.open],
              external: this.external,
              typeOnly: this.typeOnly,
              ...this.activityWindow(),
            },
            () => this.version === version && !superseded(),
          );
          if (superseded() || this.version !== version) return await this.push();
          if (visibleBoxCount(candidate) > MAX_VISIBLE_NODES) {
            this.open.clear();
            for (const id of prevOpen) this.open.add(id);
            this.notice = foundNotice(candidate, node, visibleBoxCount(candidate));
            this.changed();
          } else {
            this.lastGraph = candidate;
            await this.push(candidate);
            return;
          }
        }
      }
      await this.push();
    } catch {
      if (!superseded()) this.lastNode = null;
      await this.push();
    }
  }

  /**
   * The activity window as `flow.graph` takes it. `today` starts at midnight on the person's
   * clock, also on the map of a host in another time zone (section 12.7). It goes only with
   * `today`: a host from before the parameter refuses a request that has it.
   */
  private activityWindow(): { activity: MapActivity; today?: number } {
    return this.activity === "today"
      ? { activity: "today", today: activityCutoff("today", this.env.now()) }
      : { activity: this.activity };
  }

  private async collectAncestors(parent: string | null, folder: string): Promise<string[]> {
    const out: string[] = [];
    const seen = new Set<string>();
    let cur = parent;
    while (cur && !seen.has(cur) && out.length < 8) {
      seen.add(cur);
      if (cur.startsWith("m:") || cur.startsWith("d:") || cur.startsWith("c:")) {
        out.push(cur);
      }
      try {
        const res = await this.env.node({ workspace: this.env.workspace, folder, node: cur });
        cur = res.node.parent;
      } catch {
        break;
      }
    }
    return out;
  }

  private async runFind(query: string): Promise<void> {
    const trimmed = query.trim();
    if (trimmed === "") {
      this.find = null;
      this.changed();
      await this.push();
      return;
    }
    try {
      const result = await this.env.find({
        workspace: this.env.workspace,
        folder: this.env.folder(),
        query: trimmed,
        limit: 30,
      });
      this.find = { query, matches: result.matches };
    } catch {
      this.find = { query, matches: [] };
    }
    this.changed();
    await this.push();
  }

  private async runRefresh(): Promise<void> {
    try {
      await this.env.refresh({ workspace: this.env.workspace, folder: this.env.folder() });
    } catch {
      // push() below surfaces any host error cleanly.
    }
    this.notice = null;
    this.changed();
    await this.push();
  }

  /**
   * Rebuilds and sends the full `MapTabState`, one build at a time. It resolves once a build that
   * started after this call has been posted, so the state that the caller's change produced is
   * the one on screen and in `last` (a call made while another build runs used to return at once,
   * and `last` was still the state before the change).
   */
  async push(prefetched?: FlowGraph): Promise<void> {
    if (!this.ready || this.disposed) return;
    const mine = ++this.requested;
    this.prefetched = prefetched;
    // Resolved by the build that covers this call, not by the end of the loop: while the journal
    // keeps changing the loop keeps building, and a caller waiting for it to stop waited for ever.
    const covered = new Promise<void>((resolve) => this.waiters.push({ upTo: mine, resolve }));
    this.kick();
    await covered;
  }

  /**
   * A merge of section 5.2 reached the journal state the window holds. The overlays are drawn
   * again at once from that state on the graph shown, without a host call, and then the graph is
   * read again (section 12.7: overlays on every merge, the layout from the host).
   */
  merged(): void {
    if (!this.ready || this.disposed) return;
    this.repaint();
    void this.push();
  }

  /** The folder of the checkout drawn, on the computer it is on: desktop's is its workspace. */
  private checkout(): string {
    return this.env.top() || (this.env.workspaceRecord()?.root ?? "");
  }

  /** Posts the shown state with overlays computed now from the window's journal state. */
  private repaint(): void {
    const last = this.last;
    if (last?.type !== "state" || this.postedVersion !== this.version) return;
    const shown = last.state as MapTabState;
    if (!shown.graph || shown.graph.nodes.length === 0 || shown.graph.indexing !== null) return;
    const now = this.env.now();
    const overlays = computeOverlays({
      graph: shown.graph,
      now,
      activity: this.activity,
      ...this.env.journalLocal(),
      approvals: this.extras.approvals,
      runs: this.extras.runs,
      selectedSession: this.env.selectedSession?.() ?? null,
      tree: this.env.tree?.() ?? "",
      top: this.checkout(),
    });
    const message: ToWebview = {
      type: "state",
      rev: ++this.rev,
      state: { ...shown, now, overlays },
    };
    this.last = message;
    void Promise.resolve(this.env.post(message)).catch(() => undefined);
    this.armRings();
  }

  /** Repaints when the oldest `now` ring of the shown state leaves its 10 s (section 12.7). */
  private armRings(): void {
    if (this.ringTimer !== null) this.env.clearTimer(this.ringTimer);
    this.ringTimer = null;
    if (this.disposed || this.last?.type !== "state") return;
    const drawn = (this.last.state as MapTabState).now;
    const hold = overlaysHold(this.env.journalLocal().events, drawn, this.env.now());
    if (hold === null) return;
    this.ringTimer = this.env.setTimer(() => {
      this.ringTimer = null;
      this.repaint();
    }, hold);
  }

  /** Starts the one build loop unless it runs; a push that came as it ended starts it again. */
  private kick(): void {
    if (this.draining || this.disposed) return;
    this.draining = this.drain().finally(() => {
      this.draining = null;
      if (this.disposed) this.release();
      else if (this.covered < this.requested) this.kick();
    });
  }

  /** Resolves the pushes the posted builds cover (every one once the tab is gone). */
  private release(): void {
    const upTo = this.disposed ? Number.POSITIVE_INFINITY : this.covered;
    const waiting: { upTo: number; resolve: () => void }[] = [];
    for (const w of this.waiters) {
      if (w.upTo <= upTo) w.resolve();
      else waiting.push(w);
    }
    this.waiters = waiting;
  }

  private async drain(): Promise<void> {
    while (this.covered < this.requested && !this.disposed) {
      const covers = this.requested;
      const version = this.version;
      const prefetched = this.prefetched;
      this.prefetched = undefined;
      let message: ToWebview;
      try {
        message = await this.build(prefetched);
      } catch (error) {
        message = {
          type: "unavailable",
          reason: {
            code: "map.unavailable.loadFailed",
            args: {},
            text: error instanceof Error ? error.message : "The Project Map could not be loaded.",
          },
        };
      }
      if (this.disposed) return;
      // The tab changed while this build read the host: its message is already out of date.
      if (this.version !== version) continue;
      this.last = message;
      this.postedVersion = version;
      try {
        await this.env.post(message);
      } catch {
        // A panel closing as the message goes: dispose() releases the waiting pushes.
      }
      this.covered = Math.max(this.covered, covers);
      this.release();
      this.armRings();
    }
  }

  private async build(prefetched?: FlowGraph): Promise<ToWebview> {
    // The host does not answer: the map drawn last stays, as not current, under the host notice;
    // a tab that drew none shows the notice alone (section 6.10).
    const reach = this.env.reach?.();
    if (reach)
      return this.kept({ reach }) ?? { type: "unavailable", reason: HOST_NOT_RUNNING, reach };
    // While desktop's link is down its map stays the same way, under one sentence (section 15.4).
    const away = this.env.away?.();
    if (away)
      return this.kept({ notice: away, linkDown: true }) ?? { type: "unavailable", reason: away };
    const reason = this.env.unavailable();
    if (reason !== null) {
      this.clearIndexTimer();
      return { type: "unavailable", reason };
    }
    const ws = this.env.workspaceRecord();
    if (!ws) {
      this.clearIndexTimer();
      return {
        type: "unavailable",
        reason: {
          code: "map.unavailable.noWorkspace",
          args: {},
          text: "No workspace folder is open.",
        },
      };
    }
    const folder = this.env.folder();
    // The loop builds again when the tab changed meanwhile.
    const version = this.version;
    const wanted = () => this.version === version && !this.disposed;
    try {
      let graph =
        prefetched ??
        (await this.env.graph(
          {
            workspace: ws.id,
            folder,
            level: this.level,
            open: [...this.open],
            external: this.external,
            typeOnly: this.typeOnly,
            ...this.activityWindow(),
          },
          wanted,
        ));

      // For a clustered workspace, default the initial top level to clusters (section 12.6).
      if (!this.levelChosen && graph.clusters.length > 0 && graph.level !== "cluster") {
        this.level = "cluster";
        this.levelChosen = true;
        graph = await this.env.graph(
          {
            workspace: ws.id,
            folder,
            level: "cluster",
            open: [...this.open],
            external: this.external,
            typeOnly: this.typeOnly,
            ...this.activityWindow(),
          },
          wanted,
        );
      }

      this.lastGraph = graph;
      if (graph.indexing !== null) this.scheduleIndexPoll();
      else this.clearIndexTimer();

      const data = await this.env.journalData();
      this.extras = { approvals: data.approvals, runs: data.runs };
      // The time of the drawing, not of the question: the host may take a while to answer.
      const now = this.env.now();
      const overlays =
        graph.nodes.length > 0
          ? computeOverlays({
              graph,
              now,
              activity: this.activity,
              sessions: data.sessions,
              episodes: data.episodes,
              events: data.events,
              decisions: data.decisions,
              approvals: data.approvals,
              runs: data.runs,
              selectedSession: this.env.selectedSession?.() ?? null,
              tree: this.env.tree?.() ?? "",
              top: this.checkout(),
            })
          : emptyOverlays();

      let node: FlowNodeResult | null = null;
      if (this.selected && graph.indexing === null) {
        try {
          node = await this.env.node({ workspace: ws.id, folder, node: this.selected });
          this.lastNode = node;
        } catch {
          node = this.lastNode?.node.id === this.selected ? this.lastNode : null;
        }
      }

      const state: MapTabState = {
        now,
        host: this.env.host,
        workspace: ws,
        graph,
        overlays,
        selected: this.selected,
        node,
        toggles: { ...this.toggles },
        activity: this.activity,
        find: this.find,
        notice: this.notice,
      };
      const shown = node && safeWorkspacePath(this.env.top(), node.node.path, this.env.platform);
      if (shown) state.revealsIn = this.env.revealsIn?.(shown);
      return { type: "state", rev: ++this.rev, state };
    } catch (error) {
      // The link dropped under the build.
      const lost = this.env.away?.();
      if (lost)
        return this.kept({ notice: lost, linkDown: true }) ?? { type: "unavailable", reason: lost };
      this.clearIndexTimer();
      const reason = mapFailure(error, "The Project Map could not be loaded.");
      return { type: "unavailable", reason };
    }
  }

  /** The map drawn last, with what says that it is not current; null when the tab drew none. */
  private kept(why: Pick<MapTabState, "reach" | "notice" | "linkDown">): ToWebview | null {
    this.clearIndexTimer();
    const shown = this.last?.type === "state" ? (this.last.state as MapTabState) : null;
    if (!shown?.graph || shown.graph.nodes.length === 0) return null;
    return { type: "state", rev: ++this.rev, state: { ...shown, ...why } };
  }

  private scheduleIndexPoll(): void {
    if (this.indexTimer !== null || this.disposed) return;
    this.indexTimer = this.env.setTimer(() => {
      this.indexTimer = null;
      if (!this.ready || this.disposed) return;
      void (async () => {
        try {
          const st = await this.env.status({
            workspace: this.env.workspace,
            folder: this.env.folder(),
          });
          if (st.indexing === null || st.indexing.done > 0) await this.push();
          else this.scheduleIndexPoll();
        } catch {
          await this.push();
        }
      })();
    }, INDEXING_POLL_MS);
  }

  private clearIndexTimer(): void {
    if (this.indexTimer !== null) {
      this.env.clearTimer(this.indexTimer);
      this.indexTimer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearIndexTimer();
    if (this.ringTimer !== null) this.env.clearTimer(this.ringTimer);
    this.ringTimer = null;
    this.release();
  }
}

/**
 * What desktop's journal holds of one workspace, for the overlays of its map: complete lists at the
 * first read, then the pages desktop committed since, as ./service.ts reads this computer's.
 */
class DesktopJournal {
  private readonly state: WorkspaceState;
  private loaded = false;
  private reading: Promise<void> | null = null;

  constructor(private readonly workspace: string) {
    this.state = new WorkspaceState({ name: workspace, path: "", uri: vscode.Uri.file("/") });
  }

  /** What was read last, with the window's name for desktop: no call. */
  held(): ReturnType<MapPanelEnv["journalLocal"]> {
    return {
      sessions: this.state.sessionList().map((session) => ({ ...session, host: REMOTE_HOST })),
      episodes: this.state.episodeList(),
      events: this.state.events,
      decisions: this.state.decisionList(),
    };
  }

  /** Reads what desktop committed since the last read. */
  read(lemon: Lemon): Promise<void> {
    this.reading ??= this.catchUp(lemon).finally(() => (this.reading = null));
    return this.reading;
  }

  private async catchUp(lemon: Lemon): Promise<void> {
    const { state, workspace } = this;
    const call = <M extends keyof JournalMethods>(method: M, params: JournalMethods[M]["params"]) =>
      hostCall<JournalMethods[M]["result"]>(lemon, REMOTE_HOST, method, { ...params });
    if (!this.loaded) {
      const [status, sessions, episodes, decisions] = await Promise.all([
        call("journal.status", {}),
        call("journal.sessions", { workspace, limit: 500 }),
        call("journal.episodes", { workspace, limit: 500 }),
        call("journal.decisions", { workspace }),
      ]);
      state.load(sessions.sessions, episodes.episodes, decisions.decisions);
      state.after = Math.max(0, status.seq - DESKTOP_EVENTS);
      this.loaded = true;
    }
    await catchUp(
      { since: (id, after, limit) => call("journal.since", { workspace: id, after, limit }) },
      [{ id: workspace, last: () => state.after, apply: (page) => void state.apply(page, false) }],
    );
  }

  dispose(): void {
    this.state.dispose();
  }
}

export interface OpenMapOptions {
  /** The host whose checkout the map is of: `desktop`, else this computer. */
  host?: string;
  workspace?: string;
  folder?: string;
  node?: string;
  level?: FlowLevel;
  /** What the map page of the session window showed when it moved to the tab. */
  view?: MapPanelOptions;
}

/** The owner of the tabs, for the map page of the session window. */
const OWNERS = new WeakMap<Lemon, MapPanels>();
export const mapPanelsOf = (lemon: Lemon): MapPanels | undefined => OWNERS.get(lemon);

interface PanelEntry {
  host: string;
  workspace: string;
  /** desktop: the link and the newest event of the workspace the tab was last built for. */
  mark: string;
  panel: vscode.WebviewPanel;
  controller: MapPanelController;
  coalescer: Coalescer;
}

/** An ID of a workspace counts per host: two hosts can give the same path the same ID. */
const tabKey = (workspace: string, host: string) => `${host}:${workspace}`;

/**
 * What a map of desktop is built from, as one value: `onDidChangeRemote` fires on every wait the
 * watch ends, and the map is read again only when its own workspace or the link changed.
 */
function desktopMark(workspace: string): string {
  const remote = activeRemote();
  if (!remote) return "";
  const known = remote.workspace(workspace) !== undefined || remote.watch.waiting;
  return `${remote.link.state}:${remote.watch.lastOf[workspace] ?? 0}:${known}`;
}

/** Manages the `Project Map` editor tabs (one per host and workspace) and their serializer. */
export class MapPanels implements vscode.Disposable {
  private readonly panels = new Map<string, PanelEntry>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private allowedCommands: Set<string>;

  constructor(private readonly lemon: Lemon) {
    OWNERS.set(lemon, this);
    const contributed =
      (
        lemon.context.extension?.packageJSON as {
          contributes?: { commands?: { command: string }[] };
        }
      )?.contributes?.commands ?? [];
    this.allowedCommands = new Set(
      contributed.map((c) => c.command).filter((id) => id.startsWith("lemon.")),
    );

    const langChange = lemon.l10n.onDidChange(() => {
      for (const entry of this.panels.values()) {
        entry.panel.title = this.titleFor(entry.workspace, entry.host);
        void entry.controller.languageChanged();
      }
    });
    const pokeLocal = () => {
      for (const entry of this.panels.values()) if (!onDesktop(entry.host)) entry.coalescer.poke();
    };
    this.subscriptions.push(
      new vscode.Disposable(() => langChange.dispose()),
      lemon.service.onDidChange(pokeLocal),
      hostReach(lemon).onDidChange(pokeLocal),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("lemon.map.exclude")) pokeLocal();
      }),
      // desktop's maps follow the watch of desktop (section 15.4).
      onDidChangeRemote(() => {
        for (const entry of this.panels.values()) {
          if (!onDesktop(entry.host)) continue;
          const mark = desktopMark(entry.workspace);
          if (mark === entry.mark) continue;
          entry.mark = mark;
          entry.coalescer.poke();
        }
      }),
    );
  }

  has(workspace: string, host = "local"): boolean {
    return this.panels.has(tabKey(workspace, host));
  }

  currentWorkspace(): string | null {
    return pickWorkspaceState(this.lemon)?.id ?? null;
  }

  private titleFor(workspace: string, host = "local"): string {
    if (onDesktop(host)) {
      const { l10n } = this.lemon;
      const remote = activeRemote();
      const name = remote?.workspace(workspace)?.name;
      const title =
        name && remote.workspaces().length > 1
          ? l10n.t("map.panelTitleWorkspace", { name })
          : l10n.t("map.panelTitle");
      return hostTitle(this.lemon, host, title);
    }
    const many = this.lemon.service.stateList().length > 1;
    const state = this.lemon.service.stateByWorkspace(workspace);
    if (many && state) {
      return this.lemon.l10n.t("map.panelTitleWorkspace", { name: state.folder.name });
    }
    return this.lemon.l10n.t("map.panelTitle");
  }

  /** Opens or reveals the Project Map tab for `options.workspace` (default: current workspace). */
  open(options: OpenMapOptions = {}): boolean {
    const host = onDesktop(options.host) ? REMOTE_HOST : "local";
    const workspace = options.workspace ?? (onDesktop(host) ? undefined : this.currentWorkspace());
    if (!workspace) return false;
    const existing = this.panels.get(tabKey(workspace, host));
    if (existing) {
      existing.panel.reveal(undefined, false);
      if (options.view) void existing.controller.showView(options.view);
      if (options.level) {
        void existing.controller.receive({ type: "mapLevel", level: options.level });
      }
      if (options.node) {
        void existing.controller.focusNode(options.node);
      }
      return true;
    }
    const known = onDesktop(host)
      ? activeRemote()?.workspace(workspace)
      : this.lemon.service.stateByWorkspace(workspace);
    if (!known) return false;
    const title = this.titleFor(workspace, host);
    const create = () => {
      const panel = vscode.window.createWebviewPanel(
        MAP_PANEL_VIEW_TYPE,
        title,
        { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
        { ...pageOptions(this.lemon.context.extensionUri), retainContextWhenHidden: true },
      );
      focusOnceReady(panel);
      this.adopt(
        panel,
        workspace,
        options.view ?? { level: options.level, node: options.node ?? null },
        host,
      );
    };
    // The tab of this map VS Code has not restored since a reload (section 6.1): it is shown, which
    // restores it, and no second one opens beside it. Its title names the workspace and the
    // computer; a title in the language of before is still the one map of a window with one folder
    // and no desktop.
    const tabs = tabsOf(MAP_PANEL_VIEW_TYPE);
    const only =
      !activeRemote() && this.lemon.service.stateList().length === 1 && tabs.length === 1;
    const tab = only ? tabs[0] : tabs.find((item) => item.label === title);
    if (tab) {
      void showTab(tab, () => this.has(workspace, host)).then((shown) => {
        if (!shown) create();
        else if (options.view || options.level || options.node) this.open(options);
      });
    } else create();
    return true;
  }

  /** Adopts a new or VS Code-restored Project Map panel. */
  adopt(
    panel: vscode.WebviewPanel,
    workspace: string,
    initial: MapPanelOptions = {},
    host = "local",
  ): void {
    panel.title = this.titleFor(workspace, host);
    const uri = this.lemon.context.extensionUri;
    panel.iconPath = tabIcon(uri, "map");
    panel.webview.options = pageOptions(uri);
    panel.webview.html = htmlFor(panel.webview, uri, "map", this.lemon.l10n.language);

    const source = this.source(workspace, (message) => panel.webview.postMessage(message), host);
    const controller = new MapPanelController(source.env, initial);
    const coalescer = new Coalescer(() => {
      if (controller.ready && panel.visible) controller.merged();
    });
    const mark = onDesktop(host) ? desktopMark(workspace) : "";
    const entry: PanelEntry = { host, workspace, mark, panel, controller, coalescer };
    const key = tabKey(workspace, host);
    this.panels.set(key, entry);

    panel.webview.onDidReceiveMessage((raw: unknown) => {
      if (!hostMessage(this.lemon, raw)) void controller.receive(raw);
    });
    panel.onDidChangeViewState(() => {
      if (panel.visible && controller.ready) void controller.push();
    });
    panel.onDidDispose(() => {
      coalescer.dispose();
      controller.dispose();
      source.dispose();
      if (this.panels.get(key)?.panel === panel) this.panels.delete(key);
    });
  }

  /** Triggers Find (`Ctrl+F`) in the active Project Map tab. */
  async findInActive(): Promise<void> {
    for (const entry of this.panels.values()) {
      if (entry.panel.active) {
        await entry.controller.sendFindKey();
        return;
      }
    }
    const first = this.panels.values().next().value as PanelEntry | undefined;
    if (first) await first.controller.sendFindKey();
  }

  /** Sends a webview message into a workspace's controller (for tests). */
  async receive(workspace: string, raw: unknown, host = "local"): Promise<void> {
    await this.panels.get(tabKey(workspace, host))?.controller.receive(raw);
  }

  /** Returns the last message posted to a workspace's map tab (for tests). */
  lastMessage(workspace: string, host = "local"): ToWebview | null {
    return this.panels.get(tabKey(workspace, host))?.controller.last ?? null;
  }

  /** Returns the controller of a workspace's map tab (for tests). */
  controllerFor(workspace: string, host = "local"): MapPanelController | undefined {
    return this.panels.get(tabKey(workspace, host))?.controller;
  }

  /**
   * The map of a workspace of desktop (section 15.4): desktop's host builds it from its own
   * checkout, and what the person opens, reverts or decides in it goes to desktop. The rest, from
   * the language to the timers, is as in a map of this computer.
   */
  private desktopEnv(
    workspace: string,
    post: MapPanelEnv["post"],
    journal: DesktopJournal,
  ): MapPanelEnv {
    const { lemon } = this;
    const { l10n } = lemon;
    const host = REMOTE_HOST;
    let record: Workspace | null = null;
    // A folder of this computer means nothing to desktop's host.
    const flow = <M extends keyof FlowMethods>(
      method: M,
      params: FlowMethods[M]["params"],
      timeoutMs: number,
    ) =>
      hostCall<FlowMethods[M]["result"]>(
        lemon,
        host,
        method,
        { ...params, folder: undefined },
        timeoutMs,
      );
    const say = async (key: string) => {
      void notify.info(l10n.t(key));
    };
    return {
      ...this.env(workspace, post, host),
      workspaceRecord: () => (record = activeRemote()?.workspace(workspace) ?? record),
      folder: () => "",
      top: () => "",
      reach: () => undefined,
      away: () => {
        if (!activeRemote())
          return { code: "remote.retry.none", args: {}, text: l10n.t("remote.retry.none") };
        return linkDown(host)
          ? { code: "map.notice.desktopDown", args: {}, text: l10n.t("map.notice.desktopDown") }
          : null;
      },
      unavailable: () => {
        const remote = activeRemote();
        if (remote?.workspace(workspace)) return null;
        return remote?.watch.waiting
          ? { code: "map.unavailable.connecting", args: {}, text: l10n.t("map.connectingHost") }
          : { code: "map.unavailable.noWorkspace", args: {}, text: l10n.t("map.workspaceClosed") };
      },
      graph: (params) => flow("flow.graph", params, 30_000),
      node: (params) => flow("flow.node", params, 15_000),
      find: (params) => flow("flow.find", params, 15_000),
      refresh: (params) => flow("flow.refresh", params, 30_000),
      status: (params) => flow("flow.status", params, 10_000),
      journalData: async () => {
        const [extras] = await Promise.all([
          fetchLiveExtras(activeRemote()?.client() ?? null, workspace),
          journal.read(lemon),
        ]);
        return { ...journal.held(), ...extras };
      },
      journalLocal: () => journal.held(),
      openFile: (tree, path, line) =>
        openWorkspaceFile(lemon.service, l10n, workspace, tree, path, line, host),
      showDiff: async (version) => {
        const content = activeVersions();
        if (content) await openDiff(content, workspace, version, undefined, host);
      },
      // The folder, its settings and its tests are on desktop.
      reveal: () => say("remote.revealOnDesktop"),
      revealsIn: undefined,
      editExclude: () => say("remote.excludeOnDesktop"),
      runTests: () => say("remote.testsOnDesktop"),
      // desktop's times are on desktop's clock.
      now: () => Date.now() + (activeRemote()?.link.clockOffsetMs ?? 0),
    };
  }

  /**
   * What a map of `workspace` on `host` reads and does; `post` is the page it is shown on. A map
   * of desktop reads desktop's journal, which is let go of with the map.
   */
  source(
    workspace: string,
    post: MapPanelEnv["post"],
    host = "local",
  ): { env: MapPanelEnv; dispose(): void } {
    if (!onDesktop(host)) return { env: this.env(workspace, post), dispose: () => undefined };
    const journal = new DesktopJournal(workspace);
    return {
      env: this.desktopEnv(workspace, post, journal),
      dispose: () => journal.dispose(),
    };
  }

  private env(workspace: string, post: MapPanelEnv["post"], host = "local"): MapPanelEnv {
    const { service, l10n, log } = this.lemon;
    const folder = () => service.stateByWorkspace(workspace)?.folder.path ?? "";
    const top = () => {
      const state = service.stateByWorkspace(workspace);
      return state ? topOf(state) : "";
    };
    const revealsIn = (path: string) =>
      vscode.workspace.getWorkspaceFolder(vscode.Uri.file(path)) ? "explorer" : "system";
    const journalLocal = () => {
      const state = service.stateByWorkspace(workspace);
      return {
        sessions: state ? [...state.sessions.values()] : [],
        episodes: state ? state.episodeList() : [],
        events: state ? state.events : [],
        decisions: state ? state.decisionList() : [],
      };
    };

    return {
      host,
      workspace,
      platform: process.platform,
      workspaceRecord: () => service.stateByWorkspace(workspace)?.workspace ?? null,
      folder,
      top,
      tree: () => service.stateByWorkspace(workspace)?.tree ?? "",
      reach: () => reachOf(this.lemon),
      unavailable: () => {
        if (service.status === "unreachable" || service.status === "unsupported") {
          return {
            code: "map.unavailable.unreachable",
            args: {},
            text: service.reason || l10n.t("map.hostUnreachable"),
          };
        }
        if (!service.stateByWorkspace(workspace)) {
          return {
            code: "map.unavailable.noWorkspace",
            args: {},
            text: l10n.t("map.workspaceClosed"),
          };
        }
        if (service.status === "connecting") {
          return {
            code: "map.unavailable.connecting",
            args: {},
            text: l10n.t("map.connectingHost"),
          };
        }
        return null;
      },
      init: () => ({
        type: "init",
        language: l10n.language,
        catalog: l10n.catalog(),
        keys: keyLabels(process.platform),
      }),
      graph: async (params, wanted) => {
        if (!service.flow) throw new Error(l10n.t("map.hostUnreachable"));
        return callFlow(service.flow, "flow.graph", params, 30_000, wanted);
      },
      node: async (params) => {
        if (!service.flow) throw new Error(l10n.t("map.hostUnreachable"));
        return callFlow(service.flow, "flow.node", params, 15_000);
      },
      find: async (params) => {
        if (!service.flow) throw new Error(l10n.t("map.hostUnreachable"));
        return callFlow(service.flow, "flow.find", params, 15_000);
      },
      refresh: async (params) => {
        if (!service.flow) throw new Error(l10n.t("map.hostUnreachable"));
        return callFlow(service.flow, "flow.refresh", params, 30_000);
      },
      status: async (params) => {
        if (!service.flow) throw new Error(l10n.t("map.hostUnreachable"));
        return callFlow(service.flow, "flow.status", params, 10_000);
      },
      journalData: async () => {
        const { approvals, runs } = await fetchLiveExtras(service.client, workspace);
        return { ...journalLocal(), approvals, runs };
      },
      journalLocal,
      post,
      openFile: async (tree, path, line) => {
        const state = service.stateByWorkspace(workspace);
        if (!state) return;
        const target = tree ? resolve(rootOf(state), tree, path) : resolve(top(), path);
        const safe = safeWorkspacePath(top(), target, process.platform);
        if (!safe) {
          log.line("Project Map refused to open a path outside the workspace.");
          return;
        }
        try {
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(safe));
          const at = Math.max(0, (line ?? 1) - 1);
          const range = new vscode.Range(at, 0, at, 0);
          await vscode.window.showTextDocument(doc, { selection: range, preview: true });
        } catch (error) {
          log.line(
            `Could not open ${path}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      showDiff: async (version) => {
        await vscode.commands.executeCommand("lemon.showDiff", version, workspace);
      },
      // The Explorer lists the opened folders only, and says nothing about any other path.
      reveal: async (path) => {
        const command = revealsIn(path) === "explorer" ? "revealInExplorer" : "revealFileInOS";
        try {
          await vscode.commands.executeCommand(command, vscode.Uri.file(path));
        } catch (error) {
          log.line(`Could not reveal ${path} (${command}): ${String(error)}`);
        }
      },
      revealsIn,
      openTab: async (message) => {
        if (message.tab === "map") {
          this.open({ host, workspace: message.workspace, node: message.node });
        } else if (message.tab === "changes") {
          await vscode.commands.executeCommand("lemon.openChanges", { ...message, host });
        } else if (message.tab === "impact") {
          await vscode.commands.executeCommand("lemon.showImpact", { ...message, host });
        } else if (message.tab === "run") {
          // A Run ID counts per host: desktop's Run opens from desktop.
          await vscode.commands.executeCommand(
            "lemon.openRun",
            onDesktop(host) ? { host, workspace, run: message.run } : message.run,
          );
        }
      },
      revertPreview: async (target) => {
        if (refusedWhileDown(this.lemon, host)) return;
        const complete = parseRevertTarget(target);
        if (complete) await activeRevertPanels()?.open({ host, workspace, target: complete });
        // The panel names a file alone: the newest edit of it says whose work is reverted.
        else if (target.kind === "file") {
          const { path, tree } = target;
          await vscode.commands.executeCommand("lemon.revertFile", { host, workspace, path, tree });
        }
      },
      runTests: (commands) =>
        vscode.commands.executeCommand("lemon.runRelatedTests", { workspace, commands }),
      decide: async ({ action, id }) => {
        if (id === undefined) return;
        // A decision's number is of the host that has it (section 15.4).
        if (action === "confirm") {
          await vscode.commands.executeCommand("lemon.confirmDecision", { host, workspace, id });
        } else if (action === "replace") {
          await vscode.commands.executeCommand("lemon.replaceDecision", { host, workspace, id });
        } else if (action === "retire" && !onDesktop(host)) {
          await vscode.commands.executeCommand("lemon.retireDecision", id);
        }
      },
      selectSession: async (session, target) => {
        if (session !== null) {
          await vscode.commands.executeCommand("lemon.openSessionWindow", {
            selection: { host, session },
            ...(target ? { target } : {}),
          });
        } else {
          this.lemon.openWindow();
        }
      },
      editExclude: async () => {
        await vscode.commands.executeCommand("workbench.action.openSettings", "lemon.map.exclude");
      },
      runCommand: async (command) => {
        if (this.allowedCommands.size > 0 && !this.allowedCommands.has(command)) {
          log.line(`Project Map refused unknown command ${command}.`);
          return;
        }
        await vscode.commands.executeCommand(command);
      },
      now: () => Date.now(),
      setTimer: (run, ms) => {
        const t = setTimeout(run, ms);
        t.unref?.();
        return t;
      },
      clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
    };
  }

  dispose(): void {
    for (const s of this.subscriptions) s.dispose();
    for (const entry of this.panels.values()) {
      entry.coalescer.dispose();
      entry.controller.dispose();
      entry.panel.dispose();
    }
    this.panels.clear();
  }
}

export function registerMapPanel(lemon: Lemon): {
  panels: MapPanels;
  disposables: vscode.Disposable[];
} {
  const panels = new MapPanels(lemon);
  return {
    panels,
    disposables: [
      panels,
      vscode.window.registerWebviewPanelSerializer(MAP_PANEL_VIEW_TYPE, {
        deserializeWebviewPanel: async (panel, state: unknown) => {
          const saved =
            typeof state === "object" && state !== null
              ? (state as {
                  host?: unknown;
                  workspace?: unknown;
                  level?: unknown;
                  open?: unknown;
                  selected?: unknown;
                  activity?: unknown;
                })
              : {};
          const host = saved.host === REMOTE_HOST ? REMOTE_HOST : "local";
          const workspace =
            typeof saved.workspace === "string" && saved.workspace
              ? saved.workspace
              : onDesktop(host)
                ? null
                : panels.currentWorkspace();
          if (!workspace) {
            panel.dispose();
            return;
          }
          const shown: MapPanelOptions = {
            ...(isFlowLevel(saved.level) ? { level: saved.level } : {}),
            ...(Array.isArray(saved.open)
              ? { open: saved.open.filter((x): x is string => typeof x === "string") }
              : {}),
            ...(typeof saved.selected === "string" ? { node: saved.selected } : {}),
            ...(isMapActivity(saved.activity) ? { activity: saved.activity } : {}),
          };
          panels.adopt(panel, workspace, shown, host);
        },
      }),
      vscode.commands.registerCommand("lemon.openMap", (arg?: unknown) => {
        try {
          const opts: OpenMapOptions =
            typeof arg === "string"
              ? { workspace: arg }
              : typeof arg === "object" && arg !== null
                ? (arg as OpenMapOptions)
                : {};
          if (!panels.open(opts)) {
            void notify.info(lemon.l10n.t("map.connecting"));
          }
        } catch (error) {
          lemon.log.line(
            `lemon.openMap failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          void notify.error(lemon.l10n.t("map.openFailed"));
        }
      }),
      vscode.commands.registerCommand("lemon.findInMap", () => panels.findInActive()),
    ],
  };
}
