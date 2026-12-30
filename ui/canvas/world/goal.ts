// What the block of the end says (docs/canvas-timeline.md section 12), which the large percentage says
// too once all is done: about when the plan is done, or that its result waits to be applied, or was.
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { asksFor } from "../../lite/asks.ts";
import { useScene } from "../../scene/use.ts";
import type { Scene } from "../../scene/types.ts";
import { useData, useProject } from "../../state/data.ts";
import type { Place } from "../../state/far.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useView } from "../../state/view.ts";
import { usePlace } from "../../where/index.ts";

export interface Goal {
  look: "todo" | "waiting" | "done";
  line: string;
  /** The line is an expectation. */
  isEstimate: boolean;
  /** The result is in the folder of the project. */
  isApplied: boolean;
  /** The request to apply the result, and its number. */
  request: { id: string; number: number } | null;
  /** The paired computer the result is on, null for this one (section 15.2). */
  place: Place | null;
}

const endOf = (scene: Scene | null) =>
  scene?.end && {
    ...{ at: scene.end.at, isEstimate: scene.end.estimate },
    isDone: scene.percent !== null && scene.percent.steps > 0 && !scene.percent.estimate,
    asks: scene.requests.find(({ request }) => request?.kind === "apply") ?? null,
  };

export function useGoal(): Goal | null {
  const project = useView((view) => view.project);
  const branch = useProject()?.branch ?? null;
  const end = useScene("waits", endOf);
  const news = useData((data) => data.runs);
  const isDone = end?.isDone === true;
  const runs = useLoaded("coderun.list", isDone && project ? { workspace: project } : null, {
    changed: news,
  }).data?.runs;
  const place = usePlace(end?.asks?.id ?? null);
  if (!end) return null;

  const { at, asks } = end;
  const goal: Goal = {
    ...{ look: isDone ? "done" : "todo", line: t("canvas.end.unknown") },
    ...{ isEstimate: false, isApplied: false, request: null, place },
  };
  if (asks?.request) {
    const { detail } = asks.request;
    const count = detail.kind === "apply" ? detail.checks?.args.count : undefined;
    const line =
      typeof count === "number" ? t("canvas.end.ready", { count }) : asksFor(asks.request, branch);
    return { ...goal, look: "waiting", line, request: { id: asks.id, number: asks.number } };
  }
  if (at === null) return goal;
  // What was applied before the last step ended was a part of the plan.
  const applied = (isDone ? (runs ?? []) : [])
    .filter((run) => run.applied && run.applied.at >= at)
    .reduce<{ at: number; branch: string | null } | null>(
      (last, { applied: one, base }) =>
        one && (!last || one.at > last.at) ? { at: one.at, branch: base.branch } : last,
      null,
    );
  if (applied) {
    const time = clockTime(applied.at);
    const line = applied.branch
      ? t("canvas.end.appliedTo", { time, branch: applied.branch })
      : t("canvas.end.applied", { time });
    return { ...goal, line, isApplied: true };
  }
  const time = clockTime(at);
  return isDone
    ? { ...goal, line: t("canvas.end.at", { time }) }
    : { ...goal, line: t("canvas.end.around", { time }), isEstimate: end.isEstimate };
}
