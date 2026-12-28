// Something the person asked for was not done, and nothing on screen says why, such as a file that no
// editor opens. The line under the title bar says it (ui/common/notices) until it is closed.
import { create } from "zustand";
import type { Answer, Problem } from "../bridge.ts";
import { tc } from "../l10n/index.ts";

/** Why something was not done, in the language of the window, also when that changed since. */
export const whyNot = ({ code, args, message }: Problem): string =>
  code !== null && args ? tc({ code, args, text: message }) : message;

export const useProblem = create<{ problem: Problem | null }>(() => ({ problem: null }));

export const sayProblem = (problem: Problem): void => useProblem.setState({ problem });
export const closeProblem = (): void => useProblem.setState({ problem: null });

/** What was answered, null when it was refused: then the reason is on screen. */
export async function orSay<T>(asked: Promise<Answer<T>>): Promise<T | null> {
  const answer = await asked;
  if (answer.ok) return answer.result;
  sayProblem(answer.error);
  return null;
}
