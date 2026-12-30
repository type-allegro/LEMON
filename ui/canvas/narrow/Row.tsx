// A line of the list: a step, the steps that are folded into one, or the end of the plan (SPEC.md
// chapter 12).
import type { ReactNode } from "react";
import type { Tool } from "../../../shared/journal.ts";
import { names } from "../../base/index.ts";
import { AgentMarks, StateMark, type StepState } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";

export interface RowProps {
  look: StepState;
  name: string;
  /** What stands below the name, behind the marks of the agents. */
  about?: ReactNode;
  agents?: readonly Tool[];
  part?: number | null;
  /** The number of the request it waits for. */
  number?: number | null;
  /** Whether what it shows is open, for one that folds something. */
  open?: boolean;
  onPress?: () => void;
}

export function Row({
  look,
  name,
  about,
  agents = [],
  part,
  number = null,
  open,
  onPress,
}: RowProps) {
  const agent = agents[0];
  const has = about !== undefined && about !== null && about !== "";
  const all = (
    <>
      <StateMark
        state={look}
        size={17}
        color={look === "doing" && agent ? "var(--a)" : undefined}
        part={part ?? undefined}
        tick={look === "done" ? "var(--bg)" : undefined}
      />
      <span className="cv-row-text">
        <b>{name}</b>
        {has && (
          <span>
            {agents.length > 0 && <AgentMarks agents={agents} size={14} />}
            <span>{about}</span>
          </span>
        )}
      </span>
      {number !== null && (
        <em className="cv-asked">
          <span className="ui-unseen">{t("side.step.number", { number })}</span>
          <span aria-hidden="true">{number}</span>
        </em>
      )}
    </>
  );
  const common = {
    className: names("cv-row", agent && `kit-of-${agent}`),
    "data-look": look,
  };
  if (!onPress) return <div {...common}>{all}</div>;
  return (
    <button type="button" {...common} aria-expanded={open} onClick={onPress}>
      {all}
    </button>
  );
}
