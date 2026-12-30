// `Plan` in the right column (SPEC.md 8.1): the steps of each feature with when they ended, how long
// they have been going on, or when they are expected to begin.
import { names } from "../../base/names.ts";
import { Cut } from "../../base/Tooltip.tsx";
import { clockTime, minutesPassed, StateMark } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { markOf } from "../../scene/mark.ts";
import type { Scene, SceneStep } from "../../scene/types.ts";
import { useTimeline } from "../state.ts";
import { useShown } from "./data.ts";
import { useStepOpener } from "./Turn.tsx";

const MINUTE = 60_000;

interface Line extends Pick<SceneStep, "id" | "name" | "look" | "undone" | "limit" | "part"> {
  agent: SceneStep["agents"][number] | null;
  /** What stands behind it, null when nobody can say. */
  when: string | null;
  /** It is an estimate. */
  isExpected: boolean;
}

function whenOf(step: SceneStep, { at, end }: Pick<Scene, "at" | "end">): string | null {
  switch (step.look) {
    case "done":
      return step.ended === null ? null : clockTime(step.ended);
    case "doing":
      if (step.limit !== null) return t("kit.state.limit");
      return step.started === null ? null : minutesPassed((at - step.started) / MINUTE);
    case "waiting":
      return t("kit.state.waiting");
    case "stopped":
      return t("kit.state.stopped");
    case "dropped":
      return t("time.step.dropped");
    case "todo": {
      if (step.undone !== null) return t("kit.undone.time", { time: clockTime(step.undone) });
      const begin = end?.steps[step.id]?.begin ?? null;
      return begin === null ? null : clockTime(begin);
    }
  }
}

const linesOf = (scene: Scene) =>
  scene.features.map(({ id, name, percent, steps }) => ({
    ...{ id, name, percent },
    steps: steps.flatMap((one): Line[] => {
      const step = scene.steps.find((known) => known.id === one);
      if (!step) return [];
      const { look, undone, limit, part, agents } = step;
      return [
        {
          ...{ id: step.id, name: step.name, look, undone, limit, part },
          agent: agents.at(-1) ?? null,
          ...{ when: whenOf(step, scene), isExpected: look === "todo" && undone === null },
        },
      ];
    }),
  }));

export function PlanList() {
  const features = useShown((scene) => scene && linesOf(scene));
  const chosen = useTimeline(({ step }) => step);
  const open = useStepOpener();
  if (features === null) return null;
  if (features.length === 0)
    return (
      <div className="tl-quiet">
        <h4>{t("time.plan.none")}</h4>
      </div>
    );
  return (
    <div className="tl-plist">
      {features.map(({ id, name, percent, steps }) => (
        <section key={id} aria-label={name}>
          <h4>
            <Cut>{name}</Cut>
            {percent !== null && <em>{`${percent}%`}</em>}
          </h4>
          {steps.map((step) => (
            <button
              key={step.id}
              type="button"
              className={names(
                "tl-pl",
                step.agent && `kit-of-${step.agent}`,
                (step.isExpected || step.look === "stopped") && "tl-pale",
                step.look === "dropped" && "tl-pale tl-pl-gone",
                step.id === chosen && "tl-pl-on",
              )}
              aria-current={step.id === chosen || undefined}
              onClick={() => open(step.id)}
            >
              <StateMark
                state={markOf(step)}
                size={15}
                color={markOf(step) === "doing" && step.agent ? "var(--fi)" : undefined}
                part={step.part ?? undefined}
              />
              <Cut>{step.name}</Cut>
              {step.when !== null && (
                <em className={names(step.isExpected && "tl-pl-maybe")}>{step.when}</em>
              )}
            </button>
          ))}
        </section>
      ))}
      <p className="tl-pn">{t("time.plan.note")}</p>
    </div>
  );
}
