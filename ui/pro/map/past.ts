// What the map shows of an earlier time beside who worked where (docs/desktop.md section 12.9): the
// checks of that minute and the files that came later. Now is the same with no end of the time.
import type { AppEvent } from "../../../shared/app.ts";
import type { FlowGraph } from "../../../shared/flow.ts";
import { checksAt, firstIndex, onceOf, type Past, type Timeline } from "../timeline/calc/index.ts";
import type { TestRun } from "./calc/types.ts";

/** The numbers of the last tests of the project that had ended at `at`. */
export function lastRun(model: Pick<Timeline, "events" | "calls">, at = Infinity): TestRun | null {
  const last = checksAt(model, at, ({ tests, until }) => tests !== null && until !== null);
  return last && runOf(last);
}

/** The same object for the same event: a map with the same numbers has the same places. */
const runOf = onceOf(({ tests, until, ok }: AppEvent): TestRun => ({
  ...tests!,
  at: until!,
  ok: ok === true,
}));

const CHANGING: ReadonlySet<AppEvent["kind"]> = new Set(["edit", "merge", "undo"]);
const changeTimes = onceOf(({ events }: Pick<Timeline, "events">) =>
  events.filter(({ kind }) => CHANGING.has(kind)).map(({ at }) => at),
);

/**
 * The checks as they stood at `at`, as far as the newest ones tell: a file that was checked only
 * later has none. What is older than a change now was not yet when nothing had changed by then.
 */
export function checksThen(
  { checks }: Pick<FlowGraph, "checks">,
  model: Pick<Timeline, "events">,
  at: number,
): Pick<FlowGraph, "checks"> {
  if (!checks) return {};
  const times = changeTimes(model);
  const isStale = (since: number) =>
    (times[firstIndex(times.length, (i) => times[i]! > since)] ?? Infinity) <= at;
  const nodes = checks.nodes
    .filter((node) => node.at <= at)
    .map((node) =>
      node.state === "stale" && !isStale(node.at) ? { ...node, state: "passed" as const } : node,
    );
  return { checks: { ...checks, nodes } };
}

/** The files of now that were not there then, with when they came. `here`: the files of now. */
export const laterFiles = (
  { notYet }: Pick<Past, "notYet">,
  here: ReadonlySet<string>,
): Map<string, number> => new Map([...notYet].filter(([path]) => here.has(path)));
