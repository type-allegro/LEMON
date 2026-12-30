// Work that was started in the app (docs/desktop.md 12.10): how it stands, what failed and why, and what
// can be done about it. `Stop` is of the buttons of the conversation (ui/say/).
import { useState, type ReactNode } from "react";
import type { AppEvent, Call } from "../../../shared/app.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { Coded } from "../../../shared/journal.ts";
import { Button } from "../../base/Button.tsx";
import { Dialog } from "../../base/Dialog.tsx";
import { useNow } from "../../base/now.ts";
import { agentName, KitButton, KitIcon, StateMark, type KitIconName } from "../../kit/index.ts";
import { currentLanguage, t, tc } from "../../l10n/index.ts";
import { useRunsWith } from "../../pro/data/asked.ts";
import { useRecorded } from "../../pro/data/index.ts";
import {
  appliedIn,
  failureOf,
  lastOf,
  restAt,
  stateOf,
  waitsFor,
  WHOLE,
  type Part,
  type WorkState,
} from "../../pro/start/calc/work.ts";
import { dayStart, momentText } from "../../pro/timeline/calc/index.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";
import { openRequests, useData } from "../../state/data.ts";
import { useDecision } from "../../state/decide.ts";
import { useView } from "../../state/view.ts";
import { isAway, usePlace } from "../../where/index.ts";
import { useWork } from "../bench/data.ts";
import { useLocal } from "../bench/local.ts";
import { useTimeline } from "../state.ts";
import { changeOf, fileOf, resultOf } from "./calc.ts";

// ---- decisions ---------------------------------------------------------------------------------

/** How each piece of work stood last, and how often that changed. */
const turns = new Map<string, { state: WorkState; turn: number }>();

/**
 * The key of what can be decided about the work while it stands like this. When it stands another way the
 * same button is another decision: work that failed again can be tried again.
 */
function keyOf(work: string, state: WorkState): string {
  const last = turns.get(work);
  if (last?.state !== state) turns.set(work, { state, turn: (last?.turn ?? 0) + 1 });
  return `time.talk:${work}:${turns.get(work)!.turn}`;
}

/** Asks before the copies go. The focus is on the button that changes nothing. */
function Discard({
  copies,
  busy,
  off,
  refused,
  onYes,
  onClose,
}: {
  copies: readonly string[];
  busy: boolean;
  off: boolean;
  refused: string | null;
  onYes: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      question
      onClose={onClose}
      title={t("start.discard.title")}
      start="footer button"
      footer={
        <>
          <Button onClick={onClose}>{t("start.task.cancel")}</Button>
          <Button kind="danger" busy={busy} off={off} onClick={onYes}>
            {t("start.work.discard")}
          </Button>
        </>
      }
    >
      {copies.length === 1
        ? t("start.lost.one", { copy: copies[0]! })
        : t("start.lost.more", { copies: copies.join(", ") })}
      {refused !== null && (
        <p role="alert" className="tl-talk-refused">
          {refused}
        </p>
      )}
    </Dialog>
  );
}

// ---- how it stands -----------------------------------------------------------------------------

const ICONS: Partial<Record<WorkState, KitIconName>> = {
  waiting: "hand",
  ready: "check",
  applied: "check",
  done: "check",
  paused: "pause",
  interrupted: "triangle-alert",
  failed: "triangle-alert",
  discarded: "x",
};

const SAID = {
  waiting: "start.work.waiting",
  ready: "start.work.ready",
  applying: "start.work.applying",
  done: "start.work.done",
  paused: "start.work.paused",
  interrupted: "start.work.interrupted",
  stopping: "start.work.stopping",
  stopped: "start.work.stopped",
  discarded: "start.work.discarded",
  checking: "start.work.checking",
} as const;

interface Standing {
  state: WorkState;
  run: CodeRun | null;
  letter: string | null;
  /** What the agent said when an error stopped its work in the folder. */
  error: Coded | null;
}

/** In one line. Of work that runs the line of its conversation says so. */
function lineOf({ state, run, letter }: Standing): string | null {
  if (state === "failed") {
    const { check, again } = failureOf(run!, letter);
    if (check) return t("start.work.failedChecks");
    const count = run!.agents.find((agent) => agent.letter === again)?.attempt ?? 0;
    return count > 0 ? t("start.work.failedAfter", { count }) : t("start.work.failed");
  }
  if (state === "running") return null;
  if (state !== "applied") return t(SAID[state]);
  if (!run?.applied) return t("start.work.applied");
  const time = momentText(run.applied.at, currentLanguage(), Date.now());
  return t("start.work.appliedAt", { time });
}

/** What went wrong, in the words of the host, of the agent or of the checks. */
function Reason({ state, run, letter, error }: Standing) {
  const failure = state === "failed" ? failureOf(run!, letter) : null;
  const what = failure ? failure.what : state === "stopped" ? error : null;
  const check = failure?.check;
  return (
    <>
      {what && <p className="tl-talk-why">{tc(what)}</p>}
      {check && <code className="tl-cmd">{check.command}</code>}
      {check && check.output.trim() !== "" && (
        <pre tabIndex={0} aria-label={check.command}>
          {check.output.trim()}
        </pre>
      )}
    </>
  );
}

// ---- the block ---------------------------------------------------------------------------------

const NO_RUNS: readonly CodeRun[] = [];

/** The request the work waits for. */
const useAsked = (call: string, run: string | null) =>
  useData((data) => waitsFor(openRequests(data), call, run)?.id ?? null);

/** The way to what this work changed. Null where nothing is there to see. */
function useChanges(
  run: CodeRun | null,
  letter: string | null,
  events: readonly AppEvent[],
): (() => void) | null {
  const { files } = useWork();
  const today = useNow(() => dayStart(currentMoment()));
  const steps = useRecorded(({ model }) => model.plan?.steps);
  const { set } = useTimeline.getState();
  // A copy has its files in the code of the workbench, until its result is in the folder.
  const place = run && letter !== null ? `${run.id}/${letter}` : null;
  const file = place === null ? null : fileOf(files ?? [], place);
  if (place !== null && file !== null)
    return () => {
      useLocal.setState({ copy: { file, place } });
      set({ file });
    };
  const change = changeOf({ run, events }, new Set(steps?.map(({ id }) => id)), today);
  return change === null ? null : () => set({ change, tab: "changes", page: null });
}

export function Work({
  call,
  run,
  part,
  copies,
  events,
}: {
  call: Call;
  /** Null for work in the folder of the project, and until its Run is known. */
  run: CodeRun | null;
  part: Part | null;
  /** The names of all copies of its Run. */
  copies: readonly string[];
  /** Those of the work. */
  events: readonly AppEvent[];
}) {
  const agent = agentName(call.agent, true);
  const { letter = null, copy = null, isPast = false } = part ?? {};
  const isUnknown = call.run !== null && run === null;
  const asked = useAsked(call.id, run?.id ?? null);
  const last = call.run === null ? lastOf(events, call.id) : WHOLE;
  // Work in a copy stands as its Run does: until that is known nothing about it is said or decided.
  const state = isUnknown
    ? "running"
    : stateOf({ run, letter, call, asked: asked !== null, isPast, last });
  // After an approval in part the host names the Run of the rest: what was applied is in the one before.
  const runs = useRunsWith(run?.rest?.of ?? null) ?? NO_RUNS;
  const appliedRun = run && appliedIn(runs, run);
  const rest = run && restAt(run);
  const standing: Standing = { state, run: appliedRun, letter, error: last.error };
  const line = lineOf(standing);
  const result = useData((data) => resultOf(openRequests(data), call.run)?.id ?? null);
  const showChanges = useChanges(appliedRun, letter, events);
  const { send, busy, refused, ...decision } = useDecision(keyOf(call.id, state));
  // The line of the field says that its computer is away.
  const place = usePlace(call.id);
  const off = decision.off || isAway(place);
  const [asking, ask] = useState(false);
  const { session } = call;

  const goOn = () =>
    run
      ? send("coderun.resume", { run: run.id })
      : session !== null && send("session.resume", { session });
  const again = () =>
    run && send("coderun.retry", { run: run.id, agent: failureOf(run, letter).again });
  const discard = async () => {
    if (run && (await send("coderun.reject", { run: run.id }))) ask(false);
  };
  const showRequest = () => {
    useView.getState().openRequest(asked);
    useTimeline.getState().set({ right: "turn", page: null });
  };

  const goOnButton = (
    <KitButton kind="dark" off={off || busy} onClick={() => void goOn()}>
      {t("start.work.goOn")}
    </KitButton>
  );
  const discardButton = run && (
    <KitButton off={off || busy} onClick={() => ask(true)}>
      {t("start.work.discard")}
    </KitButton>
  );
  const buttons: Partial<Record<WorkState, ReactNode>> = {
    waiting: asked !== null && (
      <KitButton kind="dark" onClick={showRequest}>
        {t("start.work.request")}
      </KitButton>
    ),
    ready: result !== null && (
      <KitButton
        kind="dark"
        onClick={() => useTimeline.getState().set({ page: "apply", request: result })}
      >
        {t("ask.apply.look")}
      </KitButton>
    ),
    paused: goOnButton,
    interrupted: (
      <>
        {goOnButton}
        {discardButton}
      </>
    ),
    failed: (
      <>
        <KitButton kind="dark" off={off || busy} onClick={() => void again()}>
          {t("parts.again")}
        </KitButton>
        {discardButton}
      </>
    ),
  };
  const isGone = state === "stopped" || state === "discarded" || state === "stopping";
  const icon = ICONS[state];
  return (
    <section className="tl-talk-work" data-state={state}>
      <div className="tl-talk-where">
        <span>
          {copy === null
            ? call.run === null && t("start.work.folder", { agent })
            : t("start.work.copy", { agent, copy })}
        </span>
        {!isUnknown && !(run && isGone) && showChanges && (
          <button type="button" className="tl-linkb" onClick={showChanges}>
            {t("start.work.changes")}
          </button>
        )}
      </div>
      {line !== null && (
        <p role="status" className="tl-talk-state">
          {icon ? (
            <KitIcon name={icon} size={15} />
          ) : state === "stopped" ? (
            <i aria-hidden="true">
              <StateMark state="stopped" size={15} />
            </i>
          ) : (
            <i className="ui-turning" />
          )}
          <span>{line}</span>
        </p>
      )}
      {rest?.state === "waits" && (
        <div className="tl-talk-where tl-talk-rest">
          <span>{t("apply.rest.waits", { count: rest.count })}</span>
          <button
            type="button"
            className="tl-linkb"
            onClick={() => useTimeline.getState().set({ page: "apply", request: rest.run.id })}
          >
            {t("apply.rest.see")}
          </button>
        </div>
      )}
      <Reason {...standing} />
      {buttons[state] && <div className="tl-answers">{buttons[state]}</div>}
      {refused !== null && !asking && (
        <p role="alert" className="tl-talk-refused">
          {refused}
        </p>
      )}
      {asking && (
        <Discard
          {...{ copies, busy, off, refused }}
          onYes={() => void discard()}
          onClose={() => ask(false)}
        />
      )}
    </section>
  );
}
