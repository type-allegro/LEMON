// Codex hooks in the user file `$CODEX_HOME/hooks.json` (docs/extension.md section 4.5). The file
// is resolved by `codexHooksFile` in ../paths.
import type { Platform } from "../paths";
import {
  connectText,
  disconnectText,
  isRecordCommand,
  recordCommand,
  statusOfText,
  stripGroup,
  type AgentStatus,
  type Edit,
  type Json,
} from "./command";
import { jsonSpec, type JsonEdit } from "./files";
import type { FileSpec } from "./restore";
import { isObject } from "./text";

export interface CodexSpec {
  event: string;
  matcher?: string;
  phase: "pre" | "post";
  async: boolean;
}

/** The table of section 4.5. `PreToolUse` has no matcher since contract 2 (section 4.13). */
export const CODEX_SPECS: readonly CodexSpec[] = [
  { event: "SessionStart", phase: "post", async: false },
  { event: "UserPromptSubmit", phase: "post", async: true },
  { event: "PreToolUse", phase: "pre", async: false },
  { event: "PostToolUse", phase: "post", async: true },
  { event: "Stop", phase: "post", async: true },
  // Codex runs SessionEnd synchronously and limits it to 3 s.
  { event: "SessionEnd", phase: "post", async: false },
];

/** A handler that LEMON wrote: its command contains `record --root` and `--source codex`. */
export function isCodexHandler(handler: unknown): boolean {
  return (
    isObject(handler) &&
    (isRecordCommand(handler.command, "codex") || isRecordCommand(handler.commandWindows, "codex"))
  );
}

export function codexGroup(spec: CodexSpec, root: string, platform: Platform): Json {
  const handler: Json = {
    type: "command",
    command: recordCommand(root, platform, "codex", spec.phase, "sh"),
    commandWindows: recordCommand(root, platform, "codex", spec.phase, "powershell"),
    timeout: spec.event === "SessionEnd" ? 3 : 10,
  };
  if (spec.async) handler.async = true;
  const group: Json = {};
  if (spec.matcher !== undefined) group.matcher = spec.matcher;
  group.hooks = [handler];
  return group;
}

export function codexHookEdits(root: string, platform: Platform): JsonEdit[] {
  return CODEX_SPECS.map((spec) => ({
    kind: "elements",
    path: ["hooks", spec.event],
    desired: codexGroup(spec, root, platform),
    strip: stripGroup(isCodexHandler),
    reason: "hooks",
    prune: 1,
  }));
}

export function codexHooksSpec(path: string, root: string, platform: Platform): FileSpec {
  return jsonSpec({
    path,
    name: "hooks.json",
    comments: false,
    edits: () => codexHookEdits(root, platform),
  });
}

const specFor = (root: string, platform: Platform) => codexHooksSpec("", root, platform);

/** Merge the six hooks. Other keys and other hooks stay; a second run changes nothing. */
export function connectCodex(existing: string | null, root: string, platform: Platform): Edit {
  return connectText(specFor(root, platform), existing);
}

/** Remove exactly the LEMON handlers and the groups and keys they leave empty. */
export function disconnectCodex(existing: string | null): Edit {
  return disconnectText(specFor("/", "linux"), existing);
}

/** Whether the user file holds any LEMON handler. A file that cannot be read is `invalid`. */
export function codexStatus(text: string | null): AgentStatus {
  return statusOfText(specFor("/", "linux"), text);
}
