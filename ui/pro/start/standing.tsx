// How work that was started in the app stands, in one line (docs/desktop.md sections 12.8 and 12.10):
// in its properties, and in the dialog of its result while that is checked again.
import type { ReactNode } from "react";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { Coded } from "../../../shared/journal.ts";
import { AGENTS, Icon, type IconName } from "../../base/index.ts";
import { currentLanguage, t, tc } from "../../l10n/index.ts";
import { momentText } from "../timeline/calc/index.ts";
import { failureOf, type WorkState } from "./calc/work.ts";
import "./work.css";

const ICONS = {
  waiting: "hand",
  ready: "check",
  applied: "check",
  done: "check",
  paused: "pause",
  interrupted: "warn",
  failed: "warn",
  stopped: "stop",
  discarded: "x",
} as const satisfies Partial<Record<WorkState, IconName>>;

/** What failed, in the host's words or as the checks wrote it. */
function Failed({ run, letter }: { run: CodeRun; letter: string | null }) {
  const { what, check, again } = failureOf(run, letter);
  const count = run.agents.find((agent) => agent.letter === again)?.attempt ?? 0;
  if (check)
    return (
      <>
        {t("start.work.failedChecks")}
        <code>{check.command}</code>
        {check.output.trim() !== "" && (
          <pre tabIndex={0} aria-label={check.command}>
            {check.output.trim()}
          </pre>
        )}
      </>
    );
  return (
    <>
      {count > 0 ? t("start.work.failedAfter", { count }) : t("start.work.failed")}
      {what && <small>{tc(what)}</small>}
    </>
  );
}

/** The agent that repairs a result which was checked again and did not pass. */
const repairer = ({ agents }: CodeRun) => agents.find(({ session }) => session !== null);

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

function Said({ state, run, letter, error }: StandingProps) {
  if (state === "failed") return run && <Failed run={run} letter={letter} />;
  if (state === "stopped" && error)
    return (
      <>
        {t(SAID.stopped)}
        <small>{tc(error)}</small>
      </>
    );
  if (state === "running") {
    const agent = run && repairer(run);
    return agent ? t("start.work.repairing", { agent: AGENTS[agent.tool].name }) : null;
  }
  if (state !== "applied") return t(SAID[state]);
  if (!run?.applied) return t("start.work.applied");
  const time = momentText(run.applied.at, currentLanguage(), Date.now());
  return t("start.work.appliedAt", { time });
}

interface StandingProps {
  /** Work in progress says so only for a result that was checked again and is repaired. */
  state: WorkState;
  run: CodeRun | null;
  /** The agent that is chosen, null for the result of all. */
  letter: string | null;
  /** What the agent said when an error stopped its work in the folder. */
  error?: Coded | null;
}

export function Standing({ buttons, ...of }: StandingProps & { buttons?: ReactNode }) {
  const icon = of.state in ICONS ? ICONS[of.state as keyof typeof ICONS] : null;
  return (
    <div className="start-state" data-state={of.state}>
      <p role="status">
        {icon ? <Icon name={icon} size={13} weight={2} /> : <i className="ui-turning" />}
        <span>
          <Said {...of} />
        </span>
      </p>
      {buttons && <div className="ui-buttons">{buttons}</div>}
    </div>
  );
}
