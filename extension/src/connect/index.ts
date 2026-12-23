// Connect and Disconnect (docs/extension.md section 4.14) for Claude Code, Codex and Cursor: the
// commands, the quick pick of "LEMON: Connect an Agent…" and the sentences. What they do to the
// files is in ./run.ts, which has no vscode import and is tested with temporary folders.
import { homedir } from "node:os";
import { basename, dirname, sep } from "node:path";
import * as vscode from "vscode";
import { codexTrustStatus, lookAtCodexTrust } from "../codexTrust";
import type { Lemon } from "../extension";
import { followWhileInput } from "../follow";
import { notify } from "../notify";
import { cursorHooksFile, hookWarning } from "../paths";
import { cursorHooksWritten, lookAtCursorHooks, registerCursorReload } from "./cursorReload";
import type { Refusal } from "./restore";
import { connectTool, disconnectTool, statusOfTool } from "./run";
import type { ToolStatus } from "./status";
import { claudeSettingsFile, type PlanEnv, type ToolId } from "./tools";

const AGENTS: { id: ToolId; label: string }[] = [
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "cursor", label: "Cursor" },
];
/** The file with Cursor's hooks, as Connect names what it changed. */
const CURSOR_HOOKS = basename(cursorHooksFile());
const labelOf = (tool: ToolId) => AGENTS.find((a) => a.id === tool)?.label ?? tool;

const fileFolders = (): vscode.WorkspaceFolder[] =>
  (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file");

function planFor(lemon: Lemon, folder?: vscode.WorkspaceFolder): PlanEnv {
  const plan: PlanEnv = {
    root: lemon.service.currentRoot(),
    home: homedir(),
    env: process.env,
    platform: process.platform,
  };
  if (folder) plan.workspace = folder.uri.fsPath;
  return plan;
}

/** The folder a command acts on: the only one, or the person's pick. */
async function pickFolder(lemon: Lemon): Promise<vscode.WorkspaceFolder | undefined> {
  const folders = fileFolders();
  if (folders.length === 0) {
    void notify.warning(lemon.l10n.t("connect.noFolder"));
    return undefined;
  }
  if (folders.length === 1) return folders[0];
  // Follow waits while the quick pick is open (section 6.8).
  const pick = await followWhileInput(() =>
    vscode.window.showQuickPick(
      folders.map((f) => ({ label: f.name, description: f.uri.fsPath, folder: f })),
      { title: lemon.l10n.t("connect.pickFolder") },
    ),
  );
  return pick?.folder;
}

/** The workspace folder a command argument names (the first-run notification passes one). */
function folderArg(arg: unknown): vscode.WorkspaceFolder | undefined {
  const uri = (arg as { uri?: unknown } | undefined)?.uri;
  return uri instanceof vscode.Uri
    ? fileFolders().find((f) => f.uri.toString() === uri.toString())
    : undefined;
}

/** A file in a sentence: `~` for the home folder. */
function shown(path: string): string {
  const home = homedir() + sep;
  return path.startsWith(home) ? `~${sep}${path.slice(home.length)}` : path;
}

/** Why a file was left as it is, in the chosen language: the reason names the file with its path. */
function refusal(lemon: Lemon, { file, path, why, code }: Refusal, verb: "connect" | "disconnect") {
  const disconnects = verb === "disconnect";
  if (why === "unreadable")
    return lemon.l10n.t(disconnects ? "connect.unreadableDisconnect" : "connect.unreadable", {
      file,
    });
  return lemon.l10n.t(`${disconnects ? "connect.refusedDisconnect" : "connect.refused"}.${why}`, {
    file: shown(path),
    code: code ?? "",
  });
}

/** "Connected", "Not connected" or "Needs attention: <reason>" in the chosen language. */
function describe(lemon: Lemon, status: ToolStatus): string {
  if (status.state === "connected") return lemon.l10n.t("connect.status.connected");
  if (status.state === "not-connected") return lemon.l10n.t("connect.status.notConnected");
  const reason = lemon.l10n.t(`connect.reason.${status.reasonKey}`, { file: status.file });
  return lemon.l10n.t("connect.status.needsAttention", { reason });
}

async function connect(lemon: Lemon, tool: ToolId, chosen?: vscode.WorkspaceFolder): Promise<void> {
  const agent = labelOf(tool);
  // Cursor's rule and Claude Code's settings live in a workspace folder; Codex has none.
  const folder = tool === "codex" ? undefined : (chosen ?? (await pickFolder(lemon)));
  if (tool !== "codex" && !folder) return;
  const warning = hookWarning(
    vscode.workspace.getConfiguration("lemon").get<string>("hostPath", "") ?? "",
  );
  if (warning) lemon.log.line(`Warning: ${warning}`);
  const plan = planFor(lemon, folder);
  const result = await connectTool(tool, plan);
  if (!result.ok) {
    lemon.log.line(
      `Connect ${agent} refused for ${result.path}: ${result.why} ${result.code ?? ""}`,
    );
    void notify.error(refusal(lemon, result, "connect"));
    return;
  }
  // A connected agent ends the first run: the start screen gives way (section 6.6), and the tools
  // it lists are read again.
  await lemon.onboarded?.();
  void lemon.refreshWindow?.();
  if (result.kept) {
    lemon.log.line(`Earlier hooks stay in ${result.kept}: it could not be changed.`);
    void notify.warning(lemon.l10n.t("connect.earlierStays", { file: shown(result.kept) }));
  }
  if (result.changed.length === 0) {
    void notify.info(lemon.l10n.t("connect.alreadyConnected", { agent }));
    return;
  }
  lemon.log.line(`Connected ${agent}: ${result.changed.join(", ")}`);
  if (tool === "codex") void lookAtCodexTrust();
  if (tool === "claude-code") {
    // The hooks are those of the whole checkout the folder is in (section 4.2).
    const place = basename(dirname(dirname(claudeSettingsFile(plan, folder?.uri.fsPath ?? ""))));
    void notify.info(lemon.l10n.t("connect.connectedClaude", { folder: place }));
  } else if (tool === "cursor") {
    // An open window of Cursor may not have read the new hooks: the session window says so until
    // the first one runs (section 4.6).
    if (result.changed.includes(CURSOR_HOOKS)) {
      await cursorHooksWritten(plan.root, cursorHooksFile(plan.home, plan.platform));
    }
    void notify.info(lemon.l10n.t("connect.connectedCursor"));
  } else {
    // Codex runs a new or changed hook only after the person trusts it (section 4.5).
    const copy = lemon.l10n.t("connect.copyHooks");
    void notify
      .info(lemon.l10n.t("connect.codexTrust"), copy)
      .then((pick) => (pick === copy ? vscode.env.clipboard.writeText("/hooks") : undefined));
  }
}

async function disconnect(lemon: Lemon, tool: ToolId): Promise<void> {
  const agent = labelOf(tool);
  const folder = tool === "codex" ? undefined : await pickFolder(lemon);
  if (tool !== "codex" && !folder) return;
  const result = await disconnectTool(tool, planFor(lemon, folder));
  if (result.failed) {
    const { path, why, code } = result.failed;
    lemon.log.line(`Disconnect ${agent} stopped at ${path}: ${why} ${code ?? ""}`);
    void notify.error(refusal(lemon, result.failed, "disconnect"));
    if (result.changed.length > 0) void lemon.refreshWindow?.();
    return;
  }
  if (result.changed.length === 0 && result.notes.length === 0) {
    void notify.info(lemon.l10n.t("connect.notConnected", { agent }));
    return;
  }
  lemon.log.line(`Disconnected ${agent}: ${result.changed.join(", ")}`);
  void lookAtCodexTrust();
  void lookAtCursorHooks();
  void lemon.refreshWindow?.();
  void notify.info(lemon.l10n.t("connect.disconnected", { agent }));
  for (const note of result.notes) {
    void notify.info(
      lemon.l10n.t(note.kind === "removed" ? "connect.changedAfter" : "connect.leftAsIs", {
        file: note.file,
      }),
    );
  }
}

/** How each agent stands in this window: Claude Code in every workspace folder. */
async function agentStatus(lemon: Lemon, tool: ToolId): Promise<ToolStatus> {
  const folders = tool === "codex" ? [undefined] : fileFolders();
  if (folders.length === 0) return { state: "not-connected" };
  const all = await Promise.all(folders.map((f) => statusOfTool(tool, planFor(lemon, f))));
  const bad = all.find((s) => s.state === "needs-attention");
  if (bad) return bad;
  if (all.every((s) => s.state === "connected")) return { state: "connected" };
  if (all.every((s) => s.state === "not-connected")) return { state: "not-connected" };
  // Connected in some folders only: the first folder that is not connected is what needs attention.
  const missing = all.findIndex((s) => s.state !== "connected");
  const name = fileFolders()[missing]?.name ?? "";
  return {
    state: "needs-attention",
    reason: `not connected in ${name}`,
    reasonKey: "folder",
    file: name,
    items: [],
  };
}

/** "LEMON: Connect an Agent…": each agent with its status; picking one connects or disconnects. */
async function connectAgent(lemon: Lemon): Promise<void> {
  // A host that does not answer keeps the list closed for a second at most.
  await Promise.race([lookAtCodexTrust(), new Promise((done) => setTimeout(done, 1000))]);
  const items = await Promise.all(
    AGENTS.map(async (a) => {
      const status = await agentStatus(lemon, a.id);
      const trust = codexTrustStatus(a.id, status.state === "connected");
      return {
        label: a.label,
        description: trust?.text ?? describe(lemon, status),
        tool: a.id,
        disconnect: status.state === "connected",
        detail: lemon.l10n.t(
          status.state === "connected" ? "connect.action.disconnect" : "connect.action.connect",
        ),
      };
    }),
  );
  const pick = await followWhileInput(() =>
    vscode.window.showQuickPick(items, {
      title: lemon.l10n.t("connect.pickTitle"),
      placeHolder: lemon.l10n.t("connect.pickPlaceholder"),
    }),
  );
  if (!pick) return;
  await (pick.disconnect ? disconnect(lemon, pick.tool) : connect(lemon, pick.tool));
}

export function registerConnect(lemon: Lemon): vscode.Disposable[] {
  const out: vscode.Disposable[] = registerCursorReload(lemon);
  const add = (id: string, run: (arg: unknown) => Promise<void>) => {
    out.push(
      vscode.commands.registerCommand(id, async (arg?: unknown) => {
        try {
          await run(arg);
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          lemon.log.line(`${id} failed: ${text}`);
          void notify.error(lemon.l10n.t("connect.failed", { reason: text }));
        }
      }),
    );
  };
  add("lemon.connectAgent", () => connectAgent(lemon));
  add("lemon.connectClaudeCode", (arg) => connect(lemon, "claude-code", folderArg(arg)));
  add("lemon.disconnectClaudeCode", () => disconnect(lemon, "claude-code"));
  add("lemon.connectCodex", () => connect(lemon, "codex"));
  add("lemon.disconnectCodex", () => disconnect(lemon, "codex"));
  add("lemon.connectCursor", (arg) => connect(lemon, "cursor", folderArg(arg)));
  add("lemon.disconnectCursor", () => disconnect(lemon, "cursor"));
  return out;
}
