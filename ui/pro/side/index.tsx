// The panel at the right (docs/desktop.md section 12.4): what the agents ask, and what the person
// selected.
import { useState } from "react";
import { None } from "../../base/index.ts";
import { Requests } from "../../common/asks/index.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { openRequests, useData } from "../../state/data.ts";
import { SetProperties } from "../changes/index.tsx";
import { DecisionProperties } from "../decisions/index.tsx";
import { trackKeyOf, eventOf, trackOf, type Timeline } from "../timeline/calc/index.ts";
import { useRecorded } from "../data/index.ts";
import { WorkProperties } from "../start/index.tsx";
import { usePro, type Selected } from "../state.ts";
import { FinishedToday } from "./Done.tsx";
import { FileProperties } from "./FileProperties.tsx";
import { useLanding } from "./landing.ts";
import "./Side.css";

/** The requests of every project (section 5.8) and what was finished today in the one on screen. */
export function RequestsPane() {
  const requests = useData((data) => data.requests);
  // One that ended stands here for a moment with how it ended (7.13), and waits for nobody.
  const isQuiet = useData((data) => openRequests(data).length === 0);
  // While the host never came nobody knows whether somebody asks (14.1).
  const isKnown = useData((data) => data.state === "ready");
  useLanguage();
  return (
    <>
      {isKnown && isQuiet && <None icon="check">{t("pro.side.quiet")}</None>}
      {requests.length > 0 && <Requests requests={requests} size="pro" />}
      <FinishedToday closed={!isQuiet} />
    </>
  );
}

/** An event is shown by the task it belongs to. */
function taskOf(model: Timeline, selected: Selected | null): string | null {
  if (selected?.kind === "task") return selected.key;
  const event = selected?.kind === "event" ? eventOf(model, selected.id) : null;
  return event && trackKeyOf(event, new Set(model.plan?.steps.map((step) => step.id)));
}

/**
 * Where the work of a task was started: in the app, then it takes messages here, or by a call. A step can
 * be that of both, and then the `meant` conversation counts. Null while it is not known: an event can be
 * there before its conversation.
 */
function startedBy(model: Timeline, task: string | null, meant: string | null) {
  const track = task === null ? null : trackOf(model, task);
  const calls = new Set(
    meant === null
      ? track?.lanes.flatMap((lane) => lane.events.map((event) => event.call))
      : [meant],
  );
  const own = model.calls.filter(({ id }) => calls.has(id));
  if (own.some(({ origin }) => origin === "app")) return "app";
  return own.length > 0 ? "call" : null;
}

/** What is selected. */
export function Properties() {
  const selected = usePro((pro) => pro.selected);
  const changes = usePro((pro) => pro.tab === "changes");
  const task = useRecorded(({ model }) => taskOf(model, selected));
  /** Whose clip was chosen, where a task is more than one conversation's. */
  const meant = useRecorded(({ model }) =>
    selected?.kind === "event" ? (eventOf(model, selected.id)?.call ?? null) : null,
  );
  const by = useRecorded(({ model }) => startedBy(model, task, meant));
  // What is shown stays until something is selected again (14.7): other work can begin at the step.
  const [called, stay] = useState<Selected | null>(null);
  if (by === "call" && called !== selected) stay(selected);
  useLanguage();
  useLanding(selected);
  if (selected?.kind === "file") return <FileProperties key={selected.path} path={selected.path} />;
  if (selected?.kind === "decision") return <DecisionProperties decision={selected.id} />;
  if (task === null) return <None>{t("pro.side.nothing")}</None>;
  return by === "app" && called !== selected && !changes ? (
    <WorkProperties task={task} meant={meant} />
  ) : (
    <SetProperties task={task} />
  );
}
