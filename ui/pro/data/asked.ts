// What several parts of Pro ask for in the same words, so that they share one question and its answer
// (ui/state/loaded.ts).
import { useMemo } from "react";
import type { ChangeScope } from "../../../shared/changes.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { Decision, Tool } from "../../../shared/journal.ts";
import { useData } from "../../state/data.ts";
import { useFar } from "../../state/far.ts";
import { whereIs } from "../../state/keyed.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useCode } from "./code.ts";
import { useRecorded } from "./recorded.ts";

/** The project on screen, once its events are known: what is asked before them is asked twice. */
const useShown = () => useRecorded(({ project, state }) => (state === "loading" ? null : project));

/** Who uses a file, what it touches and which tests reach it (12.3, 12.4). Null: no file. */
export function useImpact(path: string | null) {
  const project = useShown();
  const changed = useCode(({ graph }) => graph?.revision);
  const asked = project === null || path === null ? null : { workspace: project, paths: [path] };
  return useLoaded("flow.impact", asked, { changed });
}

/**
 * What these files take from others and others from them, by name (12.3). None: nothing is asked. With
 * a scope each says whether it is one between changed code.
 */
export function useUses(paths: readonly string[], scope?: ChangeScope) {
  const project = useShown();
  const changed = useCode(({ graph }) => graph?.revision);
  const asked =
    project === null || paths.length === 0
      ? null
      : { workspace: project, paths: [...paths], ...(scope && { scope }) };
  return useLoaded("flow.uses", asked, { changed });
}

/** What was decided and assumed in the project (12.9). */
export function useLedger() {
  const project = useShown();
  const changed = useRecorded(({ decided }) => decided);
  return useLoaded("journal.decisions", project === null ? null : { workspace: project }, {
    changed,
  });
}

/** The assumptions nobody confirmed yet, at an earlier time those that were open then. */
export function openAssumptions(decisions: readonly Decision[], at: number | null): Decision[] {
  if (at === null) return decisions.filter(({ status }) => status === "assumption");
  const made = new Map(decisions.map(({ id, created }) => [id, created]));
  return decisions.filter(
    ({ status, actor, created, confirmed, replacedBy }) =>
      created <= at &&
      actor !== "person" &&
      (confirmed === null || confirmed > at) &&
      (status === "assumption" ||
        status === "confirmed" ||
        (status === "replaced" && (made.get(replacedBy ?? 0) ?? 0) > at)),
  );
}

/** The work of the project that was started in the app and has copies (12.10): the newest, and all that has not ended. */
export function useRuns() {
  const project = useShown();
  const changed = useData(({ runs }) => `${runs}`);
  return useLoaded("coderun.list", project === null ? null : { workspace: project }, { changed });
}

/** That work with `run`, which can have ended long before the newest. Undefined until it is known. */
export function useRunsWith(run: string | null): readonly CodeRun[] | undefined {
  const project = useShown();
  const here = useData(({ runs }) => runs);
  // A Run of a paired computer changes with the news of that one: `Data.runs` counts only those here.
  const there = useFar(({ computers }) => computers[whereIs(run)?.computer ?? ""]?.runs ?? 0);
  const changed = `${here} ${there}`;
  const newest = useRuns().data?.runs;
  const isOlder = run !== null && newest !== undefined && !newest.some(({ id }) => id === run);
  const asked = isOlder && project !== null ? { workspace: project, run, limit: 1 } : null;
  const own = useLoaded("coderun.list", asked, { changed }).data?.runs;
  return useMemo(() => {
    if (!isOlder || !own) return newest;
    const known = new Set(newest.map(({ id }) => id));
    return [...newest, ...own.filter(({ id }) => !known.has(id))];
  }, [isOlder, newest, own]);
}

/** A copy of the project in which an agent works, or worked and waits to be applied. */
export interface Copy {
  id: string;
  run: string;
  /** The letter of the agent in its Run. */
  letter: string;
  /** Its branch without LEMON's folder: `csv-codex` of `lemonade/csv-codex`. */
  name: string;
  branch: string;
  agent: Tool;
}

/** The states of a Run in which it is over. */
export const OVER: ReadonlySet<string> = new Set([
  "approved",
  "rejected",
  "cancelled",
  "superseded",
]);

/** The copies that are still there, in the order in which they were made. */
export const copiesOf = (runs: readonly CodeRun[]): Copy[] =>
  runs
    .filter(({ state }) => !OVER.has(state) && state !== "cancelling")
    .sort((a, b) => a.createdAt - b.createdAt)
    .flatMap((run) =>
      run.agents.map(({ letter, branch, tool }) => ({
        id: `${run.id}/${letter}`,
        run: run.id,
        letter,
        name: branch.replace(/^lemonade\//, ""),
        branch,
        agent: tool,
      })),
    );
