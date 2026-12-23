// The sidebar `CHANGES` tree view (`lemon.changesView`, docs/extension.md section 6.7):
// follows the active Changes tab's scope and otherwise lists the selected session's current episode,
// with status letters (A, M, D) and inline Diff and Revert actions.
import { basename, dirname } from "node:path";
import * as vscode from "vscode";
import type { Lemon } from "../extension";
import { clip } from "../format";
import type { Language } from "../l10n";
import type { ChangeFile, ChangeScope, ChangesMethods } from "../shared/changes";
import type { ChangesState } from "../shared/messages";
import type { WorkspaceState } from "../state";
import type { TreeServed } from "../tree";
import { hostRpc } from "./validate";

export const CHANGES_VIEW = "lemon.changesView";

/**
 * The longest command a row's description writes: the sidebar is narrow and the status letter after
 * it must stay in view, so a longer command is cut and the tooltip says it whole.
 */
export const VIEW_COMMAND_MAX = 22;

function statusKey(status: ChangeFile["status"]): string {
  switch (status) {
    case "added":
      return "changes.view.status.added";
    case "deleted":
      return "changes.view.status.deleted";
    case "renamed":
      return "changes.view.status.renamed";
    default:
      return "changes.view.status.modified";
  }
}

function commandOfFile(file: ChangeFile): string | null {
  if (file.confidence.level !== "command") return null;
  const cmd = file.confidence.reason.args["command"];
  return typeof cmd === "string" && cmd.length > 0 ? cmd : null;
}

/**
 * How a row names its checkout: a Run's worktree by its agent's letter, as the Changes tab does,
 * another by its path. The sidebar cuts the end of a line, so of a long path it writes the last
 * folder, and the tooltip has the whole.
 */
function checkoutName(
  lemon: Lemon,
  file: ChangeFile,
  agents: readonly { session: number | null; letter: string }[],
): string {
  const session = file.edits.at(-1)?.session;
  const letter =
    session === undefined ? undefined : agents.find((a) => a.session === session)?.letter;
  if (letter) return lemon.l10n.t("changes.view.worktree", { letter });
  if (!file.tree) return lemon.l10n.t("changes.view.mainFolder");
  return file.tree.split("/").length > 2 ? `…/${basename(file.tree)}` : file.tree;
}

/**
 * One file row of the sidebar `CHANGES` view. Carries `DiffTarget` fields (`workspace`, `event`,
 * `episode`, `path`) so the inline `lemon.showDiff` command works directly, plus `tree` and `scope`
 * for inline `lemon.revertFile`.
 */
export class ChangeTreeItem extends vscode.TreeItem {
  readonly workspace: string;
  readonly event: number;
  readonly episode: number;
  readonly session: number | undefined;
  readonly path: string;
  readonly tree: string;
  readonly scope: ChangeScope;
  readonly file: ChangeFile;

  constructor(
    lemon: Lemon,
    workspace: string,
    scope: ChangeScope,
    episodeId: number,
    file: ChangeFile,
    /** The checkout the file is in, where the rows are of several. */
    checkout = "",
  ) {
    const name = basename(file.path) || file.path;
    super(name, vscode.TreeItemCollapsibleState.None);
    const lastEdit = file.edits[file.edits.length - 1];
    this.workspace = workspace;
    this.event = lastEdit?.event ?? 0;
    this.episode = lastEdit?.episode ?? episodeId;
    this.session = lastEdit?.session;
    this.path = file.path;
    this.tree = file.tree;
    this.scope = scope;
    this.file = file;

    const status = lemon.l10n.t(statusKey(file.status));
    const cmd = commandOfFile(file);
    const folder = dirname(file.path);
    if (cmd) {
      this.label = `${name}  ${status}`;
      this.description = lemon.l10n.t("changes.view.byCommand", {
        command: clip(cmd, VIEW_COMMAND_MAX),
      });
    } else {
      const place = folder && folder !== "." ? folder : "";
      this.description = place ? `${place}  ${status}` : status;
    }
    if (checkout) this.description = `${this.description}  ${checkout}`;
    if (file.reverted)
      this.description = `${this.description}  ${lemon.l10n.t("changes.view.reverted")}`;
    this.iconPath = new vscode.ThemeIcon(cmd ? "terminal" : "file");
    // A file a revert took all of it back in opens its diff, but there is nothing to revert in it.
    this.contextValue = file.reverted ? "lemon.changeFileReverted" : "lemon.changeFile";
    const path = file.tree ? `${file.tree}/${file.path}` : file.path;
    const tooltip = file.reverted
      ? lemon.l10n.t("changes.view.revertedTooltip", { path, at: file.reverted.at })
      : lemon.l10n.t("changes.view.tooltip", {
          path,
          status,
          added: file.added,
          removed: file.removed,
        });
    this.tooltip = cmd
      ? `${tooltip}
${lemon.l10n.t("changes.view.byCommand", { command: cmd })}`
      : tooltip;
    if (this.event > 0) {
      this.command = {
        command: "lemon.showDiff",
        title: lemon.l10n.t("changes.tabTitle"),
        arguments: [
          {
            workspace: this.workspace,
            event: this.event,
            episode: this.episode,
            path: this.path,
          },
        ],
      };
    }
  }
}

interface ActiveScope {
  state?: WorkspaceState;
  workspace: string;
  scope: ChangeScope;
  episodeId: number;
  episodeNumber: number | null;
}

/** Picks the selected session's current episode (or newest agent episode in the workspace). */
export function pickActiveScope(
  lemon: Lemon,
  preferredSession?: { workspace: string; session: number } | null,
): ActiveScope | null {
  const states = lemon.service.stateList().filter((s) => s.id);
  if (states.length === 0) return null;

  if (preferredSession) {
    const state = lemon.service.stateByWorkspace(preferredSession.workspace);
    if (state?.id) {
      const sess = state.sessions.get(preferredSession.session);
      const epId = sess?.episodes[sess.episodes.length - 1];
      if (epId !== undefined) {
        return {
          state,
          workspace: state.id,
          scope: { episode: epId },
          episodeId: epId,
          episodeNumber: state.episodes.get(epId)?.number ?? null,
        };
      }
      return {
        state,
        workspace: state.id,
        scope: { session: preferredSession.session },
        episodeId: 0,
        episodeNumber: null,
      };
    }
  }

  // With no selected session, prefer the newest agent episode that has changes. A later read-only
  // turn does not hide the changes that the person is reviewing in an editor.
  let newestEdited: ActiveScope | null = null;
  let newestEditedAt = -1;
  let bestAgent: ActiveScope | null = null;
  let bestAgentAt = -1;
  let bestAny: ActiveScope | null = null;
  let bestAnyAt = -1;

  for (const state of states) {
    if (!state.id) continue;
    for (const ep of state.episodes.values()) {
      const at = ep.ended ?? ep.started;
      if (ep.actor === "person" || ep.actor === "git" || !ep.counts?.edits || at <= newestEditedAt)
        continue;
      newestEditedAt = at;
      newestEdited = {
        state,
        workspace: state.id,
        scope: { episode: ep.id },
        episodeId: ep.id,
        episodeNumber: ep.number,
      };
    }
    // `s.episodes` lists the session's episodes, the newest last (section 22.2).
    const sessions = [...state.sessions.values()].sort((a, b) => b.updated - a.updated);
    if (sessions.length > 0) {
      for (const s of sessions) {
        const epId = s.episodes[s.episodes.length - 1];
        const scope: ChangeScope = epId !== undefined ? { episode: epId } : { session: s.id };
        const candidate: ActiveScope = {
          state,
          workspace: state.id,
          scope,
          episodeId: epId ?? 0,
          episodeNumber: epId !== undefined ? (state.episodes.get(epId)?.number ?? null) : null,
        };
        if (s.actor !== "person" && s.actor !== "git" && s.updated > bestAgentAt) {
          bestAgentAt = s.updated;
          bestAgent = candidate;
        }
        if (s.updated > bestAnyAt) {
          bestAnyAt = s.updated;
          bestAny = candidate;
        }
      }
      continue;
    }
    for (const ep of state.episodeList()) {
      const at = ep.ended ?? ep.started;
      const candidate: ActiveScope = {
        state,
        workspace: state.id,
        scope: { episode: ep.id },
        episodeId: ep.id,
        episodeNumber: ep.number,
      };
      if (ep.actor !== "person" && ep.actor !== "git" && at > bestAgentAt) {
        bestAgentAt = at;
        bestAgent = candidate;
      }
      if (at > bestAnyAt) {
        bestAnyAt = at;
        bestAny = candidate;
      }
    }
  }
  return newestEdited ?? bestAgent ?? bestAny;
}

export class ChangesViewProvider
  implements vscode.TreeDataProvider<ChangeTreeItem>, vscode.Disposable
{
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly subscriptions: vscode.Disposable[] = [];
  private view: vscode.TreeView<ChangeTreeItem> | null = null;
  private items: ChangeTreeItem[] = [];
  private active: ActiveScope | null = null;
  private preferredSession: { workspace: string; session: number } | null = null;
  private panelState: ChangesState | null = null;
  private panelScopeNumber: number | undefined;
  /** The language the rows were made in; null before the first. */
  private itemsLanguage: Language | null = null;
  /** The last root it served, as the Sessions and Decisions trees keep it (../tree.ts). */
  served: TreeServed | undefined;
  private loading = false;
  private queued = false;
  private disposed = false;

  constructor(private readonly lemon: Lemon) {
    this.subscriptions.push(lemon.service.onDidChange(() => void this.refresh()));
    const l10nSub = lemon.l10n.onDidChange(() => void this.refresh());
    this.subscriptions.push(new vscode.Disposable(() => l10nSub.dispose()));
  }

  attach(view: vscode.TreeView<ChangeTreeItem>): void {
    this.view = view;
    this.subscriptions.push(
      view.onDidChangeVisibility((e) => {
        if (e.visible) void this.refresh();
      }),
    );
    void this.refresh();
  }

  setSession(workspace: string, session: number): void {
    this.preferredSession = { workspace, session };
    void this.refresh();
  }

  setPanelScope(state: ChangesState | null, number?: number): void {
    // This native tree and its file actions belong to this computer.
    this.panelState = state?.host === "local" ? state : null;
    this.panelScopeNumber = number;
    void this.refresh();
  }

  currentScope(): ActiveScope | null {
    return this.active;
  }

  currentItems(): readonly ChangeTreeItem[] {
    return this.items;
  }

  getTreeItem(element: ChangeTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): ChangeTreeItem[] {
    this.served = {
      seq: (this.served?.seq ?? 0) + 1,
      language: this.itemsLanguage ?? this.lemon.l10n.language,
    };
    return this.items;
  }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    if (this.loading) {
      this.queued = true;
      return;
    }
    this.loading = true;
    try {
      do {
        this.queued = false;
        const panel = this.panelState;
        const active: ActiveScope | null = panel
          ? {
              workspace: panel.workspace,
              scope: panel.scope,
              episodeId: "episode" in panel.scope ? panel.scope.episode : 0,
              episodeNumber:
                "episode" in panel.scope ? (this.panelScopeNumber ?? panel.scope.episode) : null,
            }
          : pickActiveScope(this.lemon, this.preferredSession);
        this.active = active;
        if (!active || (!panel && !this.lemon.service.client)) {
          this.items = [];
          this.itemsLanguage = this.lemon.l10n.language;
          if (this.view) this.view.description = undefined;
          this.emitter.fire();
          continue;
        }
        try {
          const result =
            panel ??
            (await hostRpc<ChangesMethods["changes.list"]["result"]>(
              this.lemon.service,
              this.lemon.l10n,
              "changes.list",
              { workspace: active.workspace, scope: active.scope },
            ));
          if (this.disposed) return;
          const ofTrees = new Set(result.files.map((f) => f.tree)).size > 1;
          const agents = "run" in active.scope ? (panel?.run?.agents ?? []) : [];
          this.items = result.files.map(
            (file) =>
              new ChangeTreeItem(
                this.lemon,
                active.workspace,
                active.scope,
                active.episodeId,
                file,
                ofTrees ? checkoutName(this.lemon, file, agents) : "",
              ),
          );
          this.itemsLanguage = this.lemon.l10n.language;
          if (this.view) {
            this.view.description =
              "run" in active.scope
                ? this.lemon.l10n.t("changes.view.runDesc", {
                    number: panel?.run?.number ?? active.scope.run,
                  })
                : "session" in active.scope
                  ? this.lemon.l10n.t("changes.view.sessionDesc")
                  : active.episodeNumber !== null
                    ? this.lemon.l10n.t("changes.view.episodeDesc", {
                        number: active.episodeNumber,
                      })
                    : panel
                      ? this.lemon.l10n.t("changes.view.otherDesc")
                      : undefined;
          }
        } catch {
          this.items = [];
          this.itemsLanguage = this.lemon.l10n.language;
        }
        this.emitter.fire();
      } while (this.queued && !this.disposed);
    } finally {
      this.loading = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const s of this.subscriptions) s.dispose();
    this.emitter.dispose();
  }
}
