// The requests of the other projects, a line for each under the name of its project (SPEC.md 7.2). A
// press goes there: it is answered where its plan is. One of a project that only a paired computer has
// is answered here, in the place of its line (docs/canvas-timeline.md section 15.1).
import { useMemo } from "react";
import type { AppRequest } from "../../../shared/app.ts";
import { Cut, List } from "../../base/index.ts";
import { Elsewhere, useGroup, type Pressed } from "../../cards/elsewhere.tsx";
import { Since, useTitle } from "../../cards/parts.tsx";
import { AgentMarks } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useFrom, Where } from "../../where/index.ts";

function Line({ request, line: { press, ref } }: { request: AppRequest; line: Pressed }) {
  const { agent, agents = [agent], at } = request;
  const title = useTitle(request);
  const { isThere, place } = useFrom(request);
  const inside = (
    <>
      <AgentMarks agents={agents} size={16} />
      {/* The heading above says it where the whole project is there. */}
      {!isThere && <Where place={place} />}
      <Cut>{title}</Cut>
      <Since at={at} look="canvas" />
    </>
  );
  if (press === null) return <div className="ui-row cv-other where-off">{inside}</div>;
  return (
    <button ref={ref} type="button" data-row="" className="ui-row cv-other" onClick={press}>
      {inside}
    </button>
  );
}

function Project({ id, requests }: { id: string; requests: readonly AppRequest[] }) {
  const { from, why } = useGroup(requests);
  const project = useData(({ projects }) => projects.find((one) => one.id === id)?.name);
  const own = project === undefined ? t("ask.elsewhere") : t("side.from", { project });
  const label = from.isThere ? from.name : own;
  return (
    <div className="cv-from">
      <b aria-hidden="true">{from.isThere ? <Cut className="cd-from">{label}</Cut> : label}</b>
      {why !== null && <p className="cv-from-why">{why}</p>}
      <List label={label}>
        {requests.map((request) => (
          <li key={request.id}>
            <Elsewhere request={request} look="canvas">
              {(line) => <Line {...{ request, line }} />}
            </Elsewhere>
          </li>
        ))}
      </List>
    </div>
  );
}

export function Others({ requests }: { requests: readonly AppRequest[] }) {
  const all = useMemo(() => {
    const byProject = new Map<string, AppRequest[]>();
    for (const request of requests)
      byProject.set(request.project, [...(byProject.get(request.project) ?? []), request]);
    return [...byProject];
  }, [requests]);
  return all.map(([id, some]) => <Project key={id} id={id} requests={some} />);
}
