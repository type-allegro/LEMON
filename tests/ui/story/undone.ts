// A scene of the story in which the person undid finished work, as the host tells it then
// (docs/inside.md section 6): the steps are to do again, the percentage fell, and the changes of the
// plan say why. The reference has no such moment, so it is told on top of one of its scenes.
import type { PlanChange } from "../../../shared/plan.ts";
import type { OpenOptions } from "../harness.ts";
import { momentOf, time } from "./engine.ts";
import { changesOfPlan, percent, PLAN } from "./events.ts";
import { planOf, workspaceOf } from "./state.ts";

export interface SetBack {
  /** The steps that one undo set back, which are done in the scene. */
  steps: readonly string[];
  /** So many minutes went by since the undo, which was the last thing that happened. */
  since?: number;
  /** The host still says who worked on them and when they began. */
  keeps?: boolean;
}

type Told = Required<Pick<OpenOptions, "scene" | "change" | "answers">>;

/** What to open the scene with after the undo, and when that was. */
export function setBack(
  scene: string,
  { steps, since = 0, keeps = false }: SetBack,
): { options: Told; at: number } {
  const moment = momentOf(scene);
  const at = time(moment.heard);
  const plan = planOf(moment)!;
  const changes = changesOfPlan(moment);
  /** Of the whole plan, or of one of its features. */
  const valueOf = (feature?: string) =>
    percent(
      plan.steps.filter(
        (step) => step.state !== "dropped" && (feature ?? step.feature) === step.feature,
      ),
    );

  const { value } = plan.percent;
  for (const id of steps) {
    const step = plan.steps.find((one) => one.id === id);
    if (step?.state !== "done") throw new Error(`${id} is not done in ${scene}`);
    const before = valueOf();
    Object.assign(step, { state: "todo", undone: at, ended: null, part: 0, share: null });
    if (!keeps) Object.assign(step, { started: null, owners: [] });
    step.tasks = step.tasks.map(({ name }) => ({ name, done: false }));
    const change: PlanChange = {
      ...{ id: changes.length + 1, plan: PLAN, at, conversation: null, op: "undo", step: id },
      ...{ reason: null, before, after: valueOf() },
    };
    changes.push(change);
  }
  for (const feature of plan.features) feature.percent = valueOf(feature.id);
  const counted = plan.steps.filter(({ state }) => state !== "dropped");
  plan.percent = {
    ...{ value: valueOf(), total: plan.percent.total, estimate: true },
    done: counted.reduce((sum, { size, part }) => sum + size * part, 0),
    was: plan.percent.was ?? { value, reason: "", at },
  };
  return {
    at,
    options: {
      scene,
      change: (sample) => {
        sample.plans[workspaceOf(moment.project)] = plan;
        sample.now += since * 60_000;
      },
      answers: { "plan.changes": { result: { changes: changes.toReversed() } } },
    },
  };
}
