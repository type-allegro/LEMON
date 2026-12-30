// The status row at the lower edge (SPEC.md 8.1): what each agent does now, with the way to its
// conversation, the last check and when it was, how many files changed, and the percentage. While the
// host is away it says since when.
import { useMemo } from "react";
import { AgentMark, agentName, clockTime } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useRecorded } from "../../pro/data/index.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";
import { useScene } from "../../scene/use.ts";
import { whereIs } from "../../state/keyed.ts";
import { useHostReady } from "../../state/shell.ts";
import { isAway, usePlace, Where } from "../../where/index.ts";
import { useTimeline } from "../state.ts";
import { toTalk } from "../talk/go.ts";
import { agentsNow, type AgentNow, type Doing } from "./agents.ts";
import { useChangedFiles, useMoment, useShown } from "./data.ts";
import { lastCheck } from "./files.ts";
import { toMoment } from "./moves.ts";
import "./Bench.css";

const DOES = {
  edit: "time.does.edit",
  read: "time.does.read",
  plan: "time.does.plan",
  check: "time.does.check",
  failed: "time.check.failed",
  bench: "time.does.bench",
  work: "time.does.work",
  waiting: "kit.state.waiting",
  stopped: "kit.state.stopped",
  limit: "kit.state.limit",
  turn: "time.does.turn",
  done: "kit.state.done",
  idle: "time.does.idle",
} as const satisfies Record<Doing, string>;

function Agents() {
  const ready = useHostReady();
  const events = useRecorded((recorded) => recorded.model.events);
  const agents = useScene("events", (scene) => (scene ? agentsNow(scene, events) : []));
  return agents.map((now) => (
    <Agent key={now.agent + (whereIs(now.call)?.computer ?? "")} now={now} ready={ready} />
  ));
}

function Agent({ now: { agent, does, call }, ready }: { now: AgentNow; ready: boolean }) {
  const place = usePlace(call);
  const isGone = isAway(place);
  const says = t(ready && !isGone ? DOES[does] : "time.does.away");
  return (
    <button type="button" className={isGone ? "where-off" : undefined} onClick={() => toTalk(call)}>
      <AgentMark agent={agent} size={13} named />
      {place === null ? (
        `${agentName(agent)} ${says}`
      ) : (
        <>
          {agentName(agent)}
          <Where place={place} />
          {says}
        </>
      )}
    </button>
  );
}

function LastCheck() {
  const at = useMoment();
  const events = useRecorded((recorded) => recorded.model.events);
  const check = useMemo(() => lastCheck(events, at), [events, at]);
  if (check === null) return <span className="tl-sbar-more">{t("time.check.none")}</span>;
  const ended = check.until!;
  const result = check.tests
    ? t("time.check.count", check.tests)
    : t(check.ok ? "time.check.passed" : "time.check.failed");
  return (
    <button type="button" className="tl-sbar-more" onClick={() => toMoment(ended)}>
      {`${result}, ${clockTime(ended)}`}
    </button>
  );
}

function Changed() {
  const { files } = useChangedFiles();
  if (files === null) return null;
  return (
    <button
      type="button"
      className="tl-sbar-more"
      onClick={() => useTimeline.getState().set({ tab: "changes", page: null })}
    >
      {files.length === 0 ? t("time.files.none") : t("time.status.files", { count: files.length })}
    </button>
  );
}

function Percentage() {
  const ready = useHostReady();
  const at = useMoment();
  const then = useShown((scene) => scene?.percent?.value ?? null);
  const now = useScene("events", (scene) =>
    scene?.percent ? { value: scene.percent.value, end: scene.end?.at ?? null } : null,
  );
  if (!now || now.value === null) return null;
  const { value: percent, end } = now;
  const text = () => {
    if (at !== null) return then === null ? null : t("time.status.then", { then, now: percent });
    if (!ready) return t("time.status.received", { percent, time: clockTime(currentMoment()) });
    if (percent === 100) return end === null ? "100%" : `100%, ${clockTime(end)}`;
    return t("time.status.estimate", { percent });
  };
  return <span>{text()}</span>;
}

export function Status() {
  return (
    <footer className="tl-sbar" aria-label={t("time.status")} data-region="" tabIndex={-1}>
      <Agents />
      <span className="tl-sbar-gap" />
      <LastCheck />
      <Changed />
      <Percentage />
    </footer>
  );
}
