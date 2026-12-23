// What the Decisions tree shows, computed from the journal state. Pure: no vscode import.
import type { Decision } from "./shared/journal";

export type DecisionGroup = "needs" | "current" | "history";

export function decisionGroup(d: Decision): DecisionGroup {
  if (d.status === "assumption") return "needs";
  if (d.status === "decided" || d.status === "confirmed") return "current";
  return "history";
}

/** The `contextValue` the manifest's menus use. */
export function decisionContext(
  d: Decision,
): "lemon.assumption" | "lemon.current" | "lemon.history" {
  const g = decisionGroup(d);
  return g === "needs" ? "lemon.assumption" : g === "current" ? "lemon.current" : "lemon.history";
}

export function groupDecisions(decisions: Decision[]): Record<DecisionGroup, Decision[]> {
  const out: Record<DecisionGroup, Decision[]> = { needs: [], current: [], history: [] };
  for (const d of decisions) out[decisionGroup(d)].push(d);
  const newest = (a: Decision, b: Decision) => b.created - a.created || b.id - a.id;
  for (const list of Object.values(out)) list.sort(newest);
  return out;
}
