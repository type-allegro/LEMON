// The card of the step that was chosen, beside its block (SPEC.md 7.3): why it came or went, its tasks,
// what it waits for, who works on it and when, and what can be done with it
// (docs/canvas-timeline.md section 12). It closes on Esc, on a press outside and on a second one on
// the block, which the block does itself.
import { ZoomIn } from "lucide-react";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { names, tip } from "../../base/index.ts";
import { useTitle } from "../../cards/parts.tsx";
import {
  AgentMark,
  AgentMarks,
  agentName,
  clockTime,
  KitIcon,
  Source,
  StateMark,
  type StepState,
} from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { Commands } from "../../output/index.ts";
import type { Expected, SceneRequest, SceneStep } from "../../scene/types.ts";
import { useScene, useStepEvents } from "../../scene/use.ts";
import { useData } from "../../state/data.ts";
import { goBack } from "../../state/focus.ts";
import { useCommand, useOffered } from "../../state/keys.ts";
import { useView } from "../../state/view.ts";
import { useTimeline } from "../../timeline/state.ts";
import { useWho, Where } from "../../where/index.ts";
import { useOutside } from "../outside.ts";
import { useCanvas } from "../state.ts";
import { GoOn, Press } from "./GoOn.tsx";
import { blockOf, usePlace } from "./place.ts";
import "../../kit/tokens.css";
import "./side.css";

/** So many commands stand on the card before the others are asked for. */
const COMMANDS = 3;

const close = () => useCanvas.getState().set({ step: null });

/** Why it came or went, with the time of it. */
export function whyOf({ came, went }: SceneStep): string | null {
  if (went) return [t("side.step.dropped", { at: went.at }), went.why].join(" ").trim();
  if (came) return [t("side.step.added", { at: came.at }), came.why].join(" ").trim();
  return null;
}

/** Its tasks. Of a step that is being done the first open one is the one its agent is at. */
export function Tasks({ step: { look, tasks, agents } }: { step: SceneStep }) {
  if (tasks.length === 0) return null;
  const now = look === "doing" ? tasks.findIndex(({ done }) => !done) : -1;
  return (
    <ul className={names("cv-tasks", agents[0] && `kit-of-${agents[0]}`)}>
      {tasks.map(({ name, done }, i) => {
        const state: StepState = done ? "done" : i === now ? "doing" : "todo";
        return (
          <li key={i} className={names(i === now && "cv-now")}>
            <StateMark
              state={state}
              tick="var(--card)"
              color={i === now ? "var(--a, currentColor)" : undefined}
            />
            <span>{name}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** That an undo set it back, and when. */
const Undone = ({ at }: { at: number }) => (
  <p className="cv-back">
    <StateMark state="undone" />
    <span>{t("kit.undone.at", { time: clockTime(at) })}</span>
  </p>
);

function Waits({ asked }: { asked: SceneRequest & { request: object } }) {
  const title = useTitle(asked.request);
  return (
    <p className="cv-tasks-waits">
      <StateMark state="waiting" />
      <span>{title}</span>
      <em>{t("side.step.number", { number: asked.number })}</em>
    </p>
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
        <AgentMarks agents={agents} size={15} named />
        <span>{agents.map((agent) => agentName(agent, agents.length === 1)).join(", ")}</span>
      </>
    );
  return (
    <span className="cv-workers">
      {who.map(({ agent, place }) => (
        <span key={`${agent} ${place?.computer ?? ""}`}>
          <AgentMark agent={agent} size={15} named />
          {agentName(agent, who.length === 1)}
          <Where place={place} />
        </span>
      ))}
    </span>
  );
}

/** Who works on it, and when. What is expected is marked as an estimate. */
function When({ step, expected }: { step: SceneStep; expected: Expected | null }) {
  const { look, limit, agents, started, ended } = step;
  if (look === "todo")
    return (
      <p className="cv-meta">
        <span>{t("side.step.begins")}</span>
        <span>
          {expected?.begin == null ? (
            t("side.step.unknown")
          ) : (
            <>
              {clockTime(expected.begin)} <Source kind="estimate" />
            </>
          )}
        </span>
      </p>
    );
  const time = (): ReactNode => {
    if (look === "done") {
      if (ended === null) return null;
      return started === null ? clockTime(ended) : `${clockTime(started)} ~ ${clockTime(ended)}`;
    }
    if (limit !== null) return t("kit.state.limit");
    if (look === "doing")
      return expected?.end == null
        ? t("side.step.unknown")
        : t("side.step.ends", { at: expected.end });
    return started === null ? null : clockTime(started);
  };
  const at = time();
  if (agents.length === 0 && at === null) return null;
  return (
    <p className="cv-meta">
      {agents.length > 0 ? <Workers step={step} /> : <span />}
      <span>{at}</span>
    </p>
  );
}

/** What was run for it, each command with what it wrote (docs/inside.md section 10). */
function StepCommands({ step }: { step: string }) {
  const project = useView((view) => view.project);
  // The canvas itself asks for no more events than the waits: these are read while the card is open.
  const events = useStepEvents(step);
  const calls = useData((data) => data.calls);
  return <Commands look="canvas" most={COMMANDS} {...{ project, events, calls }} />;
}

const lookAtCode = (step: string) =>
  useCanvas.getState().set({ step: null, zoom: 200, focus: step, place: null });
function lookInPro(step: string): void {
  close();
  useTimeline.getState().set({ page: "step", step, tab: "time" });
  useView.getState().setMode("pro");
}

function Open({ step }: { step: SceneStep }) {
  const { id, name, look } = step;
  const card = useRef<HTMLDivElement>(null);
  const place = usePlace(id, card);
  const isThere = place !== null;
  const expected = useScene("waits", (scene) => scene?.end?.steps[id] ?? null);
  const asked = useScene(
    "waits",
    (scene) => scene?.requests.find((one) => one.id === step.request) ?? null,
  );

  // It has the focus as long as it is open, and gives it back to the block.
  useEffect(() => {
    if (!isThere) return;
    const box = card.current;
    const before = document.activeElement;
    box?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (now === null || now === document.body || box?.contains(now))
        goBack(before?.isConnected && before !== document.body ? before : blockOf(id));
    };
  }, [id, isThere]);

  // A view inside the card of a request goes first.
  const isInCard = useOffered("card.back") !== undefined;
  useCommand("canvas.close", isThere && !isInCard ? { keys: "Escape", run: close } : null);

  useOutside(
    (target) => card.current?.contains(target) || blockOf(id)?.contains(target) || false,
    () => {
      if (useCanvas.getState().step === id) close();
    },
  );

  const why = whyOf(step);
  return (
    <div
      ref={card}
      role="dialog"
      aria-label={name}
      tabIndex={-1}
      className="cv-pop"
      style={(place ?? { visibility: "hidden" }) satisfies CSSProperties}
    >
      <h2>
        <span>{name}</span>
        <button
          type="button"
          aria-label={t("parts.dialog.close")}
          {...tip(t("parts.dialog.close"))}
          onClick={close}
        >
          <KitIcon name="x" size={15} />
        </button>
      </h2>
      {step.undone !== null && <Undone at={step.undone} />}
      {why !== null && <p className="cv-reason">{why}</p>}
      {look !== "dropped" && <Tasks step={step} />}
      {asked?.request && <Waits asked={{ ...asked, request: asked.request }} />}
      <When step={step} expected={expected} />
      <GoOn step={step} />
      <button type="button" className="cv-go" onClick={() => lookAtCode(id)}>
        <span>{t("side.step.code")}</span>
        <ZoomIn size={15} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <Press label={t("side.step.pro")} icon="arrow-right" onPress={() => lookInPro(id)} />
      <StepCommands step={id} />
    </div>
  );
}

export function StepCard() {
  useLanguage();
  const chosen = useCanvas(({ step }) => step);
  const step = useScene("waits", (scene) => scene?.steps.find(({ id }) => id === chosen) ?? null);
  return step && <Open key={step.id} step={step} />;
}
