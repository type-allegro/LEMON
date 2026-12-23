/**
 * The event reducer of docs/remote.md section 4 and one line of text per event. Pure: no host,
 * no timers. A run's events have `seq` 1, 2, 3 ... without gaps, so a client applies only
 * `last + 1`, drops everything at or below `last`, and asks again from `last` on a gap.
 */
import type { EventBody, RunEvent } from "../../runtime";
import { assigneeText, formatClock, roleWords, runWords } from "./model";

export interface EventLog {
  /** Applied events in sequence order. */
  events: readonly RunEvent[];
  /** The highest contiguous applied `seq`, 0 for none. */
  last: number;
  /** Fetches in a row that found a gap. */
  gaps: number;
}
export const emptyLog: EventLog = { events: [], last: 0, gaps: 0 };
/** After this many gaps in a row the history is shown as incomplete. */
export const gapLimit = 3;

export interface Reduced {
  log: EventLog;
  applied: RunEvent[];
  /** Duplicate or late events that were ignored. */
  dropped: number;
  /** Fetch again with `after` set to this value, or null. */
  refetchFrom: number | null;
}

/**
 * Applies one batch from `run.events`. `host` is the rest of the reply: `last` is the run's last
 * `seq`, `more` says that events remain. A batch that ends below `host.last` without `more` lost
 * something on the way and counts as a gap too.
 */
export function reduceEvents(
  log: EventLog,
  incoming: readonly RunEvent[],
  host?: { last: number; more: boolean },
): Reduced {
  let last = log.last;
  const applied: RunEvent[] = [];
  let dropped = 0;
  let gap = false;
  for (const event of incoming) {
    if (event.seq <= last) dropped += 1;
    else if (event.seq === last + 1) {
      applied.push(event);
      last = event.seq;
    } else {
      gap = true;
      break;
    }
  }
  if (!gap && host && !host.more && last < host.last) gap = true;
  return {
    log: {
      events: applied.length ? [...log.events, ...applied] : log.events,
      last,
      gaps: gap ? log.gaps + 1 : 0,
    },
    applied,
    dropped,
    refetchFrom: gap ? last : null,
  };
}

export const incomplete = (log: EventLog) => log.gaps >= gapLimit;

/** The label of an event the user did not see: above the seen mark, up to what existed when the panel opened. */
export function missedWhileAway(seq: number, mark: number, upTo: number | null): boolean {
  return mark > 0 && upTo !== null && seq > mark && seq <= upTo;
}

/** Every applied event with its label: true when the user missed it while away. */
export function labelEvents(
  events: readonly RunEvent[],
  mark: number,
  upTo: number | null,
): { event: RunEvent; away: boolean }[] {
  return events.map((event) => ({ event, away: missedWhileAway(event.seq, mark, upTo) }));
}

const short = (text: string) => (text.length > 16 ? text.slice(0, 16) + "…" : text);
const when = (ms: number | null) => (ms === null ? "unknown time" : formatClock(ms));
const pid = (value: number | null) => (value === null ? "no process ID" : `process ${value}`);

/** What happened, in one line. Attempt events carry process IDs and times. */
export function describeEvent(body: EventBody): string {
  switch (body.kind) {
    case "run.created":
      return `Run created on revision ${body.baseRevision}: ${body.proposal.field} to ${body.proposal.value}. Implementation: ${assigneeText(body.implementation)}. Regression: ${assigneeText(body.regression)}.${body.rechecks ? ` Recheck of ${body.rechecks}.` : ""}`;
    case "run.state":
      return `State ${runWords[body.from].word} to ${runWords[body.to].word}.${body.block ? ` Block: ${body.block}.` : ""}`;
    case "run.hold":
      return body.hold ? "Hold set. The next task waits." : "Hold cleared.";
    case "run.cancelRequested":
      return body.task
        ? `Cancel requested for the ${body.task} task.`
        : "Cancel requested for the run.";
    case "run.interrupted":
      return `The host restarted. ${body.lost.length} attempt${body.lost.length === 1 ? "" : "s"} lost.`;
    case "run.approving":
      return `Approval started as change ${body.change}.`;
    case "run.approved":
      return `Approved. Change ${body.change} made revision ${body.revision}.`;
    case "run.rejected":
      return `Rejected: ${body.reason}`;
    case "run.superseded":
      return `Superseded by ${body.by}.`;
    case "task.assigned":
      return `${roleWords[body.task]} moved from ${assigneeText(body.from)} to ${assigneeText(body.to)}.`;
    case "attempt.queued":
      return `${roleWords[body.task]} attempt ${body.number} queued for ${body.provider ? assigneeText({ provider: body.provider, model: body.model }) : "the host"}. Attempt ${body.attempt}.`;
    case "attempt.started":
      return `${roleWords[body.task]} attempt ${body.attempt} started: ${pid(body.pid)} at ${when(body.startedAt)}.`;
    case "attempt.stopping":
      return `${roleWords[body.task]} attempt ${body.attempt} is stopping (cancel requested).`;
    case "attempt.ended":
      return `${roleWords[body.task]} attempt ${body.attempt} ended ${body.state}: ${pid(body.pid)}, started ${when(body.startedAt)}, ended ${when(body.endedAt)}${body.exitCode === null ? "" : `, exit code ${body.exitCode}`}${body.failure ? `. ${body.failure.kind}: ${body.failure.message}` : "."}`;
    case "attempt.lost":
      return `${roleWords[body.task]} attempt ${body.attempt} was lost: ${pid(body.pid)}, started ${when(body.startedAt)}.`;
    case "attempt.dropped":
      return `${roleWords[body.task]} attempt ${body.attempt}: a ${body.reason} result was dropped.`;
    case "result.stored":
      return `${roleWords[body.task]} result stored for attempt ${body.attempt}, digest ${short(body.digest)}, ${body.artifacts.length} artifact${body.artifacts.length === 1 ? "" : "s"}.`;
    case "join.recorded":
      return body.join.accepted
        ? "Join accepted."
        : `Join refused: ${body.join.problems.map((p) => p.kind).join(", ") || "no reason given"}.`;
    case "verification.recorded":
      return `Verification ${body.verification.passed ? "passed" : "did not pass"}: ${body.verification.checks.filter((c) => c.passed).length} of ${body.verification.checks.length} checks passed.`;
    case "observation.recorded":
      return `Observation by ${body.observation.author}: ${body.observation.message}`;
  }
}
