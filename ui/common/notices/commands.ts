// What a person types in a conversation (docs/desktop.md sections 4.5 and 5.1).
import type { Tool } from "../../../shared/journal.ts";

/** Calls LEMON. */
export const CALL: Record<Tool, string> = {
  "claude-code": "/lemon app",
  codex: "$lemon app",
  cursor: "/lemon app",
};
/** Shows the hooks of Codex, where they are trusted. */
export const TRUST = "/hooks";
