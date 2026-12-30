// The requests below the open card, one line each (docs/desktop.md sections 7.6, 7.8 and 7.12).
import { memo } from "react";
import type { AppRequest } from "../../../shared/app.ts";
import { AGENTS, AgentMarks, Cut, Elapsed, Icon, ListRow, names } from "../../base/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { Elsewhere, Who, type Size } from "./frame.tsx";
import { agentOf, useAbout, useBranch } from "./use.ts";

export interface RowProps {
  request: AppRequest;
  size: Size;
  onOpen: (request: string) => void;
}

/** What it asks, as its card says it. */
function useTitle(request: AppRequest): string {
  const branch = useBranch(request);
  if (request.kind === "plan") return t("ask.plan.start");
  if (request.kind !== "apply" || (request.detail.kind === "apply" && request.detail.rest))
    return tc(request.title);
  return branch === null ? t("ask.apply.project") : t("ask.apply.to", { branch });
}

/** One that waits where the agent runs, or one that ended: there is nothing to press. */
function Rest({ request, size, title }: Omit<RowProps, "onOpen"> & { title: string }) {
  const { ended, agent, agents = [agent] } = request;
  const isGood = ended?.how === "allowed" || ended?.how === "answered";
  const icon = !ended ? "terminal" : isGood ? "check" : "x";
  const state = ended ? tc(ended.text) : t("ask.waits.there", { agent: AGENTS[agent].name });
  return (
    <li className={names("asks-row asks-rest", isGood && "asks-good")}>
      {size === "pro" && <Icon name={icon} size={12} weight={2} />}
      <b>{title}</b>
      <span className="asks-who">
        <Elsewhere request={request} />
        {size === "pro" ? (
          <>
            <AgentMarks agents={agents} />
            {request.subagent !== null && <Cut>{agentOf(request)}</Cut>}
          </>
        ) : (
          <Icon name={icon} size={14} />
        )}
        <span>{state}</span>
      </span>
    </li>
  );
}

export const Row = memo(function Row({ request, size, onOpen }: RowProps) {
  useLanguage();
  const title = useTitle(request);
  const about = useAbout(request);
  if (request.state === "ended" || request.where === "terminal")
    return <Rest request={request} size={size} title={title} />;
  return (
    <ListRow className="asks-row" onOpen={() => onOpen(request.id)}>
      {size === "pro" && <Icon name="right" size={12} weight={2} />}
      <b data-request={request.id}>{title}</b>
      <Elapsed since={request.at} waiting />
      <span className="asks-who">
        <Who request={request} about={size === "lite" ? about : null} />
      </span>
    </ListRow>
  );
});
