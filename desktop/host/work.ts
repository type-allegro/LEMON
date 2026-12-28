// How much work that was started in the app runs (docs/desktop.md sections 3.2 and 12.10).
import type { CodeRun } from "../../shared/coderun.ts";
import type { LemonMethod, Params, Result } from "../../shared/host.ts";
import type { Session } from "../../shared/journal.ts";
import { HostError } from "./client.ts";

/** Asks the host on one of the window's connections. */
export type Ask = <M extends LemonMethod>(method: M, params: Params<M>) => Promise<Result<M>>;

const OVER: ReadonlySet<string> = new Set(["ended", "failed", "interrupted"]);
const RUNS: ReadonlySet<string> = new Set(["running", "pausing", "applying", "cancelling"]);

const works = ({ control, process, run }: Session) =>
  control === "driven" && process !== null && !OVER.has(process.state) && run === null;

/** `none` for a host that does not know the method: it has no such work. */
async function known<T>(answer: Promise<T>, none: T): Promise<T> {
  try {
    return await answer;
  } catch (error) {
    if (error instanceof HostError && error.answered && error.kind === "unsupported") return none;
    throw error;
  }
}

/**
 * Counts it with the methods of the engine, for a host whose `app.state` does not say `running`:
 * the agents that were started in a folder and the Runs. A host with work is never replaced, so an
 * answer that does not come is an error and not 0.
 */
export async function countWork(ask: Ask): Promise<number> {
  const { sessions } = await known(ask("session.list", {}), { sessions: [] });
  const { workspaces } = await known(ask("journal.workspaces", {}), { workspaces: [] });
  let runs: CodeRun[] = [];
  for (const { id } of workspaces)
    runs = runs.concat((await known(ask("coderun.list", { workspace: id }), { runs: [] })).runs);
  return sessions.filter(works).length + runs.filter(({ state }) => RUNS.has(state)).length;
}

/** What the host says of it, or what `countWork` finds. */
export async function workOf(ask: Ask): Promise<number> {
  const { running } = await known(ask("app.state", {}), { seq: 0 });
  return running ?? countWork(ask);
}
