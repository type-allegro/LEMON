// git behind a scene, as the real host answers for a project (docs/desktop.md section 9.1). The story
// has no commits: each file the window names differs from the last commit until the window commits it,
// and again once somebody writes it after that.
import type { AppMethods, Branches, GitFile, GitStatus } from "../../../shared/app.ts";

type Method = "git.status" | "git.commit" | "git.push" | "git.branches" | "git.fetch";
type Answers = { [M in Method]: (asked: Record<string, unknown>) => AppMethods[M]["result"] };

export const COMMIT = "4f9b4dd8c21e7a90b35d6f1e08a7c3b2d9e4f610";

/** What `git.status` says of a repository with a remote where all is committed and pushed. */
export const statusOf = (change: Partial<GitStatus> = {}): GitStatus => ({
  ...{ repository: "ready", branch: "main" },
  target: { remote: "origin", branch: "main", follows: true, ahead: 0, behind: 0 },
  refused: { commit: null, push: null },
  ...{ name: "One", email: "one@example.com", files: [], more: 0 },
  ...change,
});

/** What `git.branches` says of a repository whose other branches have nothing new. */
export const branchesOf = (change: Partial<Branches> = {}): Branches => ({
  ...{ into: "main", branches: [], more: 0, fetched: null },
  refused: { apply: null, fetch: null },
  ...change,
});

export interface StoryGit {
  answers: Answers;
  /** Somebody wrote these files. */
  wrote: (paths: readonly string[]) => void;
}

/** `isNew`: whether the repository did not have the file when the story began. */
export function gitOf(isNew: (path: string) => boolean): StoryGit {
  const committed = new Set<string>();
  let ahead = 0;
  let fetched: number | null = null;
  const differing = (paths: readonly string[]): GitFile[] =>
    paths
      .filter((path) => !committed.has(path))
      .map((path) => ({ path, status: isNew(path) ? "added" : "modified" }));
  return {
    answers: {
      "git.status": ({ files = [] }) => {
        const status = statusOf({ files: differing(files as string[]) });
        return { ...status, target: { ...status.target!, ahead } };
      },
      "git.commit": ({ files }) => {
        const taken = differing(files as string[]);
        for (const { path } of taken) committed.add(path);
        ahead += 1;
        return { commit: COMMIT, files: taken };
      },
      "git.push": () => {
        const commits = ahead;
        ahead = 0;
        return { remote: "origin", branch: "main", commits };
      },
      "git.branches": () => branchesOf({ fetched }),
      "git.fetch": () => {
        fetched = Date.now();
        return { fetched, changed: 0 };
      },
    },
    wrote: (paths) => paths.forEach((path) => committed.delete(path)),
  };
}
