// Entry of the LEMON extension (docs/extension.md, contract 2). Activation registers everything
// synchronously and connects to the host in the background: nothing here waits for the host.
//
// Each part registers itself through one function of the module its slice owns (section 28), so a
// slice changes its own module and never this file. Until a slice lands, its commands open the
// LEMON session window (`Lemon.registerWindowCommands`). The service, the Sessions and Decisions
// trees, the editor features and the commands they share are wired here.
import * as vscode from "vscode";
import { Actions } from "./actions";
import { activeApprovals, registerApprovals } from "./approvals";
import { BlameManager } from "./blame";
import { registerChanges } from "./changes";
import { registerCli } from "./cli";
import { registerCodeLens } from "./codelens";
import { registerCodexTrust } from "./codexTrust";
import { registerCommands } from "./commands";
import { registerConnect } from "./connect";
import { VERSION_SCHEME, VersionContent } from "./diff";
import { desktopDetails, EditorFeatures } from "./editor";
import { registerFollow } from "./follow";
import { registerImportSession } from "./importSession";
import { createL10n, type L10n } from "./l10n";
import { registerLatency } from "./latency";
import { Log } from "./log";
import { type MapPanels, registerMapPanel } from "./mapPanel";
import { type MapView, registerMapView } from "./mapView";
import { sayIn } from "./notify";
import { Recorder } from "./recorder";
import { sayRefusalsWith } from "./refusal";
import { registerRemote } from "./remote";
import { registerRevert } from "./revert";
import { registerRisk } from "./risk";
import { registerRuns } from "./runs";
import { LemonService } from "./service";
import type { TimelineTarget } from "./shared/messages";
import { StatusBar } from "./statusbar";
import { registerTerminal } from "./terminal";
import { DecisionsProvider, SessionsProvider, localizedTitle } from "./tree";
import { registerWindow, type SessionWindow } from "./window";
import { EpisodeDetails } from "./window/episodeDetails";
import { answerTestAudits } from "./window/page";

/** What opening the LEMON session window can ask for (section 6.1). */
export interface OpenWindowOptions {
  /** Keep the focus where it is (the activity bar opens the window this way). */
  preserveFocus?: boolean;
  /** The session to select, on the host that has it. */
  selection?: { host: string; session: number };
  /** Where in that session the link leads (section 6.4). */
  target?: TimelineTarget;
  /**
   * Reveals the pending request in its selected session: the oldest, or the one named, with its
   * rule form open for `alwaysAllow`.
   */
  focus?: "approval" | "composer" | "newRun" | { request: string; alwaysAllow?: true };
}

/** The LEMON session window as the other parts see it. */
export interface WindowControl {
  /** Opens the window, or reveals it when it is open: at most one per VS Code window. */
  open(options?: OpenWindowOptions): void;
  /** Ends the first run: the start screen gives way (section 6.6). */
  onboarded(): Promise<void>;
  /** Reads what the window shows again, the tools of the start screen included. */
  refresh(): Promise<void>;
}

/** What every part of the extension gets when it registers. */
export interface Lemon {
  readonly context: vscode.ExtensionContext;
  readonly log: Log;
  readonly service: LemonService;
  readonly l10n: L10n;
  /** Opens or reveals the LEMON session window. */
  openWindow(options?: OpenWindowOptions): void;
  /**
   * Ends the first run of the session window, as a connected agent or a started task does.
   * Optional, as is `refreshWindow`, so that the fakes of other parts' tests need not name it.
   */
  onboarded?(): Promise<void>;
  /** Reads the session window again: Connect and Disconnect change what its start screen shows. */
  refreshWindow?(): Promise<void>;
  /** The session selected in the session window; null when none is. Optional, as above. */
  selectedSession?(): { host: string; workspace: string; session: number } | null;
  /**
   * Registers commands whose slice has not landed yet: each opens the LEMON session window. The
   * slice that owns a command replaces this registration with its own.
   */
  registerWindowCommands(ids: readonly string[]): vscode.Disposable[];
}

/** What tests may use. */
export interface LemonApi {
  /** Milliseconds `activate` took, before the host connection. */
  activationMs: number;
  service: LemonService;
  l10n: L10n;
  window: SessionWindow;
  sessions: SessionsProvider;
  decisions: DecisionsProvider;
  map: MapPanels;
  mapView: MapView;
}

export function activate(context: vscode.ExtensionContext): LemonApi {
  const started = performance.now();
  answerTestAudits(
    context.extensionMode === vscode.ExtensionMode.Test && Boolean(process.env.LEMON_TEST_SHOTS),
  );
  const log = new Log();
  const { l10n, disposable: l10nWatch } = createL10n(context, log.line);
  // What a host refuses is said in the person's language wherever its error is shown.
  sayRefusalsWith((coded) => l10n.coded(coded));
  sayIn(l10n);
  const service = new LemonService(context, log);

  let window: WindowControl | null = null;
  const openWindow = (options?: OpenWindowOptions) => window?.open(options);
  const lemon: Lemon = {
    context,
    log,
    service,
    l10n,
    openWindow,
    onboarded: async () => {
      await window?.onboarded();
    },
    refreshWindow: async () => {
      await window?.refresh();
    },
    selectedSession: () => {
      const selected = opened.window.state.selected;
      return selected
        ? {
            host: selected.host ?? "local",
            workspace: selected.session.workspace,
            session: selected.session.id,
          }
        : null;
    },
    registerWindowCommands: (ids) =>
      ids.map((id) => vscode.commands.registerCommand(id, () => openWindow())),
  };
  const codexTrust = registerCodexTrust(lemon);
  const opened = registerWindow(lemon);
  window = opened.window;

  // The parts the trees, the editor features and the commands share.
  const details = new EpisodeDetails(service);
  const content = new VersionContent(lemon);
  const blame = new BlameManager(service);
  const desktop = desktopDetails();
  const actions = new Actions(context, service, details, content, blame, opened.window, desktop);
  opened.window.attachActions(actions);
  const mapViewReg = registerMapView(lemon);
  const mapPanelReg = registerMapPanel(lemon);
  const sessions = new SessionsProvider(service, opened.window, l10n);
  const decisions = new DecisionsProvider(service, l10n);
  const sessionsView = vscode.window.createTreeView("lemon.sessions", {
    treeDataProvider: sessions,
  });
  const decisionsView = vscode.window.createTreeView("lemon.decisions", {
    treeDataProvider: decisions,
  });
  sessions.visible = sessionsView.visible;
  const updateBadge = () => {
    const n = decisions.assumptions();
    decisionsView.badge =
      n > 0 ? { value: n, tooltip: l10n.t("common.decisionsNeedYou", { count: n }) } : undefined;
  };
  updateBadge();
  const languageBadge = l10n.onDidChange(updateBadge);

  context.subscriptions.push(
    log,
    l10nWatch,
    service,
    ...opened.disposables,
    blame,
    sessions,
    decisions,
    sessionsView,
    decisionsView,
    localizedTitle(sessionsView, l10n, "view.sessions"),
    localizedTitle(decisionsView, l10n, "view.decisions"),
    sessionsView.onDidChangeVisibility((e) => {
      sessions.visible = e.visible;
      if (e.visible) {
        sessions.refresh();
        opened.window.containerVisible();
      }
    }),
    service.onDidChange(updateBadge),
    new vscode.Disposable(() => languageBadge.dispose()),
    new EditorFeatures(service, blame, details, desktop),
    new Recorder(service),
    content,
    vscode.workspace.registerTextDocumentContentProvider(VERSION_SCHEME, content),
    ...registerCommands(actions, service, log, l10n),
    // One part per slice.
    ...registerLatency(lemon),
    ...registerFollow(lemon, opened.window, content),
    ...registerApprovals(lemon),
    new StatusBar(service, opened.window, l10n, activeApprovals()),
    ...registerConnect(lemon),
    ...registerImportSession(lemon),
    ...mapViewReg.disposables,
    ...mapPanelReg.disposables,
    ...registerChanges(lemon, { content }),
    ...registerRevert(lemon, { blame }),
    ...registerRuns(lemon),
    ...registerRemote(lemon),
    ...registerRisk(lemon),
    ...registerCodeLens(lemon),
    ...codexTrust,
    ...registerTerminal(lemon),
    ...registerCli(lemon),
  );

  const activationMs = Math.round((performance.now() - started) * 10) / 10;
  log.line(`LEMON activated in ${activationMs} ms.`);

  // Everything below runs after activation has returned.
  setImmediate(() => {
    void service.start();
    void opened.window.revealFirstRun();
  });

  return {
    activationMs,
    service,
    l10n,
    window: opened.window,
    sessions,
    decisions,
    map: mapPanelReg.panels,
    mapView: mapViewReg.view,
  };
}

export function deactivate(): void {
  // Disposables are disposed by VS Code. The host keeps running; the client child ends with its input.
}
