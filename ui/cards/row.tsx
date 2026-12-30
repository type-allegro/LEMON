// The requests without a card, one line each, in the look the reference has for its lines.
import { memo } from "react";
import type { AppRequest } from "../../shared/app.ts";
import { AGENTS, AgentMarks, Cut, ListRow, names } from "../base/index.ts";
import { agentOf } from "../common/asks/use.ts";
import { t, tc } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { isAway, usePlace, Where, whereText } from "../where/index.ts";
import { Pin, Since, useTitle } from "./parts.tsx";

export interface RowProps {
  request: AppRequest;
  number: number | null;
  onOpen: (request: string) => void;
}

/**
 * One that waits where the agent runs, one that ended, or one whose computer is away: there is nothing
 * to press.
 */
function Rest({ request, number, title }: Omit<RowProps, "onOpen"> & { title: string }) {
  const { ended, agent, agents = [agent] } = request;
  const place = usePlace(request.id);
  const isGone = isAway(place);
  return (
    <li className={names("cd-rest", isGone && "where-off")}>
      {number !== null && <Pin number={number} />}
      <AgentMarks agents={agents} />
      <span>
        <b>{title}</b>
        <span>
          <Where place={place} className="cd-rest-where" />
          {ended
            ? tc(ended.text)
            : place !== null && isGone
              ? whereText(place)
              : t("ask.waits.there", { agent: AGENTS[agent].name })}
          {request.subagent !== null && `, ${agentOf(request)}`}
        </span>
      </span>
    </li>
  );
}

export const Row = memo(function Row({ request, number, onOpen }: RowProps) {
  useLanguage();
  const { id, agent, agents = [agent], kind, title: said } = request;
  const asks = useTitle(request);
  const place = usePlace(id);
  // Several results may wait: a line has only the instruction to tell them apart.
  const title = kind === "apply" && typeof said.args.title === "string" ? tc(said) : asks;
  if (request.state === "ended" || request.where === "terminal" || isAway(place))
    return <Rest request={request} number={number} title={title} />;
  return (
    <ListRow className="cd-row" onOpen={() => onOpen(id)}>
      {number !== null && <Pin number={number} />}
      <AgentMarks agents={agents} />
      <Where place={place} />
      <Cut>
        <span data-request={id}>{title}</span>
      </Cut>
      <span className="cd-since">
        <Since at={request.at} look="canvas" />
      </span>
    </ListRow>
  );
});
