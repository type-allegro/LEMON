// Changes, Impact and the sidebar `CHANGES` view (docs/extension.md sections 6.7, 12.9 and 13):
// registers the `lemon.changesView` tree, the `lemon.changes` and `lemon.impact` webview panels
// with their serializers, and the commands `lemon.openChanges`, `lemon.showImpact` and
// `lemon.runRelatedTests`.
import * as vscode from "vscode";
import type { VersionContent } from "../diff";
import type { Lemon } from "../extension";
import { bindLocalizedTitle } from "../l10n";
import { notify } from "../notify";
import { hostPath } from "../paths";
import { activeRevertPanels } from "../revert";
import type { ChangeScope } from "../shared/changes";
import {
  CHANGES_DIFF_SCHEME,
  CHANGES_VIEW_TYPE,
  ChangesPanels,
  changesDiffContent,
  type ChangesOpenRequest,
} from "./changesPanel";
import { CHANGES_VIEW, ChangesViewProvider, pickActiveScope } from "./changesView";
import {
  IMPACT_VIEW_TYPE,
  ImpactPanels,
  runTestsInTerminal,
  type ImpactOpenRequest,
} from "./impactPanel";
import { isNonEmptyStr, parseScope } from "./validate";

export { CHANGES_VIEW, CHANGES_VIEW_TYPE, IMPACT_VIEW_TYPE };

export const CHANGES_COMMANDS = [
  "lemon.openChanges",
  "lemon.showImpact",
  "lemon.runRelatedTests",
] as const;

export interface ChangesDeps {
  content?: VersionContent;
}

let currentChanges: ChangesPanels | null = null;
let currentImpact: ImpactPanels | null = null;
let currentView: ChangesViewProvider | null = null;

/** Active controllers for e2e tests and cross-tab wiring. */
export function activeChangesPanels(): ChangesPanels | null {
  return currentChanges;
}

export function activeImpactPanels(): ImpactPanels | null {
  return currentImpact;
}

export function activeChangesView(): ChangesViewProvider | null {
  return currentView;
}

function resolveImpactFromEditor(lemon: Lemon, arg?: unknown): ImpactOpenRequest | null {
  const o = typeof arg === "object" && arg !== null ? (arg as Record<string, unknown>) : null;
  if (
    o &&
    typeof o.workspace === "string" &&
    Array.isArray(o.paths) &&
    o.paths.length > 0 &&
    o.paths.every((p) => isNonEmptyStr(p))
  ) {
    return {
      host: typeof o.host === "string" ? o.host : "local",
      workspace: o.workspace,
      paths: o.paths as string[],
      symbols: Array.isArray(o.symbols)
        ? o.symbols.filter((s): s is string => isNonEmptyStr(s, 200))
        : undefined,
      level:
        o.level === "symbol" || o.level === "file" || o.level === "module" ? o.level : undefined,
      scope: parseScope(o.scope) ?? undefined,
    };
  }
  const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
  if (!uri || uri.scheme !== "file") return null;
  const state = lemon.service.stateFor(uri);
  if (!state?.id) return null;
  const rel = hostPath(state, uri.fsPath, process.platform);
  if (!rel) return null;
  return { workspace: state.id, paths: [rel] };
}

/**
 * What `LEMON: Open Changes` shows when it is told nothing: the session selected in LEMON's window,
 * at its newest episode that changed a file, else that session as a whole; null when none is
 * selected (section 13.1).
 */
function selectedScope(lemon: Lemon): ChangesOpenRequest | null {
  const selected = lemon.selectedSession?.();
  if (!selected) return null;
  const { host, workspace, session } = selected;
  const state = host === "local" ? lemon.service.stateByWorkspace(workspace) : undefined;
  const episodes = state?.sessions.get(session)?.episodes ?? [];
  const changed = [...episodes].reverse().find((id) => state?.episodes.get(id)?.counts?.edits);
  return { host, workspace, scope: changed === undefined ? { session } : { episode: changed } };
}

export function registerChanges(lemon: Lemon, deps: ChangesDeps = {}): vscode.Disposable[] {
  const viewProvider = new ChangesViewProvider(lemon);
  const impactPanels = new ImpactPanels(lemon, {
    openChanges: async ({ host, workspace, scope }) => {
      await changesPanels.open({ host, workspace, scope });
    },
  });
  const changesPanels = new ChangesPanels(lemon, {
    content: deps.content,
    onActiveState: (state, number) => viewProvider.setPanelScope(state, number),
    openImpact: async (req) => {
      await impactPanels.open(req);
    },
    openRevert: async (req) => {
      const revert = activeRevertPanels();
      if (revert) {
        await revert.open({ ...req, from: "changes" });
      } else {
        await vscode.commands.executeCommand("lemon.revertEpisode", {
          host: req.host,
          workspace: req.workspace,
          target: req.target,
        });
      }
    },
  });

  const treeView = vscode.window.createTreeView(CHANGES_VIEW, {
    treeDataProvider: viewProvider,
  });
  viewProvider.attach(treeView);
  const title = bindLocalizedTitle(lemon.l10n, treeView, "view.changes");

  currentChanges = changesPanels;
  currentImpact = impactPanels;
  currentView = viewProvider;

  return [
    title,
    treeView,
    viewProvider,
    changesPanels,
    impactPanels,
    new vscode.Disposable(() => {
      if (currentChanges === changesPanels) currentChanges = null;
      if (currentImpact === impactPanels) currentImpact = null;
      if (currentView === viewProvider) currentView = null;
    }),
    vscode.workspace.registerTextDocumentContentProvider(CHANGES_DIFF_SCHEME, changesDiffContent),
    vscode.window.registerWebviewPanelSerializer(CHANGES_VIEW_TYPE, changesPanels.serializer()),
    vscode.window.registerWebviewPanelSerializer(IMPACT_VIEW_TYPE, impactPanels.serializer()),

    vscode.commands.registerCommand("lemon.openChanges", async (arg?: unknown) => {
      const o = typeof arg === "object" && arg !== null ? (arg as Record<string, unknown>) : null;
      if (o && typeof o.workspace === "string") {
        const scope = parseScope(o.scope);
        if (scope) {
          const req: ChangesOpenRequest = {
            host: typeof o.host === "string" ? o.host : "local",
            workspace: o.workspace,
            scope,
            file: typeof o.file === "string" ? o.file : undefined,
          };
          await changesPanels.open(req);
          return;
        }
      }
      const selected = selectedScope(lemon);
      if (selected) {
        await changesPanels.open(selected);
        return;
      }
      const active = viewProvider.currentScope() ?? pickActiveScope(lemon);
      if (active) {
        await changesPanels.open({ workspace: active.workspace, scope: active.scope });
        return;
      }
      const workspace = changesPanels.defaultWorkspace();
      if (!workspace) {
        void notify.info(lemon.l10n.t("changes.error.noWorkspace"));
        return;
      }
      const scope: ChangeScope = changesPanels.defaultScope(workspace) ?? { since: 0 };
      await changesPanels.open({ workspace, scope });
    }),

    vscode.commands.registerCommand("lemon.showImpact", async (arg?: unknown) => {
      const req = resolveImpactFromEditor(lemon, arg);
      if (req) {
        await impactPanels.open(req);
        return;
      }
      const active = viewProvider.currentScope() ?? pickActiveScope(lemon);
      const firstFile = viewProvider.currentItems()[0]?.path;
      if (active && firstFile) {
        const { workspace, scope } = active;
        await impactPanels.open({ workspace, paths: [firstFile], scope });
        return;
      }
      void notify.info(lemon.l10n.t("changes.impact.noFile"));
    }),

    vscode.commands.registerCommand("lemon.runRelatedTests", async (arg?: unknown) => {
      const o = typeof arg === "object" && arg !== null ? (arg as Record<string, unknown>) : null;
      if (
        o &&
        typeof o.workspace === "string" &&
        Array.isArray(o.commands) &&
        o.commands.every((c) => typeof c === "string")
      ) {
        runTestsInTerminal(lemon, o.workspace, o.commands as string[]);
        return;
      }
      const active = impactPanels.activeTests();
      if (active && active.commands.length > 0) {
        runTestsInTerminal(lemon, active.workspace, active.commands);
        return;
      }
      void notify.info(lemon.l10n.t("changes.error.noTests"));
    }),
  ];
}
