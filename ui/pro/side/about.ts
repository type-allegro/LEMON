// What the properties say of a file (docs/desktop.md sections 12.4 and 14.8), worked out of the
// answers of the host.
import type { AppEvent, ChangeSet } from "../../../shared/app.ts";
import type { FlowGraph, FlowImpact } from "../../../shared/flow.ts";
import type { Coded, Decision } from "../../../shared/journal.ts";
import { checksAt, trackOf, type Timeline } from "../timeline/calc/index.ts";
import { kept } from "./kept.ts";

// ---- its tests ------------------------------------------------------------------------------

/** `stale`: it was not run since something it uses changed. */
export type TestState = "passed" | "failed" | "stale" | "notRun" | "untold";

export interface TestOf {
  path: string;
  state: TestState;
  /** When it ran; for `stale` when the change came. Null when nobody knows. */
  at: number | null;
  result: Coded;
}

const STATES: Record<string, TestState> = {
  passed: "passed",
  // What changed since is nothing it uses.
  passedApart: "passed",
  failed: "failed",
  failedBefore: "failed",
  stale: "stale",
  untold: "untold",
};
const lastWord = (code: string) => code.slice(code.lastIndexOf(".") + 1);

/** Those that failed first, then those that import the file itself. */
export function testsOf({ tests, start }: Pick<FlowImpact, "tests" | "start">): TestOf[] {
  const rank = ({ covers, result }: FlowImpact["tests"][number]) => {
    if (STATES[lastWord(result.code)] === "failed") return 0;
    return lastWord(covers.code) === "imports" && covers.args.path === start.path ? 1 : 2;
  };
  return [...tests]
    .sort((a, b) => rank(a) - rank(b))
    .map(({ path, result }) => {
      const { time } = result.args;
      return {
        path,
        state: STATES[lastWord(result.code)] ?? "notRun",
        at: typeof time === "number" ? time : null,
        result,
      };
    });
}

// ---- what changed ---------------------------------------------------------------------------

/** What changes the files of the project's folder. */
const CHANGES: ReadonlySet<AppEvent["kind"]> = new Set(["edit", "merge", "undo"]);

const copiesOf = ({ calls }: Timeline) =>
  new Set(calls.flatMap(({ id, run }) => (run === null ? [] : [id])));

const changesFolder = (event: AppEvent, copies: ReadonlySet<string>) =>
  CHANGES.has(event.kind) && event.ok !== false && (event.call === null || !copies.has(event.call));

export interface ChangedSince {
  path: string;
  at: number;
}

/**
 * The files that changed after the last checks of the project began, the newest first: what these
 * checks say does not count them. The result of a Run was checked before LEMON applied it, so its
 * own files are not among them.
 */
export const changedSinceChecks = kept((model: Timeline): ChangedSince[] => {
  const checks = checksAt(model, Infinity);
  if (checks === null) return [];
  const copies = copiesOf(model);
  const files = new Map<string, ChangedSince>();
  for (const event of model.events.toReversed()) {
    if (event.at <= checks.at) break;
    const isChecked =
      event.kind === "merge" && checks.call === null && event.prompt === checks.prompt;
    if (isChecked || !changesFolder(event, copies)) continue;
    for (const path of event.files) if (!files.has(path)) files.set(path, { path, at: event.at });
  }
  return [...files.values()];
});

/** When a task changed the file last. The time of its set is that of all its files. */
export function changedAt(model: Timeline, { task, at }: ChangeSet, path: string): number {
  const copies = copiesOf(model);
  const track = trackOf(model, task);
  const lanes = track ? [...track.lanes, ...(track.whole ? [track.whole] : [])] : [];
  const times = lanes.flatMap(
    ({ events }) =>
      events.findLast((event) => changesFolder(event, copies) && event.files.includes(path))?.at ??
      [],
  );
  return times.length > 0 ? Math.max(...times) : at;
}

/** The sets that have the file, the newest first; those that were taken back changed nothing. */
export const setsWith = (sets: readonly ChangeSet[], path: string): ChangeSet[] =>
  sets.filter(({ reverted, files }) => !reverted && files.some((file) => file.path === path));

// ---- the rest -------------------------------------------------------------------------------

const HOLDS: ReadonlySet<Decision["status"]> = new Set(["decided", "confirmed", "assumption"]);

/** The decisions and open assumptions that name the file. */
export const decisionsFor = (decisions: readonly Decision[], path: string): Decision[] =>
  decisions.filter(({ status, paths }) => HOLDS.has(status) && paths.includes(path));

/** Whether the index has the file; null while the project is read, when nobody can say. */
export function isListed(graph: FlowGraph | null, path: string): boolean | null {
  if (graph === null) return null;
  const { nodes, others = [], indexing } = graph;
  const found =
    others.includes(path) ||
    nodes.some((node) => node.path === path || node.tests?.some((test) => test.path === path));
  return found || (indexing === null ? false : null);
}

/** Whether the last that happened to the file was that somebody deleted it. */
export const isDeleted = (model: Timeline, path: string): boolean => {
  const copies = copiesOf(model);
  const last = model.events.findLast(
    (event) => changesFolder(event, copies) && event.files.includes(path),
  );
  return last?.deleted.includes(path) ?? false;
};
