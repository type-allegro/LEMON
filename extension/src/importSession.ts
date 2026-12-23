// Importing a past session (docs/extension.md section 11.5): `LEMON: Import a Past Session…` picks a
// tool and a transcript of the workspace and imports it through `transcript.list` and
// `transcript.import`, then opens the LEMON session window.
import * as vscode from "vscode";
import { errorMessage, hostRpc } from "./changes/validate";
import type { Lemon } from "./extension";
import { ageLabel } from "./format";
import { notify } from "./notify";
import { agentIcon } from "./tree";
import { newChangeId } from "./journal";
import type { PastSession, Tool } from "./shared/journal";

export const IMPORT_COMMANDS = ["lemon.importSession"] as const;

export const IMPORT_TOOLS: readonly Tool[] = ["claude-code", "codex", "cursor"];

/** What `transcript.list` returns per session; `size` is the file's bytes (section 11.5). */
export type ListedSession = PastSession & { size?: number; appChat?: boolean };

export interface ImportResult {
  session: number;
  episodes: number;
  events: number;
  edits: number;
}

/** The parts of VS Code and the host the command uses, replaceable in tests. */
export interface ImportEnv {
  workspaces(): { id: string; name: string }[];
  pickWorkspace(items: { id: string; name: string }[]): PromiseLike<string | undefined>;
  pickTool(tools: readonly Tool[]): PromiseLike<Tool | undefined>;
  pickSession(
    sessions: ListedSession[],
    tool: Tool,
    project: string,
  ): PromiseLike<ListedSession | undefined>;
  /** `unread` counts the transcripts that say nothing LEMON can read (section 11.5). */
  list(workspace: string, tool: Tool): PromiseLike<{ sessions: ListedSession[]; unread?: number }>;
  import(workspace: string, path: string): PromiseLike<ImportResult>;
  info(message: string): void;
  error(message: string): void;
  /** Opens the session window on the imported session. */
  open(workspace: string, session: number): void;
}

/**
 * One agent of the first quick pick: its name with the badge every other list gives it (the
 * letter C, X or U in the agent's color, `sidebar-live-*.png`), its box filled, because the selected
 * row of a quick pick is a strong blue in which the letter and its outline alone drown (N6-P2-4).
 */
export function toolItem(
  lemon: Pick<Lemon, "l10n">,
  tool: Tool,
): vscode.QuickPickItem & { tool: Tool } {
  return { label: lemon.l10n.t(`import.tool.${tool}`), iconPath: agentIcon(tool, "filled"), tool };
}

/** The transcript summary supplies the title (or first prompt), relative age and project. */
export function sessionItem(
  lemon: Pick<Lemon, "l10n">,
  s: ListedSession,
  project: string,
  now = Date.now(),
): vscode.QuickPickItem & { session: ListedSession } {
  const parts = [
    project,
    now - s.updated < 7 * 86_400_000
      ? ageLabel(lemon.l10n, s.updated, now)
      : new Intl.RelativeTimeFormat(lemon.l10n.language).format(
          -Math.floor((now - s.updated) / 86_400_000),
          "day",
        ),
  ];
  // A long transcript is not read whole for the list, so its prompts are not counted.
  if (s.prompts !== null) parts.push(lemon.l10n.t("import.item.prompts", { count: s.prompts }));
  if (s.imported) parts.push(lemon.l10n.t("import.item.imported"));
  return {
    label: s.title || s.session,
    detail: parts.join(" · "),
    // What each button does is its icon: a file to open, then the path to copy (N4-P2-40).
    buttons: [
      {
        iconPath: new vscode.ThemeIcon("go-to-file"),
        tooltip: `${lemon.l10n.t("import.item.openTranscript")}\n${s.path}`,
      },
      {
        iconPath: new vscode.ThemeIcon("copy"),
        tooltip: `${lemon.l10n.t("import.item.copyPath")}\n${s.path}`,
      },
    ],
    session: s,
  };
}

/** Runs the command's steps against `env`. Returns what `transcript.import` returned, or undefined. */
export async function runImport(
  lemon: Pick<Lemon, "l10n">,
  env: ImportEnv,
): Promise<ImportResult | undefined> {
  const t = lemon.l10n.t.bind(lemon.l10n);
  const workspaces = env.workspaces();
  if (workspaces.length === 0) {
    env.info(t("import.noWorkspace"));
    return undefined;
  }
  const only = workspaces.length === 1 ? workspaces[0] : undefined;
  const workspace = only ? only.id : await env.pickWorkspace(workspaces);
  if (workspace === undefined) return undefined;
  const tool = await env.pickTool(IMPORT_TOOLS);
  if (tool === undefined) return undefined;
  let sessions: ListedSession[];
  try {
    const found = await env.list(workspace, tool);
    sessions = found.sessions;
    if (found.unread)
      env.info(t("import.unread", { count: found.unread, tool: t(`import.tool.${tool}`) }));
  } catch (error) {
    env.error(t("import.failed", { error: errorMessage(error) }));
    return undefined;
  }
  if (sessions.length === 0) {
    env.info(t("import.none", { tool: t(`import.tool.${tool}`) }));
    return undefined;
  }
  const chosen = await env.pickSession(
    sessions,
    tool,
    workspaces.find((w) => w.id === workspace)?.name ?? workspace,
  );
  if (chosen === undefined) return undefined;
  try {
    const result = await env.import(workspace, chosen.path);
    env.info(
      t("import.done", {
        title: chosen.title || chosen.session,
        count: result.episodes,
        edits: result.edits,
      }),
    );
    env.open(workspace, result.session);
    return result;
  } catch (error) {
    env.error(t("import.failed", { error: errorMessage(error) }));
    return undefined;
  }
}

function vscodeEnv(lemon: Lemon): ImportEnv {
  const t = lemon.l10n.t.bind(lemon.l10n);
  return {
    workspaces: () =>
      lemon.service
        .stateList()
        .filter((s) => s.id)
        .map((s) => ({ id: s.id as string, name: s.folder.name })),
    pickWorkspace: async (items) =>
      (
        await vscode.window.showQuickPick(
          items.map((w) => ({ label: w.name, id: w.id })),
          { placeHolder: t("import.pickWorkspace") },
        )
      )?.id,
    pickTool: async (tools) =>
      (
        await vscode.window.showQuickPick(
          tools.map((tool) => toolItem(lemon, tool)),
          { placeHolder: t("import.pickTool") },
        )
      )?.tool,
    pickSession: (sessions, tool, project) =>
      new Promise((resolve) => {
        const pick = vscode.window.createQuickPick<ReturnType<typeof sessionItem>>();
        pick.items = sessions.map((s) => sessionItem(lemon, s, project));
        pick.placeholder = t("import.pickSession", { tool: t(`import.tool.${tool}`) });
        pick.matchOnDetail = true;
        pick.onDidTriggerItemButton(({ item, button }) => {
          if (button === item.buttons?.[0]) {
            // The pick stays open: the file shows in a preview tab without taking the focus.
            void Promise.resolve(
              vscode.window.showTextDocument(vscode.Uri.file(item.session.path), {
                preview: true,
                preserveFocus: true,
              }),
            ).catch(() => undefined);
          } else void vscode.env.clipboard.writeText(item.session.path);
        });
        pick.onDidAccept(() => {
          resolve(pick.selectedItems[0]?.session);
          pick.hide();
        });
        pick.onDidHide(() => {
          resolve(undefined);
          pick.dispose();
        });
        pick.show();
      }),
    list: (workspace, tool) =>
      hostRpc<{ sessions: ListedSession[]; unread?: number }>(
        lemon.service,
        lemon.l10n,
        "transcript.list",
        { workspace, tool },
      ),
    import: (workspace, path) =>
      hostRpc<ImportResult>(
        lemon.service,
        lemon.l10n,
        "transcript.import",
        { workspace, path, change: newChangeId() },
        120_000,
      ),
    info: (message) => void notify.info(message),
    error: (message) => void notify.error(message),
    open: (_workspace, session) => lemon.openWindow({ selection: { host: "local", session } }),
  };
}

export function registerImportSession(lemon: Lemon): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand("lemon.importSession", async () => {
      await runImport(lemon, vscodeEnv(lemon));
    }),
  ];
}
