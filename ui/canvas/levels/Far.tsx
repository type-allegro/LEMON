// The plan at 25 % (docs/canvas-timeline.md section 12): each feature as a card with its percentage,
// between the short bar of the plan and the one of the end.
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { names } from "../../base/names.ts";
import { Pin } from "../../cards/parts.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useSize } from "../../lite/work.ts";
import { useProject } from "../../state/data.ts";
import { isAway } from "../../where/index.ts";
import { useCanvas } from "../state.ts";
import { useGoal } from "../world/goal.ts";
import type { Box } from "../world/layout.ts";
import type { Shown } from "../world/shown.ts";
import { Wires } from "../world/Wires.tsx";
import { beginOf, lookOf, waitsOf } from "./feature.ts";
import { farOf } from "./places.ts";

export const placed = ({ x, y, w, h }: Box): CSSProperties => ({
  ...{ left: x, top: y, width: w, height: h },
});

/** The number of a request at the corner of what waits for its answer. */
export const Corner = ({ number }: { number: number }) => (
  <span className="cv-l-pin">
    <Pin number={number} />
  </span>
);

export interface FarProps {
  /** The name of the project, which the end has at 100 %. */
  name: string;
  shown: Shown;
  /** Shows the steps, beginning with this one. */
  onOpen: (step: string | null) => void;
}

export function Far({ name, shown: { plan, features, steps }, onOpen }: FarProps) {
  useLanguage();
  const goal = useGoal();
  const branch = useProject()?.branch ?? null;
  const set = useCanvas((canvas) => canvas.set);
  const [world, setWorld] = useState<HTMLElement | null>(null);
  // The cards stand in the middle of the board, and not at the top as a larger plan does.
  const board = useSize(world?.closest<HTMLElement>(".cv-board") ?? null)?.height ?? null;
  const isAccepted = plan.state !== "proposed";
  const isDone = goal !== null && goal.look !== "todo";
  const places = useMemo(
    () => (board === null ? null : farOf(features, board, { isAccepted, isDone })),
    [features, board, isAccepted, isDone],
  );

  let inside: ReactNode = null;
  if (places) {
    const { plan: above, end, cards, wires, width, height } = places;
    const request = goal?.request ?? null;
    const isMute = isAway(goal?.place ?? null);
    const own = { className: "cv-l-bar", style: placed(end) };
    inside = (
      <>
        <Wires wires={wires} width={width} height={height} />
        <div className="cv-l-bar" style={placed(above)} role="img" aria-label={plan.title} />
        {features.map(({ id, name: feature, percent, looks }) => {
          const its = steps.filter((step) => step.feature === id);
          const { number, isMute } = waitsOf(its);
          return (
            <button
              key={id}
              type="button"
              className={names("cv-l-card", number !== null && "cv-l-waits", isMute && "cv-l-mute")}
              style={placed(cards.get(id)!)}
              data-feature={id}
              onClick={() => onOpen(beginOf(its))}
            >
              {percent !== null && <b>{percent}%</b>}
              <span className="cv-l-name" data-tip-cut="">
                {feature}
              </span>
              <span className="ui-unseen">{t(`kit.state.${lookOf({ looks })}`)}</span>
              {number !== null && <Corner number={number} />}
            </button>
          );
        })}
        {goal &&
          (request ? (
            <button
              {...own}
              type="button"
              className={names("cv-l-bar cv-l-waits", isMute && "cv-l-mute")}
              disabled={isMute}
              onClick={() => set({ page: { kind: "apply", request: request.id }, step: null })}
            >
              <span className="ui-unseen">
                {branch === null
                  ? t("apply.page.title.project", { title: plan.title })
                  : t("apply.page.title", { title: plan.title, branch })}
              </span>
              <Corner number={request.number} />
            </button>
          ) : (
            <div
              {...own}
              className={names("cv-l-bar", !isDone && "cv-l-open")}
              role="img"
              aria-label={`${name}, ${goal.line}`}
            />
          ))}
      </>
    );
  }
  return (
    <div
      ref={setWorld}
      className="cv-l-world"
      style={{ width: places?.width ?? 0, height: places?.height ?? 0 }}
    >
      {inside}
    </div>
  );
}
