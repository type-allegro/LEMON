// What an opened step has more than a block (docs/desktop.md 11.5): its tasks, everyone who works on
// it, and the way to its code.
import { useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import type { PlanStep } from "../../shared/plan.ts";
import { Icon } from "../base/Icon.tsx";
import { names } from "../base/names.ts";
import { Cut } from "../base/Tooltip.tsx";
import { t } from "../l10n/index.ts";
import { MapContext } from "./context.ts";
import type { Look } from "./map/shape.ts";
import { seeInPro } from "./pro.ts";

export interface MoreProps {
  step: PlanStep;
  look: Look;
  /** What is being done, for a step that has no tasks. */
  now: string | null;
  /** Who works on it. */
  children: ReactNode;
}

export function More({ step, look, now, children }: MoreProps) {
  const more = useRef<HTMLDivElement>(null);
  const { measured } = useContext(MapContext);
  const { id, tasks, state } = step;
  // The layout needs the height: what stands below makes way (11.3).
  useLayoutEffect(() => {
    const block = more.current!.parentElement!;
    const face = block.firstElementChild as HTMLElement;
    const { borderTopWidth, borderBottomWidth } = getComputedStyle(block);
    const border = parseFloat(borderTopWidth) + parseFloat(borderBottomWidth);
    measured(id, face.offsetHeight + more.current!.offsetHeight + border);
  });
  // Tasks are done in their order, so the first open one is the one at hand.
  const current = state === "doing" ? tasks.findIndex((task) => !task.done) : -1;
  return (
    <div ref={more} className={names("lite-more", look === "waiting" && "lite-more-waiting")}>
      {tasks.length > 0 ? (
        <ul className="lite-tasks">
          {tasks.map(({ name, done }, i) => (
            <li key={i} className={i === current ? "lite-task-now" : undefined}>
              {done ? <Icon name="check" size={13} weight={2.2} /> : <i className="lite-dot" />}
              <Cut>{name}</Cut>
              {i === current ? (
                <em>{t("lite.building")}</em>
              ) : (
                <span className="ui-unseen">{t(done ? "lite.state.done" : "lite.state.todo")}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        now && <p className="lite-now">{now}</p>
      )}
      {children}
      <button type="button" className="lite-code" onClick={() => seeInPro(id)}>
        {t("lite.seeCode")}
        <Icon name="right" size={13} weight={2} />
      </button>
    </div>
  );
}
