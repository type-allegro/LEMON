// The three agents, and what their settings folders and programs are called (docs/desktop.md
// sections 4.1, 4.2 and 4.7).
import type { Tool } from "../../shared/journal.ts";

export type Env = Record<string, string | undefined>;

export const TOOLS: readonly Tool[] = ["claude-code", "codex", "cursor"];

/** The variables that name a settings folder. No other variable of an agent is ever read. */
export const VARIABLES = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"] as const;
export type Variable = (typeof VARIABLES)[number];

/** Cursor's folder cannot be moved: `CURSOR_CONFIG_DIR` does not move its hooks and skills. */
export const VARIABLE_OF: Readonly<Record<Tool, Variable | null>> = {
  "claude-code": "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
  cursor: null,
};

/** The programs of an agent. The first answers for its version and its sign-in. */
export const PROGRAMS: Readonly<Record<Tool, readonly string[]>> = {
  "claude-code": ["claude"],
  codex: ["codex"],
  cursor: ["cursor-agent", "cursor"],
};
