// A feature of the list (SPEC.md chapter 12): what is done, what is left and what was dropped are each
// folded into one line, and what goes on, waits or was set back by an undo is open.
import { useState } from "react";
import { clockTime, type StepState } from "../../kit/index.ts";
import { Cut } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { markOf } from "../../scene/mark.ts";
import type { SceneFeature, SceneStep } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { useView } from "../../state/view.ts";
import { GoOn } from "../side/GoOn.tsx";
import { Tasks, whyOf } from "../side/StepCard.tsx";
import { useCanvas } from "../state.ts";
import { Row } from "./Row.tsx";

const MINUTE = 60_000;
const minutesOf = (since: number, at: number) => Math.max(0, Math.floor((at - since) / MINUTE));

/** For how long the answer is waited for. */
export const waited = (minutes: number): string =>
  minutes < 1 ? t("narrow.waits.now") : t("narrow.waits", { count: minutes });

/**
 * The line below the name: what is done now and for how long, since when it waits or stands still, and
 * that an undo set it back.
 */
function aboutOf(step: SceneStep, at: number): string | null {
  const { look, since, now, undone } = step;
  if (undone !== null) return t("kit.undone.at", { time: clockTime(undone) });
  if (step.limit !== null) return t("kit.state.limit");
  if (look === "todo" || look === "dropped") return null;
  if (since === null) return look === "doing" ? now : null;
  if (look === "done") return clockTime(since);
  if (look === "stopped") return t("narrow.stopped", { at: since });
  const minutes = minutesOf(since, at);
  if (look === "waiting") return waited(minutes);
  const time = minutes < 1 ? t("card.now") : t("kit.time.passed", { count: minutes });
  if (now === null) return time;
  return minutes < 1 ? now : t("narrow.works", { now, count: minutes });
}

/** Opens the request in the sheet. */
function openInSheet(request: string): void {
  useView.getState().openRequest(request);
  useCanvas.getState().set({ sheet: true });
}

function Step({ step }: { step: SceneStep }) {
  const { id, name, look, agents, part, request, number } = step;
  const open = useCanvas((chosen) => chosen.step === id);
  const about = useScene("waits", (scene) => (scene ? aboutOf(step, scene.at) : null));
  const why = whyOf(step);
  const press = () =>
    request === null ? useCanvas.getState().set({ step: open ? null : id }) : openInSheet(request);
  return (
    <li>
      <Row
        look={markOf(step)}
        name={name}
        about={about}
        agents={look === "todo" || look === "dropped" ? [] : agents}
        part={part}
        number={number}
        open={request === null ? open : undefined}
        onPress={press}
      />
      {open && request === null && (
        <div className="cv-detail">
          {why !== null && <p>{why}</p>}
          {look !== "dropped" && <Tasks step={step} />}
          <GoOn step={step} />
        </div>
      )}
    </li>
  );
}

type Fold = Extract<StepState, "done" | "todo" | "dropped">;
const FOLD = {
  done: "narrow.fold.done",
  todo: "narrow.fold.todo",
  dropped: "narrow.fold.dropped",
} as const satisfies Record<Fold, string>;
const isFolded = ({ look, undone }: SceneStep) => look in FOLD && undone === null;

function Folded({ look, steps }: { look: Fold; steps: readonly SceneStep[] }) {
  const [open, setOpen] = useState(false);
  if (steps.length === 0) return null;
  if (open) return steps.map((step) => <Step key={step.id} step={step} />);
  const ends = steps.flatMap(({ ended }) => (ended === null ? [] : [ended]));
  const isDone = look === "done";
  return (
    <li>
      <Row
        look={look}
        name={t(FOLD[look], { count: steps.length })}
        about={isDone && ends.length > 0 ? clockTime(Math.max(...ends)) : null}
        agents={isDone ? [...new Set(steps.flatMap(({ agents }) => agents))] : []}
        open={false}
        onPress={() => setOpen(true)}
      />
    </li>
  );
}

export function Feature({
  feature,
  steps,
}: {
  feature: SceneFeature;
  steps: readonly SceneStep[];
}) {
  const { id, name, percent } = feature;
  const own = steps.filter((step) => step.feature === id);
  if (own.length === 0) return null;
  const of = (fold: Fold) => own.filter((step) => step.look === fold && isFolded(step));
  const open = own.filter((step) => !isFolded(step));
  return (
    <section className="cv-group" aria-label={name}>
      <header>
        <h2>
          <Cut>{name}</Cut>
        </h2>
        {percent !== null && <i>{percent}%</i>}
        <u aria-hidden="true">
          <s style={{ width: `${percent ?? 0}%` }} />
        </u>
      </header>
      <ul>
        <Folded look="done" steps={of("done")} />
        {open.map((step) => (
          <Step key={step.id} step={step} />
        ))}
        <Folded look="todo" steps={of("todo")} />
        <Folded look="dropped" steps={of("dropped")} />
      </ul>
    </section>
  );
}
