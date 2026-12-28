// The title of the plan, how far it is, and why it is less than before (docs/desktop.md 8.4, 11.1).
import type { Ref } from "react";
import type { Tool } from "../../shared/journal.ts";
import type { Plan } from "../../shared/plan.ts";
import { Icon } from "../base/Icon.tsx";
import { names } from "../base/names.ts";
import { AGENTS } from "../base/product.ts";
import { ProgressBar } from "../base/Progress.tsx";
import { Cut } from "../base/Tooltip.tsx";
import { fell } from "../common/fell.ts";
import { t } from "../l10n/index.ts";
import { counted } from "./model.ts";
import "./Header.css";

export interface HeaderProps {
  ref?: Ref<HTMLElement>;
  title: string;
  /** Null for a conversation without a plan. */
  plan: Plan | null;
  /** The plan this one took the place of a moment ago. */
  replaced: string | null;
  /** The agents that work on after the plan was finished. */
  goesOn: readonly Tool[];
  /** The map was moved, and goes on behind the header. */
  over?: boolean;
}

/** The one line beside the bar: why the value fell comes before what is only good to know. */
function lineOf({ plan, replaced, goesOn }: HeaderProps): string | null {
  const was = plan?.percent.was;
  if (was) return fell(was);
  if (replaced !== null) return t("lite.head.replaced", { title: replaced });
  if (goesOn.length === 0) return null;
  const agents = goesOn.map((agent) => AGENTS[agent].name).join(", ");
  return t("lite.head.goesOn", { agents });
}

export function Header(props: HeaderProps) {
  const { ref, title, plan, over = false } = props;
  const isEmpty = plan === null || counted(plan) === 0;
  const line = lineOf(props);
  return (
    <header ref={ref} className={names("lite-head", over && "lite-head-over")}>
      <h1>
        <Cut>{title}</Cut>
      </h1>
      {isEmpty ? (
        <p>
          <strong className="lite-none">
            {t(plan ? "lite.head.noSteps" : "lite.head.noPlan")}
          </strong>
        </p>
      ) : (
        <>
          <p>
            <strong>
              {plan.percent.value}
              <i>%</i>
            </strong>
            {t(plan.percent.estimate ? "lite.head.estimate" : "lite.head.done")}
          </p>
          <ProgressBar label={t("lite.head.progress")} part={plan.percent.value / 100} />
        </>
      )}
      {line !== null && (
        <p className="lite-line">
          {plan?.percent.was && <Icon name="branch" size={12} weight={2} />}
          <Cut>{line}</Cut>
        </p>
      )}
    </header>
  );
}
