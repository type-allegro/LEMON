// What applying shows (docs/canvas-timeline.md section 14, SPEC.md 7.8 and 8.10), for the canvas and the
// timeline: the files of the result by feature, what of them is chosen, and what went into the folder
// before. Pure: no React, no DOM.
import type { AppEvent, ChangeSet } from "../../../shared/app.ts";
import type { CodeRunFileChange } from "../../../shared/coderun.ts";
import type { Who } from "../../kit/AgentMark.tsx";
import { currentLanguage, t } from "../../l10n/index.ts";
import type { RestAt } from "../../pro/start/calc/work.ts";
import { momentText, OWN, taskOf } from "../../pro/timeline/calc/index.ts";
import type { Scene } from "../../scene/types.ts";

/** A file of the result. The request does not say how it changed, the preview does. */
export type ResultFile = Pick<CodeRunFileChange, "path" | "added" | "removed"> &
  Partial<Pick<CodeRunFileChange, "status">>;

export interface Counts {
  added: number;
  removed: number;
}

/** The files that one feature changed. */
export interface Group extends Counts {
  /** The feature, `REST` for the files of no step. */
  id: string;
  name: string;
  /** How far the feature is; null for the files of no step. */
  percent: number | null;
  files: readonly ResultFile[];
}
/** No feature has an empty ID. */
export const REST = "";

/**
 * The files of the person among what `coderun.preview` names in the way of an approval. A folder that
 * holds no file is named there too, with a slash at its end (shared/coderun.ts). No check takes such a
 * folder away: its approval is refused, and that refusal has the button that moves it aside
 * (docs/inside.md section 10). So a folder alone turns no approval off.
 */
export const ownFiles = (changed: readonly string[] | undefined): string[] =>
  (changed ?? []).filter((path) => !path.endsWith("/"));

export const sumOf = (files: readonly Counts[]): Counts => ({
  added: files.reduce((sum, file) => sum + file.added, 0),
  removed: files.reduce((sum, file) => sum + file.removed, 0),
});

type Plan = Pick<Scene, "steps" | "features">;
type Edit = Pick<AppEvent, "kind" | "at" | "ok" | "denied" | "step" | "files">;

/** The step of the plan whose changes a set has. Null for every other task. */
function stepOf({ task }: Pick<ChangeSet, "task">, steps: ReadonlySet<string>): string | null {
  const { kind, id } = taskOf(task);
  return kind === "step" && steps.has(id) ? id : null;
}

interface Work {
  /** The step that changed the file last. */
  step: string;
  first: number;
  last: number;
}

/**
 * When the steps changed each file. The sets have what stands in the folder; work in a copy is in none
 * of them before it is applied, and its edits tell its step.
 */
function workOn(
  { steps }: Pick<Plan, "steps">,
  sets: readonly ChangeSet[],
  edits: readonly Edit[],
): Map<string, Work> {
  const known = new Set(steps.map(({ id }) => id));
  const work = new Map<string, Work>();
  const add = (path: string, at: number, step: string) => {
    const before = work.get(path) ?? { step, first: at, last: -Infinity };
    const first = Math.min(before.first, at);
    work.set(path, at > before.last ? { step, first, last: at } : { ...before, first });
  };
  for (const set of sets) {
    const step = stepOf(set, known);
    if (step !== null && !set.reverted) for (const { path } of set.files) add(path, set.at, step);
  }
  for (const { kind, at, ok, denied, step, files } of edits)
    if (kind === "edit" && ok !== false && !denied && step !== null && known.has(step))
      for (const path of files) add(path, at, step);
  return work;
}

/**
 * The files by feature, in the order of the plan; those of no step are the last, under `title`. The
 * files of a feature are in the order in which the work came to them.
 */
export function groupsOf(
  files: readonly ResultFile[],
  plan: Plan,
  sets: readonly ChangeSet[],
  edits: readonly Edit[],
  title: string,
): Group[] {
  const work = workOn(plan, sets, edits);
  const features = new Map(plan.steps.map(({ id, feature }) => [id, feature]));
  const of = (path: string) => features.get(work.get(path)?.step ?? "") ?? REST;
  const first = ({ path }: ResultFile) => work.get(path)?.first ?? 0;
  return [...plan.features, { id: REST, name: title, percent: null }].flatMap(
    ({ id, name, percent }): Group[] => {
      const own = files.filter(({ path }) => of(path) === id).sort((a, b) => first(a) - first(b));
      return own.length > 0 ? [{ id, name, percent, files: own, ...sumOf(own) }] : [];
    },
  );
}

/** What the person said of a group: applied or not. */
export type Choice = Readonly<Record<string, boolean>>;

/** A group with a file that other work touches is off until the person turns it on. */
export const isShared = ({ files }: Group, shared: readonly string[]): boolean =>
  files.some(({ path }) => shared.includes(path));

export interface Chosen {
  groups: readonly Group[];
  files: readonly ResultFile[];
  /** What waits as the rest after the approval (docs/inside.md section 5). */
  left: readonly Group[];
}

export function chosenOf(
  groups: readonly Group[],
  choice: Choice,
  shared: readonly string[],
): Chosen {
  const isOn = (group: Group) => choice[group.id] ?? !isShared(group, shared);
  const on = groups.filter(isOn);
  return {
    groups: on,
    files: on.flatMap(({ files }) => files),
    left: groups.filter((group) => !isOn(group)),
  };
}

/**
 * The groups after an approval. One of which only some files are in the folder has those alone: the
 * others wait as the rest. One that was left out has all its files.
 */
export function takenOf(groups: readonly Group[], files: readonly string[]): Group[] {
  const taken = new Set(files);
  return groups.map((group) => {
    const own = group.files.filter(({ path }) => taken.has(path));
    const isMixed = own.length > 0 && own.length < group.files.length;
    return isMixed ? { ...group, files: own, ...sumOf(own) } : group;
  });
}

/** What an approval took: the groups of which a file is in the folder now. */
export function appliedOf(groups: readonly Group[], files: readonly string[]): Chosen {
  const taken = new Set(files);
  const isOn = (group: Group) => group.files.some(({ path }) => taken.has(path));
  const on = groups.filter(isOn);
  return {
    groups: on,
    files: groups.flatMap((group) => group.files).filter(({ path }) => taken.has(path)),
    left: groups.filter((group) => !isOn(group)),
  };
}

/** A change that went into the folder before this result. */
export interface Earlier {
  /** `ChangeSet.task`: its name is that of the task. */
  task: string;
  at: number;
  who: Who | null;
}

const EARLIER = 3;

/** The newest sets of the day that are not part of the result, the oldest of them first. */
export function earlierOf(
  sets: readonly ChangeSet[],
  run: string,
  { steps }: Pick<Plan, "steps">,
  files: readonly ResultFile[],
): Earlier[] {
  const known = new Set(steps.map(({ id }) => id));
  const result = new Set(files.map(({ path }) => path));
  // A step of the plan whose files are all in the result has its work there.
  const isPart = (set: ChangeSet) =>
    set.run === run ||
    (stepOf(set, known) !== null && set.files.every(({ path }) => result.has(path)));
  return sets
    .filter((set) => !set.reverted && !isPart(set))
    .sort((a, b) => b.at - a.at)
    .slice(0, EARLIER)
    .reverse()
    .map(({ task, at, agents }) => ({
      ...{ task, at },
      who: task === OWN ? "me" : (agents[0] ?? null),
    }));
}

/** The names of files without their folders; two that would read the same keep the last folder. */
export function shortNames(paths: readonly string[]): string[] {
  const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const count = new Map<string, number>();
  for (const path of paths) count.set(base(path), (count.get(base(path)) ?? 0) + 1);
  return paths.map((path) =>
    count.get(base(path)) === 1 ? base(path) : path.split("/").slice(-2).join("/"),
  );
}

/** What became of a rest, in one sentence. */
export function restText({ state, count, at }: Pick<RestAt, "state" | "count" | "at">): string {
  if (state === "waits" || at === null) return t("apply.rest.waits", { count });
  const time = momentText(at, currentLanguage(), Date.now());
  return state === "applied"
    ? t("apply.rest.applied", { count, time })
    : t("apply.rest.discarded", { count, time });
}
