// The large percentage at the upper left (SPEC.md 7.1 of the reference), or at the right above a plan of
// five features or more (7.5), with what there is to say of
// it: how much is done, that nothing began, why it fell, or that it is of an earlier moment.
import type { Ref } from "react";
import { names } from "../../base/names.ts";
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { MINUTE } from "../../scene/forecast.ts";
import type { Scene } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { useHostReady } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { countOf } from "../big/shown.ts";
import { useSeenUntil } from "../side/news.ts";
import { testsOf, useDeeds } from "../world/deeds.ts";
import { useGoal } from "../world/goal.ts";
import { isMany } from "./moves.ts";

const readOf = (scene: Scene | null) =>
  scene?.plan &&
  scene.percent && {
    percent: scene.percent,
    /** Of a plan with many features these are counted, and the steps of a small one. */
    features: isMany(scene.features.length) ? countOf(scene.features) : null,
    isProposed: scene.plan.state === "proposed",
    /** The moment of the scene, which stands still while the host is away. */
    at: Math.floor(scene.at / MINUTE) * MINUTE,
  };

export interface PercentProps {
  ref: Ref<HTMLDivElement>;
  left: number;
  /** It lies over a part of the plan and has a ground of its own. */
  isOver: boolean;
}

export function Percent({ ref, left, isOver }: PercentProps) {
  useLanguage();
  const read = useScene("waits", readOf);
  const isReady = useHostReady();
  const goal = useGoal();
  const tests = testsOf(useDeeds(useView((view) => view.project)));
  // A change the person said they saw is news no more (SPEC.md chapter 5).
  const seen = useSeenUntil();
  if (!read) return null;
  const { percent, features, isProposed, at } = read;
  const { value, steps: count, done, was, undone } = percent;
  const isDone = count > 0 && !percent.estimate;

  const line = () => {
    if (!isReady) return t("canvas.percent.asOf", { time: clockTime(at) });
    if (isProposed) return t("canvas.percent.notStarted");
    if (isDone) {
      if (goal?.isApplied) return goal.line;
      return tests === null
        ? t("canvas.percent.steps", { count })
        : t("canvas.percent.checked", { count, tests });
    }
    if (was && was.at > seen && value !== null && was.value > value)
      return undone > 0
        ? t("canvas.percent.undone", { value: was.value, count: undone })
        : t("canvas.percent.fell", { value: was.value });
    return features ? t("canvas.big.done", features) : t("canvas.percent.done", { count, done });
  };
  return (
    <div ref={ref} className={names("cv-percent", isOver && "cv-over")} style={{ left }}>
      {value !== null && (
        <b>
          {value}
          <i>%</i>
        </b>
      )}
      <div>
        <em>{t(isDone ? "kit.state.done" : "kit.source.estimate")}</em>
        <span>{line()}</span>
      </div>
    </div>
  );
}
