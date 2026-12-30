// A conflict: two branches that git cannot merge by itself (docs/inside.md section 9.1). Nothing was
// changed then, and what is left to do is a task for an agent.
import type { Problem } from "../bridge.ts";
import { t } from "../l10n/index.ts";
import { openDialog } from "../pro/state.ts";
import { useAsked, useNews } from "./folder.ts";

export interface Clash {
  branch: string;
  into: string;
  /** Those in which both sides changed the same lines. */
  files: readonly string[];
}

/** So many files stand in the words of a task. An agent finds the others when it merges. */
const NAMED = 100;

/** What the window of the new task begins with, in the language of the window. */
export function wordsOf({ branch, into, files }: Clash): string {
  const more = files.length - NAMED;
  const named = [
    ...files.slice(0, NAMED).map((path) => `- ${path}`),
    ...(more > 0 ? [t("git.files.more", { count: more })] : []),
  ];
  return t("git.clash.task", { branch, into, files: named.join("\n") });
}

/** Opens that window. Nothing starts before the person says so there. */
export const startTask = (clash: Clash): void =>
  openDialog({ kind: "task", words: wordsOf(clash) });

const wordOf = (problem: Problem, name: string): string => String(problem.args?.[name] ?? "");

/** The conflict a refusal tells of, else null. It names the first files in one text, and no list. */
export function clashOf(problem: Problem | null): Clash | null {
  if (problem?.code !== "branch.refused.conflicts") return null;
  const paths = wordOf(problem, "paths");
  return {
    ...{ branch: wordOf(problem, "branch"), into: wordOf(problem, "into") },
    files: paths === "" ? [] : [paths],
  };
}

/**
 * The conflict of a refused pull with all of its files, which a preview of the branch names. Null
 * without one, and once the branch can come in or has nothing new any more.
 */
export function useClash(project: string, problem: Problem | null): Clash | null {
  const told = clashOf(problem);
  const changed = useNews(project);
  const params = told && { project, branch: told.branch };
  const asked = useAsked(project, "branch.preview", params, { changed });
  if (told === null) return null;
  const { data, asking } = asked;
  if (asking) return data && data.conflicts.length > 0 ? { ...told, files: data.conflicts } : told;
  if (asked.problem) return asked.problem.code === "branch.refused.nothingNew" ? null : told;
  if (data === null) return told;
  return data.conflicts.length > 0 ? { ...told, files: data.conflicts } : null;
}
