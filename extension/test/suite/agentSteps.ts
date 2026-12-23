// The steps a real agent reports before it edits (docs/extension.md sections 9.1 and 10.2): the
// `report_step` call of Claude Code through the lemon MCP server, as the host stores it when the
// server found the host (an `mcp` document of `journal.record`). The shot suites use it so that
// the episodes they photograph carry what a real episode carries: the CodeLens names the plan step
// of its edit (`step 2: …`), a Changes row names it, and Impact names it under WHAT CHANGED IT.
// Synthetic data only: no agent runs and no model is called.
import type { LemonApi } from "../../src/extension";

export interface PlanItemSpec {
  text: string;
  status: "pending" | "in_progress" | "completed" | "blocked";
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The spool document of a `report_step` call linked to the session `session` (rule 1 of 10.5). */
function reportDocument(workspace: string, session: number, args: Record<string, unknown>) {
  const client = { name: "claude-code", version: "1.0.0" };
  return {
    v: 1,
    source: "mcp",
    phase: "post",
    at: Date.now(),
    cwd: workspace,
    pid: 0,
    payload: {
      tool: "report_step",
      arguments: args,
      client,
      link: { session, cwd: workspace, ancestry: [], client },
    },
    files: [],
  };
}

/**
 * Reports a step the way an agent does around an edit: a `plan` with its items (the one it is on
 * `in_progress`), or a work step such as `next`. Returns when the host lists the step, so that
 * the edit recorded next is stored after it and its event is given this step (section 9.1).
 */
export async function reportStep(
  lemon: LemonApi,
  workspace: string,
  workspaceId: string,
  session: number,
  kind: string,
  text: string,
  items?: PlanItemSpec[],
): Promise<void> {
  const client = lemon.service.client;
  if (!client) throw new Error("The extension is not connected to the host.");
  await client.call(
    "journal.record",
    {
      source: "mcp",
      payload: reportDocument(workspace, session, items ? { kind, text, items } : { kind, text }),
    },
    30_000,
  );
  await untilSteps(lemon, workspaceId, session, `the reported ${kind} step`, (steps) =>
    steps.some((s) => s.kind === kind && s.text === text),
  );
}

/** Waits until the host lists the steps of `session` that `probe` asks for. */
export async function untilSteps(
  lemon: LemonApi,
  workspaceId: string,
  session: number,
  what: string,
  probe: (steps: { kind: string; text: string }[]) => boolean,
): Promise<void> {
  const client = lemon.service.client;
  if (!client) throw new Error("The extension is not connected to the host.");
  const end = Date.now() + 20_000;
  for (;;) {
    const shown = (await client.call(
      "journal.session",
      { workspace: workspaceId, id: session },
      30_000,
    )) as { steps: { kind: string; text: string }[] };
    if (probe(shown.steps)) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(100);
  }
}

/** A plan: see `reportStep`. */
export const reportPlan = (
  lemon: LemonApi,
  workspace: string,
  workspaceId: string,
  session: number,
  text: string,
  items: PlanItemSpec[],
) => reportStep(lemon, workspace, workspaceId, session, "plan", text, items);
