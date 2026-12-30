// The plan at 60 % (docs/canvas-timeline.md section 12): the steps of each feature as a list of their
// marks. Only a step that is being done, waits or stopped has its name beside it.
import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { StateMark } from "../../kit/StateMark.tsx";
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { markOf } from "../../scene/mark.ts";
import type { SceneStep, StepLook } from "../../scene/types.ts";
import { isByKeys } from "../../state/focus.ts";
import { isAway } from "../../where/index.ts";
import { useCanvas } from "../state.ts";
import type { Shown } from "../world/shown.ts";
import { midOf, type ListedMark } from "./places.ts";

/** These say their name: somebody works on them, or somebody has to look. */
const NAMED: ReadonlySet<StepLook> = new Set(["doing", "waiting", "stopped"]);

function Mark({ step, at }: { step: SceneStep; at: ListedMark }) {
  const { id, name, look, undone, limit, part, agents } = step;
  const set = useCanvas((canvas) => canvas.set);
  const isMute = isAway(step.place ?? null);
  const agent = isMute ? undefined : agents[0];
  const isNamed = NAMED.has(look);
  const { x, y, room, next } = at;
  const more =
    undone !== null
      ? t("kit.undone.at", { time: clockTime(undone) })
      : limit !== null && t("kit.state.limit");
  const words = more ? [name, more].join(", ") : name;
  return (
    <li>
      <button
        type="button"
        className={names(
          "cv-l-step",
          isMute && "cv-l-mute",
          look === "doing" && agent && `kit-of-${agent}`,
        )}
        style={{ left: x, top: y }}
        data-step={id}
        {...(isNamed && limit === null ? {} : tip(words))}
        onClick={() => set({ zoom: 100, place: null, step: id, focus: id })}
      >
        <StateMark
          state={markOf(step)}
          size={17}
          color={look === "doing" && limit === null && agent ? "var(--a)" : undefined}
          part={part ?? undefined}
        />
        {isNamed ? (
          <b data-tip-cut="" style={{ maxWidth: room }}>
            {name}
          </b>
        ) : (
          <>
            <span className="ui-unseen">{words}</span>
            <i />
          </>
        )}
      </button>
      {next && (
        <s
          className={names("cv-l-next", next.look === "todo" && "cv-l-todo")}
          style={{ left: next.x, top: next.y, height: next.h }}
        />
      )}
    </li>
  );
}

export interface MidProps {
  shown: Shown;
  /** The focus was on what opened this level. */
  goesOn: RefObject<boolean>;
}

export function Mid({ shown: { features, steps }, goesOn }: MidProps) {
  useLanguage();
  const world = useRef<HTMLDivElement>(null);
  const { lists, width, height } = useMemo(
    () =>
      midOf(
        features.map(({ id }) => ({ id, steps: steps.filter(({ feature }) => feature === id) })),
      ),
    [features, steps],
  );
  useLayoutEffect(() => {
    if (!goesOn.current) return;
    goesOn.current = false;
    const { focus } = useCanvas.getState();
    if (focus === null) return;
    world.current
      ?.querySelector<HTMLElement>(`[data-step="${CSS.escape(focus)}"]`)
      ?.focus({ preventScroll: true, focusVisible: isByKeys() });
  }, [goesOn]);

  const byId = new Map(steps.map((step) => [step.id, step]));
  return (
    <div ref={world} className="cv-l-world" style={{ width, height }}>
      {lists.map(({ feature, head, steps: marks }) => {
        const { name, percent } = features.find(({ id }) => id === feature)!;
        return (
          <section key={feature} aria-label={name}>
            <div
              className="cv-l-head"
              style={{ left: head.x, top: head.y, width: head.w, height: head.h }}
              data-feature={feature}
            >
              <b data-tip-cut="">{name}</b>
              {percent !== null && <i>{percent}%</i>}
              <u>
                <s style={{ width: `${percent ?? 0}%` }} />
              </u>
            </div>
            <ol>
              {marks.map((at) => (
                <Mark key={at.id} step={byId.get(at.id)!} at={at} />
              ))}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
