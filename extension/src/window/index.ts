import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { Actions } from "../actions";
import { fromKey, onCardKey } from "../approvals";
import { HostError, type HostClient } from "../client";
import { codexTrustBanner, doneCommand, onDidChangeCodexTrust } from "../codexTrust";
import { cursorReloadBanner, onDidChangeCursorReload } from "../connect/cursorReload";
import type { Lemon, OpenWindowOptions, WindowControl } from "../extension";
import { sessionTitle } from "../format";
import { tabIcon } from "../icons";
import { newChangeId } from "../journal";
import { activityCutoff, callFlow } from "../mapView";
import { keyLabels } from "../l10n";
import { globalState } from "../memento";
import { notify } from "../notify";
import { loadPrices, type PriceTable } from "../prices";
import { topOf } from "../paths";
import { codeOf } from "../refusal";
import { onStoredHere } from "../stored";
import {
  activeRemote,
  confirmDesktopStart,
  isAway,
  onDidChangeRemote,
  onRemoteEvents,
} from "../remote";
import { hostCall, linkDown } from "../remote/route";
import { activeRunPanels, startRun } from "../runs";
import type { ChangeFile } from "../shared/changes";
import type { CodeRun } from "../shared/coderun";
import type { FlowGraph } from "../shared/flow";
import type { Params, Result } from "../shared/host";
import type { JournalEvent, Session, Tool } from "../shared/journal";
import { mapSummary } from "../shared/mapSummary";
import type {
  FromWebview,
  KeyCommand,
  SessionRow,
  SessionWindowState,
  ToWebview,
} from "../shared/messages";
import type { ToolsChoice } from "../shared/session";
import { fileOfTree } from "../shared/tree";
import { runNamesOf } from "../tree";
import { activeVersions } from "../diff";
import { followEnabled } from "../follow";
import { Coalescer } from "../watch";
import {
  AGENTS,
  EVENT_PAGE,
  dayCost,
  buildRows,
  call,
  detailState,
  knownChanges,
  optional,
  overlayFor,
  recordsOf,
  runRows,
  settled,
  startOfDay,
  uniqueWorkspaces,
  unlistedRow,
  type FolderRecords,
  type KnownChanges,
  type RunTitle,
  type Selection,
  type SessionDetails,
} from "./journal";
import { mapPanelsOf, type MapPanelEnv } from "../mapPanel";
import { WindowMapPage } from "./mapPage";
import { MapTrail } from "./trail";
import { mapPageMessage, selectionOf, windowMessage } from "./messages";
import { focusOnceReady } from "./focus";
import { EventNews } from "./news";
import { EventPages } from "./pages";
import { htmlFor, pageOptions } from "./page";
import { PaintLedger, type Frame } from "./paint";
import {
  NotTaken,
  Outbox,
  carries,
  droppedKey,
  targetOf,
  unanswered,
  type Carrier,
  type Held,
} from "./outbox";
import { hostMessage, hostReach, reachOf, START_TIMEOUT_MS } from "./reach";
import { RunReadiness } from "./runReady";
import { messageCalls, messageRoute } from "./send";
import { showTab, tabsOf } from "./tabs";
import { verifyCommand } from "./verify";

export const VIEW_TYPE = "lemon.session";

export const WINDOW_COMMANDS = [
  "lemon.newTask",
  "lemon.pauseSession",
  "lemon.continueSession",
  "lemon.interruptSession",
  "lemon.stopSession",
  "lemon.resumeSession",
  "lemon.previousSession",
  "lemon.nextSession",
  "lemon.nextArea",
  "lemon.send",
  "lemon.openMapPage",
] as const;

/**
 * The keys a person presses while they type in the composer, and then types on there. The page asks
 * for the window when one was pressed elsewhere (`WHILE_TYPING` of SessionPage.tsx).
 */
const WHILE_TYPING: ReadonlySet<KeyCommand> = new Set<KeyCommand>([
  "send",
  "approve",
  "deny",
  "pause",
  "previousSession",
  "nextSession",
]);

const MOVE_TO_NEW_WINDOW = "workbench.action.moveEditorToNewWindow";
const FIRST_RUN = "lemon.firstRun";
const FIRST_RUN_OPENED = "lemon.firstRun.opened";
const FOLLOW = "lemon.follow.sessions";
/** How long a waiting message rests after a try its host did not answer. */
const QUEUE_RETRY_MS = 3000;
/** How long the approval rules on screen stay before they are read again. */
const RULES_MS = 2500;
/** How long a host has to say whether a Run can start in a folder. */
const READY_MS = 10_000;
/** How many pairs of a deleted and a new file are compared to find the moved ones. */
const RENAMES_READ = 20;
/** How long a session that could not be read rests before the next try. */
const UNREAD_MS = 10_000;
const TOOLS: Tool[] = ["claude-code", "codex", "cursor"];

const DEFAULT_TOOLS: ToolsChoice = { edit: "allow", bash: "ask", web: "ask" };

/** The three choices of a Tools picker, and nothing else the message carried (section 7.4). */
function toolsChoice({ edit, bash, web }: ToolsChoice): ToolsChoice {
  return { edit, bash, web };
}

/** A state with nothing in it yet. */
/** The notices of the banner row (section 6, S14) that stand; hooksMissing is in the session header (section 19.4). */
export function sessionBanners(
  notices: (SessionWindowState["banners"][number] | null)[],
): SessionWindowState["banners"] {
  return notices.filter((notice) => notice !== null);
}

/** Whether the extension contributes a setting of that key (`lemon.prices`): only those open. */
export function contributesSetting(manifest: unknown, key: string): boolean {
  const contributes = (manifest as { contributes?: { configuration?: unknown } } | null)
    ?.contributes;
  const sections = [contributes?.configuration ?? []].flat() as {
    properties?: Record<string, unknown>;
  }[];
  return (
    key.startsWith("lemon.") &&
    sections.some(
      (section) =>
        typeof section?.properties === "object" &&
        section.properties !== null &&
        Object.prototype.hasOwnProperty.call(section.properties, key),
    )
  );
}

export function emptySessionState(now: number, tools: ToolsChoice): SessionWindowState {
  return {
    now,
    hosts: [],
    workspaces: [],
    sessions: [],
    start: null,
    selected: null,
    miniMap: null,
    mapPage: null,
    rules: [],
    composer: { mode: "newTask", tools: [], models: {}, toolsChoice: tools },
    prices: { date: "", models: {} },
    banners: [],
  };
}

export class SessionWindow implements WindowControl, vscode.Disposable {
  private panel: vscode.WebviewPanel | null = null;
  /** Whether this window of VS Code had LEMON's page, opened or restored, since it started. */
  private adopted = false;
  private ready = false;
  private firstRun: boolean;
  private activityOpened = false;
  private firstRunChecked = false;
  openedForFirstRun = false;
  private canMove = false;
  private rev = 0;
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly emitter = new vscode.EventEmitter<SessionWindowState>();
  readonly onDidChange = this.emitter.event;
  private readonly summary = new Map<string, Session[]>();
  private readonly pendingKeys: ToWebview[] = [];
  private readonly mutations = new Map<string, Promise<void>>();
  /** The approvals and questions this window answered, by host and ID. */
  private readonly answered = new Set<string>();
  private readonly followSettings: Record<string, boolean>;
  private readonly update = new Coalescer(() => void this.refresh());
  private client: HostClient | null = null;
  private selection: Selection | null = null;
  /** The window was opened on a session while its tab was not restored yet. */
  private selectionAsked = false;
  /** The person chose the start screen; refresh() then no longer picks the newest running session. */
  private startChosen = false;
  private detail: SessionDetails | null = null;
  /** Since when the panel is the tab in front of its group (section 5.5). */
  private inFront = 0;
  /** Why the selected session's last read failed, and when (section 6.10). */
  private unread: {
    selection: Selection;
    reason: string;
    /** The host gave no answer at all, not one that says why. */
    silent: boolean;
    at: number;
    seq: number;
  } | null = null;
  /** The files the selected session changed, read again with each of its edits (`edits`). */
  private files: {
    selection: Selection;
    detail: SessionDetails;
    edits: string;
    known: KnownChanges | null;
  } | null = null;
  /** The number and title of each Run a session belongs to, null when its host does not know it. */
  private readonly runs = new Map<string, RunTitle | null>();
  private runsReading = false;
  /** What the maps draw of the selected session that is older than its loaded events. */
  private readonly trail = new MapTrail(() => this.update.poke());
  /** What the watch loop of the selected session's host brought since the session was chosen. */
  private readonly news = new EventNews();
  /** Desktop was away since the window last saw it answer. */
  private desktopLeft = false;
  /** The events that are here, where a link leads, and what is missing (section 6.4). */
  private readonly pages = new EventPages({
    detail: () => (this.detail?.session.id === this.selection?.session ? this.detail : null),
    page: async (before) => (await this.askSession("journal.session", before)).events,
    firstOf: async (episode) =>
      (await this.askSession("journal.episode", episode)).events[0]?.id ?? null,
    reason: (error) => this.whyNotRead(error),
    changed: () => this.update.poke(),
  });
  private mapWorkspace: string | null = null;
  private mapNode: string | null = null;
  /** The page `Alt+M` shows (section 12.8). */
  readonly mapPage: WindowMapPage;
  private graph: FlowGraph | null = null;
  private graphSeq = 0;
  private graphAt = 0;
  private graphLoading = false;
  private graphToken = 0;
  private rules: {
    workspace: string;
    after: number;
    at: number;
    values: SessionWindowState["rules"];
  } | null = null;
  private actions: Actions | null = null;
  /** What the workspace used today (section 17.3), read again when it goes stale. */
  private todayUsage: {
    workspace: string;
    day: number;
    updated: number;
    at: number;
    usage: Result<"usage.show"> | null;
    loading: boolean;
  } | null = null;
  /** Whether a Run can start in the folders the page asked about (section 7.5). */
  private readonly runReady: RunReadiness;
  /** The texts of the composer no host has taken yet (section 6.5). */
  private readonly outbox: Outbox;
  /** The record of each session as its last queued message left, and when to try one again. */
  private readonly queueSent = new Map<string, number>();
  private queueRetryAt = 0;
  /** The Starts desktop answered after their link dropped, while the session of each is read. */
  private readonly replayedStarts = new Set<string>();
  /** The module map of the desktop workspace of the selected desktop session, built on desktop. */
  private remoteGraph: {
    workspace: string;
    seq: number;
    at: number;
    graph: FlowGraph | null;
    /** Desktop's journal of the workspace, for the checks of that map; null until it is read. */
    records: FolderRecords | null;
    loading: boolean;
  } | null = null;
  /** Where those records are read from: kept for the next read, which asks for what is new. */
  private remoteRecords: { workspace: string; env: MapPanelEnv; dispose(): void } | null = null;
  private screenshot: SessionWindowState | null = null;
  get capturing(): boolean {
    return this.screenshot !== null;
  }
  private refreshAgain = false;
  private refreshTail: Promise<void> = Promise.resolve();
  /** Tells the snapshot that is being read: the person chose another session. */
  private leave: () => void = () => undefined;
  private refreshing = false;
  /** What the page acknowledged: each `rendered` is sent two frames after the render it names. */
  private readonly paint = new PaintLedger();
  private echo = 0;
  /** The newest `key` message posted: one still queued is no frame to wait for. */
  private sentEcho = 0;
  /** The acknowledgement that proved the newest key painted, for a test that checks its order. */
  private keyAck = 0;
  state: SessionWindowState = emptySessionState(Date.now(), DEFAULT_TOOLS);
  /** What `registerWebviewPanelSerializer("lemon.session")` restores the window with (section 6.1). */
  readonly serializer: vscode.WebviewPanelSerializer = {
    deserializeWebviewPanel: async (panel, state) => this.adopt(panel, state),
  };
  /** The last message sent, for tests. */
  last: ToWebview | null = null;
  private failure: string | null = null;
  private priceTable: PriceTable | null = null;

  constructor(private readonly lemon: Lemon) {
    this.mapPage = new WindowMapPage(lemon, () => this.update.poke());
    this.runReady = new RunReadiness(
      (host, workspace) => hostCall(lemon, host, "coderun.ready", { workspace }, READY_MS),
      () => this.update.poke(),
    );
    this.firstRun = !globalState(lemon.context).get(FIRST_RUN, false);
    this.followSettings = lemon.context.workspaceState.get(FOLLOW, {});
    this.outbox = new Outbox(lemon.context.workspaceState, lemon.l10n.t("window.send.reloaded"));
    const change = lemon.l10n.onDidChange(() => {
      if (!this.panel) return;
      this.panel.title = lemon.l10n.t("common.windowTitle");
      if (this.ready) void this.post(this.init());
    });
    const trust = onDidChangeCodexTrust(() => this.update.poke());
    const reload = onDidChangeCursorReload(() => this.update.poke());
    const remote = onDidChangeRemote(() => {
      this.seeDesktop();
      this.update.poke();
    });
    const here = onStoredHere((events) => this.arrived("local", events));
    const there = onRemoteEvents(({ host, events }) => this.arrived(host, events));
    this.subscriptions.push(
      new vscode.Disposable(() => change.dispose()),
      new vscode.Disposable(() => trust.dispose()),
      new vscode.Disposable(() => reload.dispose()),
      new vscode.Disposable(() => remote.dispose()),
      new vscode.Disposable(() => here.dispose()),
      new vscode.Disposable(() => there.dispose()),
      lemon.service.onDidChange(() => this.update.poke()),
      hostReach(lemon).onDidChange(() => this.update.poke()),
      runNamesOf(lemon.service).onDidChange(() => this.update.poke()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("lemon.prices")) this.priceTable = null;
        if (event.affectsConfiguration("lemon.map.exclude")) this.mapPage.stale();
        if (event.affectsConfiguration("lemon")) this.update.poke();
      }),
    );
    const clock = setInterval(() => {
      if (this.panel?.visible) this.update.poke();
    }, 1000);
    clock.unref();
    this.subscriptions.push(new vscode.Disposable(() => clearInterval(clock)));
  }

  get isOpen(): boolean {
    return this.panel !== null;
  }

  get isReady(): boolean {
    return this.ready;
  }

  get openedFromActivity(): boolean {
    return this.activityOpened;
  }

  close(): void {
    this.panel?.dispose();
  }

  get viewColumn(): vscode.ViewColumn | undefined {
    return this.panel?.visible ? this.panel.viewColumn : undefined;
  }

  get l10n() {
    return this.lemon.l10n;
  }

  attachActions(actions: Actions): void {
    this.actions = actions;
  }

  async revealFirstRun(): Promise<void> {
    if (this.firstRunChecked) return;
    this.firstRunChecked = true;
    if (!this.firstRun || globalState(this.lemon.context).get(FIRST_RUN_OPENED)) {
      void this.actions?.firstRun();
      return;
    }
    await globalState(this.lemon.context).update(FIRST_RUN_OPENED, true);
    this.openedForFirstRun = true;
    // Nobody asked for the window now: what the person types stays where they type it.
    this.open({ preserveFocus: true });
  }

  containerVisible(): void {
    if (this.activityOpened || this.panel) return;
    this.activityOpened = true;
    this.open({ preserveFocus: true });
  }

  async onboarded(): Promise<void> {
    if (!this.firstRun) return;
    this.firstRun = false;
    this.update.poke();
    await globalState(this.lemon.context).update(FIRST_RUN, true);
  }

  open(
    options: OpenWindowOptions & {
      restart?: boolean;
    } = {},
  ): void {
    // The status bar item `LEMON: host not running`: the one start every page shares (6.10).
    if (options.restart) void hostReach(this.lemon).start();
    if (options.selection) this.select(options.selection);
    if (options.target && this.selection) this.pages.follow(options.target);
    if (options.focus) void this.signal({ type: "focus", target: options.focus });
    if (this.panel) {
      this.panel.reveal(undefined, options.preserveFocus ?? false);
      return;
    }
    // The tab of a window VS Code has not restored since a reload (section 6.1): it is shown, which
    // restores it, and no second one opens beside it. Once this window had its page, a tab in the list
    // is the one just closed: VS Code takes it out a moment after its page.
    const tab = this.adopted ? undefined : tabsOf(VIEW_TYPE)[0];
    if (tab) {
      this.selectionAsked ||= options.selection !== undefined;
      void showTab(tab, () => this.panel !== null).then((shown) => {
        if (!shown && !this.panel) this.create(options);
        else if (options.preserveFocus)
          void vscode.commands.executeCommand("workbench.action.focusSideBar");
      });
      return;
    }
    this.create(options);
  }

  private create(options: OpenWindowOptions): void {
    const panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      this.lemon.l10n.t("common.windowTitle"),
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: options.preserveFocus ?? false },
      { ...pageOptions(this.lemon.context.extensionUri), retainContextWhenHidden: true },
    );
    if (!options.preserveFocus) focusOnceReady(panel);
    this.adopt(panel);
  }

  /** Takes over a panel that VS Code restored. */
  adopt(panel: vscode.WebviewPanel, state?: unknown): void {
    if (this.panel && this.panel !== panel) this.panel.dispose();
    panel.title = this.lemon.l10n.t("common.windowTitle");
    this.panel = panel;
    this.adopted = true;
    this.ready = false;
    this.paint.reset();
    this.sentEcho = 0;
    // What the person just opened the window on goes before what the restored page showed.
    const restored = selectionOf(state);
    if (restored && !this.selectionAsked) this.show(restored);
    this.selectionAsked = false;
    this.pages.settle();
    const uri = this.lemon.context.extensionUri;
    panel.iconPath = tabIcon(uri);
    panel.webview.options = pageOptions(uri);
    panel.webview.html = htmlFor(panel.webview, uri, "session", this.lemon.l10n.language);
    panel.webview.onDidReceiveMessage((m) => void this.receive(m));
    let shown = panel.visible;
    this.inFront = Date.now();
    panel.onDidChangeViewState(({ webviewPanel: { visible } }) => {
      // VS Code also tells when only the focus moved: then no command is asked again.
      if (visible && !shown) {
        this.inFront = Date.now();
        this.actions?.toolsShown();
      }
      shown = visible;
      if (visible) this.update.poke();
    });
    panel.onDidDispose(() => {
      if (this.panel !== panel) return;
      this.panel = null;
      this.ready = false;
      // A key waits for the page of the window that key() opened. A window closed before its page
      // loaded takes its keys with it: the next window does not run them, and painted() does not
      // wait there for the echo of a key that page never listened for.
      this.pendingKeys.length = 0;
      // A window opened again picks the newest running session as a first open does.
      this.startChosen = false;
      this.mapPage.dispose();
      this.dropRemoteRecords();
    });
  }

  async receive(message: unknown): Promise<void> {
    if (this.panel && hostMessage(this.lemon, message)) return;
    const fromMap = this.ready ? mapPageMessage(message) : null;
    if (fromMap && (await this.mapPage.receive(fromMap))) return this.refresh();
    const parsed = windowMessage(message);
    if (!parsed || !this.panel) return;
    if (parsed.type === "ready") {
      this.ready = true;
      this.pages.settle();
      await this.post(this.init());
      await this.refresh();
      return;
    }
    if (!this.ready) return;
    if (carries(parsed)) return this.carry(parsed);
    try {
      await this.handle(parsed);
    } catch (error) {
      this.lemon.log.line(`Session window ${parsed.type}: ${String(error)}`);
      void notify.error(
        this.lemon.l10n.t("window.error", {
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  /**
   * A task or message of the composer (section 6.5): its text is held until the host accepted it,
   * and goes back to the composer with the reason when it did not.
   */
  private async carry(parsed: Carrier): Promise<void> {
    const message = { ...parsed, request: parsed.request ?? newChangeId() };
    const id = message.request;
    // Of two tasks the person started, the window goes on to the newer one's session.
    if (message.type === "start") this.outbox.leaveStarts();
    this.outbox.hold(
      message,
      id,
      "workspace" in message
        ? (message.workspace ?? "")
        : (this.state.sessions.find(
            (item) => item.host === message.host && item.session.id === message.session,
          )?.session.workspace ?? ""),
      Date.now(),
    );
    try {
      if (message.type === "start") message.workspace ??= await this.folder();
      await this.handle(message);
      // Not when it waits for a turn in the agent's own window, or for the link to send it again.
      const held = this.outbox.get(id);
      if (held?.state === "sending" && held.replay === undefined) this.outbox.accept(id);
    } catch (error) {
      this.notTaken(id, error);
    }
    this.update.poke();
  }

  /**
   * The folder of this window, for a task started before this computer's host answered for it: the
   * task goes once it has (section 6.5). It waits no longer than a start of the host may take.
   */
  private async folder(): Promise<string> {
    const { service, l10n } = this.lemon;
    const reach = hostReach(this.lemon);
    const until = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      const folders = service.stateList();
      const id = uniqueWorkspaces(folders)[0]?.id;
      if (id && service.client) return id;
      if (folders.length === 0) throw new NotTaken(l10n.t("window.send.noWorkspace"));
      if (reach.view().state === "unreachable") throw new NotTaken(l10n.t("window.send.noHost"));
      const left = until - Date.now();
      if (left <= 0)
        throw new NotTaken(l10n.t("window.send.noFolder", { seconds: START_TIMEOUT_MS / 1000 }));
      await new Promise<void>((resolve) => {
        const look = () => {
          clearTimeout(timer);
          for (const each of heard) each.dispose();
          resolve();
        };
        const timer = setTimeout(look, left);
        const heard = [service.onDidChange(look), reach.onDidChange(look)];
      });
    }
  }

  /** What a failed start or send means for its text, and the reason the person reads. */
  private notTaken(id: string, error: unknown): void {
    const { l10n, log } = this.lemon;
    const item = this.outbox.get(id);
    if (!(error instanceof NotTaken))
      log.line(`Session window ${item?.host ?? id}: ${String(error)}`);
    if (!item) return;
    // The agent got the message and never said that it took it (section 7.1): it stands in the
    // timeline with that note. Here as well, the person would send it a second time.
    if (item.session !== null && codeOf(error) === "session.refused.unanswered") {
      this.outbox.accept(id);
      const said = error instanceof NotTaken ? error.reason : (error as Error).message;
      return this.tellAway(item, said, "window.send.unconfirmed");
    }
    const queued = item.change !== null;
    const back = (reason: string | null) => {
      if (queued) this.outbox.wait(id, reason);
      else this.outbox.giveBack(id, reason);
      this.tellAway(item, reason);
    };
    if (error instanceof NotTaken) return back(error.reason);
    // The link to desktop dropped after the write left: it sends it again, once, when it is back.
    const key = droppedKey(error);
    if (key) return this.outbox.replay(id, key, l10n.t("window.send.dropped"));
    if (unanswered(error)) {
      if (queued) {
        // The same change ID goes with the next try, so the host takes the message once.
        this.outbox.wait(id, null, item.change);
        this.queueRetryAt = Date.now() + QUEUE_RETRY_MS;
      } else back(l10n.t(item.host === "local" ? "window.send.noAnswer" : "window.send.away"));
      return;
    }
    back(error instanceof Error ? error.message : String(error));
  }

  /**
   * Says a reason in a notification when the window does not show the text it belongs to. Under a
   * session the composer says it, also of a task while the person writes to that session; behind the
   * map page there is no composer.
   */
  private tellAway(
    item: Held,
    reason: string | null,
    text: "window.send.notSent" | "window.send.unconfirmed" = "window.send.notSent",
  ): void {
    if (reason === null) return;
    const shown =
      this.panel?.visible === true &&
      this.mapPage.view === null &&
      (item.session === null ||
        (item.host === this.selection?.host && item.session === this.selection.session));
    if (shown) return;
    const { l10n } = this.lemon;
    const title = this.state.sessions.find(
      (row) => row.host === item.host && row.session.id === item.session,
    )?.session.title;
    void notify.warning(
      title
        ? l10n.t(text, { title: sessionTitle(l10n, title), reason })
        : l10n.t("window.send.notStarted", { reason }),
    );
  }

  /** The answers of the writes the link to desktop sent again (section 15.2). */
  private settleReplays(): void {
    const remote = activeRemote();
    for (const item of this.outbox.replayed()) {
      if (this.replayedStarts.has(item.id)) continue;
      const answer = remote?.link.reconciled;
      if (remote && answer && answer.key === item.replay) {
        const made = (answer.result as { session?: unknown } | null | undefined)?.session;
        if (answer.outcome !== "applied")
          this.notTaken(item.id, new NotTaken(answer.reason, answer.code));
        else if (item.start && typeof made === "number") {
          // A Start ends as one desktop answered at once.
          this.replayedStarts.add(item.id);
          void this.showStarted(remote.client(), item.id, item.workspace, made, item.host).finally(
            () => {
              this.replayedStarts.delete(item.id);
              this.update.poke();
            },
          );
        } else this.outbox.accept(item.id);
      } else if (
        !remote ||
        (remote.link.state === "connected" && remote.link.uncertain?.key !== item.replay)
      )
        this.notTaken(item.id, new NotTaken(this.lemon.l10n.t("window.send.unknown")));
    }
  }

  /**
   * Sends the oldest waiting message of each session whose turn ended, whichever session is
   * selected. One goes per turn: the next waits for the end of the turn that one started. A
   * message its host refused holds those behind it until the person tries it again or takes it back.
   */
  private sendWaiting(rows: SessionRow[], reach: boolean): void {
    if (Date.now() < this.queueRetryAt) return;
    for (const queue of this.outbox.waiting()) {
      const item = queue[0]!;
      const local = item.host === "local";
      const remote = local ? null : activeRemote();
      // A message waits for its agent, so it goes where the window's reads do not (section 2.3).
      const client = local
        ? (this.lemon.service.sessionCalls ?? this.lemon.service.client)
        : remote?.client();
      if (item.reason !== null || !client) continue;
      if (local ? reach : remote?.link.state !== "connected") continue;
      const session = rows.find(
        (row) => row.host === item.host && row.session.id === item.session,
      )?.session;
      if (!session || (session.state !== "idle" && session.state !== "ended")) continue;
      if ((this.queueSent.get(targetOf(item)) ?? -1) >= session.seq) continue;
      const change = item.change ?? newChangeId();
      this.outbox.sending(item.id, change);
      void (async () => {
        try {
          for (const [method, params] of messageCalls(session, item.text, change))
            await call(client, method, params);
          this.queueSent.set(targetOf(item), session.seq);
          this.outbox.accept(item.id);
          if (local) this.lemon.service.pollNow();
          else remote?.kick();
        } catch (error) {
          this.notTaken(item.id, error);
          // The agent may have it: the next one waits as after one it took.
          if (!this.outbox.get(item.id)) this.queueSent.set(targetOf(item), session.seq);
        }
        this.update.poke();
      })();
    }
  }

  /** The person chose a session, or the start page. */
  select(selection: Selection | null): void {
    // Nothing chosen where nothing was: the start page says it stays, as a task is typed there.
    if (selection || this.selection) this.outbox.leaveStarts();
    this.show(selection);
  }

  private show(selection: Selection | null): void {
    if (selection?.host === this.selection?.host && selection?.session === this.selection?.session)
      return;
    this.selection = selection;
    this.leave();
    if (selection) this.startChosen = false;
    this.detail = null;
    this.unread = null;
    this.pages.reset();
    this.news.clear();
    this.mapNode = null;
    this.update.poke();
  }

  following(session: Session): boolean {
    return followEnabled(
      vscode.workspace.getConfiguration("lemon").get("follow.enabled", true),
      this.followSettings[`${session.host}:${session.id}`],
      session.control,
    );
  }

  async setFollow(session: Session, enabled: boolean): Promise<void> {
    this.followSettings[`${session.host}:${session.id}`] = enabled;
    this.update.poke();
    await this.lemon.context.workspaceState.update(FOLLOW, this.followSettings);
  }

  refresh(): Promise<void> {
    this.refreshAgain = true;
    const wait = this.refreshTail.then(() => this.drainRefresh());
    this.refreshTail = wait.catch(() => undefined);
    return wait;
  }

  private async drainRefresh(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      while (this.refreshAgain) {
        this.refreshAgain = false;
        // What asked for a run until now is in the state that is read from here on.
        this.update.drop();
        const state = this.screenshot ?? (await this.snapshot());
        // Another session was chosen while this state was read: the next one shows it. Sent, this
        // one would put the start page between the two sessions for a moment (section 6.5).
        if (!state) {
          this.refreshAgain = true;
          continue;
        }
        this.state = state;
        this.emitter.fire(state);
        if (this.ready && this.panel) {
          const rev = ++this.rev;
          await this.post({ type: "state", rev, state });
          this.pages.sent(state.selected?.target);
          // The first command need not wait for its connection, nor this page for that (section 2.3).
          if (this.lemon.service.status === "connected") this.lemon.service.sessionCalls?.prepare();
          if (state.start || state.selected) {
            for (const message of this.pendingKeys.splice(0)) await this.post(message);
          }
        }
      }
    } catch (error) {
      this.failure = `refresh: ${String(error)}`;
      this.lemon.log.line(`Session window ${this.failure}`);
    } finally {
      this.refreshing = false;
    }
  }

  /** The screenshot suite supplies the contract's synthetic records in a test extension host. */
  async captureState(state: SessionWindowState | null): Promise<void> {
    if (
      this.lemon.context.extensionMode !== vscode.ExtensionMode.Test ||
      !process.env.LEMON_TEST_SHOTS
    )
      return;
    this.screenshot = state;
    await this.refresh();
    if (state && this.ready && this.panel) await this.paint.until(this.newest());
  }

  /** What the window shows and the last read that failed, for a test's failure message. */
  diagnostics(): string {
    return JSON.stringify({
      selection: this.selection,
      detail: this.detail?.session.id ?? null,
      ready: this.ready,
      visible: this.panel?.visible ?? null,
      failure: this.failure,
    });
  }

  /** The frame a test waits for: the newest state and the newest key the page was sent. */
  private newest(): Frame {
    return { rev: this.rev, echo: this.sentEcho };
  }

  /**
   * Resolves once the page acknowledged the newest state and the newest key (section 5.5). The
   * page sends its `rendered` two animation frames after the render, so the frame is composited
   * when this resolves; it resolves with the number of that acknowledgement.
   */
  async painted(): Promise<number> {
    await this.refresh();
    // The page of a window that just opened still loads: it has painted nothing.
    if (this.panel?.visible && !this.ready) await this.paint.until({ rev: 0, echo: 0 });
    if (this.ready && this.panel) return this.paint.until(this.newest());
    return this.paint.acks;
  }

  /** The composer mode of the newest frame the page acknowledged, for tests. */
  get paintedMode(): "message" | "newTask" | null {
    return this.paint.mode;
  }

  /** The acknowledgement that proved the newest `key` painted (0 before any), for tests. */
  get keyAcknowledgement(): number {
    return this.keyAck;
  }

  /**
   * `today on this computer: $2.05` of the sessions with the billing of this one (section 17.3):
   * `usage.show` since local midnight, read when the session moves, the day changes or a minute has
   * passed.
   */
  private today(
    client: Pick<HostClient, "call">,
    session: Session,
    now: number,
    host = "local",
  ): { host: string; costUsd: number; unpriced: number } | null {
    const billing = session.usage?.billing ?? "unknown";
    if (billing === "unknown") return null;
    const day = startOfDay(now);
    const cached = this.todayUsage;
    // A workspace of desktop is kept apart from one of this computer with the same ID.
    const key = host === "local" ? session.workspace : `${host}:${session.workspace}`;
    const same = cached?.workspace === key && cached.day === day;
    if (
      !cached ||
      (!cached.loading && (!same || cached.updated !== session.updated || now - cached.at > 60_000))
    ) {
      const entry = {
        workspace: key,
        day,
        updated: session.updated,
        at: now,
        usage: same ? cached.usage : null,
        loading: true,
      };
      this.todayUsage = entry;
      void optional(client, "usage.show", { workspace: session.workspace, since: day }).then(
        (result) => {
          entry.loading = false;
          if (this.todayUsage !== entry) return;
          if (result) entry.usage = result;
          this.update.poke();
        },
      );
    }
    const usage = this.todayUsage?.workspace === key ? this.todayUsage.usage : null;
    const cost = usage && dayCost(usage, this.prices(), billing);
    return cost && { host, ...cost };
  }

  /** `media/prices.json` with the person's `lemon.prices` on top (section 17.3), read once per change. */
  private prices(): PriceTable {
    if (!this.priceTable) {
      let shipped: string | null = null;
      try {
        const path = join(this.lemon.context.extensionPath, "media", "prices.json");
        shipped = readFileSync(path, "utf8");
      } catch (error) {
        this.lemon.log.line(`Session window prices: ${String(error)}`);
      }
      const override = vscode.workspace.getConfiguration("lemon").get<unknown>("prices");
      this.priceTable = loadPrices(shipped, override);
    }
    return this.priceTable;
  }

  /** What the page shows next; null when another session was chosen while it was read. */
  private async snapshot(): Promise<SessionWindowState | null> {
    const { service } = this.lemon;
    const now = Date.now();
    const config = vscode.workspace.getConfiguration("lemon");
    const state = emptySessionState(now, {
      ...DEFAULT_TOOLS,
      ...config.get<ToolsChoice>("newTask.tools"),
    });
    state.prices = this.prices();
    state.hosts = [
      {
        id: "local",
        label: this.lemon.l10n.t("common.thisComputer"),
        fingerprint: null,
        state:
          service.status === "connected"
            ? "connected"
            : service.status === "connecting"
              ? "connecting"
              : "lost",
        rttMs: null,
        lostAt: null,
        retryInMs: null,
        attempt: null,
        events: { received: 0, waiting: false, last: null },
        clockOffsetMs: null,
      },
    ];
    const workspaces = uniqueWorkspaces(service.stateList());
    state.workspaces = workspaces.flatMap(({ workspace }) =>
      workspace ? [{ host: "local", workspace }] : [],
    );
    const client = service.client;
    // While this computer's host does not answer, what was read stays, as not current, and
    // nothing is read; the new connection's reads start once it answers (section 6.10).
    const reach = reachOf(this.lemon);
    if (reach) state.reach = reach;
    if (client !== this.client && !reach) {
      this.client = client;
      this.summary.clear();
      if (this.selection?.host === "local") {
        this.pages.again();
        this.news.clear();
      }
      this.detail = null;
      this.unread = null;
      this.mapWorkspace = null;
      this.graph = null;
      this.rules = null;
    }
    if (client && this.panel && !reach) {
      await Promise.all(
        workspaces.map(async ({ id }) => {
          if (!id || this.summary.has(id)) return;
          const history = await optional(client, "journal.sessions", { workspace: id, limit: 500 });
          if (history) this.summary.set(id, history.sessions);
        }),
      );
    }
    state.sessions = buildRows(workspaces, this.summary, now);
    // Desktop (section 15.4): its link, workspaces and sessions, grouped under DESKTOP.
    const remote = activeRemote();
    this.seeDesktop();
    if (remote) {
      state.hosts.push(remote.view(now));
      state.workspaces.push(...remote.workspaces());
      state.sessions.push(
        ...remote.rows(now).map((row) => ({ ...row, session: settled(row.session) })),
      );
    }
    this.settleReplays();
    this.sendWaiting(state.sessions, !!reach);
    runNamesOf(this.lemon.service).mark(state.sessions);
    // Nor while a task starts: its session is the next one.
    if (
      this.ready &&
      !this.selection &&
      !this.firstRun &&
      !this.startChosen &&
      !this.outbox.starting()
    ) {
      const newest = state.sessions.find((row) => row.group === "running");
      if (newest) this.selection = { host: newest.host, session: newest.session.id };
    }
    const selection = this.selection;
    // Waited for beside each read. Of this snapshot alone: a session can stay chosen for hours.
    const leaving = new Promise<void>((done) => {
      this.leave = done;
    });
    const row =
      state.sessions.find(
        (item) => item.host === selection?.host && item.session.id === selection.session,
      ) ??
      (selection && selection.host === "local"
        ? unlistedRow(workspaces, this.summary, selection)
        : undefined);
    const remoteRow = remote && row?.host === remote.id ? row : undefined;
    const workspace = remoteRow
      ? undefined
      : row
        ? service.stateByWorkspace(row.session.workspace)?.workspace
        : state.workspaces[0]?.workspace;
    // The reads of one refresh run side by side; a newer flow graph follows in a state of its own,
    // so a slow analysis never holds back the events (section 5.5).
    const toolsRead =
      this.panel && (workspace || vscode.workspace.workspaceFolders?.[0])
        ? this.actions?.startTools(this.firstRun && !selection && this.panel.visible)
        : undefined;
    const flow = service.flow;
    if (client && flow && this.panel && workspace && !reach) {
      const reads: Promise<void>[] = [];
      const after = service.stateByWorkspace(workspace.id)?.after ?? 0;
      if (row && selection && this.mustRead(row, now))
        reads.push(this.readSession(client, row, selection, now, (detail) => detail));
      const first = this.mapWorkspace !== workspace.id;
      if (
        first ||
        (!this.graphLoading &&
          (this.graphSeq !== after || this.graph?.indexing) &&
          now - this.graphAt >= 1000)
      ) {
        const id = workspace.id;
        const token = ++this.graphToken;
        this.mapWorkspace = id;
        this.graphSeq = after;
        this.graphAt = now;
        this.graphLoading = true;
        // The map of the folder this window has open, as in the sidebar (section 12.5).
        const folder = service.stateByWorkspace(id)?.folder.path;
        // A graph that still waits its turn is not asked once another workspace's is wanted.
        const load = callFlow(
          flow,
          "flow.graph",
          { workspace: id, ...(folder ? { folder } : {}), level: "module" },
          15_000,
          () => token === this.graphToken,
        )
          .catch(() => null)
          .then((graph) => {
            if (token !== this.graphToken) return;
            this.graphLoading = false;
            this.graph = graph;
            if (!first) this.update.poke();
          });
        if (first) reads.push(load);
      }
      // A saved or removed rule does not move the journal, and the side bar, an approval card and
      // another window of this host change rules too: the list is read again every few seconds.
      const rules = this.rules?.workspace === workspace.id ? this.rules : null;
      if (!row && (!rules || rules.after !== after || now - rules.at >= RULES_MS)) {
        reads.push(
          optional(client, "approval.rules", { workspace: workspace.id }).then((result) => {
            this.rules = {
              workspace: workspace.id,
              after,
              at: now,
              values: result?.rules ?? rules?.values ?? [],
            };
          }),
        );
      }
      await Promise.race([Promise.all(reads), leaving]);
    }
    // Once the person chose another session, nothing more is read or waited for here: that one waits.
    const left = () => selection !== this.selection;
    if (left()) return null;
    // Follow reads a desktop session's events from here, also while the window is closed.
    if (remoteRow && (this.panel || this.following(remoteRow.session)))
      await Promise.race([this.readRemote(remoteRow, selection, now), leaving]);
    if (left()) return null;
    this.readRuns(state.sessions, reach ? null : client);
    if (this.runs.size > 0) {
      state.runNumbers = Object.fromEntries(
        [...this.runs].flatMap(([id, run]) => (run ? [[id, run.number]] : [])),
      );
      state.runs = runRows(state.sessions, this.runs);
    }
    this.renew();
    const loaded = this.detail;
    if (loaded && row?.session.id === loaded.session.id && selection && this.panel) {
      const host = remoteRow ? remote?.link.state === "connected" && remote.client() : client;
      const latest = this.pages.latest(loaded.events);
      this.trail.take(selection, latest.events, latest.earlier);
      this.trail.renew(selection, this.news);
      if (host) {
        this.readFiles(host, selection);
        const since = Math.min(activityCutoff("hour", now), this.mapPage.since(now) ?? now);
        void this.trail.read(host, loaded.session.workspace, since);
      }
    }
    // The timeline has the loaded events; the maps draw a window of time, whole.
    const detail = loaded && this.trail.whole(loaded);
    if (row && !detail && selection) {
      const unread = this.unread?.selection === selection ? this.unread : null;
      const away = remoteRow !== undefined && remote?.link.state !== "connected";
      const reason = unread?.reason ?? (away ? this.lemon.l10n.t("window.read.away") : null);
      if (reason !== null)
        state.unreadable = {
          host: row.host,
          session: row.session.id,
          title: row.session.title,
          reason,
          ...(unread?.silent || away ? { silent: true } : {}),
        };
    }
    if (loaded && detail && row?.session.id === detail.session.id) {
      const files = this.files?.selection === selection ? this.files.known : null;
      this.pages.seek();
      void this.pages.fill();
      const earlier = this.pages.earlier(loaded.events);
      state.selected = detailState(loaded, this.following(detail.session), earlier, files);
      state.selected.gaps = this.pages.gaps(loaded.events);
      state.selected.target = this.pages.target();
      if (remoteRow && remote) {
        state.selected.host = remote.id;
        state.selected.uncertain = remote.uncertain();
      }
      if (remoteRow && remote)
        state.selected.today = this.today(remote.client(), detail.session, now, remote.id);
      else if (client && !remoteRow) state.selected.today = this.today(client, detail.session, now);
      const { approvals, questions, session } = state.selected;
      row.pending = [...approvals, ...questions].filter((item) => item.state === "pending").length;
      if (row.pending === 0 && session.process?.state === "waiting") row.pending = 1;
      row.session = session;
      state.composer.mode = AGENTS.has(detail.session.actor) ? "message" : "newTask";
    }
    state.rules = this.rules?.workspace === workspace?.id ? (this.rules?.values ?? []) : [];
    // The rings and the path are those of the selected session; the checks those of the folder.
    const mine = state.selected ? detail : null;
    const records = workspace ? recordsOf(service.stateByWorkspace(workspace.id)) : null;
    state.miniMap = this.graph
      ? { graph: this.graph, overlays: overlayFor(this.graph, mine, records) }
      : null;
    // A desktop session shows desktop's map of its own checkout (F29).
    const remoteWorkspace = remoteRow ? remote?.workspace(remoteRow.session.workspace) : undefined;
    if (remoteRow) {
      const known =
        this.remoteGraph?.workspace === remoteRow.session.workspace ? this.remoteGraph : null;
      state.miniMap = known?.graph
        ? { graph: known.graph, overlays: overlayFor(known.graph, mine, known.records) }
        : null;
    }
    if (state.miniMap && workspace)
      state.mapPage = {
        ...state.miniMap,
        now,
        workspace,
        host: "local",
        selected: this.mapNode,
        node: null,
        toggles: { path: true, checks: true, decisions: true },
        activity: "hour",
      };
    if (state.miniMap && remoteWorkspace && remote)
      state.mapPage = {
        ...state.miniMap,
        now,
        workspace: remoteWorkspace,
        host: remote.id,
        selected: this.mapNode,
        node: null,
        toggles: { path: true, checks: true, decisions: true },
        activity: "hour",
      };
    // The page of the selected session's workspace on its own host; with none selected, of the
    // folder this window has open.
    const mapped = remoteRow
      ? remoteWorkspace &&
        remote && {
          host: remote.id,
          workspace: remoteWorkspace.id,
          after: remote.watch.lastOf[remoteWorkspace.id] ?? 0,
          down: linkDown(remote.id),
        }
      : workspace && {
          host: "local",
          workspace: workspace.id,
          after: service.stateByWorkspace(workspace.id)?.after ?? 0,
          down: reach !== undefined,
        };
    state.mapPage =
      this.mapPage.sync(
        mapped
          ? {
              ...mapped,
              session: row?.session.id ?? null,
              detail: state.selected ? detail : null,
            }
          : null,
      ) ?? state.mapPage;
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (folder || workspace) {
      const name = workspace?.name ?? folder?.name ?? "";
      const tools = await Promise.race([toolsRead, leaving]);
      if (left()) return null;
      const graph = state.miniMap?.graph;
      state.start = {
        firstRun: this.firstRun,
        workspace: name,
        tools:
          tools ?? TOOLS.map((tool) => ({ tool, version: null, signedIn: null, connected: false })),
        // Counted as the map toolbar counts (N3-P2-41); updated is when the index read the files.
        mapSummary: graph
          ? { ...mapSummary(graph), updated: graph.read || now }
          : { entry: null, modules: 0, files: 0, updated: now },
      };
      state.composer.tools = ["claude-code", "codex"];
      for (const tool of state.composer.tools) {
        state.composer.models[tool] = [
          ...new Set(
            state.sessions.flatMap(({ session }) =>
              session.tool === tool && session.model ? [session.model] : [],
            ),
          ),
        ];
      }
    }
    // The verify command each New Run form starts with (sections 14.4 and 14.7): desktop's roots
    // are not on this computer, so a desktop workspace has only the setting.
    const setting = config.get<string>("run.verifyCommand");
    state.runVerify = state.workspaces.flatMap(({ host, workspace: item }) => {
      const command = verifyCommand(host === "local" ? item.root : null, setting);
      return command ? [{ host, workspace: item.id, command }] : [];
    });
    state.runReady = this.runReady.view();
    state.banners = sessionBanners([codexTrustBanner(), cursorReloadBanner()]);
    Object.assign(state.composer, this.outbox.view());
    return left() ? null : state;
  }

  /** Whether the window lists the workspace on that host: the page names no other. */
  private lists(host: string, workspace: string): boolean {
    return this.state.workspaces.some(
      (item) => item.host === host && item.workspace.id === workspace,
    );
  }

  /**
   * Whether the selected session is read: not read yet, or changed since. Every change of a
   * session, of its episodes, steps, requests and questions too, gives its row a new `seq` (section
   * 3.1). A read that failed is tried again when the session changes, after a while, and when the
   * person asks for it.
   */
  private mustRead(row: SessionRow, now: number): boolean {
    if (this.unread && this.unread.seq === row.session.seq && now - this.unread.at < UNREAD_MS)
      return false;
    const detail = this.detail;
    return !detail || detail.session.id !== row.session.id || detail.session.seq < row.session.seq;
  }

  /** Asks the host of the selected session, this computer's or desktop's, for more of it. */
  private async askSession<M extends "journal.session" | "journal.episode">(
    method: M,
    of: number,
  ): Promise<Result<M>> {
    const remote = activeRemote();
    const local = this.selection?.host === "local";
    const client = local
      ? reachOf(this.lemon)
        ? null
        : this.lemon.service.client
      : remote?.id === this.selection?.host && remote?.link.state === "connected"
        ? remote.client()
        : null;
    if (!client || !this.detail)
      throw new HostError("internal", this.lemon.l10n.t("window.read.noAnswer"));
    const { workspace, id } = this.detail.session;
    const params =
      method === "journal.session"
        ? { workspace, id, before: of, limit: EVENT_PAGE }
        : { workspace, id: of };
    return call(client, method, params as Params<M>);
  }

  /** Why a part of the selected session could not be read, in the person's language. */
  private whyNotRead(error: unknown): string {
    const { l10n, log } = this.lemon;
    log.line(`Session window ${this.selection?.session} of ${this.selection?.host}: ${error}`);
    if (error instanceof Error && !unanswered(error)) return error.message;
    return l10n.t(this.selection?.host === "local" ? "window.read.noAnswer" : "window.page.away");
  }

  /** What the timeline asks for of the selected session (section 6.4); false for anything else. */
  private async pageMessage(message: FromWebview): Promise<boolean> {
    if (
      message.type !== "loadEarlier" &&
      message.type !== "loadGap" &&
      message.type !== "showEvent"
    )
      return false;
    if (message.host !== this.selection?.host || message.session !== this.selection.session)
      return true;
    if (message.type === "showEvent") this.pages.follow(message.target);
    else if (message.type === "loadGap") await this.pages.loadGap(message.after, message.before);
    else await this.pages.loadEarlier(message.before);
    return true;
  }

  /** The watch loop of `host` brought events: those of the selected session are shown as they are now. */
  private arrived(host: string, events: readonly JournalEvent[]): void {
    if (!this.selection || this.selection.host !== host) return;
    this.news.add(events);
    this.renew();
    this.trail.renew(this.selection, this.news);
    this.update.poke();
  }

  /** What was read of the selected session, with the newer versions of its events (section 6.4). */
  private renew(): void {
    const { detail, selection } = this;
    if (!detail || detail.session.id !== selection?.session) return;
    detail.events = this.news.into(detail.events, selection.session, (id) => this.pages.holds(id));
  }

  /** Desktop's link was looked at: once it is back, the selected session of desktop goes on. */
  private seeDesktop(): void {
    const remote = activeRemote();
    if (!remote) return;
    const left = this.desktopLeft;
    this.desktopLeft = remote.link.state !== "connected";
    if (left && !this.desktopLeft && this.selection?.host === remote.id) this.pages.returned();
  }

  /** Reads the selected session from its host; `local` gives a record this window's host name. */
  private async readSession(
    client: Pick<HostClient, "call">,
    row: SessionRow,
    selection: Selection,
    now: number,
    local: (detail: SessionDetails) => SessionDetails,
  ): Promise<void> {
    const workspace = row.session.workspace;
    try {
      const detail = await call(client, "journal.session", {
        workspace,
        id: row.session.id,
        limit: EVENT_PAGE,
      });
      if (selection !== this.selection) return;
      detail.events = this.pages.newest(detail.events, this.detail?.events ?? []);
      this.detail = local(detail);
      this.unread = null;
    } catch (error) {
      if (selection !== this.selection) return;
      // While desktop is away its link says so, and the session is read once it is back.
      if (isAway(error)) return;
      const { l10n } = this.lemon;
      const silent = unanswered(error) || !(error instanceof Error);
      this.unread = {
        selection,
        reason: silent ? l10n.t("window.read.noAnswer") : error.message,
        silent,
        at: now,
        seq: row.session.seq,
      };
      this.failure = `journal.session ${row.host} ${row.session.id}: ${String(error)}`;
      this.lemon.log.line(`Session window ${this.failure}`);
    }
  }

  /**
   * Reads the files the selected session changed (`CHANGES` of the context rail): the host knows
   * them all, also those of edits older than the loaded events, and compares the first and last
   * version of each. It never holds back the events (section 5.5).
   */
  private readFiles(client: Pick<HostClient, "call">, selection: Selection): void {
    const detail = this.detail;
    const last = this.files?.selection === selection ? this.files : null;
    // One answer for each read of the session; after a failure its next read asks again.
    if (!detail || last?.detail === detail) return;
    const { events, session } = detail;
    // A capture that comes late counts the lines of a stored edit anew, which moves its `seq`.
    const moved = events.reduce(
      (newest, event) => (event.detail.kind === "edit" ? Math.max(newest, event.seq) : newest),
      0,
    );
    if (session.counts.edits === 0 && moved === 0) return;
    const edits = `${session.counts.edits}:${moved}`;
    if (last) last.detail = detail;
    if (last?.edits === edits) return;
    const read = { selection, detail, edits, known: last?.known ?? null };
    this.files = read;
    const { workspace } = session;
    void optional(client, "changes.list", {
      workspace,
      scope: { session: selection.session },
    }).then(async (result) => {
      if (this.files !== read) return;
      // Without an answer the next read of the session asks again.
      if (!result) {
        read.edits = "";
        return;
      }
      const renamed = await this.renamed(client, workspace, selection, result.files);
      read.known = knownChanges(result.files, renamed);
      if (this.files === read) this.update.poke();
    });
  }

  /**
   * The files the session moved. The host records a move as a file that went and a file that came:
   * a new file with the whole text of a deleted one was renamed. Only pairs of as many lines are
   * compared, a few of them.
   */
  private async renamed(
    client: Pick<HostClient, "call">,
    workspace: string,
    selection: Selection,
    files: readonly ChangeFile[],
  ): Promise<ChangeFile[]> {
    const scope = { session: selection.session };
    const read = (file: ChangeFile) =>
      optional(client, "changes.file", {
        workspace,
        scope,
        path: fileOfTree(file.tree, file.path),
      });
    const gone = files.filter((file) => file.status === "deleted");
    const moved: ChangeFile[] = [];
    let left = RENAMES_READ;
    for (const file of files) {
      if (file.status !== "added" || file.added === 0) continue;
      for (const old of gone.filter((item) => item.removed === file.added)) {
        if (left-- <= 0) return moved;
        const [head, base] = await Promise.all([read(file), read(old)]);
        if (!head?.headText || head.headText !== base?.baseText) continue;
        moved.push(file);
        // One file went to one place: another copy of it is new.
        gone.splice(gone.indexOf(old), 1);
        break;
      }
    }
    return moved;
  }

  /**
   * Reads the number (`Isolated Run #1`) and the title of each Run the listed sessions belong to: a
   * session carries only the Run's ID, as the side bar's tree knows too.
   */
  private readRuns(rows: SessionRow[], local: HostClient | null): void {
    if (this.runsReading) return;
    const remote = activeRemote();
    const unknown = rows.find(
      ({ session }) => session.run && !this.runs.has(session.run) && !/^\d+$/.test(session.run),
    );
    const client = unknown?.host === "local" ? local : remote?.client();
    if (!unknown || !client) return;
    if (unknown.host !== "local" && remote?.link.state !== "connected") return;
    const wanted = rows.flatMap(({ host, session }) =>
      host === unknown.host && session.workspace === unknown.session.workspace && session.run
        ? [session.run]
        : [],
    );
    this.runsReading = true;
    void optional(client, "coderun.list", {
      workspace: unknown.session.workspace,
      limit: 50,
    }).then(async (result) => {
      const learn = ({ id, number, title }: CodeRun) => this.runs.set(id, { number, title });
      for (const run of result?.runs ?? []) learn(run);
      if (result)
        for (const id of new Set(wanted)) {
          if (this.runs.has(id)) continue;
          const run = await optional(client, "coderun.show", { run: id });
          if (run) learn(run);
          else this.runs.set(id, null);
        }
      this.runsReading = false;
      if (result) this.update.poke();
    });
  }

  private async handle(message: FromWebview): Promise<void> {
    const { service, l10n } = this.lemon;
    if (message.type === "rendered") {
      this.paint.record(message);
      const detail = this.detail;
      if (
        detail &&
        this.selection?.host === "local" &&
        this.panel?.visible &&
        message.last > 0 &&
        detail.events.some((event) => event.seq === message.last)
      ) {
        const { workspace, id } = detail.session;
        service.latency.rendered(workspace, id, message.last, message.at, this.inFront);
      }
      return;
    }
    if (message.type === "mapPageClosed") return this.mapPage.hide();
    if (message.type === "command") {
      const manifest = this.lemon.context.extension.packageJSON as {
        contributes?: { commands?: { command: string }[] };
      };
      if (manifest.contributes?.commands?.some(({ command }) => command === message.command)) {
        await vscode.commands.executeCommand(message.command);
        this.update.poke();
      }
      return;
    }
    if (message.type === "openSetting") {
      if (contributesSetting(this.lemon.context.extension.packageJSON, message.key))
        await vscode.commands.executeCommand("workbench.action.openSettings", message.key);
      return;
    }
    if (message.type === "dismissBanner") {
      // Closing a banner is its Done.
      const done = doneCommand(this.state.banners, message.id);
      if (done) await vscode.commands.executeCommand(done);
      this.update.poke();
      return;
    }
    if (message.type === "importSession") {
      await vscode.commands.executeCommand("lemon.importSession");
      return;
    }
    if (message.type === "openCursorChat") {
      if (this.state.selected?.session.tool === "cursor") {
        await vscode.commands.executeCommand(
          /cursor/i.test(vscode.env.appName)
            ? "composer.newAgentChat"
            : "workbench.action.chat.open",
        );
      }
      return;
    }
    if (message.type === "retryLink") {
      await vscode.commands.executeCommand("lemon.retryLink", message.host);
      return;
    }
    if (message.type === "outbox") {
      if (message.action === "takeBack" && this.outbox.get(message.id)?.state === "waiting")
        this.outbox.giveBack(message.id, null);
      if (message.action === "tryAgain" && this.outbox.get(message.id)?.state === "waiting")
        this.outbox.wait(message.id);
      if (message.action === "restored") this.outbox.forget(message.id);
      this.update.poke();
      return;
    }
    if (message.type === "readSession") {
      if (message.host === this.selection?.host && message.session === this.selection.session)
        this.unread = null;
      this.update.poke();
      return;
    }
    if (message.type === "runReady") {
      if (this.lists(message.host, message.workspace))
        await this.runReady.ask(message.host, message.workspace);
      return;
    }
    if (message.type === "newRun") {
      // The New Run form (section 14.7), for a workspace this window lists on that host: runs.ts
      // creates the Run there (desktop asks once and is refused while its link is down) and
      // opens its tab.
      if (!this.lists(message.host, message.workspace))
        throw new NotTaken(l10n.t("window.send.noWorkspace"));
      await this.mutate(
        message,
        async () => {
          let refused: string | null = null;
          // windowMessage() read the form with the parser of runs.ts: its agents are Run agents.
          const form = message as Parameters<typeof startRun>[1];
          const run = await startRun(this.lemon, form, (reason) => (refused = reason));
          if (run) return;
          const write = message.host === "local" ? null : activeRemote()?.link.uncertain;
          if (write && write.params.task === message.task)
            this.outbox.replay(message.request!, write.key, l10n.t("window.send.dropped"));
          else throw new NotTaken(refused);
        },
        message.host,
      );
      return;
    }
    if (!("host" in message)) return;
    if (await this.pageMessage(message)) return;
    if (message.host !== "local") {
      await this.remoteMessage(message);
      return;
    }
    const client = service.client;
    const workspace =
      "workspace" in message
        ? service.stateByWorkspace(message.workspace ?? "")?.workspace
        : undefined;
    if ("workspace" in message && !workspace) {
      if (carries(message)) throw new NotTaken(l10n.t("window.send.noWorkspace"));
      return;
    }
    const row =
      "session" in message
        ? this.state.sessions.find(
            (item) => item.host === message.host && item.session.id === message.session,
          )
        : undefined;
    if ("session" in message && message.session !== null && !row) {
      if (carries(message)) throw new NotTaken(l10n.t("window.send.noSession"));
      return;
    }
    switch (message.type) {
      case "select":
        if (message.session === null) this.startChosen = true;
        this.select(
          message.session === null ? null : { host: message.host, session: message.session },
        );
        if (message.target) this.pages.follow(message.target);
        return;
      case "follow":
        if (row) await this.setFollow(row.session, message.enabled);
        return;
      case "openFile":
        await this.actions?.openFile(message.workspace, message.tree, message.path, message.line);
        return;
      case "showDiff":
        await this.actions?.showVersion(message.workspace, message.version);
        return;
      case "openTab":
        await vscode.commands.executeCommand(
          message.tab === "map"
            ? "lemon.openMap"
            : message.tab === "changes"
              ? "lemon.openChanges"
              : "lemon.openRun",
          message,
        );
        return;
      case "mapSelect":
        this.mapNode = message.node;
        this.mapPage.show(message.node);
        await this.refresh();
        await this.key("map");
        return;
      case "decide":
        await this.decide(message);
        return;
      case "revertPreview":
        if (message.target.kind === "edit")
          await vscode.commands.executeCommand("lemon.revertEdit", message);
        return;
    }
    if (!client) {
      if (carries(message)) throw new NotTaken(l10n.t("window.notConnected"));
      void notify.warning(l10n.t("window.notConnected"));
      return;
    }
    // What waits for an agent has a connection of its own (section 2.3).
    const sessionCalls = service.sessionCalls ?? client;
    if (message.type === "start" && workspace) {
      const { tool, mode, prompt, model, tools, cwd } = message;
      if (
        cwd &&
        cwd !== workspace.root &&
        !service
          .stateList()
          .some(
            (state) => state.id === workspace.id && [state.folder.path, topOf(state)].includes(cwd),
          )
      )
        throw new NotTaken(l10n.t("window.send.noWorkspace"));
      await this.mutate(message, async (change) => {
        const result = await call(sessionCalls, "session.start", {
          workspace: workspace.id,
          tool,
          mode,
          prompt,
          tools,
          ...(model ? { model } : {}),
          ...(cwd ? { cwd } : {}),
          change,
        });
        await this.showStarted(client, message.request!, workspace.id, result.session);
        await this.onboarded();
        if (result.run) await vscode.commands.executeCommand("lemon.openRun", result.run);
      });
    } else if (message.type === "send" && row) {
      const session = row.session;
      const route = messageRoute(session);
      if (route === "none") throw new NotTaken(l10n.t("window.send.ownChat"));
      if (route === "wait") {
        this.outbox.wait(message.request!);
        return;
      }
      await this.mutate(message, async (change) => {
        for (const [method, params] of messageCalls(session, message.text, change))
          await call(sessionCalls, method, params);
      });
    } else if (
      message.type === "pause" ||
      message.type === "continue" ||
      message.type === "interrupt" ||
      message.type === "stop" ||
      message.type === "resume"
    ) {
      await this.mutate(message, async (change) => {
        if (message.type === "stop" && row?.session.run) {
          const end = l10n.t("window.endSession");
          if ((await notify.warning(l10n.t("window.endRun"), { modal: true }, end)) !== end) return;
        }
        const session = await call(sessionCalls, `session.${message.type}`, {
          session: message.session,
          change,
          ...(message.type === "continue" && message.text ? { text: message.text } : {}),
        });
        this.remember(session);
      });
    } else if (message.type === "tools" && row) {
      // The composer's Tools picker (section 7.4): the host stores the choice and makes the
      // session rules agree; the returned session is the state the picker shows next.
      await this.mutate(message, async (change) => {
        const session = await call(client, "session.tools", {
          session: message.session,
          tools: toolsChoice(message.tools),
          change,
        });
        this.remember(session);
      });
    } else if (message.type === "approve") {
      const approval = this.detail?.approvals.find(
        (item) => item.id === message.approval && item.state === "pending",
      );
      if (approval)
        await this.mutate(message, async (change) => {
          await call(client, "approval.decide", {
            approval: approval.id,
            decision: message.decision,
            ...(message.reason ? { reason: message.reason } : {}),
            ...(message.rule ? { rule: message.rule } : {}),
            change,
          });
        });
    } else if (message.type === "answer") {
      const question = this.detail?.questions.find(
        (item) => item.id === message.question && item.state === "pending",
      );
      if (question)
        await this.mutate(message, async (change) => {
          await call(client, "question.answer", {
            question: question.id,
            change,
            ...(message.answer ? { answer: message.answer } : {}),
            ...(message.option === undefined ? {} : { option: message.option }),
            ...(message.dismiss ? { dismiss: true } : {}),
          });
        });
    } else if (message.type === "saveRule" && typeof message.rule !== "string") {
      const edited = message.rule;
      if (this.state.rules.some((item) => item.id === edited.id))
        await this.mutate(message, async (change) => {
          const { id, workspace, agent, toolName, match, session, risk } = edited;
          await call(client, "approval.saveRule", {
            rule: { id, workspace, agent, toolName, match, session, risk },
            change,
          });
          this.rules = null;
        });
    } else if (message.type === "removeRule" && typeof message.rule === "string") {
      const rule = this.state.rules.find((item) => item.id === message.rule);
      if (rule)
        await this.mutate(message, async (change) => {
          await call(client, "approval.removeRule", { rule: rule.id, change });
          this.rules = null;
        });
    }
  }

  /**
   * The reads of a selected desktop session over the remote connection (section 15.4): its
   * events, approvals and questions, and the module map of its workspace built on desktop (F29).
   */
  private async readRemote(
    row: SessionRow,
    selection: Selection | null,
    now: number,
  ): Promise<void> {
    const remote = activeRemote();
    if (!remote || remote.link.state !== "connected") return;
    const client = remote.client();
    const id = row.session.workspace;
    const reads: Promise<void>[] = [];
    const last = remote.watch.lastOf[id] ?? 0;
    if (selection && this.mustRead(row, now))
      reads.push(
        this.readSession(client, row, selection, now, (detail) => ({
          ...detail,
          session: remote.local(detail.session),
          approvals: detail.approvals.map((approval) => remote.local(approval)),
        })),
      );
    if (!this.panel) {
      await Promise.all(reads);
      return;
    }
    const known = this.remoteGraph;
    const first = known?.workspace !== id;
    if (
      first ||
      (!known.loading && (known.seq !== last || known.graph?.indexing) && now - known.at >= 1000)
    ) {
      const entry = {
        workspace: id,
        seq: last,
        at: now,
        graph: first ? null : (known?.graph ?? null),
        records: first ? null : (known?.records ?? null),
        loading: true,
      };
      this.remoteGraph = entry;
      const load = optional(client, "flow.graph", { workspace: id, level: "module" }).then(
        (graph) => {
          entry.loading = false;
          if (this.remoteGraph !== entry) return;
          entry.graph = graph;
          if (!first) this.update.poke();
        },
      );
      if (first) reads.push(load);
      // The checks come from desktop's whole journal of the workspace, as on its Project Map tab.
      // They follow in a state of their own: the session never waits for them.
      void this.readRemoteRecords(id).then((records) => {
        if (!records || this.remoteGraph?.workspace !== id) return;
        this.remoteGraph.records = records;
        this.update.poke();
      });
    }
    await Promise.all(reads);
  }

  /** Desktop's records of a workspace with what it committed since the last read, or null. */
  private async readRemoteRecords(workspace: string): Promise<FolderRecords | null> {
    if (this.remoteRecords?.workspace !== workspace) {
      this.dropRemoteRecords();
      const host = activeRemote()?.id;
      const source = mapPanelsOf(this.lemon)?.source(workspace, async () => true, host);
      if (!source) return null;
      this.remoteRecords = { workspace, env: source.env, dispose: source.dispose };
    }
    const { env } = this.remoteRecords;
    const top = env.workspaceRecord()?.root;
    return env.journalData().then(
      (data) => ({ ...data, top }),
      () => null,
    );
  }

  private dropRemoteRecords(): void {
    this.remoteRecords?.dispose();
    this.remoteRecords = null;
  }

  /**
   * A message about a desktop session (section 15.4): the same methods over the remote
   * connection, with `change` IDs. A call the dropped link cut off is not an error here: the
   * banner says desktop is away and the card shows the uncertain write.
   */
  private async remoteMessage(message: Extract<FromWebview, { host: string }>): Promise<void> {
    const { l10n } = this.lemon;
    const remote = activeRemote();
    if (!remote || message.host !== remote.id) {
      if (carries(message)) throw new NotTaken(l10n.t("window.send.noWorkspace"));
      return;
    }
    const client = remote.client();
    const host = remote.id;
    const row =
      "session" in message
        ? this.state.sessions.find(
            (item) => item.host === host && item.session.id === message.session,
          )
        : undefined;
    if ("session" in message && message.session !== null && !row) {
      if (carries(message)) throw new NotTaken(l10n.t("window.send.noSession"));
      return;
    }
    try {
      if (message.type === "select") {
        if (message.session === null) this.startChosen = true;
        this.select(message.session === null ? null : { host, session: message.session });
        if (message.target) this.pages.follow(message.target);
      } else if (message.type === "openTab") {
        // Desktop's Map, Changes, Impact and Run tabs read from desktop over the link (section 15.4).
        if (message.tab === "map") await vscode.commands.executeCommand("lemon.openMap", message);
        else if (message.tab === "changes" || message.tab === "run")
          await vscode.commands.executeCommand(
            message.tab === "changes" ? "lemon.openChanges" : "lemon.openRun",
            message,
          );
        else if (message.tab === "impact" && message.paths?.length)
          await vscode.commands.executeCommand("lemon.showImpact", message);
      } else if (message.type === "follow") {
        if (row) await this.setFollow(row.session, message.enabled);
      } else if (message.type === "openFile") {
        // A file, a version and an edit of desktop are read from desktop (section 6.8).
        const { workspace, tree, path, line } = message;
        await activeVersions()?.open({ host, workspace, tree, path }, line);
      } else if (message.type === "showDiff") {
        await this.actions?.showVersion(message.workspace, message.version, host);
      } else if (message.type === "decide") {
        await this.decide(message);
      } else if (message.type === "revertPreview") {
        if (message.target.kind === "edit")
          await vscode.commands.executeCommand("lemon.revertEdit", message);
      } else if (message.type === "start") {
        const workspace = remote.workspace(message.workspace ?? "");
        if (!workspace) throw new NotTaken(l10n.t("window.send.noWorkspace"));
        if (!(await confirmDesktopStart(message.tool))) throw new NotTaken(null);
        const { tool, mode, prompt, model, tools } = message;
        await this.mutate(
          message,
          async (change) => {
            const result = await call(client, "session.start", {
              workspace: workspace.id,
              tool,
              mode,
              prompt,
              tools,
              ...(model ? { model } : {}),
              change,
            });
            await this.showStarted(client, message.request!, workspace.id, result.session, host);
          },
          host,
        );
      } else if (message.type === "send" && row) {
        const route = messageRoute(row.session);
        if (route === "none") throw new NotTaken(l10n.t("window.send.ownChat"));
        if (route === "wait") {
          this.outbox.wait(message.request!);
          return;
        }
        await this.mutate(
          message,
          async (change) => {
            for (const [method, params] of messageCalls(row.session, message.text, change))
              await call(client, method, params);
          },
          host,
        );
      } else if (
        message.type === "pause" ||
        message.type === "continue" ||
        message.type === "interrupt" ||
        message.type === "stop" ||
        message.type === "resume"
      ) {
        await this.mutate(
          message,
          async (change) => {
            if (message.type === "stop" && row?.session.run) {
              const end = this.lemon.l10n.t("window.endSession");
              if (
                (await notify.warning(this.lemon.l10n.t("window.endRun"), { modal: true }, end)) !==
                end
              )
                return;
            }
            await call(client, `session.${message.type}`, {
              session: message.session,
              change,
              ...(message.type === "continue" && message.text ? { text: message.text } : {}),
            });
          },
          host,
        );
      } else if (message.type === "tools" && row) {
        await this.mutate(
          message,
          async (change) => {
            await call(client, "session.tools", {
              session: message.session,
              tools: toolsChoice(message.tools),
              change,
            });
          },
          host,
        );
      } else if (message.type === "approve") {
        const approval = this.detail?.approvals.find(
          (item) => item.id === message.approval && item.state === "pending",
        );
        if (approval)
          await this.mutate(
            message,
            async (change) => {
              await call(client, "approval.decide", {
                approval: approval.id,
                decision: message.decision,
                ...(message.reason ? { reason: message.reason } : {}),
                ...(message.rule ? { rule: message.rule } : {}),
                change,
              });
            },
            host,
          );
      } else if (message.type === "answer") {
        const question = this.detail?.questions.find(
          (item) => item.id === message.question && item.state === "pending",
        );
        if (question)
          await this.mutate(
            message,
            async (change) => {
              await call(client, "question.answer", {
                question: question.id,
                change,
                ...(message.answer ? { answer: message.answer } : {}),
                ...(message.option === undefined ? {} : { option: message.option }),
                ...(message.dismiss ? { dismiss: true } : {}),
              });
            },
            host,
          );
      } else if (message.type === "saveRule" && typeof message.rule !== "string") {
        // A rule of desktop is edited where it is stored: desktop's list names it first.
        const edited = message.rule;
        const { rules } = await call(client, "approval.rules", { workspace: edited.workspace });
        if (rules.some((item) => item.id === edited.id))
          await this.mutate(
            message,
            async (change) => {
              const { id, workspace, agent, toolName, match, session, risk } = edited;
              await call(client, "approval.saveRule", {
                rule: { id, workspace, agent, toolName, match, session, risk },
                change,
              });
            },
            host,
          );
      } else if (message.type === "removeRule" && typeof message.rule === "string") {
        const id = message.rule;
        let known = false;
        for (const { workspace } of remote.workspaces()) {
          const { rules } = await call(client, "approval.rules", { workspace: workspace.id });
          if ((known = rules.some((item) => item.id === id))) break;
        }
        if (known)
          await this.mutate(
            message,
            async (change) => {
              await call(client, "approval.removeRule", { rule: id, change });
            },
            host,
          );
      }
    } catch (error) {
      if (!isAway(error) || carries(message)) throw error;
      this.update.poke();
    }
  }

  /**
   * Selects the session the Start `request` made, unless the person chose what the window shows
   * since. It is read first: chosen before the lists have it, the window would show the start page
   * until its first event came. The page hears of the session and of the selection in one state, so
   * what was typed since Start stays in the field as the draft of that session (section 6.5).
   */
  private async showStarted(
    client: Parameters<typeof optional>[0],
    request: string,
    workspace: string,
    id: number,
    host = "local",
  ): Promise<void> {
    const read = await optional(client, "journal.session", { workspace, id, limit: 1 });
    const made = read?.session;
    if (made && host === "local") this.remember(made);
    else if (made) activeRemote()?.learn(made);
    const left = this.outbox.get(request)?.left;
    this.outbox.accept(request, { host, session: id });
    if (!left) this.show({ host, session: id });
  }

  private remember(session: Session): void {
    const records = this.summary.get(session.workspace) ?? [];
    this.summary.set(session.workspace, [
      session,
      ...records.filter(({ id }) => id !== session.id),
    ]);
  }

  /** A decision of the timeline: its number is of the message's host and workspace. */
  private async decide(message: Extract<FromWebview, { type: "decide" }>): Promise<void> {
    if (message.action === "confirm") await this.actions?.confirmDecision(message);
    if (message.action === "replace") await this.actions?.replaceDecision(message);
  }

  private async mutate(
    message: FromWebview,
    run: (change: string) => Promise<void>,
    host = "local",
  ): Promise<void> {
    const key = JSON.stringify(message);
    const pending = this.mutations.get(key);
    if (pending) return pending;
    // One answer to a request: its card shows until the next state is read, and another press of
    // Alt+A or Alt+D, or a click, in that time must not send a second one (section 8.5).
    const id =
      message.type === "approve"
        ? message.approval
        : message.type === "answer"
          ? message.question
          : null;
    const request = id && `${host}/${id}`;
    if (request) {
      if (this.answered.has(request)) return;
      this.answered.add(request);
    }
    const sent = run(newChangeId());
    this.mutations.set(key, sent);
    try {
      await sent;
      if (host === "local") this.lemon.service.pollNow();
      else activeRemote()?.kick();
      this.update.poke();
    } catch (error) {
      if (request) this.answered.delete(request);
      throw error;
    } finally {
      this.mutations.delete(key);
    }
  }

  /**
   * Alt+A and Alt+D go to the page while this window is the active editor and shows a card: the page
   * decides it, on either computer, with the reason typed in the composer. False without a card, and
   * `lemon.approve` and `lemon.deny` then ask which request is meant (section 8.5).
   */
  async cardKey(command: "approve" | "deny"): Promise<boolean> {
    const selected = this.state.selected;
    if (!this.ready || !this.panel?.active || !selected) return false;
    if (![...selected.approvals, ...selected.questions].some(({ state }) => state === "pending"))
      return false;
    await this.key(command);
    return true;
  }

  /**
   * Brings the window forward for a key pressed while the person types in it. A reveal of the active
   * tab takes the focus out of the page for 5 to 54 ms, and a letter typed then is lost (section 6.5).
   */
  front(): void {
    if (!this.panel?.active) this.open();
  }

  async key(command: KeyCommand): Promise<void> {
    if (WHILE_TYPING.has(command)) this.front();
    else this.open();
    const echo = ++this.echo;
    await this.signal({ type: "key", command, echo });
    if (this.ready && this.panel) {
      this.keyAck = await this.paint.until({ rev: -1, echo });
    }
  }

  private async signal(message: ToWebview): Promise<void> {
    if (message.type === "key" && message.command === "map") {
      this.mapPage.show();
      this.update.poke();
    }
    if (!this.ready || (!this.state.start && !this.state.selected)) this.pendingKeys.push(message);
    else await this.post(message);
  }

  async setMoveAvailable(available: boolean): Promise<void> {
    this.canMove = available;
    if (this.ready) await this.post(this.init());
  }

  private init(): ToWebview {
    return {
      type: "init",
      language: this.lemon.l10n.language,
      catalog: this.lemon.l10n.catalog(),
      keys: { ...keyLabels(process.platform), ...(this.canMove ? { move: "1" } : {}) },
    };
  }

  private async post(message: ToWebview): Promise<void> {
    this.last = message;
    if (message.type === "key" && message.echo !== undefined) this.sentEcho = message.echo;
    await this.panel?.webview.postMessage(message);
  }

  dispose(): void {
    this.close();
    this.update.dispose();
    this.emitter.dispose();
    for (const s of this.subscriptions) s.dispose();
  }
}

/** The session window, its serializer and the commands of slice S2. */
export function registerWindow(lemon: Lemon): {
  window: SessionWindow;
  disposables: vscode.Disposable[];
} {
  const window = new SessionWindow(lemon);
  void vscode.commands.getCommands(true).then((all) => {
    void window.setMoveAvailable(all.includes(MOVE_TO_NEW_WINDOW));
    void vscode.commands.executeCommand(
      "setContext",
      "lemon.canMoveToNewWindow",
      all.includes(MOVE_TO_NEW_WINDOW),
    );
  });
  return {
    window,
    disposables: [
      window,
      onCardKey((key) => window.cardKey(key)),
      vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, window.serializer),
      vscode.commands.registerCommand("lemon.openSessionWindow", (options) => window.open(options)),
      vscode.commands.registerCommand("lemon.openSessionWindowInNewWindow", async () => {
        window.open();
        if ((await vscode.commands.getCommands(true)).includes(MOVE_TO_NEW_WINDOW)) {
          await vscode.commands.executeCommand(MOVE_TO_NEW_WINDOW);
        }
      }),
      ...WINDOW_COMMANDS.map((id) =>
        vscode.commands.registerCommand(id, async (arg?: unknown) => {
          const command = id.slice("lemon.".length);
          // Alt+P in a Run tab pauses or continues its Run (section 14.7).
          if (command === "pauseSession" && fromKey(arg) && (await activeRunPanels()?.key("pause")))
            return;
          if (
            command === "continueSession" ||
            command === "resumeSession" ||
            command === "stopSession" ||
            command === "interruptSession"
          ) {
            const session = window.state.selected;
            // Alt+P and Alt+X have no argument; the menu of the session list has its row.
            if (arg === undefined && /^(continue|interrupt)/.test(command)) window.front();
            else window.open();
            if (session)
              return window.receive({
                type: command === "stopSession" ? "stop" : command.replace("Session", ""),
                host: session.host,
                session: session.session.id,
              });
            return;
          }
          if (command === "pauseSession" && arg !== undefined) window.open();
          return window.key(
            command === "pauseSession"
              ? "pause"
              : command === "openMapPage"
                ? "map"
                : (command as KeyCommand),
          );
        }),
      ),
    ],
  };
}
