// The tab of a conversation whose work was applied in part, with the rest in any state (docs/canvas-
// timeline.md section 14). Synthetic data only.
import type { CodeRun, CodeRunFileChange } from "../../../shared/coderun.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import { time } from "../story/engine.ts";
import { storyOf } from "../story/host.ts";
import { chosen, COPY_A, openTalk, PROJECT, RUN } from "../talk/scenes.ts";
import { REST, restOfRun, RUNS, type Stage } from "./rest.ts";

const FILES = ["src/core/dates.mjs", "src/io/csv.mjs", "test/csv.test.mjs"];

/** The work in copies was applied without its last files, and the host tells of the rest at a stage. */
function runsAt(stage: Stage, left: number): CodeRun[] {
  const { host } = storyOf("pro-now", "en");
  const told = host.answer(RUNS, { workspace: PROJECT }) as { result: { runs: CodeRun[] } };
  const { runs } = told.result;
  const whole = runs.find(({ id }) => id === RUN)!;
  const changes = FILES.map((path): CodeRunFileChange => ({
    path,
    status: "modified",
    added: 4,
    removed: 1,
  }));
  const applied: CodeRun = {
    ...{ ...whole, state: "approved", stage: "apply", block: null, successor: REST },
    merge: { ...whole.merge, state: "merged", commit: "7d02f4c", conflicts: [], changes },
    applied: {
      ...{ files: FILES.slice(0, -left), rest: FILES.slice(-left) },
      ...{ at: time(40), change: "apply-1", episode: 1 },
    },
    verification: {
      ...{ passed: true, command: "npm test", exitCode: 0, output: "", at: time(40) },
      ...{ testsPassed: 53, testsFailed: 0 },
    },
  };
  return [restOfRun(applied, stage, time(41)), applied, ...runs.filter(({ id }) => id !== RUN)];
}

/** Opens the conversation of the work. The host names the newest Run of it: that of the rest. */
export async function openWork(
  harness: Harness,
  { stage, left, ...options }: OpenOptions & { stage: Stage; left: number },
): Promise<View> {
  const view = await openTalk(harness, {
    ...{ at: "applied", ...options },
    answers: { [RUNS]: { result: { runs: runsAt(stage, left) } } },
    change: ({ state }) => {
      state.calls.filter((call) => call.run === RUN).forEach((call) => (call.run = REST));
    },
  });
  await chosen(view, { call: COPY_A });
  await view.page.locator(".tl-talk-work").waitFor();
  return view;
}
