// The changes of the timeline with the branches of the project below its commit and its push
// (docs/inside.md section 9.1). What git says is that of a state of states.ts; an answer stays the same
// until the test gives another one.
import type { BranchPreview } from "../../../shared/app.ts";
import type { Coded } from "../../../shared/journal.ts";
import type { Canned } from "../bridge.ts";
import type { Harness, View } from "../harness.ts";
import { COMMIT, openChanges, refusing, says, settled, type Options } from "./places.ts";
import { pieceOf, STATES } from "./states.ts";

/** Where the list stands. */
export const LIST = ".tl-branches";

const applied = ({ branch, into, how, commits, moreCommits }: BranchPreview): Canned => ({
  result: {
    ...{ branch, into, how, commit: COMMIT, commits: commits.length + moreCommits },
    ...{ files: [], moreFiles: 0 },
  },
});
/** The host as it is in a state of the list. */
export function answersOf(state: string): Record<string, Canned> {
  const { place } = pieceOf(state, "en");
  const answers: Record<string, Canned> = {
    ...says(place.status.name === null ? { name: null, email: null } : {}),
    "git.branches": { result: place.branches },
    "git.fetch": { result: { fetched: place.fetch.at, changed: place.fetch.changed } },
  };
  for (const [branch, [first]] of Object.entries(place.previews))
    if (first) {
      const asked = JSON.stringify({ project: "w-expense-cli", branch });
      answers[`branch.preview ${asked}`] = { result: first };
      answers["branch.apply"] = applied(first);
    }
  for (const method of ["git.fetch", "branch.apply"]) {
    const next: Coded | "wait" | undefined = place.next[method]?.[0];
    if (next) answers[method] = next === "wait" ? { never: true } : refusing(next);
  }
  return answers;
}

/** Opens the changes with the list in a state, before anything is pressed. */
export async function openBranches(
  harness: Harness,
  state: string,
  { answers, change, ...options }: Options = {},
): Promise<View> {
  const { calls } = pieceOf(state, "en");
  const view = await openChanges(harness, {
    ...options,
    answers: { ...answersOf(state), ...answers },
    change: (sample) => {
      const [call] = sample.state.calls;
      for (const one of calls)
        if (call) sample.state.calls.push({ ...call, ...one, conversation: one.id });
      change?.(sample);
    },
  });
  await view.page.locator(LIST).scrollIntoViewIfNeeded();
  return view;
}

/** Presses what brings the list there. */
export async function act(view: View, state: string): Promise<void> {
  await STATES[state]?.act?.(view.page.locator(LIST));
  await settled(view);
}
