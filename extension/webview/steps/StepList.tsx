// Interpretation steps with their provenance (docs/extension.md sections 6.4 and 9.1), the plan of
// the context rail and the steps of a Run's agent card (section 14.7).
//
// Three components, all with plain props, so they are tested without the view around them. The
// session window mounts the first two, the Run tab (runs/RunPage.tsx) the third:
//   <StepList steps={…} started={episode.started} events={…} tool={session.tool} />   the timeline
//   <PlanPanel plan={session.plan} />                                                  the context rail
//   <AgentSteps steps={…} plan={…} extra={…}>{now}</AgentSteps>                        a Run agent card
//
// A step has one provenance and shows one label: `Agent claim` (comment, dashed border, gray in
// every view), `LEMON inference` (lightbulb, dotted border, `lemon.inference`; the rule's
// name in the tooltip) or `Fact` (check, solid border, `lemon.fact`). The three are never merged
// into one line, and the label is written out so that no color carries the meaning alone. Every
// string comes from t() (area `steps`); colors come only from `--vscode-*` variables (steps.css).
import type { ReactNode } from "react";
import type { Coded, JournalEvent, Tool } from "../../src/shared/journal";
import {
  checkResult,
  type PlanItem,
  type Provenance,
  type Step,
  type StepKind,
} from "../../src/shared/session";
import { timeOfDay } from "../../src/shared/time";
import { plainLine } from "../../src/window/plainLine";
import { offset } from "../format";
import { currentLanguage, t, tc } from "../l10n";
import { keep } from "../words";
import { afterDone, eventIcon, plainCoded } from "../session/presentation";
import "./steps.css";

/**
 * The codicon of a provenance badge (section 9.1). `Fact` has the check of session-live-*.png, the
 * one every page draws (Changes too); the eye means reading on the map (N3-P2-24).
 */
const PROVENANCE_ICON: Record<Provenance, string> = {
  claim: "codicon-comment",
  inference: "codicon-lightbulb",
  fact: "codicon-check",
};

/** The codicon of a step kind in the timeline. */
const KIND_ICON: Record<StepKind, string> = {
  plan: "codicon-list-ordered",
  hypothesis: "codicon-question",
  cause: "codicon-target",
  decision: "codicon-milestone",
  verify: "codicon-verified",
  next: "codicon-arrow-right",
  progress: "codicon-debug-continue",
  fixed: "codicon-pass",
  blocked: "codicon-error",
  done: "codicon-pass-filled",
};

/** The outcome of a check, which picks the icon and color of a VERIFY row (session-live-*.png). */
export type StepOutcome = "passed" | "failed";

const FAILED_CODES = new Set(["steps.fact.failed", "steps.fact.failedNoExit"]);
const PASSED_CODES = new Set(["steps.fact.passed", "steps.verified"]);

/**
 * Whether a `verify` step tells of a check that passed or failed: from the host sentence of a fact
 * or an inference (section 9.4), else from the results of the commands folded under it. An
 * agent's claim that names no check has no outcome: its words are not a result.
 */
export function stepOutcome(
  step: Pick<Step, "kind" | "textCode">,
  events: readonly JournalEvent[] = [],
): StepOutcome | null {
  if (step.kind !== "verify") return null;
  const code = step.textCode?.code;
  if (code && FAILED_CODES.has(code)) return "failed";
  if (code && PASSED_CODES.has(code)) return "passed";
  const results = events.flatMap(({ detail }) =>
    detail.kind === "command" ? [checkResult(detail)] : [],
  );
  if (results.includes("failed")) return "failed";
  return results.includes("passed") && !untoldCheck(step, events) ? "passed" : null;
}

/**
 * Whether a `verify` step tells of a check that ran and whose result nobody told (section 3.3): it
 * has no outcome, and the mark of a verified check would say that it has one.
 */
export function untoldCheck(
  step: Pick<Step, "kind" | "textCode">,
  events: readonly JournalEvent[] = [],
): boolean {
  if (step.kind !== "verify") return false;
  if (step.textCode?.code === "steps.fact.untold") return true;
  if (step.textCode) return false;
  const checks = events.flatMap(({ detail }) =>
    detail.kind === "command" && detail.check ? [checkResult(detail)] : [],
  );
  return checks.includes("untold") && !checks.includes("failed");
}

/**
 * Whether a step tells of a stop the person asked for (`Stopped by you`, section 9.4): a choice,
 * not a failure, so its row has the neutral stop icon and the text color, not the error's ⊗
 * (N3-P2-5).
 */
export function stoppedByPerson(step: Pick<Step, "textCode">): boolean {
  return step.textCode?.code === "steps.fact.stopped";
}

/** A choice of the person that the host files as `blocked`: a request they declined, a stop. */
export type PersonChoice = "declined" | "stopped";

/**
 * Whether a step tells of the person's own choice (section 9.4): `You declined <title>` or
 * `Stopped by you`. Such a row reads `DECLINED` or `STOPPED` with a neutral icon in the text
 * color, never `BLOCKED` and the error's ⊗: nothing went wrong, the person said no (N4-P2-5).
 */
export function personChoice(step: Pick<Step, "textCode">): PersonChoice | null {
  const code = step.textCode?.code;
  if (code === "steps.fact.declined") return "declined";
  if (code === "steps.fact.stopped") return "stopped";
  return null;
}

const CHOICE_ICON: Record<PersonChoice, string> = {
  declined: "codicon-circle-slash",
  stopped: "codicon-debug-stop",
};

/** The codicon of a step's row: a VERIFY row shows how its check came out. */
export function stepIcon(
  kind: StepKind,
  outcome: StepOutcome | null,
  choice: PersonChoice | boolean | null = null,
): string {
  if (outcome === "failed") return "codicon-error";
  if (outcome === "passed") return "codicon-pass";
  if (choice === true) return CHOICE_ICON.stopped;
  if (choice) return CHOICE_ICON[choice];
  return KIND_ICON[kind];
}

/** The word in capitals of a step's row: its kind, or the person's choice (N4-P2-5). */
export function stepKindLabel(step: Pick<Step, "kind" | "textCode">): string {
  const choice = personChoice(step);
  return t(choice ? `steps.kind.${choice}` : `steps.kind.${step.kind}`);
}

/** The codicon of a plan item's status; the word is written beside it for screen readers. */
const STATUS_ICON: Record<PlanItem["status"], string> = {
  pending: "codicon-circle-large-outline",
  in_progress: "codicon-loading codicon-modifier-spin",
  completed: "codicon-pass",
  blocked: "codicon-error",
};

const STATUS_KEY: Record<PlanItem["status"], string> = {
  pending: "steps.status.pending",
  in_progress: "steps.status.inProgress",
  completed: "steps.status.completed",
  blocked: "steps.status.blocked",
};

/**
 * Why a plan does not move: `paused` while its session is held, `stopped` once the session's turn is
 * over or it ended, failed or was interrupted, `left` once the agent was done and had not marked its
 * items (`planLeft`). Its rows stop reading as running (N4-P2-4): the item in progress has no
 * spinner.
 */
export type Halt = "paused" | "stopped" | "left";

/** An item the agent never marked looks like one it did not begin: LEMON cannot tell which it is. */
const HALT_ICON: Record<Halt, string> = {
  paused: "codicon-debug-pause",
  stopped: "codicon-debug-stop",
  left: STATUS_ICON.pending,
};

/** The icon of a plan item: the item in progress of a session that does not move does not spin. */
function statusIcon(status: PlanItem["status"], halt: Halt | null): string {
  return status === "in_progress" && halt ? HALT_ICON[halt] : STATUS_ICON[status];
}

/** The status word of a plan item for screen readers, as its icon shows it. */
function statusWord(status: PlanItem["status"], halt: Halt | null): string {
  const open = status === "in_progress" || (status === "pending" && halt === "left");
  return t(open && halt ? `steps.status.${halt}` : STATUS_KEY[status]);
}

/** `from its todo list`, `from its plan updates`, `from report_step` (section 6.4). */
const SOURCE_KEY: Record<string, string> = {
  todo: "steps.plan.source.todo",
  "codex-plan": "steps.plan.source.codexPlan",
  report_step: "steps.plan.source.reportStep",
  "exit-plan": "steps.plan.source.exitPlan",
  commentary: "steps.plan.source.commentary",
};

/**
 * The sentences of the steps that name a request, written around the request as a verb phrase
 * (`You declined to run npm install date-fns@4`, N4-P2-5) when the view gives one as `request`:
 * the approval's title is a label that opens with a capital (`Run …`), not words for the middle
 * of a sentence.
 */
const BY_REQUEST: Record<string, string> = {
  "steps.fact.declined": "steps.declinedTo",
  "steps.fact.approved": "steps.approvedTo",
  "steps.retry": "steps.retryTo",
};

/**
 * The text of a step: its host sentence in the person's language, else the agent's own words, plain
 * in one line (`plainLine`).
 */
export function stepText(step: Pick<Step, "text" | "textCode">): string {
  const coded = step.textCode;
  if (!coded) return plainLine(step.text) || step.text;
  const sentence = BY_REQUEST[coded.code];
  const request = coded.args.request;
  if (sentence && typeof request === "string" && request !== "") return t(sentence, coded.args);
  return plainCoded(coded);
}

/**
 * A request as words for the middle of a sentence (`run npm test`, `write a.txt (new file, 1
 * line)`), from the code of the approval's title (`approval.title.run`); "" for a title of no
 * known code.
 */
export function requestPhrase(title: Pick<Coded, "code" | "args">): string {
  const prefix = "approval.title.";
  if (!title.code.startsWith(prefix)) return "";
  return tc({
    code: `steps.request.${title.code.slice(prefix.length)}`,
    args: title.args,
    text: "",
  });
}

/** The rule a step of source `rule:<name>` came from. */
export function ruleOf(source: string): string | null {
  return source.startsWith("rule:") ? source.slice("rule:".length) : null;
}

/** Items done and items in all. */
export function planProgress(plan: readonly PlanItem[]): { done: number; total: number } {
  return { done: plan.filter((i) => i.status === "completed").length, total: plan.length };
}

/**
 * Whether the agent was done after the last change of its plan: a step that states items (a plan or
 * an update of its items) with a `done` step at or after it, its own or that of the final message of
 * a turn (section 9.2). Many agents send their plan once: what it left open is then not marked,
 * which is not the same as not done. A plan stated or updated after that is worked on again.
 */
export function planLeft(steps: readonly Step[]): boolean {
  // A plan told in one sentence has no items on its step.
  const plans = (step: Step) => step.items.length > 0 || step.kind === "plan";
  let left = false;
  for (const step of inTime(steps)) {
    if (plans(step)) left = false;
    if (step.kind === "done") left = true;
  }
  return left && steps.some(plans);
}

/** The steps another step replaced (`supersedes`) are shown collapsed. */
function supersededIds(steps: readonly Step[]): Set<number> {
  const ids = new Set<number>();
  for (const step of steps) if (step.supersedes !== null) ids.add(step.supersedes);
  return ids;
}

export interface ProvenanceBadgeProps {
  provenance: Provenance;
  /** The agent's tool. A claim badge is gray whichever tool made it (section 9.1). */
  tool?: Tool;
  /** The inference rule that concluded the step; named in the tooltip. */
  rule?: string | null;
  /** The written label, when the view names the provenance in its own words (section 6.4). */
  label?: string;
}

/** `Agent claim`, `LEMON inference` or `Fact`, with its icon, its border and its tooltip. */
export function ProvenanceBadge({ provenance, rule, label: written }: ProvenanceBadgeProps) {
  const label = written ?? t(`steps.provenance.${provenance}`);
  let tip = t(`steps.provenance.${provenance}.tip`);
  if (provenance === "inference" && rule) {
    tip = t("steps.provenance.inference.rule", { rule: t(`steps.rule.${rule}`) });
  }
  return (
    <span className={`lm-prov lm-prov-${provenance}`} title={tip} data-provenance={provenance}>
      <span className={`codicon ${PROVENANCE_ICON[provenance]}`} aria-hidden="true" />
      <span className="lm-prov-label">{label}</span>
    </span>
  );
}

function ItemList({ items, halt }: { items: readonly PlanItem[]; halt: Halt | null }) {
  return (
    <ul className="lm-step-items">
      {items.map((item, index) => (
        <li key={`${index}-${item.text}`} data-status={item.status}>
          <span className={`codicon ${statusIcon(item.status, halt)}`} aria-hidden="true" />
          <span className="lm-sr">{statusWord(item.status, halt)}: </span>
          <span>{keep(plainLine(item.text) || item.text)}</span>
        </li>
      ))}
    </ul>
  );
}

export interface StepRowProps {
  step: Step;
  /** When the episode started, so that the row shows the time since it. */
  started?: number;
  tool?: Tool;
  /** The events that belong to the step (`Event.step`), folded under it. */
  events?: readonly JournalEvent[];
  /** Opens the folded events (`Show all events`). */
  expandEvents?: boolean;
  /** The badge's words for a provenance, when the view names them otherwise. */
  provenanceLabel?: (provenance: Provenance) => string;
  /** What the view shows under the step's line, such as the details of its events. */
  details?: ReactNode;
  /** One folded event; its summary by default. */
  renderEvent?: (event: JournalEvent) => ReactNode;
  /** The row above shows the same time: this one leaves its time cell blank. */
  sameTime?: boolean;
  /** The session does not move: a plan item in progress does not spin (N4-P2-4). */
  halt?: Halt | null;
}

function clock(step: Pick<Step, "at">, started: number | undefined): string {
  return started === undefined ? timeOfDay(step.at, currentLanguage()) : offset(step.at - started);
}

/**
 * The events folded under a step in the columns of the steps and of `Show all events`: the time,
 * written where it changes, the icon of what the event records, then its words.
 */
function StepEvents({
  events,
  time,
  renderEvent,
}: {
  events: readonly JournalEvent[];
  time: (at: number) => string;
  renderEvent?: (event: JournalEvent) => ReactNode;
}) {
  const times = events.map((event) => time(event.at));
  return (
    <ul>
      {events.map((event, index) => (
        <li key={event.id}>
          <time
            className={
              index > 0 && times[index - 1] === times[index]
                ? "lm-step-time lm-step-time-same"
                : "lm-step-time"
            }
            dateTime={new Date(event.at).toISOString()}
          >
            {times[index]}
          </time>
          <span className={`codicon codicon-${eventIcon(event)}`} aria-hidden="true" />
          <div className="lm-step-event">{renderEvent ? renderEvent(event) : event.summary}</div>
        </li>
      ))}
    </ul>
  );
}

/** One step: the time, the icon, the kind in capitals, the text and the provenance badge. */
export function StepRow({
  step,
  started,
  tool,
  events = [],
  expandEvents = false,
  provenanceLabel,
  details,
  renderEvent,
  sameTime = false,
  halt = null,
}: StepRowProps) {
  const rule = ruleOf(step.source);
  const kind = stepKindLabel(step);
  const outcome = stepOutcome(step, events);
  const stopped = stoppedByPerson(step);
  const choice = personChoice(step);
  const icon = untoldCheck(step, events)
    ? "codicon-unverified"
    : stepIcon(step.kind, outcome, choice);
  return (
    <li
      className={`lm-step lm-step-${step.provenance}`}
      data-step={step.id}
      data-kind={step.kind}
      data-provenance={step.provenance}
      data-outcome={outcome ?? undefined}
      data-stopped={stopped ? "" : undefined}
      data-choice={choice ?? undefined}
    >
      <time
        className={sameTime ? "lm-step-time lm-step-time-same" : "lm-step-time"}
        dateTime={new Date(step.at).toISOString()}
      >
        {clock(step, started)}
      </time>
      <span className={`codicon ${icon} lm-step-icon`} aria-hidden="true" />
      <span className="lm-step-main">
        <span className="lm-step-line">
          <span
            className="lm-step-kind"
            title={step.kindBy === "lemon" ? t("steps.kindByLemon") : undefined}
          >
            {kind}
          </span>{" "}
          {/* After DONE, not `DONE Done.` (P2-14): what the agent said after the word. */}
          <span className="lm-step-text">
            {keep(step.kind === "done" ? afterDone(stepText(step)) : stepText(step))}
          </span>
        </span>
        {step.kind === "plan" && step.items.length > 0 ? (
          <ItemList items={step.items} halt={halt} />
        ) : null}
        {details}
        {events.length > 0 ? (
          <details className="lm-step-events" open={expandEvents || undefined}>
            <summary>{t("steps.events", { count: events.length })}</summary>
            <StepEvents
              events={events}
              time={(at) => clock({ ...step, at }, started)}
              renderEvent={renderEvent}
            />
          </details>
        ) : null}
      </span>
      <ProvenanceBadge
        provenance={step.provenance}
        tool={tool}
        rule={rule}
        label={provenanceLabel?.(step.provenance)}
      />
    </li>
  );
}

/** A row another view puts among the steps at its time, such as `EDITING NOW`. */
export interface ExtraStepRow {
  key: string;
  at: number;
  /**
   * The row; one that writes its time is given whether the row above has written the same, and
   * then leaves its cell blank (section 6.4).
   */
  row: ReactNode | ((sameTime: boolean) => ReactNode);
  /** The event the row shows: its place among the steps of the same time. */
  event?: Pick<JournalEvent, "id" | "step" | "detail">;
}

/** The ID an event has its place by: a change the command scan found stands at its command. */
function placeOf(event: Pick<JournalEvent, "id" | "detail">): number {
  return (event.detail.kind === "edit" ? event.detail.via : null) ?? event.id;
}

/** The rules that conclude something from how a check came out (section 9.4). */
const FROM_CHECK: ReadonlySet<string> = new Set(["rule:fixed", "rule:broke"]);

/**
 * The steps in the order in which things happened (section 6.4): by time, and within one
 * millisecond, where the time says nothing, in the order the host stored them. The host stores some
 * late: what the person allowed once the call ended, what a rule concludes when it reads the
 * events. A conclusion from a check has the check's own time and is stored before the fact that
 * states the result; it rests on that fact and comes right after it.
 */
export function inTime(steps: readonly Step[]): Step[] {
  const after = new Map<number, number>();
  for (const step of steps) {
    if (!FROM_CHECK.has(step.source)) continue;
    for (const fact of steps)
      if (
        fact.at === step.at &&
        fact.kind === "verify" &&
        fact.provenance === "fact" &&
        fact.events.length > 0 &&
        fact.events.every((id) => step.events.includes(id))
      )
        after.set(step.id, Math.max(after.get(step.id) ?? step.id, fact.id));
  }
  const place = (step: Step) => after.get(step.id) ?? step.id;
  return [...steps].sort(
    (a, b) =>
      a.at - b.at ||
      place(a) - place(b) ||
      Number(after.has(a.id)) - Number(after.has(b.id)) ||
      a.id - b.id,
  );
}

/** Events in the same order: by time, then as they were stored, a scanned change at its command. */
export function eventsInTime<T extends Pick<JournalEvent, "id" | "at" | "detail">>(
  events: readonly T[],
): T[] {
  return [...events].sort((a, b) => a.at - b.at || placeOf(a) - placeOf(b) || a.id - b.id);
}

/**
 * Whether a row stands before a step: by time, and in the same millisecond, where the time says
 * nothing, by what the host stored first. An event's own `step` is the newest step made before
 * it, so it comes after that one; a later step comes after the event, unless it rests on an event
 * that was there first (the result of a command, on the command).
 */
function standsBefore({ at, event }: ExtraStepRow, step: Step): boolean {
  if (at !== step.at || !event) return at < step.at;
  if (step.events.includes(event.id)) return true;
  if (event.step !== null && step.id <= event.step) return false;
  return !step.events.some((id) => id <= placeOf(event));
}

/** The steps in the order of their time (`inTime`), each extra row at its place among them. */
export function inOrder(
  steps: readonly Step[],
  extra: readonly ExtraStepRow[],
): (Step | ExtraStepRow)[] {
  const rows: (Step | ExtraStepRow)[] = [];
  const waiting = [...extra].sort(
    (a, b) => a.at - b.at || (a.event && b.event ? a.event.id - b.event.id : 0),
  );
  for (const step of inTime(steps)) {
    while (waiting.length > 0 && standsBefore(waiting[0]!, step)) rows.push(waiting.shift()!);
    rows.push(step);
  }
  return [...rows, ...waiting];
}

const isExtra = (row: Step | ExtraStepRow): row is ExtraStepRow => "row" in row;

export interface StepListProps {
  steps: Step[];
  /** When the episode started: rows show the time since it. */
  started?: number;
  /** The agent's tool: the `Agent claim` badge takes its color. */
  tool?: Tool;
  /** Events to fold under their step (matched by `Event.step`). */
  events?: readonly JournalEvent[];
  /** `Show all events`: every folded list is open. */
  showAllEvents?: boolean;
  /** The badge's words for a provenance, when the view names them otherwise. */
  provenanceLabel?: (provenance: Provenance) => string;
  /** What the view shows under a step's line, given the step's events. */
  details?: (step: Step, events: readonly JournalEvent[]) => ReactNode;
  /** One folded event; its summary by default. */
  renderEvent?: (event: JournalEvent) => ReactNode;
  /** Rows of the view, placed before the first step that came after them. */
  extra?: readonly ExtraStepRow[];
  /** The session does not move: a plan item in progress does not spin (N4-P2-4). */
  halt?: Halt | null;
}

/** The steps of an episode in the order of their time, a superseded plan collapsed. */
export function StepList({
  steps,
  started,
  tool,
  events,
  showAllEvents = false,
  provenanceLabel,
  details,
  renderEvent,
  extra = [],
  halt = null,
}: StepListProps) {
  const replaced = supersededIds(steps);
  const byStep = new Map<number, JournalEvent[]>();
  for (const event of events ?? []) {
    if (event.step === null) continue;
    const list = byStep.get(event.step) ?? [];
    list.push(event);
    byStep.set(event.step, list);
  }
  if (steps.length === 0 && extra.length === 0) return null;
  const row = (step: Step, sameTime = false): ReactNode => (
    <StepRow
      key={step.id}
      step={step}
      started={started}
      tool={tool}
      events={byStep.get(step.id)}
      expandEvents={showAllEvents}
      provenanceLabel={provenanceLabel}
      details={details?.(step, byStep.get(step.id) ?? [])}
      renderEvent={renderEvent}
      sameTime={sameTime}
      halt={halt}
    />
  );
  const rows: ReactNode[] = [];
  // A time is written where it changes, so a run of steps in one second shows it once.
  let shown: string | null = null;
  for (const step of inOrder(steps, extra)) {
    if (isExtra(step)) {
      // Under a row without a time, such as `Back at …`, the time is written again.
      const time = typeof step.row === "function" ? clock(step, started) : null;
      rows.push(typeof step.row === "function" ? step.row(time === shown) : step.row);
      shown = time;
      continue;
    }
    const time = clock(step, started);
    const same = !replaced.has(step.id) && time === shown;
    shown = replaced.has(step.id) ? null : time;
    rows.push(
      replaced.has(step.id) ? (
        <li key={step.id} className="lm-step-replaced">
          <details>
            <summary>{t("steps.superseded", { time: clock(step, started) })}</summary>
            <ol className="lm-steps">{row(step)}</ol>
          </details>
        </li>
      ) : (
        row(step, same)
      ),
    );
  }
  return (
    <ol className="lm-steps" aria-label={t("steps.list")}>
      {rows}
    </ol>
  );
}

function ProgressBar({ done, total, label }: { done: number; total: number; label: string }) {
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div
      className="lm-plan-bar"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
    >
      <div className="lm-plan-bar-fill" style={{ width: `${percent}%` }} />
    </div>
  );
}

export interface PlanPanelProps {
  /** The session's plan (`Session.plan`, section 9.1). */
  plan: readonly PlanItem[];
  tool?: Tool;
  /** The source badge's words, when the view names the agent's claim otherwise (section 6.4). */
  claimLabel?: string;
  /** The plan does not move: the item in progress does not spin (N4-P2-4). */
  halt?: Halt | null;
}

/**
 * `PLAN` of the context rail: `<n> of <m> done`, a progress bar, the items and the source. A plan
 * the agent ended without marking all of it says that in words instead of the bar, as a Run's card
 * does, and none of its items reads as the current one.
 */
export function PlanPanel({ plan, tool, claimLabel, halt = null }: PlanPanelProps) {
  const { done, total } = planProgress(plan);
  const over = done < total && (halt === "left" || halt === "stopped");
  const source = plan[0]?.source ?? "";
  const sourceKey = SOURCE_KEY[source];
  return (
    <section className="lm-plan" aria-labelledby="lm-plan-heading">
      <header className="lm-plan-header">
        <h3 id="lm-plan-heading" className="lm-plan-heading">
          {t("steps.plan.heading")}
        </h3>
        {total > 0 ? (
          <span className="lm-plan-count">
            {t(over ? "steps.plan.left" : "steps.plan.done", { done, total })}
          </span>
        ) : null}
      </header>
      {total === 0 ? (
        <p className="lm-plan-empty">{t("steps.plan.empty")}</p>
      ) : (
        <>
          {over ? null : (
            <ProgressBar
              done={done}
              total={total}
              label={t("steps.plan.progress", { done, total })}
            />
          )}
          <ul className="lm-plan-items">
            {plan.map((item, index) => (
              <li
                key={`${index}-${item.text}`}
                className={`lm-plan-item lm-plan-${
                  over && item.status === "in_progress" ? "open" : item.status
                }`}
                data-status={item.status}
                aria-current={item.status === "in_progress" && !over ? "step" : undefined}
              >
                <span className={`codicon ${statusIcon(item.status, halt)}`} aria-hidden="true" />
                <span className="lm-sr">{statusWord(item.status, halt)}: </span>
                <span className="lm-plan-text">{keep(plainLine(item.text) || item.text)}</span>
              </li>
            ))}
          </ul>
          <p className="lm-plan-source">
            <ProvenanceBadge provenance="claim" tool={tool} label={claimLabel} />
            {sourceKey ? <span> {t(sourceKey)}</span> : null}
          </p>
        </>
      )}
    </section>
  );
}

/** A line the view adds after an agent's steps and draws like one, such as LEMON's check of its worktree. */
export interface AgentStepLine {
  id: string;
  kind: StepKind;
  text: string;
  provenance: Provenance;
  /** How the check of a `verify` line came out; a line of the view that says it passed sets it. */
  outcome?: StepOutcome | null;
}

export interface AgentStepsProps {
  steps: readonly Step[];
  plan: readonly PlanItem[];
  tool?: Tool;
  /** How many lines the card lists: the newest steps and the view's lines. Default 3. */
  limit?: number;
  /** The view's lines after the newest steps; each takes the place of one step within the limit. */
  extra?: readonly AgentStepLine[];
  /** What the view shows between the plan and the steps, such as a Run card's `Now` and banner. */
  children?: ReactNode;
}

/**
 * One line of a Run's agent card. A `verify` line shows how its check came out, as the timeline's
 * row does (section 6.4): `$(pass)` and the passed color for a check that passed, `$(error)` and
 * the error color for one that failed, and neither for a claim that names no check.
 */
function AgentStepItem(props: Omit<AgentStepLine, "id"> & { tool?: Tool; rule?: string | null }) {
  const outcome = props.outcome ?? null;
  return (
    <li
      data-provenance={props.provenance}
      data-kind={props.kind}
      data-outcome={outcome ?? undefined}
    >
      <span className="lm-step-kind">{t(`steps.kind.${props.kind}`)}</span>
      <span className="lm-step-text">
        {outcome ? (
          <span
            className={`codicon ${stepIcon(props.kind, outcome)} lm-step-mark`}
            aria-hidden="true"
          />
        ) : null}
        {keep(props.text)}
      </span>
      <ProvenanceBadge provenance={props.provenance} tool={props.tool} rule={props.rule} />
    </li>
  );
}

/**
 * What a Run's agent card shows of one agent: `Plan <n> of <m>` with a bar, what the view puts
 * between (`Now`, a failed attempt's banner), then its newest steps and the view's lines.
 */
export function AgentSteps({
  steps,
  plan,
  tool,
  limit = 3,
  extra = [],
  children,
}: AgentStepsProps) {
  const { done, total } = planProgress(plan);
  const replaced = supersededIds(steps);
  const room = Math.max(0, limit - extra.length);
  const newest = inTime(steps.filter((s) => !replaced.has(s.id)));
  const shown = room === 0 ? [] : newest.slice(-room);
  return (
    <div className="lm-agent-steps">
      {total > 0 ? (
        <div className="lm-agent-plan">
          <span className="lm-agent-plan-label">{keep(t("steps.card.plan", { done, total }))}</span>
          <ProgressBar
            done={done}
            total={total}
            label={t("steps.plan.progress", { done, total })}
          />
        </div>
      ) : null}
      {children}
      {shown.length === 0 && extra.length === 0 ? (
        <p className="lm-plan-empty">{t("steps.card.none")}</p>
      ) : (
        <ul className="lm-agent-list">
          {shown.map((step) => (
            <AgentStepItem
              key={step.id}
              kind={step.kind}
              text={stepText(step)}
              provenance={step.provenance}
              outcome={stepOutcome(step)}
              tool={tool}
              rule={ruleOf(step.source)}
            />
          ))}
          {extra.map(({ id, ...line }) => (
            <AgentStepItem key={`extra-${id}`} {...line} tool={tool} />
          ))}
        </ul>
      )}
    </div>
  );
}
