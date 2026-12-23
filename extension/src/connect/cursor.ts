// Cursor hooks in the user file `~/.cursor/hooks.json` (docs/extension.md section 4.6), its MCP
// registration, the permission cursor-agent needs and the rule (section 4.14). The hooks file is
// resolved by `cursorHooksFile` in ../paths.
import type { Platform } from "../paths";
import {
  connectText,
  disconnectText,
  isRecordCommand,
  recordCommand,
  statusOfText,
  type AgentStatus,
  type Edit,
  type Json,
} from "./command";
import { jsonSpec, type JsonEdit } from "./files";
import type { FileSpec } from "./restore";
import { isObject } from "./text";

export interface CursorSpec {
  hook: string;
  phase: "pre" | "post";
}

/** The table of section 4.6. */
export const CURSOR_SPECS: readonly CursorSpec[] = [
  { hook: "sessionStart", phase: "post" },
  { hook: "beforeSubmitPrompt", phase: "post" },
  { hook: "preToolUse", phase: "pre" },
  { hook: "afterFileEdit", phase: "post" },
  { hook: "postToolUse", phase: "post" },
  { hook: "postToolUseFailure", phase: "post" },
  { hook: "afterAgentResponse", phase: "post" },
  { hook: "stop", phase: "post" },
  { hook: "sessionEnd", phase: "post" },
];

/** A handler that LEMON wrote: its command contains `record --root` and `--source cursor`. */
export function isCursorHandler(handler: unknown): boolean {
  return isObject(handler) && isRecordCommand(handler.command, "cursor");
}

export function cursorHandler(spec: CursorSpec, root: string, platform: Platform): Json {
  // Cursor runs hooks through PowerShell on Windows and through the shell elsewhere.
  const shell = platform === "win32" ? "powershell" : "sh";
  return { command: recordCommand(root, platform, "cursor", spec.phase, shell), timeout: 10 };
}

export function cursorHookEdits(root: string, platform: Platform, hasVersion: boolean): JsonEdit[] {
  const edits: JsonEdit[] = [];
  if (!hasVersion) {
    edits.push({
      kind: "member",
      path: ["version"],
      value: 1,
      reason: "hooks",
      owned: () => false,
    });
  }
  for (const spec of CURSOR_SPECS) {
    edits.push({
      kind: "elements",
      path: ["hooks", spec.hook],
      desired: cursorHandler(spec, root, platform),
      strip: (e) => (isCursorHandler(e) ? undefined : e),
      reason: "hooks",
      prune: 1,
    });
  }
  return edits;
}

export function cursorHooksSpec(path: string, root: string, platform: Platform): FileSpec {
  return jsonSpec({
    path,
    name: "hooks.json",
    comments: false,
    edits: (doc) => cursorHookEdits(root, platform, doc.has(["version"])),
  });
}

const specFor = (root: string, platform: Platform) => cursorHooksSpec("", root, platform);

/** Merge the nine hooks. Other keys and other hooks stay; a second run changes nothing. */
export function connectCursor(existing: string | null, root: string, platform: Platform): Edit {
  return connectText(specFor(root, platform), existing);
}

/** Remove exactly the LEMON handlers and the lists and keys they leave empty. */
export function disconnectCursor(existing: string | null): Edit {
  return disconnectText(specFor("/", "linux"), existing);
}

/** Whether the user file holds any LEMON handler. A file that cannot be read is `invalid`. */
export function cursorStatus(text: string | null): AgentStatus {
  return statusOfText(specFor("/", "linux"), text);
}
