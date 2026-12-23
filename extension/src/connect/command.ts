// What the hook files of the three tools share (docs/extension.md sections 4.2, 4.5 and 4.6): the
// command lines, the recognition of LEMON's entries and the text-in, text-out view the first
// builds of Connect had. No vscode import.
import { hostFileName, toForward, type Platform } from "../paths";
import type { FileSpec } from "./restore";
import { isObject } from "./text";

export type Json = Record<string, unknown>;

/** The result of a merge or a removal: the new text, or the reason nothing may be written. */
export type Edit = { ok: true; text: string; changed: boolean } | { ok: false; reason: string };

export type AgentStatus = "none" | "connected" | "invalid";

const base = (root: string) => toForward(root).replace(/\/+$/, "");

/** The folder of LEMON's data as hooks and registrations write it: `/` separators everywhere. */
export const rootArg = base;

/** `<root>/bin/lemon-host[.exe]` with `/` separators on every system. */
export function lemonBinary(root: string, platform: Platform): string {
  return `${base(root)}/bin/${hostFileName(platform)}`;
}

/** The arguments of the MCP server: `mcp --root <root>`. */
export const mcpArgs = (root: string): string[] => ["mcp", "--root", base(root)];

/** Whether `command` names the `lemon-host` program, in any path form. */
export function isLemonProgram(command: unknown): boolean {
  if (typeof command !== "string") return false;
  const name = command.split(/[\\/]/).pop() ?? "";
  return name === "lemon-host" || name === "lemon-host.exe";
}

/** Inside double quotes `sh` expands `$` and backticks and takes `\` and `"` as escapes. */
const quoteSh = (text: string) => `"${text.replace(/[\\"$`]/g, "\\$&")}"`;
/** PowerShell escapes inside double quotes with a backtick. */
const quotePowerShell = (text: string) => `"${text.replace(/[`"$]/g, "`$&")}"`;

export type Shell = "sh" | "powershell";

/**
 * The command line of a Codex or Cursor hook: `"<bin>" record --root "<root>" --source <source>
 * --phase <p>`, and for PowerShell `& "<bin>" record ...`.
 */
export function recordCommand(
  root: string,
  platform: Platform,
  source: "codex" | "cursor",
  phase: "pre" | "post",
  shell: Shell,
): string {
  const quote = shell === "sh" ? quoteSh : quotePowerShell;
  const line = `${quote(lemonBinary(root, platform))} record --root ${quote(base(root))} --source ${source} --phase ${phase}`;
  return shell === "sh" ? line : `& ${line}`;
}

/** A command line that `recordCommand` wrote for `source`. */
export function isRecordCommand(command: unknown, source: "codex" | "cursor"): boolean {
  return (
    typeof command === "string" &&
    command.includes("record --root") &&
    command.includes(`--source ${source}`)
  );
}

/** A group `{ matcher?, hooks: [...] }` without the handlers `isOurs` recognizes. */
export function stripGroup(isOurs: (handler: unknown) => boolean) {
  return (entry: unknown): unknown => {
    if (!isObject(entry) || !Array.isArray(entry.hooks) || !entry.hooks.some(isOurs)) return entry;
    const rest = entry.hooks.filter((h) => !isOurs(h));
    return rest.length === 0 ? undefined : { ...entry, hooks: rest };
  };
}

/** The text a `FileSpec` writes for `existing`, as the first builds of Connect returned it. */
export function connectText(spec: FileSpec, existing: string | null): Edit {
  const planned = spec.connect(existing);
  if ("refuse" in planned) return { ok: false, reason: "The file is not valid JSON." };
  return { ok: true, text: planned.text, changed: existing === null || planned.text !== existing };
}

/** The text without what Connect adds. */
export function disconnectText(spec: FileSpec, existing: string | null): Edit {
  if (existing === null) return { ok: true, text: "", changed: false };
  try {
    const text = spec.sweep(existing);
    return { ok: true, text, changed: text !== existing };
  } catch {
    return { ok: false, reason: "The file is not valid JSON." };
  }
}

/** Whether a file holds any of LEMON's entries. A file that cannot be read is `invalid`. */
export function statusOfText(spec: FileSpec, text: string | null): AgentStatus {
  const items = spec.inspect(text);
  if (items.some((i) => i.reason === "unreadable")) return "invalid";
  return items.some((i) => i.state !== "absent") ? "connected" : "none";
}
