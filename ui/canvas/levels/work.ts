// What a step did, as its block at 200 % shows it (docs/canvas-timeline.md section 12): the lines it
// changed in the file of its last edit, and how its last check and its last command went. Pure. The
// host keeps the words of a command and whether it went well, and nothing of what it printed.
import type { AppEvent, Call } from "../../../shared/app.ts";
import type { ChangeFileDetail, ChangeScope } from "../../../shared/changes.ts";
import type { Tool } from "../../../shared/journal.ts";
import { compareTexts } from "../../common/code/lines.ts";
import { around, type Shown } from "../../kit/around.ts";
import { t, tc } from "../../l10n/index.ts";
import type { SceneStep } from "../../scene/types.ts";
import { whereIs } from "../../state/keyed.ts";
import { lastOf } from "../world/deeds.ts";

/** So many rows of code at most, with so many lines around each change (SPEC.md 7.4). */
export const MOST = 9;
const AROUND = 2;

/** What was done last at a step. */
export interface Work {
  /** The last edit that is over and changed lines, as at 100 %. */
  edit: AppEvent | null;
  /** The newest check and the newest command, also one that still goes on. */
  check: AppEvent | null;
  run: AppEvent | null;
}

/** `events` in the order of time. */
export function worksOf(events: readonly AppEvent[]): ReadonlyMap<string, Work> {
  const all = new Map<string, Work>();
  for (const [step, { edit }] of lastOf(events)) all.set(step, { edit, check: null, run: null });
  for (const event of events) {
    const { step, kind, denied } = event;
    // What was not let through did not happen.
    if (step === null || denied || (kind !== "check" && kind !== "run")) continue;
    const work = all.get(step) ?? { edit: null, check: null, run: null };
    work[kind] = event;
    all.set(step, work);
  }
  return all;
}

/** Whether it was done on a paired computer: its files are there. */
export const isElsewhere = ({ id }: Pick<AppEvent, "id">): boolean => whereIs(id) !== null;

/** What to ask the host for. */
export interface Wanted {
  step: string;
  edit: AppEvent;
  path: string;
  scope: ChangeScope;
  /** Whose version of the file it is, in a Run. */
  agent: Tool | null;
}

/** The file of the last edit of a step with all that the step changed there since the plan was made. */
export function wantedOf(
  { id, look, calls: owners }: Pick<SceneStep, "id" | "look" | "calls">,
  edit: AppEvent | null | undefined,
  calls: readonly Call[],
  since: number,
): Wanted | null {
  const path = edit?.files.at(-1);
  if (!edit || path === undefined || look === "todo" || isElsewhere(edit)) return null;
  const call = calls.find((one) => one.id === (edit.call ?? owners[0]));
  return {
    ...{ step: id, edit, path },
    scope: call?.run ? { run: call.run } : { task: `step:${id}`, since },
    agent: call?.run ? call.agent : null,
  };
}

/** The changed lines with those around them. Empty where nothing changed or it is no text. */
export function changedIn(
  { baseText, headText, run }: Pick<ChangeFileDetail, "baseText" | "headText" | "run">,
  agent: Tool | null,
): Shown[] {
  const part = agent && run?.parts.find(({ tool }) => tool === agent);
  return around(compareTexts(baseText ?? "", (part ? part.headText : headText) ?? ""), AROUND);
}

/** How a check or a command went, in words. */
export function wentOf({ kind, ok, until, tests }: AppEvent): string {
  if (until === null) return t("canvas.deep.running");
  if (ok === null) return t("canvas.deep.untold");
  const isAll = tests !== null && tests.passed === tests.total;
  const count =
    tests &&
    (isAll
      ? t("canvas.step.passed", { count: tests.passed })
      : t("canvas.deep.passedOf", { passed: tests.passed, total: tests.total }));
  if (!ok) return [t("canvas.deep.failed"), ...(count ? [count] : [])].join(", ");
  return count ?? t(kind === "check" ? "canvas.deep.passed" : "kit.state.done");
}

/** A line of the dark box: what ran, and how it went. */
export interface Result {
  id: number;
  words: string;
  /** The words are what was typed, and not a sentence about it. */
  isCommand: boolean;
  went: string;
}

/** The last check and below it the last command. */
export const resultsOf = (work: Work | undefined): Result[] =>
  [work?.check, work?.run].flatMap((event) =>
    event
      ? [
          {
            ...{ id: event.id, words: tc(event.text), went: wentOf(event) },
            isCommand: event.text.code === "event.line",
          },
        ]
      : [],
  );
