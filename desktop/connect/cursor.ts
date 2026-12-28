// Cursor: the hooks, the server and the permission in `~/.cursor` (docs/desktop.md sections 4.1 and
// 4.6). The rule of a project is written by the hook of its first call; ./rules.ts takes it back.
import { hookLine, isOurHook, isOurServer, mcpArgs, type Host } from "./command.ts";
import { jsonSpec, type JsonEdit } from "./files.ts";
import type { FileSpec } from "./restore.ts";

/** Without it cursor-agent refuses every tool of LEMON in print mode. */
export const CURSOR_ALLOW = "Mcp(lemonade:*)";

/** The events of docs/extension.md section 4.6, and the two that carry an answer (7.7). */
const EVENTS: readonly { event: string; timeout: number }[] = [
  { event: "sessionStart", timeout: 10 },
  { event: "beforeSubmitPrompt", timeout: 10 },
  { event: "preToolUse", timeout: 10 },
  { event: "beforeShellExecution", timeout: 600 },
  { event: "beforeMCPExecution", timeout: 600 },
  { event: "afterFileEdit", timeout: 10 },
  { event: "postToolUse", timeout: 10 },
  { event: "postToolUseFailure", timeout: 10 },
  { event: "afterAgentResponse", timeout: 10 },
  { event: "stop", timeout: 10 },
  { event: "sessionEnd", timeout: 10 },
];

export function cursorHooksSpec(path: string, host: Host): FileSpec {
  // Cursor runs hooks through PowerShell on Windows and through the shell elsewhere.
  const command = hookLine(host, "cursor", host.platform === "win32" ? "powershell" : "sh");
  const edits: JsonEdit[] = [
    { kind: "companion", adds: "hooks", path: ["version"], value: 1, beside: ["hooks"] },
    ...EVENTS.map(({ event, timeout }): JsonEdit => ({
      kind: "list",
      adds: "hooks",
      path: ["hooks", event],
      value: { command, timeout },
      owned: isOurHook,
    })),
  ];
  const hooks = { path: ["hooks"], owned: isOurHook };
  return jsonSpec({ path, comments: false, edits, hooks });
}

export function cursorServerSpec(path: string, host: Host): FileSpec {
  return jsonSpec({
    path,
    comments: false,
    edits: [
      {
        kind: "member",
        adds: "server",
        path: ["mcpServers", "lemonade"],
        value: { command: host.program, args: mcpArgs(host) },
        owned: isOurServer,
      },
    ],
  });
}

export function cursorAllowSpec(path: string): FileSpec {
  return jsonSpec({
    path,
    comments: false,
    edits: [
      {
        kind: "list",
        adds: "permission",
        path: ["permissions", "allow"],
        value: CURSOR_ALLOW,
        owned: (entry) => entry === CURSOR_ALLOW,
      },
    ],
  });
}
