// Tells a screen reader what happened without a press (docs/desktop.md section 15.4): a new request,
// an answer, a finished step, a finished plan, the host that is back. Once each, wherever the screens
// show it, so no screen does it again.
import type { Plan } from "../../shared/plan.ts";
import { AGENTS } from "../base/product.ts";
import { t, tc } from "../l10n/index.ts";
import { useData, type Data } from "./data.ts";
import { hostReady, useShell } from "./shell.ts";

/** A sentence, and what it is about: two steps may have the same name. */
type News = [sentence: string, about: string];

const isOver = ({ steps }: Plan) =>
  steps.some(({ state }) => state === "done") &&
  steps.every(({ state }) => state === "done" || state === "dropped");

function newsOf(now: Data, before: Data): News[] {
  const said: News[] = [];
  if (now.requests !== before.requests) {
    const old = new Map(before.requests.map((request) => [request.id, request.state]));
    for (const { id, state, title, agent, ended } of now.requests) {
      if (state === "open" && !old.has(id))
        said.push([t("app.told.asks", { agent: AGENTS[agent].name, what: tc(title) }), id]);
      // The card is gone when it is said, so the sentence says which one it was.
      if (ended && old.get(id) === "open")
        said.push([t("app.told.ended", { how: tc(ended.text), what: tc(title) }), id]);
    }
  }
  if (now.plans !== before.plans)
    for (const [project, plan] of Object.entries(now.plans)) {
      const last = before.plans[project];
      if (!plan || last === plan || last?.id !== plan.id) continue;
      const open = new Set(last.steps.filter((step) => step.state !== "done").map(({ id }) => id));
      for (const step of plan.steps)
        if (step.state === "done" && open.has(step.id))
          said.push([t("app.told.finished", { step: step.name }), step.id]);
      if (isOver(plan) && !isOver(last))
        said.push([t("app.notice.finished", { title: plan.title }), plan.id]);
    }
  return said;
}

export function startTelling(tell: (sentence: string, about: string) => void): () => void {
  const stops = [
    useData.subscribe((now, before) => {
      // What the first answer brings is not news.
      if (before.state === "ready") newsOf(now, before).forEach((news) => tell(...news));
    }),
    // That it went away is said by the line about it, which is gone when it is back.
    useShell.subscribe((now, before) => {
      if (!hostReady(now) || hostReady(before) || before.host.state === "starting") return;
      tell(t("app.told.back"), "host");
    }),
  ];
  return () => stops.forEach((stop) => stop());
}
