// A copy of the project in which an agent works (docs/desktop.md sections 12.1 and 12.10): where its
// changes are shown, and its row in the menu of the branch.
import { useEffect } from "react";
import { NO_COPIES, useCopies } from "../state/copies.ts";
import { copiesOf, useRuns, type Copy } from "./data/asked.ts";
import { useRecorded } from "./data/recorded.ts";
import { openChanges } from "./state.ts";
import { trackKeyOf, type Timeline } from "./timeline/calc/index.ts";

/**
 * The track of a Run: the step its agents worked on, or its first instruction when that was more than
 * one (section 12.5), as the host places its result. Null while nothing of it was recorded.
 */
export function trackOfRun({ calls, events, plan }: Timeline, run: string): string | null {
  const own = new Set(calls.filter((call) => call.run === run).map(({ id }) => id));
  const its = events.filter(({ call }) => call !== null && own.has(call));
  const newest = its.at(-1);
  if (!newest) return null;
  // The plan also knows the steps they worked on before the first event that was read.
  const taken = plan?.steps.filter(({ owners }) => owners.some((owner) => own.has(owner))) ?? [];
  const [step = null, another] = new Set(
    [...its.map((event) => event.step), ...taken.map(({ id }) => id)].filter((id) => id !== null),
  );
  const steps = new Set(plan?.steps.map(({ id }) => id));
  return trackKeyOf({ ...newest, step: another === undefined ? step : null }, steps);
}

/** Shows what an agent changed in its copy. */
export function openCopy({ run, letter }: Pick<Copy, "run" | "letter">): void {
  const key = trackOfRun(useRecorded.getState().model, run);
  if (key !== null) openChanges(key, undefined, { run, letter });
}

/** The copies of running work stand in the menu of the branch while the workbench is on screen. */
export function useCopiesInTitle(): void {
  const runs = useRuns().data?.runs;
  useEffect(() => {
    const copies = copiesOf(runs ?? []);
    useCopies.setState({
      copies: copies.map(({ id, name, agent }) => ({ id, branch: name, agents: [agent] })),
      open: (id) => {
        const copy = copies.find((one) => one.id === id);
        if (copy) openCopy(copy);
      },
    });
    return () => useCopies.setState(NO_COPIES);
  }, [runs]);
}
