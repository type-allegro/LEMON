// The tasks of the finder (docs/desktop.md section 12.6), and when files and tasks were used last, as
// the recorded events tell it. Pure: no React, no DOM.
import type { AppEvent } from "../../../../shared/app.ts";
import { trackKeyOf, type Timeline, type Who } from "../../timeline/calc/index.ts";
import { matchOf, type Match, type Used, type Words } from "./find.ts";

export interface TaskUse {
  /** The time of its last event. */
  last: number;
  /** When it changed each of its files last. */
  changed: Map<string, number>;
}
export interface Uses {
  files: ReadonlyMap<string, number>;
  tasks: ReadonlyMap<string, TaskUse>;
}

const CHANGES: ReadonlySet<AppEvent["kind"]> = new Set(["edit", "merge", "undo"]);

/** `until`: an earlier time that is shown (12.9), null for now. */
export function usesOf(model: Timeline, until: number | null): Uses {
  const steps = new Set(model.plan?.steps.map(({ id }) => id));
  const files = new Map<string, number>();
  const tasks = new Map<string, TaskUse>();
  // The events stand in the order of time, so the last one that is met is the newest.
  for (const event of model.events) {
    if (until !== null && event.at > until) break;
    for (const path of event.files) files.set(path, event.at);
    const key = trackKeyOf(event, steps);
    if (key === null) continue;
    let task = tasks.get(key);
    if (!task) tasks.set(key, (task = { last: event.at, changed: new Map() }));
    task.last = event.at;
    if (CHANGES.has(event.kind)) for (const path of event.files) task.changed.set(path, event.at);
  }
  return { files, tasks };
}

export interface NamedTask {
  key: string;
  name: string;
  who: readonly Who[];
}
export interface FoundTask extends NamedTask {
  match: Match;
  /** The file of it that has the words, by its name, else by its path, and when it changed. */
  file: { name: string; at: number } | null;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The file the words mean: one whose name has them before one whose folder does, then the last. */
function fileOf(name: string, { changed }: TaskUse, words: Words): FoundTask["file"] {
  let best: { name: string; at: number; match: Match } | null = null;
  for (const [path, at] of changed) {
    for (const file of [nameOf(path), path]) {
      const match = matchOf({ name: file, about: name }, words);
      // A word that only the name of the task has says nothing of the file.
      if (
        match === null ||
        !words.some((word) => matchOf({ name: file, about: "" }, [word]) !== null)
      )
        continue;
      if (!best || match < best.match || (match === best.match && at > best.at))
        best = { name: file, at, match };
      break;
    }
  }
  return best && { name: best.name, at: best.at };
}

/** Without a word all of them, the one that was used last first. */
export function findTasks(
  tasks: readonly NamedTask[],
  uses: Uses,
  { words, used, most }: { words: Words; used: Used; most: number },
): FoundTask[] {
  const found: (FoundTask & { at: number })[] = [];
  for (const task of tasks) {
    const use = uses.tasks.get(task.key);
    if (!use) continue;
    const file = words.length === 0 ? null : fileOf(task.name, use, words);
    const match = matchOf({ name: task.name, about: "" }, words) ?? (file ? 4 : null);
    if (match !== null)
      found.push({ ...task, match, file, at: Math.max(use.last, used(task.key)) });
  }
  return found
    .sort((a, b) => a.match - b.match || b.at - a.at)
    .slice(0, most)
    .map(({ at: _at, ...task }) => task);
}
