// Claude Code hooks in <workspace>/.claude/settings.local.json (docs/extension.md section 4.2).
import { type Platform } from "../paths";
import {
  connectText,
  disconnectText,
  isLemonProgram,
  lemonBinary,
  rootArg,
  statusOfText,
  stripGroup,
  type AgentStatus,
  type Edit,
  type Json,
} from "./command";
import { jsonSpec, type JsonEdit } from "./files";
import type { FileSpec } from "./restore";
import { isObject } from "./text";

export interface HookSpec {
  event: string;
  matcher?: string;
  phase: "pre" | "post";
  async: boolean;
}

/** The table of section 4.2. `PreToolUse` takes every tool since contract 2 (section 4.13). */
export const HOOK_SPECS: readonly HookSpec[] = [
  { event: "SessionStart", phase: "post", async: false },
  { event: "UserPromptSubmit", phase: "post", async: true },
  { event: "PreToolUse", matcher: "*", phase: "pre", async: false },
  { event: "PostToolUse", matcher: "*", phase: "post", async: true },
  { event: "PostToolUseFailure", matcher: "*", phase: "post", async: true },
  { event: "Stop", phase: "post", async: true },
  { event: "SessionEnd", phase: "post", async: true },
];

/** The executable of every hook: `<root>/bin/lemon-host[.exe]`, `/` everywhere. */
export const hookBinary = lemonBinary;

/**
 * The argument vector of a hook. Hooks use exec form (`command` plus `args`), so no shell starts
 * on a tool call and no OS quotes them differently (section 4.2).
 */
export function hookArgs(root: string, phase: "pre" | "post"): string[] {
  return ["record", "--root", rootArg(root), "--source", "claude-code", "--phase", phase];
}

/** The shell form that contract 1's first builds wrote: `record --root` and `--source claude-code`. */
export function isLemonCommand(command: unknown): boolean {
  return (
    typeof command === "string" &&
    command.includes("record --root") &&
    command.includes("--source claude-code")
  );
}

/** A LEMON hook: exec form naming lemon-host with `record` and `claude-code`, or the earlier shell form. */
export function isLemonHook(hook: unknown): boolean {
  if (!isObject(hook)) return false;
  if (Array.isArray(hook.args)) {
    return (
      isLemonProgram(hook.command) &&
      hook.args.includes("record") &&
      hook.args.includes("claude-code")
    );
  }
  return isLemonCommand(hook.command);
}

/** The group of one event. */
export function claudeGroup(spec: HookSpec, root: string, platform: Platform): Json {
  const hook: Json = {
    type: "command",
    command: hookBinary(root, platform),
    args: hookArgs(root, spec.phase),
    timeout: 10,
  };
  if (spec.async) hook.async = true;
  const group: Json = {};
  if (spec.matcher !== undefined) group.matcher = spec.matcher;
  group.hooks = [hook];
  return group;
}

/** The edits of `settings.local.json`: one group per event. */
export function claudeHookEdits(root: string, platform: Platform): JsonEdit[] {
  return HOOK_SPECS.map((spec) => ({
    kind: "elements",
    path: ["hooks", spec.event],
    desired: claudeGroup(spec, root, platform),
    strip: stripGroup(isLemonHook),
    reason: "hooks",
    prune: 1,
  }));
}

/** The settings file of Connect Claude Code. */
export function claudeSettingsSpec(path: string, root: string, platform: Platform): FileSpec {
  return jsonSpec({
    path,
    name: "settings.local.json",
    comments: true,
    edits: () => claudeHookEdits(root, platform),
  });
}

const specFor = (root: string, platform: Platform) => claudeSettingsSpec("", root, platform);

/** Merge the seven hooks. Other keys and other hooks stay; a second run changes nothing. */
export function connectHooks(existing: string | null, root: string, platform: Platform): Edit {
  return connectText(specFor(root, platform), existing);
}

/** Remove exactly the LEMON hooks and the entries and keys they leave empty. */
export function disconnectHooks(existing: string | null): Edit {
  return disconnectText(specFor("/", "linux"), existing);
}

export type ClaudeStatus = AgentStatus;

/** Whether a settings file holds any LEMON hook. A file that cannot be read is `invalid`. */
export function claudeStatus(text: string | null): ClaudeStatus {
  return statusOfText(specFor("/", "linux"), text);
}

/** First-run rule (section 7): offer Connect once per workspace, when nothing is connected. */
export function shouldOfferConnect(status: ClaudeStatus, notNow: boolean): boolean {
  return status === "none" && !notNow;
}
