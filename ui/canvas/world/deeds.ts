// What was edited and checked in the project, for the blocks and for the percentage
// (docs/canvas-timeline.md section 12). Everybody who reads it here shares one question to the host.
import type { AppEvent } from "../../../shared/app.ts";
import { useData } from "../../state/data.ts";
import { useLoaded } from "../../state/loaded.ts";

export { useWaits } from "../../scene/use.ts";

/** Enough to hold the last edit and the last check of each step that is worked on. */
const NEWEST = 300;
const NONE: readonly AppEvent[] = [];

/** The newest edits and checks, in the order of time. */
export function useDeeds(project: string | null): readonly AppEvent[] {
  const news = useData((data) => data.seq);
  const { data } = useLoaded(
    "app.events",
    project === null ? null : { project, kinds: ["edit", "check"], limit: NEWEST },
    { changed: news },
  );
  return data?.events ?? NONE;
}

/** What was done last at a step. */
export interface Last {
  /** The last edit that is over and changed lines. */
  edit: AppEvent | null;
  /** The last check that is over. */
  check: AppEvent | null;
}

export function lastOf(deeds: readonly AppEvent[]): ReadonlyMap<string, Last> {
  const all = new Map<string, Last>();
  for (const deed of deeds) {
    const { step, kind, lines, files, ok, denied } = deed;
    if (step === null || denied) continue;
    const last = all.get(step) ?? { edit: null, check: null };
    if (kind === "edit" && lines !== null && files.length > 0) last.edit = deed;
    if (kind === "check" && ok !== null) last.check = deed;
    all.set(step, last);
  }
  return all;
}

/** How many tests the newest check that passed ran; null where none says so. */
export const testsOf = (deeds: readonly AppEvent[]): number | null =>
  deeds.findLast(({ kind, ok, tests }) => kind === "check" && ok === true && tests !== null)?.tests
    ?.passed ?? null;
