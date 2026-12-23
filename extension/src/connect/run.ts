// Connect, Disconnect and the status of one tool, as functions of the files they change
// (docs/extension.md section 4.14). No vscode import: the commands of ./index.ts call these, and
// the tests call them with temporary folders.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  connectFiles,
  disconnectFiles,
  type ConnectResult,
  type Context,
  type DisconnectResult,
  type FileSpec,
} from "./restore";
import type { AgentStatus } from "./command";
import { claudeSettingsSpec, claudeStatus } from "./hooks";
import {
  claudeAlsoReads,
  claudeConfigDir,
  claudeEarlierFiles,
  claudeSettingsFile,
  filesOf,
  otherCheckouts,
  otherRuleFiles,
  type PlanEnv,
  type ToolId,
} from "./tools";
import { hookItems, readText, toolStatus, type ToolStatus } from "./status";
import { isObject } from "./text";
import { parseTree, valueOf } from "./jsonc";

const context = (tool: ToolId, e: PlanEnv): Context => ({ root: e.root, tool });

/** What Connect did; `kept` names a file of an earlier Connect that still holds LEMON's hooks. */
export type Connected = ConnectResult & { kept?: string };

/**
 * Connects a tool. For Claude Code the hooks are in one file of the checkout: those an earlier
 * Connect wrote into the settings of a folder inside it go once that file has them.
 */
export async function connectTool(tool: ToolId, e: PlanEnv): Promise<Connected> {
  const result = await connectFiles(context(tool, e), filesOf(tool, e));
  if (!result.ok || tool !== "claude-code") return result;
  const moved = await disconnectFiles(context(tool, e), claudeEarlierFiles(e));
  const changed = [...new Set([...result.changed, ...moved.changed])];
  return { ok: true, changed, ...(moved.failed ? { kept: moved.failed.path } : {}) };
}

/** Whether `.claude.json` registers LEMON for another checkout than that of the workspace. */
function otherProjectsConnected(e: PlanEnv): boolean {
  const dir = claudeConfigDir(e);
  try {
    const tree = parseTree(
      readFileSync(dir ? join(dir, ".claude.json") : join(e.home, ".claude.json"), "utf8"),
      false,
    );
    const value = tree && valueOf(tree);
    const projects = isObject(value) ? value.projects : undefined;
    return isObject(projects) && otherCheckouts(e, projects);
  } catch {
    return false;
  }
}

/**
 * The files Disconnect takes back: the skill of Claude Code stays while another project uses it, and
 * Cursor's rule goes from every folder whose line leaves the exclude file with it.
 */
function disconnectSpecs(tool: ToolId, e: PlanEnv): FileSpec[] {
  const specs = filesOf(tool, e);
  if (tool === "cursor") return [...otherRuleFiles(e), ...specs];
  if (tool === "codex") return specs;
  const own = otherProjectsConnected(e) ? specs.filter((s) => s.name !== "SKILL.md") : specs;
  return [...claudeEarlierFiles(e), ...own];
}

export function disconnectTool(tool: ToolId, e: PlanEnv): Promise<DisconnectResult> {
  return disconnectFiles(context(tool, e), disconnectSpecs(tool, e));
}

export async function statusOfTool(tool: ToolId, e: PlanEnv): Promise<ToolStatus> {
  const specs = filesOf(tool, e);
  const [settings, ...rest] = specs;
  if (tool !== "claude-code" || !e.workspace || !settings) return toolStatus(specs);
  const { own, shared } = claudeAlsoReads(e, e.workspace);
  const at = (path: string) => claudeSettingsSpec(path, e.root, e.platform);
  const hooks = await hookItems(own ? [settings, at(own)] : [settings], shared.map(at));
  return toolStatus(rest, hooks);
}

/**
 * Whether a Claude Code session started in `workspace` runs LEMON's hooks, for the start screen and
 * the first run: `invalid` when none of its files has them and one that Connect writes cannot be read.
 */
export async function claudeHooks(
  e: Omit<PlanEnv, "root">,
  workspace: string,
): Promise<AgentStatus> {
  const { own, shared } = claudeAlsoReads(e, workspace);
  const status = (file: string) => readText(file).then(claudeStatus, (): AgentStatus => "invalid");
  const written = [claudeSettingsFile(e, workspace), ...(own ? [own] : [])];
  const [local, others] = await Promise.all([
    Promise.all(written.map(status)),
    Promise.all(shared.map(status)),
  ]);
  if ([...local, ...others].includes("connected")) return "connected";
  return local.includes("invalid") ? "invalid" : "none";
}
