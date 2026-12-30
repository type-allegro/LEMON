// Claude Code: the hooks and the permission in `<claude>/settings.json` and the server in
// `.claude.json` (docs/desktop.md sections 4.1 and 4.4).
import { hookArgs, isOurHook, isOurServer, mcpArgs, type Host, type Json } from "./command.ts";
import { jsonSpec, type JsonEdit } from "./files.ts";
import type { FileSpec } from "./restore.ts";

/** Lets an agent report its plan in the mode `dontAsk` too. It concerns LEMON's own tools only. */
const CLAUDE_ALLOW = "mcp__lemonade";

/** Seconds a request may wait for the person: a day. */
export const DAY = 86400;

const EVENTS: readonly { event: string; matcher?: string; timeout: number }[] = [
  { event: "UserPromptExpansion", matcher: "lemon", timeout: 10 },
  { event: "PermissionRequest", timeout: DAY },
  { event: "PreToolUse", timeout: 10 },
  { event: "SessionStart", timeout: 10 },
  { event: "SessionEnd", timeout: 5 },
];

/** Exec form, `command` and `args`: no shell starts, and no system quotes it differently. */
const claudeGroup = (host: Host, matcher: string | undefined, timeout: number): Json => ({
  ...(matcher === undefined ? {} : { matcher }),
  hooks: [{ type: "command", command: host.program, args: hookArgs(host, "claude-code"), timeout }],
});

export function claudeSettingsSpec(path: string, host: Host): FileSpec {
  const edits = EVENTS.map(({ event, matcher, timeout }): JsonEdit => ({
    kind: "list",
    adds: "hooks",
    path: ["hooks", event],
    value: claudeGroup(host, matcher, timeout),
    owned: isOurHook,
    grouped: true,
  }));
  edits.push({
    kind: "list",
    adds: "permission",
    path: ["permissions", "allow"],
    value: CLAUDE_ALLOW,
    owned: (entry) => entry === CLAUDE_ALLOW,
  });
  const hooks = { path: ["hooks"], owned: isOurHook, grouped: true };
  return jsonSpec({ path, comments: true, edits, hooks });
}

/** Claude Code keeps the account and every project in this file and writes it at any time. */
export function claudeServerSpec(path: string, host: Host): FileSpec {
  return jsonSpec({
    path,
    comments: false,
    secret: true,
    live: true,
    edits: [
      {
        kind: "member",
        adds: "server",
        path: ["mcpServers", "lemonade"],
        value: { type: "stdio", command: host.program, args: mcpArgs(host) },
        owned: isOurServer,
      },
    ],
  });
}
