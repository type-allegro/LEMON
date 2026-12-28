// What `Connect and open` will do: for whom, and to which files (docs/desktop.md sections 4.1, 13).
import type { AgentFile, AgentState } from "../../shared/bridge.ts";
import type { Tool } from "../../shared/journal.ts";
import { canConnect, filesOf } from "../settings/agents/agent.ts";

/** What the person changed by hand. An agent they never touched is on as soon as it can be. */
export type ByHand = Partial<Record<Tool, boolean>>;

export const chosenOf = (agents: readonly AgentState[], byHand: ByHand): Tool[] =>
  agents.filter((one) => canConnect(one) && byHand[one.agent] !== false).map(({ agent }) => agent);

export interface Changes extends Pick<AgentFile, "path" | "adds"> {
  inProject: boolean;
}

/**
 * Written by the first call of a Cursor conversation in a project and not by Connect (4.6). The
 * person is told of every file before anything is written, so these are named as well.
 */
const BY_A_CALL: Partial<Record<Tool, readonly string[]>> = {
  cursor: [".cursor/rules/lemonade.mdc", ".git/info/exclude"],
};

export const filesThatChange = (agent: AgentState): Changes[] => [
  ...filesOf(agent)
    .filter(({ adds }) => !adds.includes("rule"))
    .map(({ path, adds }) => ({ path, adds, inProject: false })),
  ...(BY_A_CALL[agent.agent] ?? []).map((path): Changes => ({
    path,
    adds: ["rule"],
    inProject: true,
  })),
];
