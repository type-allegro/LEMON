// The numbers beside the files that changed after a moment (docs/desktop.md section 12.9).
import type { ChangeSet } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import type { ChangedFile } from "../timeline/calc/index.ts";

export interface Sum {
  added: number;
  removed: number;
  /** Who made it in copies, for the result of a Run. */
  agents: readonly Tool[];
}

/** What all sets since then changed in each of these files. */
export function sumsOf(
  files: readonly ChangedFile[],
  sets: readonly ChangeSet[],
): ReadonlyMap<string, Sum> {
  const sums = new Map<string, Sum>();
  const tasks = new Map<string, string | null>();
  for (const { path, who, task } of files) {
    sums.set(path, { added: 0, removed: 0, agents: [] });
    if (who === "other") tasks.set(path, task);
  }
  for (const set of sets)
    for (const { path, added, removed } of set.files) {
      const sum = sums.get(path);
      if (!sum) continue;
      sum.added += added;
      sum.removed += removed;
      if (set.run !== null && tasks.get(path) === set.task) sum.agents = set.agents;
    }
  return sums;
}
