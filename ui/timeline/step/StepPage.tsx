// A step in time (docs/canvas-timeline.md section 13, SPEC.md 8.6): what was done in it as one large
// clip, and below it on the same scale the files it read and changed, its checks and the words of its
// agents. At an earlier moment it is the step as it was then, and nothing of what came later.
import { useMemo, useState } from "react";
import type { AppEvent, Call } from "../../../shared/app.ts";
import { markOf } from "../../scene/mark.ts";
import type { Scene, SceneStep } from "../../scene/types.ts";
import {
  AgentMarks,
  agentName,
  clockTime,
  KitButton,
  KitIcon,
  StateMark,
} from "../../kit/index.ts";
import { useNarrowWindow } from "../../kit/narrow.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { Commands } from "../../output/index.ts";
import { useSize } from "../../lite/work.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";
import { useClips, usePastScene, useScene, useStepEvents } from "../../scene/use.ts";
import { Cut } from "../../base/Tooltip.tsx";
import { Controls } from "../../say/index.ts";
import { useData } from "../../state/data.ts";
import { useView } from "../../state/view.ts";
import { useWho, Where } from "../../where/index.ts";
import { Foot } from "../Foot.tsx";
import { useTimeline } from "../state.ts";
import { toTalk } from "../talk/go.ts";
import { Following, Gone } from "./Following.tsx";
import { knownAt, spanOf, speaksOf, sumsOf, workedMinutes, type Sums } from "./pieces.ts";
import { StepTime } from "./StepTime.tsx";
import "./step.css";

interface Seen {
  step: SceneStep | null;
  feature: string;
  /** The moment of the scene while the step goes on, else null: then nothing moves with the time. */
  now: number | null;
}

const seenIn =
  (id: string | null) =>
  (scene: Scene | null): Seen | null => {
    if (!scene) return null;
    const step = scene.steps.find((one) => one.id === id) ?? null;
    const isOpen = step?.look === "doing" || step?.look === "waiting";
    const feature = scene.features.find((one) => one.id === step?.feature)?.name ?? "";
    return { step, feature, now: isOpen ? scene.at : null };
  };

/** When a step was worked on, in words. */
function whenOf(step: SceneStep, minutes: number): string | null {
  const { look, undone, limit, started, ended, since, went } = step;
  if (undone !== null) return t("kit.undone.at", { time: clockTime(undone) });
  if (limit !== null) return t("kit.state.limit");
  if (look === "dropped") return went && t("time.step.droppedAt", { time: clockTime(went.at) });
  const from = started === null ? null : clockTime(started);
  if (look === "stopped") {
    const time = since === null ? null : clockTime(since);
    if (time === null) return from && t("time.step.doingFor", { from, count: Math.floor(minutes) });
    return from ? t("time.step.stopped", { from, time }) : t("time.step.stoppedAt", { time });
  }
  if (from === null) return null;
  return ended === null
    ? t("time.step.doingFor", { from, count: Math.floor(minutes) })
    : t("time.step.done", { from, to: clockTime(ended), count: Math.round(minutes) });
}

const leave = () => useTimeline.getState().set({ page: null });

/** The way to its conversation, and what goes on with one that ended (docs/inside.md section 3). */
function Ways({ call }: { call: Call | null }) {
  const isNow = useTimeline((chosen) => chosen.at === null);
  if (call === null) return null;
  const goesOn = isNow && call.ended !== null;
  return (
    <div className="tl-step-ways">
      <KitButton kind={goesOn ? "plain" : "dark"} onClick={() => toTalk(call.id, { caret: true })}>
        {t("time.talk.message")}
      </KitButton>
      {goesOn && <Controls call={call} look="timeline" />}
    </div>
  );
}

function Totals({ sums }: { sums: Sums }) {
  const { files, added, removed, checks, passed } = sums;
  const nothing = t("time.step.nothing");
  const lines = [added > 0 && `+${added}`, removed > 0 && `−${removed}`].filter(Boolean).join(" ");
  const ran = {
    true: "time.step.passed",
    false: "time.step.failed",
    null: "time.step.ran",
  } as const;
  return (
    <dl className="tl-sums">
      <div>
        <dt>{t("time.step.changed")}</dt>
        <dd>{t("time.step.files", { count: files })}</dd>
      </div>
      <div>
        <dt>{t("time.step.lines")}</dt>
        <dd>{lines || nothing}</dd>
      </div>
      <div>
        <dt>{t("time.step.checks")}</dt>
        <dd>{checks === 0 ? nothing : t(ran[`${passed}`], { count: checks })}</dd>
      </div>
    </dl>
  );
}

/** Who works on it. With an agent of a paired computer each has a place of its own. */
function Workers({ step }: { step: SceneStep }) {
  const { agents } = step;
  const who = useWho(step);
  if (agents.length === 0) return null;
  if (who.every(({ place }) => place === null))
    return (
      <>
        <AgentMarks agents={agents} size={17} named />
        <b>{agents.map((agent) => agentName(agent)).join(", ")}</b>
      </>
    );
  return who.map(({ agent, place }) => (
    <span key={`${agent} ${place?.computer ?? ""}`} className="tl-step-worker">
      <AgentMarks agents={[agent]} size={17} named />
      <b>{agentName(agent)}</b>
      <Where place={place} />
    </span>
  ));
}

function Head({
  step,
  feature,
  minutes,
  sums,
  call,
}: {
  step: SceneStep;
  feature: string;
  minutes: number;
  sums: Sums;
  call: Call | null;
}) {
  const when = whenOf(step, minutes);
  const mark = markOf(step);
  return (
    <header className="tl-step-head">
      <div className="tl-step-name">
        <p>
          <KitButton className="tl-step-back" aria-label={t("time.back")} onClick={leave}>
            <KitIcon name="arrow-left" size={17} />
          </KitButton>
          <Cut>{feature}</Cut>
        </p>
        <h2>
          <Cut>{step.name}</Cut>
        </h2>
        <p>
          <Workers step={step} />
          {(mark === "undone" || mark === "limit") && <StateMark state={mark} size={17} />}
          {when !== null && <span>{when}</span>}
        </p>
      </div>
      <div className="tl-step-sums">
        <Ways call={call} />
        <Totals sums={sums} />
      </div>
    </header>
  );
}

const NO_CLIPS = [] as const;
/** So many commands stand below the time before the others are asked for. */
const COMMANDS = 6;

function Step({ step, feature, now }: { step: SceneStep; feature: string; now: number }) {
  const at = useTimeline((chosen) => chosen.at);
  const project = useView((view) => view.project);
  const all = useData((data) => data.calls);
  const calls = useMemo(() => all.filter((call) => call.project === project), [all, project]);
  const recorded = useStepEvents(step.id, at);
  const events: readonly AppEvent[] = useMemo(
    () => knownAt(recorded, calls, at),
    [recorded, calls, at],
  );
  const done = useClips(at)?.done;
  const clips = useMemo(
    () => done?.filter((clip) => clip.step === step.id) ?? NO_CLIPS,
    [done, step.id],
  );
  const narrow = useNarrowWindow();
  const [element, setElement] = useState<HTMLElement | null>(null);
  const width = useSize(element)?.width ?? null;
  const span = spanOf(step, clips, now);
  return (
    <main className="tl-step" data-narrow={narrow || undefined} ref={setElement}>
      <Head
        step={step}
        feature={feature}
        minutes={workedMinutes(step, clips, now)}
        sums={sumsOf(events)}
        call={speaksOf(step, events, calls)}
      />
      {width !== null && span !== null && (
        <StepTime
          {...{ step, span, clips, events, calls, now, project, narrow }}
          width={element?.clientWidth ?? width}
        />
      )}
      <div className="tl-step-ran">
        <Commands look="timeline" most={COMMANDS} events={recorded} {...{ project, calls, at }} />
      </div>
    </main>
  );
}

export function StepPage() {
  useLanguage();
  const id = useTimeline((chosen) => chosen.step);
  const at = useTimeline((chosen) => chosen.at);
  const present = useScene("events", seenIn(id));
  const past = usePastScene(at, seenIn(id));
  const seen = at === null ? present : past;
  // The host has not told of the project yet.
  if (!present || !seen) return null;
  const { step, feature, now } = seen;
  // What was done before an undo set it back is still there to see.
  const begun =
    step !== null && (step.look !== "todo" || step.started !== null || step.undone !== null);
  return (
    <>
      {!present.step && !step ? (
        <Gone>{t("time.step.none")}</Gone>
      ) : !begun ? (
        <Gone>{t("time.step.notBegun")}</Gone>
      ) : (
        <Step step={step} feature={feature} now={at ?? now ?? currentMoment()} />
      )}
      <Foot>
        <Following />
      </Foot>
    </>
  );
}
