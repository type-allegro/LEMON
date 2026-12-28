// Below 760 px (docs/desktop.md 11.8): the features as filled bars with what is being done in each.
import { memo, useMemo } from "react";
import type { Tool } from "../../shared/journal.ts";
import { Icon } from "../base/Icon.tsx";
import { AgentMarks } from "../base/Logo.tsx";
import { names } from "../base/names.ts";
import { Region } from "../base/Pane.tsx";
import { Cut } from "../base/Tooltip.tsx";
import { formatNumber, t, tc } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { nowOf, stateOf } from "./Block.tsx";
import { Header } from "./Header.tsx";
import type { Look } from "./map/shape.ts";
import { agentsOf, featureRows } from "./model.ts";
import { Reading } from "./Reading.tsx";
import type { Work } from "./work.ts";
import "./Narrow.css";

interface RowProps {
  name: string;
  look: Look;
  later?: boolean;
  stopped?: boolean;
  /** 0 to 100; null when nobody said. */
  percent: number | null;
  agents: string;
  now: string | null;
}

const Row = memo(function Row(props: RowProps) {
  const { name, look, later, stopped, percent, agents, now } = props;
  useLanguage();
  const says = look === "waiting" ? t("lite.waiting") : stopped ? t("lite.stopped") : (now ?? "");
  return (
    <li
      className={names(
        "lite-block lite-row",
        `lite-${look}`,
        later && "lite-later",
        stopped && "lite-stopped",
      )}
      style={{ "--share": `${percent ?? 0}%` } as React.CSSProperties}
    >
      <Cut className="lite-name">{name}</Cut>
      {/* That it waits, or stopped, is read below. */}
      {look !== "waiting" && <span className="ui-unseen">{stateOf(look, null, stopped)}</span>}
      {agents !== "" && <AgentMarks agents={agents.split(" ") as Tool[]} />}
      <Cut className="lite-row-now">{says}</Cut>
      {look === "done" ? (
        <Icon name="check" size={14} weight={2.2} />
      ) : (
        percent !== null && <em>{formatNumber(percent / 100, { style: "percent" })}</em>
      )}
    </li>
  );
});

export function Narrow({ work }: { work: Work }) {
  const { plan, title, waits, asking, ended, turns } = work;
  const rows = useMemo(
    () => (plan ? featureRows(plan, waits, asking, ended) : []),
    [plan, waits, asking, ended],
  );
  return (
    <Region label={t("lite.plan")} className="lite-narrow">
      {title !== null && (
        <Header title={title} plan={plan ?? null} replaced={work.replaced} goesOn={work.goesOn} />
      )}
      <ul>
        {rows.map(({ feature, look, later, stopped, step }) => {
          const agents = step ? agentsOf(step.owners) : [];
          const request = look === "waiting" && step ? waits.get(step.id) : undefined;
          if (request && agents.length === 0) agents.push(request.agent);
          return (
            <Row
              key={feature.id}
              {...{ look, later, stopped }}
              name={feature.name}
              percent={feature.percent}
              now={step?.name ?? null}
              agents={agents.join(" ")}
            />
          );
        })}
        {plan === null &&
          turns.map((turn) => (
            <Row
              key={turn.id}
              name={tc(turn.text)}
              look={turn.state}
              stopped={turn.stopped}
              percent={null}
              now={nowOf(turn, null)}
              agents={turn.state === "done" ? "" : agentsOf(turn.owners).join(" ")}
            />
          ))}
      </ul>
      <Reading part={work.reading} unread={work.unread} />
    </Region>
  );
}
