// What a saved rule covers, in words (docs/extension.md section 8.4): one choice of text for the
// rule list of the session window, the Approvals view and its notices.
import type { RuleMatch } from "./session";

/** The names the agents give the tools that edit files (`family` in host/src/approval/rules.rs). */
export const EDIT_TOOLS: ReadonlySet<string> = new Set([
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "fileChange",
  "applyPatch",
]);

/** The last part of the text's key (`editAny` of `approval.match.editAny`), and its values. */
export function saidMatch(match: RuleMatch, tool: string): [string, Record<string, string>] {
  if ("commandPrefix" in match) return ["command", { words: match.commandPrefix.join(" ") }];
  if ("pathGlob" in match) {
    const glob = match.pathGlob;
    // A rule for file edits says so in words, as Always allow does (`Edits in src/`), not with the
    // agent's tool name and the glob (`Edit in src/**`, N-P2-9).
    if (!EDIT_TOOLS.has(tool)) return ["path", { tool, glob }];
    if (glob === "**") return ["editAny", {}];
    return /^[^*?[\]{}]*\/\*\*$/.test(glob)
      ? ["edit", { folder: glob.replace(/\*\*$/, "") }]
      : ["editGlob", { glob }];
  }
  if ("readOnly" in match) return ["readOnly", {}];
  if ("lemonNotes" in match) return ["lemonNotes", {}];
  return ["any", { tool }];
}
