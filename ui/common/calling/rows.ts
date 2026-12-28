// Which agents the card of the start names (docs/desktop.md 11.9).
import type { AgentState } from "../../../shared/bridge.ts";
import type { Tool } from "../../../shared/journal.ts";
import type { CallRow } from "../../base/HowToCall.tsx";
import { CALL } from "../notices/commands.ts";

/** The two that stand in the card, also while nobody has looked which agents there are. */
const FIRST: readonly Tool[] = ["claude-code", "codex"];

/** No rows when no agent is connected. */
export function rowsOf(agents: readonly AgentState[] | null): CallRow[] {
  if (!agents) return FIRST.map((agent) => ({ agent, text: CALL[agent] }));
  const connected = agents.filter((one) => one.connected !== "no").map(({ agent }) => agent);
  if (!connected.length) return [];
  const row = (agent: Tool): CallRow => ({
    agent,
    text: connected.includes(agent) ? CALL[agent] : null,
  });
  const here = FIRST.filter(
    (agent) =>
      connected.includes(agent) ||
      agents.some((one) => one.agent === agent && one.version !== null),
  );
  // Cursor takes the command of Claude Code, so it is named only where nothing else says it.
  return FIRST.some((agent) => connected.includes(agent))
    ? here.map(row)
    : [...here, "cursor" as const].map(row);
}
