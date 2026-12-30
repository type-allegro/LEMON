// `Step` in the right column (SPEC.md 8.1): what the chosen step consists of, the files it changed,
// what its agent said last, and the ways on from it.
import { useMemo } from "react";
import { names } from "../../base/names.ts";
import { Cut, tip } from "../../base/Tooltip.tsx";
import {
  AgentMark,
  agentName,
  clockTime,
  KitButton,
  KitIcon,
  Lines,
  minutesCount,
  Source,
  StateMark,
} from "../../kit/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { Commands } from "../../output/index.ts";
import { useRecorded } from "../../pro/data/index.ts";
import { nameOf } from "../../pro/tree/paths.ts";
import type { Expected, SceneStep } from "../../scene/types.ts";
import { useStepEvents } from "../../scene/use.ts";
import { Controls } from "../../say/index.ts";
import { useData } from "../../state/data.ts";
import { useWords } from "../../state/words.ts";
import { useWho, Where } from "../../where/index.ts";
import { useTimeline } from "../state.ts";
import { toTalk } from "../talk/go.ts";
import { useMoment, useShown, useWork } from "./data.ts";
import { countsOf, filesFor } from "./files.ts";

const MINUTE = 60_000;
/** So many commands stand in the tab before the others are asked for. */
const COMMANDS = 6;

/** When it was or will be worked on. */
function When({ step, expected, at }: { step: SceneStep; expected?: Expected; at: number }) {
  const { look, undone, limit, started, ended, since } = step;
  const from = started === null ? null : clockTime(started);
  switch (look) {
    case "done":
      if (ended === null) return null;
      if (from === null) return clockTime(ended);
      return t("time.step.took", {
        ...{ from, to: clockTime(ended) },
        minutes: minutesCount((ended - started!) / MINUTE),
      });
    case "doing":
      if (limit !== null)
        return (
          <>
            <strong className="tl-back">
              <StateMark state="limit" size={15} />
              {t("kit.state.limit")}
            </strong>
            {from !== null && t("time.step.since", { from })}
          </>
        );
      if (from === null) return null;
      return expected?.end == null
        ? t("time.step.since", { from })
        : t("time.step.doing", { from, to: clockTime(expected.end) });
    case "waiting":
      if (since === null) return t("kit.state.waiting");
      return t("time.step.waits", { minutes: minutesCount(Math.floor((at - since) / MINUTE)) });
    case "dropped": {
      const gone = step.went?.at ?? since;
      return gone === null
        ? t("time.step.dropped")
        : t("time.step.went", { time: clockTime(gone) });
    }
    case "stopped":
      return t("kit.state.stopped");
    case "todo": {
      const begins =
        expected?.begin == null ? (
          t("time.step.unknown")
        ) : (
          <>
            {t("time.step.begins", { time: clockTime(expected.begin) })} <Source kind="estimate" />
          </>
        );
      if (undone === null) return begins;
      return (
        <>
          <strong className="tl-back">
            <StateMark state="undone" size={15} />
            {t("kit.undone.at", { time: clockTime(undone) })}
          </strong>
          {begins}
        </>
      );
    }
  }
}

/** So much of a long message: the step on its time scale has the whole of it. */
const MOST = 280;
function shortened(text: string): string {
  if (text.length <= MOST) return text;
  const cut = text.slice(0, MOST);
  return `${cut.slice(0, cut.lastIndexOf(" ") > MOST / 2 ? cut.lastIndexOf(" ") : MOST)}…`;
}

/** The last words of an agent on a step. */
function useSaid(step: string, at: number | null): string | null {
  const { project } = useWork();
  const events = useRecorded((recorded) => recorded.model.events);
  const last = useMemo(
    () =>
      events.findLast(
        (event) =>
          event.kind === "message" && event.step === step && (at === null || event.at <= at),
      ) ?? null,
    [events, step, at],
  );
  const asked = useMemo(() => (last === null ? [] : [last.id]), [last]);
  const words = useWords(project, asked);
  if (last === null) return null;
  // An event has one line of what was said; it stands until the whole of it is there.
  return words.get(last.id) ?? tc(last.text);
}

function Tasks({ step, isPast }: { step: SceneStep; isPast: boolean }) {
  const next = step.look === "doing" ? step.tasks.findIndex(({ done }) => done === false) : -1;
  const agent = step.agents.at(-1);
  return (
    <ul className={names("tl-cks", agent && `kit-of-${agent}`)}>
      {step.tasks.map(({ name, done }, i) => (
        <li key={i} className={names((done === true || i === next) && "tl-cks-ok")}>
          {done === null && isPast ? (
            // How far it was then is not kept, so it is neither done nor to do.
            <KitIcon name="minus" size={15} />
          ) : (
            <StateMark
              state={done ? "done" : i === next ? "doing" : "todo"}
              size={15}
              color={i === next && agent ? "var(--fi)" : undefined}
            />
          )}
          <span>{name}</span>
        </li>
      ))}
    </ul>
  );
}

function StepFiles({ step }: { step: string }) {
  const { files, purpose } = useWork();
  const own = useMemo(() => {
    const paths = filesFor(files ?? [], new Set([step]), purpose);
    return paths.map((path) => files!.find((file) => file.path === path)!);
  }, [files, purpose, step]);
  if (own.length === 0) return null;
  return (
    <div className="tl-fls">
      {own.map((file) => {
        const counts = countsOf(file);
        return (
          <button
            key={file.path}
            type="button"
            {...tip(file.path)}
            onClick={() => useTimeline.getState().set({ file: file.path })}
          >
            <Cut>{nameOf(file.path)}</Cut>
            {counts && <Lines className="tl-pm" {...counts} />}
          </button>
        );
      })}
    </div>
  );
}

/** What was run for the step, each command with what it wrote (docs/inside.md section 10). */
function StepCommands({ step, at }: { step: string; at: number | null }) {
  const { project } = useWork();
  const events = useStepEvents(step, at);
  const calls = useData((data) => data.calls);
  return <Commands look="timeline" level={4} most={COMMANDS} {...{ project, events, calls, at }} />;
}

function Known({
  step,
  feature,
  expected,
  at,
}: {
  step: SceneStep;
  feature: string;
  expected?: Expected;
  at: number;
}) {
  const past = useMoment();
  const said = useSaid(step.id, past);
  const calls = useData((data) => data.calls);
  const who = useWho(step);
  const ended =
    step.look === "stopped" && past === null
      ? step.calls.map((id) => calls.find((call) => call.id === id)).findLast((call) => call?.ended)
      : undefined;
  const call = step.calls.at(-1);
  const why = step.went?.why ?? step.came?.why ?? "";
  return (
    <div className="tl-sinfo">
      <p className="tl-sinfo-up">{feature}</p>
      <h3>{step.name}</h3>
      <div className="tl-who2">
        {who.map(({ agent, place }) => (
          <span key={`${agent} ${place?.computer ?? ""}`}>
            <AgentMark agent={agent} size={15} />
            <b>{agentName(agent)}</b>
            <Where place={place} />
          </span>
        ))}
        <span className="tl-who2-when">
          <When step={step} expected={expected} at={at} />
        </span>
      </div>
      {why !== "" && <p className="tl-sinfo-why">{why}</p>}
      {step.tasks.length > 0 && <Tasks step={step} isPast={past !== null} />}
      <StepFiles step={step.id} />
      {said !== null && said.trim() !== "" && (
        <p className="tl-sayq">
          {`“${shortened(said.trim())}”`} <Source kind="said" />
        </p>
      )}
      <div className="tl-answers">
        {ended && <Controls call={ended} look="timeline" />}
        <KitButton
          kind={ended ? "plain" : "dark"}
          off={step.started === null && step.undone === null}
          onClick={() => useTimeline.getState().set({ page: "step" })}
        >
          {t("time.step.open")}
        </KitButton>
        {call !== undefined && (
          <KitButton onClick={() => toTalk(call, { caret: true })}>
            {t("time.talk.message")}
          </KitButton>
        )}
      </div>
      <StepCommands step={step.id} at={past} />
    </div>
  );
}

export function StepInfo() {
  const chosen = useTimeline(({ step }) => step);
  const shown = useShown((scene) => {
    const step = scene?.steps.find(({ id }) => id === chosen);
    if (!scene || !step) return null;
    const isTimed = step.look === "waiting";
    return {
      step,
      feature: scene.features.find(({ id }) => id === step.feature)?.name ?? "",
      expected: scene.end?.steps[step.id],
      // Only of a wait it is told how long it has been going on.
      at: isTimed ? Math.floor(scene.at / MINUTE) * MINUTE : 0,
    };
  });
  if (shown) return <Known key={shown.step.id} {...shown} />;
  return (
    <div className="tl-quiet">
      <h4>{t("time.step.none")}</h4>
      <p>{t("time.step.none.how")}</p>
    </div>
  );
}
