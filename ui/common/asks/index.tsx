// The requests of the agents, the same in both modes in two sizes (docs/desktop.md sections 11.7 and
// 12.4). This is the only way in: the panels of Lite and Pro give what waits and the size. It fills a
// flex column of limited height; the open card and the rows below it scroll inside.
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import type { AppRequest } from "../../../shared/app.ts";
import { List } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useData } from "../../state/data.ts";
import { useView } from "../../state/view.ts";
import { fieldOf, forgetGone } from "./answers.ts";
import { ApplyCard } from "./apply.tsx";
import { ConflictCard } from "./conflict.tsx";
import type { Size } from "./frame.tsx";
import { orderOf } from "./order.ts";
import { PlanCard } from "./plan.tsx";
import { QuestionCard } from "./question.tsx";
import { Row } from "./row.tsx";
import { ToolCard } from "./tool.tsx";
import "./asks.css";

export interface RequestsProps {
  /** The requests of every project that are open, and those that ended a moment ago. */
  requests: readonly AppRequest[];
  /** `lite`: a panel of 360 px with room, `pro`: the right panel of the workbench. */
  size: Size;
}

const Card = memo(function Card({
  request,
  size,
  byPerson,
}: {
  request: AppRequest;
  size: Size;
  byPerson: boolean;
}) {
  // It keeps its last drawing, so it follows a change of the language itself.
  useLanguage();
  const { detail } = request;
  const common = { request, size, byPerson };
  switch (detail.kind) {
    case "tool":
      return <ToolCard {...common} detail={detail} />;
    case "question":
      return <QuestionCard {...common} detail={detail} />;
    case "plan":
      return <PlanCard {...common} detail={detail} />;
    case "apply":
      return <ApplyCard {...common} detail={detail} />;
    case "conflict":
      return <ConflictCard {...common} detail={detail} />;
  }
});

/** The results the person put below the others, as one text: it changes only when they do. */
const useLater = (requests: readonly AppRequest[]): ReadonlySet<string> => {
  const later = useView(({ typed }) =>
    JSON.stringify(requests.flatMap(({ id }) => (typed[fieldOf("later", id)] ? [id] : []))),
  );
  return useMemo(() => new Set(JSON.parse(later) as string[]), [later]);
};

export function Requests({ requests, size }: RequestsProps) {
  useLanguage();
  const chosen = useView((view) => view.request);
  const { open, rows } = orderOf(requests, chosen, useLater(requests));
  const [pressed, setPressed] = useState<string | null>(null);
  const openRow = useCallback((request: string) => {
    setPressed(request);
    useView.getState().openRequest(request);
  }, []);

  // What was typed goes with its request. The other projects have some too.
  useEffect(() => {
    const { state, requests: all } = useData.getState();
    if (state === "ready") forgetGone(all.map(({ id }) => id));
  }, [requests]);

  return (
    <div className="asks" data-mode={size}>
      {open && <Card key={open.id} request={open} size={size} byPerson={pressed === open.id} />}
      {rows.length > 0 && (
        <List label={t("ask.others")} className="asks-rows">
          {rows.map((request) => (
            <Row key={request.id} request={request} size={size} onOpen={openRow} />
          ))}
        </List>
      )}
    </div>
  );
}
