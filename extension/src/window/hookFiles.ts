// The agents and the first-run choice of the session window.
import type { AgentStatus } from "../connect/command";

export type AgentId = "claude" | "codex" | "cursor";

export const AGENT_LABELS: Record<AgentId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
};

/** How one agent stands: for Claude Code, in how many of the workspace folders. */
export interface AgentState {
  id: AgentId;
  /** Folders (Claude Code) or files (the others) that hold LEMON hooks. */
  connected: number;
  /** Folders or files that were looked at. */
  of: number;
  invalid: boolean;
}

/** The agent the first-run notification offers: Cursor in Cursor and Grok Build, else Claude Code. */
export function firstRunAgent(appName: string): AgentId {
  return /cursor|grok/i.test(appName) ? "cursor" : "claude";
}

/** The first-run notification is offered when no agent is connected anywhere it could be. */
export function noAgentConnected(statuses: readonly AgentStatus[]): boolean {
  return statuses.length > 0 && statuses.every((s) => s === "none");
}
