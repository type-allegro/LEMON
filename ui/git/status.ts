// What git says of a project (`git.status`). A part asks when it appears, and all parts of the project
// ask again after one of them changed something there, or somebody else did.
import { create } from "zustand";
import type { GitStatus } from "../../shared/app.ts";
import type { Problem } from "../bridge.ts";
import { useAsked, useNews } from "./folder.ts";

/** How often the parts committed and pushed in each project. */
interface Changes {
  commits: number;
  pushes: number;
}
const NONE: Changes = { commits: 0, pushes: 0 };
const useChanges = create<Record<string, Changes>>(() => ({}));

/** A part did this in the project: what git said before of it does not count any more. */
export const tellChanged = (project: string, what: keyof Changes): void =>
  useChanges.setState((all) => {
    const before = all[project] ?? NONE;
    return { [project]: { ...before, [what]: before[what] + 1 } };
  });

/** After how many changes an answer was given. */
const givenAfter = new WeakMap<GitStatus, number>();

export interface Known {
  /** Null while it is not known: never asked, or not since the last change. */
  status: GitStatus | null;
  /** Why it is not known. */
  problem: Problem | null;
  asking: boolean;
  again: () => void;
}

/** `files`: those the part is about. With none, git looks at no file, which is the quickest. */
export function useStatus(project: string, files: readonly string[]): Known {
  const { commits, pushes } = useChanges((all) => all[project] ?? NONE);
  // A part can stand there for long, and meanwhile an agent writes a file or commits. What was known
  // stays until the answer comes.
  const others = useNews(project);
  const asked = useAsked(
    project,
    "git.status",
    { project, files: [...files] },
    { changed: `${commits} ${pushes} ${others}` },
  );
  const { data, problem, asking, again } = asked;
  // A push changes no file: a message that is written meanwhile keeps its field.
  const changes = files.length > 0 ? commits : commits + pushes;
  // While a question is on its way that came after a change, the answer before it can still arrive.
  if (data && !asking && !givenAfter.has(data)) givenAfter.set(data, changes);
  const isKnown = data !== null && problem === null && givenAfter.get(data) === changes;
  return { status: isKnown ? data : null, problem, asking, again };
}
