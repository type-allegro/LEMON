// Whether a task can be begun in the app now (docs/desktop.md section 12.10).
import type { AgentState } from "../../../shared/bridge.ts";
import type { RunAgentTool } from "../../../shared/coderun.ts";
import type { Tool } from "../../../shared/journal.ts";

/** LEMON leads the programs of these two. Cursor is called from its own chat alone. */
const LED: readonly Tool[] = ["claude-code", "codex"] satisfies RunAgentTool[];

/** An agent that can do a task is connected, or nobody has looked yet. */
export const canBegin = (agents: readonly AgentState[] | null): boolean =>
  agents === null ||
  agents.some(({ agent, connected }) => connected !== "no" && LED.includes(agent));
