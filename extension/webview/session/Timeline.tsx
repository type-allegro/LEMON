// The timeline of the session window (docs/extension.md sections 6.4 and 9): each episode's
// instruction, then its steps through StepList (S6) with the raw events folded under their step,
// the EDITING NOW row of the newest edit among them at its time, and the risk chips of an event on
// its row (section 16.3). `Show all events` lists every event instead.
import {
  createContext,
  Fragment,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import type {
  Coded,
  Decision,
  Episode,
  JournalEvent,
  Session,
  Tool,
} from "../../src/shared/journal";
import { saidOf } from "../../src/shared/does";
import type { HostView, LinkTarget, TimelineTarget } from "../../src/shared/messages";
import { rowless } from "../../src/shared/rows";
import { runState } from "../../src/shared/running";
import type { Approval, RiskSignal, Step } from "../../src/shared/session";
import { timeOfDay } from "../../src/shared/time";
import { plainLine } from "../../src/window/plainLine";
import { offset } from "../format";
import { currentLanguage, formatNumber, t, tc } from "../l10n";
import { LinkMarker } from "../remote/ConnectionPanel";
import { linkDown, linkLost } from "../remote/presentation";
import { RiskChips } from "../risk/RiskChips";
import {
  ProvenanceBadge,
  StepList,
  eventsInTime,
  inOrder,
  inTime,
  planLeft,
  requestPhrase,
  stepText,
  type ExtraStepRow,
  type Halt,
} from "../steps/StepList";
import { ButtonGroups } from "../ButtonGroups";
import { keep } from "../words";
import { cut, EpisodeGap, GapRow, missingIn, missingOf, type Break, type Missing } from "./gaps";
import { titleWords } from "./hostWords";
import { bring, mark, rowOf } from "./links";
import { ProcessError, quotedPrompt } from "./LiveSession";
import { Control, Icon } from "./Parts";
import {
  afterDone,
  eventIcon,
  eventSummary,
  eventWords,
  fileName,
  isAgent,
  isOver,
  oneLine,
  toolName,
  type Selected,
  type Send,
  withRunning,
} from "./presentation";
import { DeliveredNote, SentNote, UncertainNote, UndeliveredNote } from "./TimelineNotes";

/**
 * Why the session does not move (N4-P2-4), by the one rule of `runState`: `paused` while it is
 * held, `stopped` once its turn is over or it ended or failed; null while it runs, also while a
 * request of its turn waits for the person. Its timeline then stops reading as running: `EDITED`
 * for `EDITING NOW`, no spinner on the plan's item.
 */
export function sessionHalt({
  session,
  approvals,
  questions,
}: Pick<Selected, "session" | "approvals" | "questions">): Halt | null {
  const pending = [...approvals, ...questions].filter((item) => item.state === "pending").length;
  const state = runState(session, pending);
  return state === "running" ? null : state === "paused" ? "paused" : "stopped";
}

/**
 * Why the session's plan does not move: it is `left` once the agent was done after its last change
 * (`planLeft`), also while a later instruction runs that has no plan of its own; else it stands as
 * the session does.
 */
export function planHalt(
  selected: Pick<Selected, "session" | "approvals" | "questions" | "steps">,
): Halt | null {
  return planLeft(selected.steps) ? "left" : sessionHalt(selected);
}

/**
 * Kinds of events whose row would only repeat what another part of the window says: a start or
 * stop of the session and a model (the header's state and meta line), a risk signal (RISK and the
 * chip on the row of the event that raised it). The events that never have a row (`rowless`) are
 * quiet too. A fold of nothing else stays out of sight until it is opened, and a keyboard still
 * reaches it (N-P2-3); `Show all events` lists them.
 */
const QUIET = new Set(["session", "model", "risk"]);

/** Whether an event's row would only repeat what another part of the window says. */
export function quietEvent(
  event: Pick<JournalEvent, "detail"> & Partial<Pick<JournalEvent, "summaryCode">>,
): boolean {
  return QUIET.has(event.detail.kind) || rowless(event);
}

/** What a call's event says while nothing ran because its request did not let it (section 4.12). */
const NOT_LET_THROUGH = new Set([
  "summary.command.asked",
  "summary.command.notRun",
  "summary.tool.asked",
  "summary.tool.notUsed",
  "summary.read.asked",
  "summary.read.notRead",
  "summary.search.asked",
  "summary.search.notSearched",
]);

/**
 * Whether the rows of a call's request stand for the call: the request waits, or it ended and the
 * agent reported nothing of the call, so nothing ran. A call the agent reported as refused has its
 * own row, and so has one whose request is not loaded.
 */
function requestStandsFor(event: JournalEvent, events: readonly JournalEvent[]): boolean {
  const { detail, call, summaryCode } = event;
  return (
    (detail.kind === "command" || detail.kind === "tool" || detail.kind === "read") &&
    !detail.declined &&
    call !== null &&
    summaryCode !== null &&
    NOT_LET_THROUGH.has(summaryCode.code) &&
    events.some((other) => other.detail.kind === "approval" && other.call === call)
  );
}

/** The file name of a path: the read line names files the way session-live-*.png does. */
function baseName(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return clean.slice(clean.lastIndexOf("/") + 1) || clean;
}

/** Less than this reads `0.0 s`, which says nothing: the time is left out (G8-DESIGN-8 P2-13). */
const LEAST_MS = 100;

/** `4.1 s`: how long a command ran. */
export function seconds(ms: number): string {
  return t("session.seconds", {
    seconds: formatNumber(ms / 1000, { maximumFractionDigits: 1, minimumFractionDigits: 1 }),
  });
}

/** As much of a command as a sentence that cuts a long one still has. */
const NAMED_LENGTH = 40;

/**
 * Whether a step's own words name the command whose outcome stands under them. A fact names the
 * command it states, not one that only ran after it (a `git log` under `You allowed it to run npm
 * test`); the agent's words (a cause, its progress) name one only when they say it.
 */
function namesCommand(step: Step, event: JournalEvent, events: readonly JournalEvent[]): boolean {
  if (event.detail.kind !== "command") return true;
  if (step.provenance === "fact" && statesEvent(step.events, event, events)) return true;
  const line = (text: string) => text.replace(/\s+/g, " ").trim();
  const said = line(stepText(step));
  return (
    said.includes(line(event.detail.command).slice(0, NAMED_LENGTH)) ||
    said.includes(line(eventSummary(event)))
  );
}

/** `Read 5 files: ledger.ts, money.ts, …`. */
const filesRead = (paths: readonly string[]) =>
  t("session.reads", { count: paths.length, files: paths.map(baseName).join(", ") });

/**
 * The sentence of a read in its own row, once (G8-DESIGN-8 P2-19): the host's, which names the file
 * or the search, and for a read of several files, where it only counts them, the one with the
 * names, their whole paths in its tooltip.
 */
function readSentence({ detail, summary }: JournalEvent): { said: string; paths: string } | null {
  if (detail.kind !== "read" || detail.notRead || detail.paths.length < 2) return null;
  return summary === `Read ${detail.paths.length} files`
    ? { said: filesRead(detail.paths), paths: detail.paths.join("\n") }
    : null;
}

function EventDetail({
  event,
  showCommand = false,
  named = true,
}: {
  event: JournalEvent;
  showCommand?: boolean;
  /** Whether the words above name the command: its outcome then stands without its sentence. */
  named?: boolean;
}) {
  const detail = event.detail;
  // The row of an event has a read in its sentence already (`readSentence`).
  if (detail.kind === "read" && showCommand) return null;
  // Of a read that was not let through, its own sentence says all there is.
  if (detail.kind === "read" && detail.notRead)
    return <p className="session-read">{keep(eventWords(event).summary)}</p>;
  if (detail.kind === "read") {
    // A search says what it looked for: the place it names is no file it read, and it may name none.
    const search = detail.tool !== undefined || detail.paths.length === 0;
    return (
      <p className="session-read" title={detail.paths.join("\n") || undefined}>
        {search
          ? keep(eventWords(event).summary)
          : detail.paths.length === 1 && detail.paths[0] === "."
            ? t("session.readsProject")
            : keep(filesRead(detail.paths))}
      </p>
    );
  }
  if (detail.kind === "command") {
    // `Exit 1 · 4.1 s · Output`, as section 6.4 writes it: a separator between the parts.
    const parts = [
      !named && (
        <span key="command-name" className="session-command-name" title={detail.command}>
          {eventWords(event).summary}
        </span>
      ),
      detail.exitCode !== null && (
        <span key="exit">{t("session.exit", { code: detail.exitCode })}</span>
      ),
      detail.durationMs !== null && detail.durationMs >= LEAST_MS && (
        <time key="time">{seconds(detail.durationMs)}</time>
      ),
      showCommand && (
        <details key="command">
          <summary>{t("session.showCommand")}</summary>
          <pre data-scroll="both">{detail.command}</pre>
        </details>
      ),
      detail.output && (
        <details key="output">
          <summary>{t("session.output")}</summary>
          <pre data-scroll="both">{detail.output}</pre>
        </details>
      ),
    ].filter(Boolean);
    return (
      <div className="session-command-detail">
        <UncertainNote event={event} />
        {parts.flatMap((part, index) =>
          index === 0
            ? [part]
            : [
                <span key={`sep-${index}`} className="session-sep" aria-hidden="true">
                  ·
                </span>,
                part,
              ],
        )}
      </div>
    );
  }
  return null;
}

/** The signals an event raised. */
function signalsOf(risk: readonly RiskSignal[], ids: ReadonlySet<number>): RiskSignal[] {
  return risk.filter((signal) => signal.event !== null && ids.has(signal.event));
}

/** The requests of the session, for the rows of those that wait. */
const Requests = createContext<readonly Approval[]>([]);

/** What a waiting request says beside its title, in the words of its card (section 8.5). */
function requestWords({ detail }: JournalEvent, approvals: readonly Approval[]): string {
  if (detail.kind !== "approval") return "";
  const asked = approvals.find((item) => item.id === detail.approval && item.state === "pending");
  return asked ? saidOf(asked).does.map(tc).join(" · ") : "";
}

/** One event: its summary, its details and its risk chips. */
function EventContent({ event, risk }: { event: JournalEvent; risk: readonly RiskSignal[] }) {
  const { summary, text } = eventWords(event);
  const read = readSentence(event);
  const does = requestWords(event, useContext(Requests));
  return (
    <div className="session-event">
      <span className="session-event-summary" title={read?.paths}>
        {keep(read?.said ?? summary)}
      </span>
      <RiskChips signals={signalsOf(risk, new Set([event.id]))} />
      {does !== "" && <p className="session-event-text">{keep(does)}</p>}
      {text !== null && <p className="session-event-text">{text}</p>}
      <EventDetail event={event} showCommand />
      <DeliveredNote event={event} />
      <SentNote event={event} tool={event.actor} />
    </div>
  );
}

function EventRows({
  events: given,
  started,
  risk,
  after = null,
}: {
  events: JournalEvent[];
  started: number;
  risk: readonly RiskSignal[];
  /** The time of the row above the list, when one is: the same time is not written twice. */
  after?: string | null;
}) {
  // A transcript or a hook can tell of something later than of what came after it.
  const events = eventsInTime(given);
  // A time is written where it changes: a run of rows in the same second shows it once. The column
  // reads as the steps' does: time since the start, in the same format (`offset`, P2-5).
  const times = events.map((event) => offset(event.at - started));
  return (
    <ul className="session-events">
      {events.map((event, index) => (
        <li key={event.id} data-event-seq={event.seq} data-event-id={event.id}>
          <time
            className={
              (index > 0 ? times[index - 1] : after) === times[index] ? "session-time-same" : ""
            }
            dateTime={new Date(event.at).toISOString()}
          >
            {times[index]}
          </time>
          <Icon name={eventIcon(event)} />
          <EventContent event={event} risk={risk} />
        </li>
      ))}
    </ul>
  );
}

/** Rows of events with others among them, each before an event by ID: a gap, `Back at …`. */
function CutRows({
  events,
  breaks,
  after = null,
  ...of
}: ComponentProps<typeof EventRows> & { breaks: readonly Break[] }) {
  return cut(events, breaks).map((part, index) => (
    <Fragment key={index}>
      {(part.events.length > 0 || breaks.length === 0) && (
        <EventRows {...of} events={part.events} after={index === 0 ? after : null} />
      )}
      {part.row && <ol className="lm-steps">{part.row}</ol>}
    </Fragment>
  ));
}

/**
 * An event as a row of the step list (N-P2-3): an event its step's fact does not state (an edit made
 * after a failed check) stands after that step in its own row, in the steps' time format, rather
 * than in a fold under a line that does not speak of it.
 */
function EventStepRow({
  event,
  started,
  risk,
  sameTime,
}: {
  event: JournalEvent;
  started: number;
  risk: readonly RiskSignal[];
  /** The row above shows the same time: this one leaves its time cell blank (section 6.4). */
  sameTime: boolean;
}) {
  return (
    <li className="lm-step session-step-event" data-event-seq={event.seq} data-event-id={event.id}>
      <time
        className={sameTime ? "lm-step-time lm-step-time-same" : "lm-step-time"}
        dateTime={new Date(event.at).toISOString()}
      >
        {offset(event.at - started)}
      </time>
      <span className={`codicon codicon-${eventIcon(event)} lm-step-icon`} aria-hidden="true" />
      <span className="lm-step-main">
        <EventContent event={event} risk={risk} />
      </span>
    </li>
  );
}

/** `EventStepRow` as a row to put among the steps (`StepList`'s `extra`). */
function eventRow(event: JournalEvent, started: number, risk: readonly RiskSignal[]): ExtraStepRow {
  return {
    key: `event-${event.id}`,
    at: event.at,
    event,
    row: (sameTime) => (
      <EventStepRow
        key={`event-${event.id}`}
        event={event}
        started={started}
        risk={risk}
        sameTime={sameTime}
      />
    ),
  };
}

/** What else on screen already says what an event records, besides the step's own line. */
export interface SaidElsewhere {
  /** The events of the step: a fact states those it lists and the rest of their tool call. */
  own?: readonly JournalEvent[];
  /** Events whose words show elsewhere: an assumption under the step, the reply `DOING` quotes. */
  shown?: ReadonlySet<number>;
}

/**
 * Whether the step's own line already says what an event records, so its fold would repeat it
 * (N-P2-3): a read or a command, written under the step as `Read 5 files: …` and `Exit 1 · 4.1 s`;
 * a quiet event (`quietEvent`: a token count, which TOKENS AND COST adds up, a start or stop of the
 * session, a model, a risk signal, a request a rule answered); a message in the step's own words;
 * the events a fact states (`You approved Write a.txt` states the approval, its request and the
 * write it let through, which share its tool call); the decision a DECISION step states; and what
 * `shown` holds.
 */
export function saidByStep(
  event: JournalEvent,
  step: Pick<Step, "text"> & Partial<Pick<Step, "kind" | "provenance" | "events">>,
  { own = [], shown }: SaidElsewhere = {},
): boolean {
  const { detail } = event;
  if (detail.kind === "read" || detail.kind === "command" || quietEvent(event)) return true;
  if (shown?.has(event.id)) return true;
  // The row of an answer cuts a long one: its fold has it whole.
  if (detail.kind === "approval" && detail.answer)
    return (
      step.text.includes(oneLine(detail.answer)) &&
      step.text.includes(oneLine(detail.question ?? ""))
    );
  if (step.provenance === "fact" && step.events && statesEvent(step.events, event, own))
    return true;
  if (detail.kind === "decision") return step.kind === "decision";
  return (
    detail.kind === "message" && !detail.subagent && oneLine(detail.text) === oneLine(step.text)
  );
}

/** Whether a fact resting on `listed` states `event`: it lists it, or an event of its tool call. */
function statesEvent(
  listed: readonly number[],
  event: JournalEvent,
  events: readonly JournalEvent[],
): boolean {
  if (listed.includes(event.id)) return true;
  return (
    event.call !== null &&
    events.some((other) => other.call === event.call && listed.includes(other.id))
  );
}

/** The words of an agent on one line, without the marks of their Markdown. */
const plain = (words: string) => plainLine(words) || words;

/** Whether a step's own line already has both the topic and the value of a decision. */
function namesDecision(step: Step, { key, value }: Pick<Decision, "key" | "value">): boolean {
  const said = plain(stepText(step)).toLowerCase();
  return [key, value].every((words) => said.includes(plain(words).toLowerCase()));
}

/** Under a step's line: what its reads and commands did, their risk chips, assumptions to confirm. */
function StepDetails({
  step,
  events,
  selected,
  send,
  quoted,
}: {
  step: Step;
  events: readonly JournalEvent[];
  selected: Selected;
  send: Send;
  /** The final reply the `DOING` line quotes (`Done: …`), when it does. */
  quoted: number | null;
}): ReactNode {
  if (events.length === 0) return null;
  const { host, session, decisions } = selected;
  const ids = new Set(events.map(({ id }) => id));
  const assumptions = decisions.filter(
    (decision) =>
      decision.status === "assumption" && decision.event !== null && ids.has(decision.event),
  );
  // When the step, its details or the `DOING` line say all its events do, their fold stays out of
  // sight until the row is clicked.
  const shown = new Set(assumptions.flatMap(({ event }) => (event === null ? [] : [event])));
  if (quoted !== null) shown.add(quoted);
  const said = events.every((event) => saidByStep(event, step, { own: events, shown }));
  const decide = (id: number, action: "confirm" | "replace") =>
    send({ type: "decide", host, workspace: session.workspace, id, action });
  // The newest event of the step marks the row as painted (section 5.5), though its fold is shut.
  const seq = Math.max(...events.map((event) => event.seq));
  return (
    <div
      className="session-step-details"
      data-event-seq={seq}
      data-events={events.map(({ id }) => id).join(" ")}
      data-said={said ? "" : undefined}
    >
      <div className="session-meta session-step-facts">
        {events
          .filter(({ detail }) => detail.kind === "read" || detail.kind === "command")
          .map((event) => (
            <EventDetail
              key={event.id}
              event={event}
              named={namesCommand(step, event, selected.events)}
            />
          ))}
        <RiskChips signals={signalsOf(selected.risk, ids)} />
      </div>
      {assumptions.map((decision) => (
        <div className="session-inline" key={decision.id}>
          <span className="session-assumption">{t("session.assumption")}</span>
          {/* What there is to confirm, in the words of the map and of Decisions. */}
          {!namesDecision(step, decision) && (
            <span className="session-assumed" title={`${decision.key}: ${decision.value}`}>
              {plain(decision.key)}: {plain(decision.value)}
            </span>
          )}
          <ButtonGroups>
            <Control className="link" onClick={() => decide(decision.id, "confirm")}>
              {t("session.confirm")}
            </Control>
            <Control className="link" onClick={() => decide(decision.id, "replace")}>
              {t("session.change")}
            </Control>
          </ButtonGroups>
        </div>
      ))}
    </div>
  );
}

interface DiffLine {
  /** `@`: the head of a place, where the diff has several. */
  sign: "+" | "-" | " " | "@";
  number: number | null;
  text: string;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * The lines of a unified patch with the number each has in its file: the new number for added
 * and unchanged lines, the old one for removed lines, as session-live-*.png draws them. A patch
 * with several places has a head before each, since lines are left out between them; a patch that
 * names no place (an imported edit's old and new text) has no numbers.
 */
export function diffLines(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  const lines = patch.replace(/\n$/, "").split("\n");
  const heads = lines.filter((line) => HUNK.test(line)).length;
  let place: { before: number; after: number } | null = null;
  for (const line of patch === "" ? [] : lines) {
    const hunk = line.match(HUNK);
    if (hunk) {
      const [before, , after, count = "1"] = hunk.slice(1) as [string, string?, string?, string?];
      place = { before: Number(before), after: Number(after) };
      const end = place.after + Math.max(1, Number(count)) - 1;
      if (heads > 1)
        out.push({
          sign: "@",
          number: null,
          text:
            end === place.after
              ? t("revert.diff.hunkLine", { line: end })
              : t("revert.diff.hunkLines", { start: place.after, end }),
        });
      continue;
    }
    // The file's names stand above the first place: below it such a line is one of the file.
    if (line.startsWith("\\") || (heads > 0 && place === null)) continue;
    const sign = line.startsWith("+") ? "+" : line.startsWith("-") ? "-" : " ";
    const number = place && (sign === "-" ? place.before : place.after);
    out.push({ sign, number, text: line.slice(1) });
    if (place && sign !== "+") place.before += 1;
    if (place && sign !== "-") place.after += 1;
  }
  return out;
}

const DIFF_LINE = {
  "+": "session-diff-line session-added",
  "-": "session-diff-line session-removed",
  " ": "session-diff-line",
  "@": "session-diff-line session-diff-place",
};

/**
 * The edit the host names for the timeline (section 6.4): `EDITING NOW` while it is being made,
 * then `EDITED`. Its lines show while the session runs; once it is idle, ended, failed or paused
 * the row keeps `Open`, `Diff` and `Revert this edit` without them (N4-P2-4). A control that has
 * nothing to act on is left out: a deleted file does not open, an imported edit has no version.
 */
function EditingRow({
  selected,
  started,
  edit,
  send,
  sameTime = false,
  halt = null,
}: {
  selected: Selected;
  /** When its episode started. */
  started: number;
  /** Its event, unless it is older than the events that are loaded. */
  edit: JournalEvent | undefined;
  send: Send;
  /** The row above shows the same time: this one leaves its time cell blank (section 6.4). */
  sameTime?: boolean;
  /** The session does not move: the edit is done, not under way. */
  halt?: Halt | null;
}) {
  const { editingNow, host, session } = selected;
  if (!editingNow) return null;
  const { event, at, path, lines, version, diff, more, tree, revertable } = editingNow;
  const live = halt === null && editingNow.live;
  const now = live && editingNow.now;
  const name = fileName(path, tree === session.tree ? undefined : tree);
  return (
    <li
      className="lm-step session-step-editing"
      data-editing={now ? "now" : "done"}
      data-event-seq={edit?.seq}
      data-event-id={edit?.id}
    >
      <time className={sameTime ? "lm-step-time lm-step-time-same" : "lm-step-time"}>
        {offset(at - started)}
      </time>
      <Icon name="edit" />
      <span className="lm-step-main">
        <span className="lm-step-line session-inline">
          <span className="lm-step-kind">
            {t(now ? "session.step.editing" : "session.step.edited")}
          </span>
          <code>{name}</code>
          <span className="session-counts">
            <span className="session-added-count">
              {t("session.added", { count: editingNow.added })}
            </span>{" "}
            <span className="session-removed-count">
              {t("session.removed", { count: editingNow.removed })}
            </span>
          </span>
        </span>
        <div className="session-diff">
          <div
            className="session-diff-head"
            title={revertable === true || version === null ? undefined : tc(revertable)}
          >
            <span className="session-meta">
              {keep(
                editingNow.deleted
                  ? `${baseName(path)} · ${t("changes.diff.deletedFile")}`
                  : !lines
                    ? baseName(path)
                    : lines[0] === lines[1]
                      ? t("session.line", { path: baseName(path), line: lines[0] })
                      : t("session.lines", {
                          path: baseName(path),
                          start: lines[0],
                          end: lines[1],
                        }),
              )}
            </span>
            <ButtonGroups>
              {!editingNow.deleted && (
                <Control
                  className="link"
                  onClick={() =>
                    send({
                      type: "openFile",
                      host,
                      workspace: session.workspace,
                      tree,
                      path,
                      ...(lines ? { line: lines[0] } : {}),
                    })
                  }
                >
                  {t("session.open")}
                </Control>
              )}
              {version !== null && (
                <Control
                  className="link"
                  onClick={() =>
                    send({ type: "showDiff", host, workspace: session.workspace, version })
                  }
                >
                  {t("session.diff")}
                </Control>
              )}
              {version !== null && revertable === true && (
                <Control
                  className="link"
                  onClick={() =>
                    send({
                      type: "revertPreview",
                      host,
                      workspace: session.workspace,
                      target: { kind: "edit", event },
                    })
                  }
                >
                  {t("session.revert")}
                </Control>
              )}
            </ButtonGroups>
          </div>
          {live && diff && (
            <pre data-scroll="both">
              {diffLines(diff).map((line, index) => (
                <span key={index} className={DIFF_LINE[line.sign]}>
                  {line.sign !== "@" && (
                    <>
                      <span className="session-diff-number" aria-hidden="true">
                        {line.number ?? ""}
                      </span>
                      <span className="session-diff-sign" aria-hidden="true">
                        {line.sign}
                      </span>
                    </>
                  )}
                  {line.text}
                  {"\n"}
                </span>
              ))}
            </pre>
          )}
          {live && (more > 0 || !diff) && (
            <p className="session-meta session-diff-note">
              {more > 0
                ? t("changes.diff.more", { count: more })
                : t(diff === null ? "session.diff.none" : "changes.diff.noChanges")}
            </p>
          )}
        </div>
      </span>
      <ProvenanceBadge provenance="fact" label={t("session.fact")} />
    </li>
  );
}

/**
 * The end of a session whose agent failed (N4-P2-4): `FAILED` with LEMON's sentence and, on a line
 * of its own, what the agent said, at the time the process ended, after every other row. The
 * header says it too; the timeline no longer ends on a row that reads as running.
 */
function FailedRow({ session, started }: { session: Session; started: number }) {
  const process = session.process;
  if (process?.state !== "failed" || !process.error) return null;
  const at = process.ended ?? session.ended ?? session.updated;
  return (
    <li className="lm-step session-step-failed" data-failed="">
      <time className="lm-step-time" dateTime={new Date(at).toISOString()}>
        {offset(at - started)}
      </time>
      <span className="codicon codicon-error lm-step-icon" aria-hidden="true" />
      <span className="lm-step-main">
        <span className="lm-step-line">
          <span className="lm-step-kind">{t("session.step.failed")}</span>{" "}
          <span className="lm-step-text">
            <ProcessError error={process.error} />
          </span>
        </span>
      </span>
      <ProvenanceBadge provenance="fact" label={t("session.fact")} />
    </li>
  );
}

function Fold({
  children,
  summary,
  before,
  folded,
  toggle,
  episodes,
}: {
  children: ReactNode;
  summary: ReactNode;
  /** A row that stands above the heading: `Back at …`, events that are not loaded. */
  before: ReactNode;
  folded: boolean;
  episodes: readonly Episode[];
  toggle: () => void;
}) {
  return (
    <>
      {before && <ol className="lm-steps">{before}</ol>}
      <details
        className="session-episode"
        open={!folded}
        data-episodes={episodes.map(({ id }) => id).join(" ")}
      >
        <summary
          onClick={(event) => {
            event.preventDefault();
            toggle();
          }}
        >
          {summary}
          <span className="session-episode-rule" aria-hidden="true" />
        </summary>
        {children}
      </details>
    </>
  );
}

/**
 * The step of each event of an episode, by ID and never by the order things were stored in: the
 * fact that states it (section 9.4: a check's VERIFY rests on its command, `You approved` on the
 * approval), else the fact that states an event of its tool call (the request of that approval,
 * the write it let through), else its own `step` when the episode has that step, else the step
 * that lists it as evidence, else none. A fact is stored after the event it states, so the event's
 * own `step` is the step before that fact: a command's `Exit 1 · 4.1 s` would sit one row too high
 * (P2-5, session-recorded).
 */
export function stepOfEvents(
  events: readonly JournalEvent[],
  steps: readonly Step[],
): Map<number, number | null> {
  const ids = new Set(steps.map(({ id }) => id));
  const stated = new Map<number, number>();
  const evidence = new Map<number, number>();
  for (const step of inTime(steps))
    for (const id of step.events) {
      if (step.provenance === "fact" && !stated.has(id)) stated.set(id, step.id);
      if (!evidence.has(id)) evidence.set(id, step.id);
    }
  const byCall = new Map<string, number>();
  for (const event of events) {
    const fact = stated.get(event.id);
    if (fact !== undefined && event.call !== null && !byCall.has(event.call))
      byCall.set(event.call, fact);
  }
  return new Map(
    events.map((event) => [
      event.id,
      stated.get(event.id) ??
        (event.call !== null ? byCall.get(event.call) : undefined) ??
        (event.step !== null && ids.has(event.step)
          ? event.step
          : (evidence.get(event.id) ?? null)),
    ]),
  );
}

/**
 * Gives each reply to the step among `shown` that says its words, whichever step it had: the host
 * stores a reply before the step it makes of it, so its own `step` is the one before (a check, the
 * message that opened the turn). One reply is one row then (section 6.4). Of several steps in the
 * same words the nearest in time has it. A sub-agent's message is not this agent's reply.
 */
export function ownReplies(
  owner: Map<number, number | null>,
  events: readonly JournalEvent[],
  shown: readonly Step[],
): void {
  for (const { id, at, detail } of events) {
    if (detail.kind !== "message" || detail.subagent) continue;
    const words = oneLine(detail.text);
    const [step] = shown
      .filter(({ provenance, text }) => provenance === "claim" && oneLine(text) === words)
      .sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at));
    if (step) owner.set(id, step.id);
  }
}

/** The title an approval of a call would have (section 8.1), coded: `Run …`, `Use …`. */
function callTitle(event: JournalEvent): Coded | null {
  const { detail } = event;
  if (detail.kind === "command") {
    const command = detail.command.split("\n")[0]?.trim() ?? "";
    if (!command) return null;
    return { code: "approval.title.run", args: { command }, text: `Run ${command}` };
  }
  if (detail.kind === "tool" && detail.name)
    return { code: "approval.title.use", args: { tool: detail.name }, text: `Use ${detail.name}` };
  return null;
}

/** The host codes of steps whose `title` names an approval or a declined call (section 9.4). */
const TITLED = new Set(["steps.fact.approved", "steps.fact.declined", "steps.retry"]);

/**
 * A step that names an approval (`You approved Write a.txt (new file, 1 line)`) with the title in
 * the person's language, as the approval card writes it (P1-5): the host's step carries the
 * approval's English title. The approval is found by ID through the step's events (an approval
 * event names it), else as the session's approval with that title; a declined call that no
 * approval names is titled from the call itself (`Run …`, `Use …`), as the host words it. The
 * request is given as words for the middle of a sentence too (`request`, `run npm test`), so the
 * row reads `You declined to run npm test`, not `You declined Run npm test` (N4-P2-5).
 */
export function localTitle<Said extends Pick<Step, "textCode" | "events">>(
  step: Said,
  events: readonly JournalEvent[],
  approvals: readonly Approval[],
): Said {
  const coded = step.textCode;
  const title = coded?.args.title;
  if (!coded || !TITLED.has(coded.code) || typeof title !== "string") return step;
  const own = events.filter((event) => step.events.includes(event.id));
  const named = own.flatMap(({ detail }) => (detail.kind === "approval" ? [detail.approval] : []));
  const approval =
    approvals.find((item) => named.includes(item.id)) ??
    approvals.find((item) => item.title.text === title);
  const source = approval?.title ?? own.map(callTitle).find((item) => item?.text === title);
  if (!source) return step;
  const local = tc(source);
  const request = requestPhrase(source);
  if (local === title && request === "") return step;
  const args = { ...coded.args, title: local, ...(request ? { request } : {}) };
  return { ...step, textCode: { ...coded, args } };
}

/** Whether a step says no more than that the work is done (`Done.`), as `DOING` does. */
const saysOnlyDone = (step: Step) => step.kind === "done" && afterDone(stepText(step)) === "";

const provenanceLabel = (provenance: Step["provenance"]) => t(`session.${provenance}`);

/** The agent's tool colors its claims; a person or git session has none. */
function stepTool(tool: string): Tool | undefined {
  return tool === "claude-code" || tool === "codex" || tool === "cursor" ? tool : undefined;
}

/** Whether the person gave the episode an instruction, which may be older than the loaded events. */
function instructed(episode: Episode, events: readonly JournalEvent[]): boolean {
  return (
    episode.instruction !== null ||
    events.some((event) => event.episode === episode.id && event.detail.kind === "prompt")
  );
}

/** An episode's heading with its moment written as `at`. */
function headingAt(episode: Episode, events: readonly JournalEvent[], at: number | string): string {
  if (episode.via === "steer" || episode.via === "resume") return t("session.messageAt", { at });
  if (episode.via || instructed(episode, events))
    return episode.subagent
      ? t("session.subagentInstruction", { at })
      : t("session.instruction", { at });
  // No instruction: the person's edits, a revert, a day of commits.
  return t("session.episodeAt", { title: titleWords(episode), at });
}

/**
 * An episode's heading (`Your prompt at 14:02`). Where two of the timeline would read the same, such
 * as two runs of the person's edits in one minute, all of its headings have the seconds, which tell
 * those apart: one timeline writes its times in one form.
 */
export function heading(
  episode: Episode,
  episodes: readonly Episode[],
  events: readonly JournalEvent[],
): string {
  const texts = episodes.map((other) => headingAt(other, events, other.started));
  if (new Set(texts).size === texts.length) return headingAt(episode, events, episode.started);
  return headingAt(
    episode,
    events,
    timeOfDay(episode.started, currentLanguage(), { seconds: true }),
  );
}

/**
 * A click on a step row whose line already says what its events do opens their fold, which is out
 * of sight until then (N-P2-3); a click on a control, a link or the fold itself does nothing here.
 */
function openSaidFold(target: EventTarget | null): void {
  if (!(target instanceof Element)) return;
  if (target.closest("button, a, summary, input, select, textarea, .lm-step-events")) return;
  if (window.getSelection?.()?.toString()) return;
  const step = target.closest(".lm-step");
  if (!step?.querySelector(":scope > .lm-step-main > .session-step-details[data-said]")) return;
  const fold = step.querySelector<HTMLDetailsElement>(":scope > .lm-step-main > .lm-step-events");
  if (fold) fold.open = !fold.open;
}

/** The event that opened an episode: its instruction, else its first prompt. */
function instructionOf(
  episode: Episode,
  events: readonly JournalEvent[],
): JournalEvent | undefined {
  return events.find(
    (event) =>
      event.episode === episode.id &&
      (event.id === episode.instruction || event.detail.kind === "prompt"),
  );
}

/**
 * The episodes in runs that share one heading even with their seconds (two runs of the person's
 * edits in the same second, session-terminal): such a run is one fold under one heading, not the
 * same `Your edits at 6:30:33 AM` twice in a row (P2-5).
 */
export function twins(episodes: readonly Episode[], events: readonly JournalEvent[]): Episode[][] {
  const groups: Episode[][] = [];
  let last: string | null = null;
  for (const episode of episodes) {
    const text = heading(episode, episodes, events);
    if (text === last && groups.length > 0) groups[groups.length - 1]!.push(episode);
    else groups.push([episode]);
    last = text;
  }
  return groups;
}

/** The first of the events that were stored after `id`. */
function firstAfter(events: readonly JournalEvent[], id: number): JournalEvent | null {
  return events.reduce<JournalEvent | null>(
    (first, event) => (event.id > id && (first === null || event.id < first.id) ? event : first),
    null,
  );
}

/** How far from the bottom edge (px) the timeline still counts as showing its newest row. */
const AT_BOTTOM = 8;

const sizesOf = (box: HTMLElement) => `${box.scrollHeight}/${box.clientHeight}`;

/**
 * The one action of a timeline with nothing in it yet, from the messages that exist: Resume or
 * Continue for a stopped or paused agent, a message to a live agent, else the session's changes.
 */
function EmptyAction({
  selected,
  send,
  down,
}: {
  selected: Selected;
  send: Send;
  /** Desktop does not answer: the write actions are off (section 15.4). */
  down: boolean;
}) {
  const { host, session } = selected;
  const target = { host, session: session.id };
  if (isAgent(session)) {
    const stopped = isOver(session);
    const paused = session.state === "paused" || session.process?.state === "paused";
    if (stopped && session.tool !== "cursor") {
      return (
        <Control
          className="link"
          icon="debug-continue"
          disabled={down}
          onClick={() => send({ type: "resume", ...target })}
        >
          {t("session.resume")}
        </Control>
      );
    }
    if (paused && !stopped) {
      return (
        <Control
          className="link"
          icon="debug-continue"
          disabled={down}
          onClick={() => send({ type: "continue", ...target })}
        >
          {t("session.continue")}
        </Control>
      );
    }
    if (!stopped) {
      return (
        <Control
          className="link"
          disabled={down}
          onClick={() =>
            document.querySelector<HTMLTextAreaElement>(".session-composer textarea")?.focus()
          }
        >
          {t("session.messageTool", { tool: toolName(session.tool) })}
        </Control>
      );
    }
  }
  return (
    <Control
      className="link"
      onClick={() =>
        send({
          type: "openTab",
          tab: "changes",
          host,
          workspace: session.workspace,
          scope: { session: session.id },
        })
      }
    >
      {t("session.openChanges")}
    </Control>
  );
}

function TimelineRows({
  selected,
  send,
  held = false,
  collapsed,
  toggle,
  link,
  target = null,
  onLed = () => undefined,
  lead = () => undefined,
}: {
  selected: Selected;
  send: Send;
  /** The composer or the queue holds the words of the session's newest message (section 6.5). */
  held?: boolean;
  collapsed: number[];
  toggle: (id: number) => void;
  /** The desktop of a desktop session: where its link was lost and came back (section 15.5). */
  link?: HostView;
  /** The link that was followed last, until `onLed` was told that its row was shown. */
  target?: LinkTarget | null;
  onLed?: (id: number) => void;
  /** Follows a link inside the session. */
  lead?: (want: TimelineTarget) => void;
}) {
  const { host, session, episodes, steps, hasEarlier, editingNow, risk } = selected;
  const events = withRunning(selected);
  const [all, showAll] = useState(false);
  // Section 6.4: the timeline keeps its newest row in view until the person scrolls away from the
  // bottom. `away` is the newest event id when they did (null while the timeline follows); the
  // rows after it are what the "new" button counts and jumps to.
  const scroller = useRef<HTMLDivElement>(null);
  const newestEvent = events.reduce((highest, event) => Math.max(highest, event.id), 0);
  const [away, setAway] = useState<number | null>(null);
  // Where the box was last seen. Only a way up from there is the person's: what takes room under the
  // rows or makes them taller leaves the box where it was, off the bottom, and the event of an
  // earlier way to the bottom can come before the observer below has seen the change.
  const place = useRef(0);
  // The sizes of the rows and of the box when the newest row was last in view.
  const seen = useRef("");
  const toBottom = () => {
    const box = scroller.current;
    if (!box) return;
    box.scrollTop = box.scrollHeight;
    place.current = box.scrollTop;
    seen.current = sizesOf(box);
  };
  // A session opened or selected starts at its newest row; a row that arrives while the timeline
  // follows is brought into view before it is painted.
  useLayoutEffect(() => {
    if (away === null) toBottom();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new row moves the view
  }, [newestEvent, events.length, steps.length, all]);
  // A change of size with no new row follows too (N4-P1-1): the box gets shorter when a card, the
  // rule form or the New task composer grows under it or the sidebar narrows the window, and its
  // rows get taller when a narrower box wraps a diff again. While the person has not scrolled away,
  // each such change brings the newest row back into view; once they have, nothing moves.
  const following = useRef(true);
  following.current = away === null;
  const sizes = useRef<{ observer: ResizeObserver; watched: Set<Element> } | null>(null);
  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (following.current) toBottom();
    });
    sizes.current = { observer, watched: new Set() };
    return () => {
      observer.disconnect();
      sizes.current = null;
    };
  }, []);
  // The box and each row group in it are watched; a group that comes or goes is watched or left.
  useLayoutEffect(() => {
    const box = scroller.current;
    const watching = sizes.current;
    if (!box || !watching) return;
    const now = new Set<Element>([box, ...Array.from(box.children)]);
    for (const element of watching.watched)
      if (!now.has(element)) watching.observer.unobserve(element);
    for (const element of now)
      if (!watching.watched.has(element)) watching.observer.observe(element);
    watching.watched = now;
  });
  const groups = twins(episodes, events);
  // A link leads to a row (section 6.4): the episode and the folds around it open, it comes to the
  // middle of the timeline and is marked, and the timeline no longer follows its newest row. The
  // event that opened an episode is its heading. One the steps have no row for is shown among all
  // events.
  const goes = target?.state === "here" ? target : null;
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!goes || !box) return;
    const event = events.find(({ id }) => id === goes.event);
    const own = "episode" in goes.want ? goes.want.episode : event?.episode;
    const group = groups.find((item) => item.some(({ id }) => id === own));
    // Of a call that its request stands for, the row of the request.
    const same = events.filter(({ call }) => call !== null && call === event?.call);
    const row =
      event && !("episode" in goes.want && !all)
        ? [event, ...same].reduce<HTMLElement | null>(
            (found, { id }) => found ?? rowOf(box, id),
            null,
          )
        : null;
    const opens = group?.some((episode) => instructionOf(episode, events) === event);
    const heading =
      !row && group && ("episode" in goes.want || opens)
        ? box.querySelector<HTMLElement>(`[data-episodes~="${own}"]`)
        : null;
    if (!all && group && collapsed.includes(group[0]!.id)) return toggle(group[0]!.id);
    const shown = row ?? heading;
    // The other way of listing the events has it: an episode a heading, any event a row.
    if (!shown && all === !event) return showAll(!all);
    onLed(goes.id);
    if (!shown) return;
    for (let up = shown.parentElement; up && up !== box; up = up.parentElement)
      if (up instanceof HTMLDetailsElement) up.open = true;
    following.current = false;
    setAway((previous) => previous ?? newestEvent);
    bring(box, shown, heading ? "top" : "middle");
    mark(shown);
  });
  // What is not loaded between two events that are (section 6.4). Inside an episode it stands after
  // the row before it, else above the next heading.
  const missing = missingOf(selected);
  const gapRow = (gap: Missing) => (
    <GapRow key={`gap-${gap.after}`} gap={gap} selected={selected} send={send} />
  );
  const gapBreak = (gap: Missing) => ({ before: gap.before, row: gapRow(gap) });
  /** After every row of the moment of the event before it. */
  const gapStep = (gap: Missing): ExtraStepRow => ({
    key: `gap-${gap.after}`,
    at: gap.last.at + 0.5,
    row: gapRow(gap),
  });
  const gapIn = ({ last, next }: Missing) =>
    episodes.find(({ id }) => id === last.episode && id === next.episode);
  const gapAbove = ({ last }: Missing) =>
    groups.find(
      (group) => group[0]!.started > last.at && !group.some(({ id }) => id === last.episode),
    );
  const between = missing.filter((gap) => !gapIn(gap));
  const trailing = between.filter((gap) => !gapAbove(gap));
  const asked = new Set(
    events.filter((event) => requestStandsFor(event, events)).map((event) => event.id),
  );
  const arrived =
    away === null ? 0 : events.filter((event) => event.id > away && !asked.has(event.id)).length;
  // The newest event that has no row because another part of the window says it: the row of its
  // request stands for a call that waits for the person, and the header, DOING and RISK say the
  // others. It is painted with that part (section 5.5), not when the person answers.
  const onlyDone = steps.filter(saysOnlyDone);
  const painted = events.reduce(
    (newest, event) =>
      asked.has(event.id) ||
      QUIET.has(event.detail.kind) ||
      onlyDone.some((step) => step.id === event.step || step.events.includes(event.id))
        ? Math.max(newest, event.seq)
        : newest,
    0,
  );
  const orphaned = events.filter(
    (event) => event.episode === null || !episodes.some(({ id }) => event.episode === id),
  );
  // A step of before the first prompt (a plan the agent told while it had no instruction) belongs to
  // no episode: its row stands above the first heading, with the events it rests on under it.
  const early = steps
    .filter((step) => !step.episode && !saysOnlyDone(step))
    .map((step) => localTitle(step, orphaned, selected.approvals));
  const earlyOwner = stepOfEvents(orphaned, early);
  const loose = orphaned.filter((event) => earlyOwner.get(event.id) === null);
  // Without an episode those that say something are the rows, else the session's start and model.
  const telling = loose.filter((event) => !quietEvent(event) && !asked.has(event.id));
  const alone =
    episodes.length > 0
      ? []
      : telling.length > 0 || early.length > 0
        ? telling
        : loose.filter((event) => !rowless(event));
  // An edit of no episode (LEMON was connected while the agent worked) is that row among them.
  const lone =
    editingNow && !episodes.some(({ id }) => id === editingNow.episode) ? editingNow : null;
  const others = alone.filter((event) => event.id !== lone?.event);
  const folded = loose.filter((event) => !alone.includes(event) && event.id !== lone?.event);
  const renderEvent = (event: JournalEvent) => <EventContent event={event} risk={risk} />;
  // The prompt the Now strip's WHY line quotes, when it quotes one (`quotedPrompt`).
  const quoted = quotedPrompt(selected);
  const halt = sessionHalt(selected);
  const ofPlan = planHalt(selected);
  const loneRow = (sameTime = false) => (
    <EditingRow
      key="editing"
      selected={selected}
      started={session.started}
      edit={events.find(({ id }) => id === lone?.event)}
      send={send}
      sameTime={sameTime}
      halt={halt}
    />
  );
  // The final reply the DOING line quotes (`Done: <its first line>`, section 6.4): a reply of one
  // line is then said already, and its event does not hold its step's fold open (N-P2-3).
  const done = session.now?.text.code === "now.done" ? session.now.text.args.text : undefined;
  const newestReply = [...events]
    .reverse()
    .find((event) => event.detail.kind === "message" && event.detail.phase !== "commentary");
  const quotedReply =
    typeof done === "string" &&
    newestReply?.detail.kind === "message" &&
    newestReply.detail.text.trim() === done.trim()
      ? newestReply.id
      : null;
  // `Back at …` goes before the first event stored after the drop, else after the newest row;
  // `Connection to desktop lost at …` goes after the newest row. The event's ID says when it was
  // stored: its `seq` changes with it, so a row from before the drop can have a newer one.
  const back = link?.back ? link.back : null;
  const missed = back ? firstAfter(events, back.after) : null;
  const backRow = link && back ? <LinkMarker key="link-back" host={link} kind="back" /> : null;
  const lostRow =
    link && linkLost(link) ? <LinkMarker key="link-lost" host={link} kind="lost" /> : null;
  // Among the steps it is the earliest one of a prompt that counts, as the rows stand by time: the
  // start of a session belongs to none. When that prompt itself came after the drop, the note
  // stands before its heading.
  const placed = back
    ? (eventsInTime(
        events.filter(
          (event) =>
            event.id > back.after && episodes.some((episode) => episode.id === event.episode),
        ),
      )[0] ?? missed)
    : null;
  // Only the start of a session came, and no event of a prompt after it is here: the next to begin.
  const next =
    placed?.episode === null ? episodes.find((episode) => episode.started >= placed.at) : undefined;
  const backEpisode = backRow
    ? (episodes.find((episode) => episode.id === placed?.episode) ??
      next ??
      episodes[episodes.length - 1])
    : undefined;
  const backOpens =
    back !== null &&
    backEpisode !== undefined &&
    (backEpisode === next ||
      (placed?.episode === backEpisode.id &&
        (backEpisode.instruction ?? placed.id) > back.after &&
        !events.some((event) => event.episode === backEpisode.id && event.id <= back.after)));
  return (
    <div
      className="session-timeline"
      data-scroll
      data-painted={painted || undefined}
      ref={scroller}
      onClick={(event) => openSaidFold(event.target)}
      onScroll={(event) => {
        const box = event.currentTarget;
        // While the New Run form is open the column scrolls, not this box (runForm.css): it then
        // reads as at its bottom, which is not where the person left it.
        if (box.closest(".session-main-form")) return;
        const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight <= AT_BOTTOM;
        // A browser reports the timeline's own move in the next frame. When rows or box changed
        // their size in between, the bottom moved, and not the person.
        if (!atBottom && following.current && seen.current !== sizesOf(box)) return toBottom();
        if (atBottom) seen.current = sizesOf(box);
        const up = box.scrollTop < place.current;
        place.current = box.scrollTop;
        setAway((previous) => (atBottom ? null : (previous ?? (up ? newestEvent : null))));
      }}
    >
      <div className="session-timeline-actions">
        {hasEarlier && events[0] && (
          <Control
            className="link"
            onClick={() =>
              send({ type: "loadEarlier", host, session: session.id, before: events[0]!.id })
            }
          >
            {t("session.loadEarlier")}
          </Control>
        )}
        {(events.length > 0 || steps.length > 0) && (
          <Control className="link" onClick={() => showAll(!all)}>
            {t(all ? "session.showSteps" : "session.showAll")}
          </Control>
        )}
      </div>
      {events.length === 0 && steps.length === 0 && (
        <div className="session-list-empty">
          <p className="session-meta">{t("session.emptyTimeline")}</p>
          <EmptyAction selected={selected} send={send} down={linkDown(link)} />
        </div>
      )}
      {all ? (
        <CutRows
          events={events}
          breaks={[
            ...(backRow ? [{ before: missed?.id ?? Infinity, row: backRow }] : []),
            ...missing.map(gapBreak),
          ]}
          started={session.started}
          risk={risk}
        />
      ) : (
        <>
          {/* Events of no episode that only repeat the header (the session's start, its model)
              keep their fold out of sight, and a keyboard still reaches it (N-P2-3). A session
              with no episode at all (LEMON's `Unlinked MCP calls`) has nothing else to show: its
              events are its rows, not a fold alone on an empty page; only those that repeat
              another part of the window stay folded, while there are others. */}
          {(others.length > 0 || lone) && early.length === 0 && (
            <CutRows
              events={others}
              breaks={[
                ...(lone ? [{ before: lone.event, row: loneRow() }] : []),
                ...(episodes.length === 0 ? trailing.map(gapBreak) : []),
              ]}
              started={session.started}
              risk={risk}
            />
          )}
          {folded.length > 0 && (
            <details
              className="session-episode session-unassigned"
              data-said={episodes.length === 0 || orphaned.every(quietEvent) ? "" : undefined}
            >
              <summary>{t("session.unassigned")}</summary>
              <EventRows events={folded} started={session.started} risk={risk} />
            </details>
          )}
          {early.length > 0 && (
            <StepList
              steps={early}
              started={session.started}
              tool={stepTool(session.tool)}
              events={orphaned
                .filter(
                  (event) =>
                    event.id !== lone?.event &&
                    earlyOwner.get(event.id) !== null &&
                    !asked.has(event.id),
                )
                .map((event) => ({ ...event, step: earlyOwner.get(event.id) ?? null }))}
              halt={ofPlan}
              provenanceLabel={provenanceLabel}
              details={(step, own) => (
                <StepDetails
                  step={step}
                  events={own}
                  selected={selected}
                  send={send}
                  quoted={quotedReply}
                />
              )}
              renderEvent={renderEvent}
              extra={[
                ...(lone
                  ? [
                      {
                        key: "editing",
                        at: lone.at,
                        event: events.find(({ id }) => id === lone.event),
                        row: loneRow,
                      },
                    ]
                  : []),
                ...others.map((event) => eventRow(event, session.started, risk)),
                ...(episodes.length === 0 ? trailing.map(gapStep) : []),
              ]}
            />
          )}
          {groups.map((group) => {
            const first = group[0]!;
            const above = [
              ...between.filter((gap) => gapAbove(gap) === group).map(gapRow),
              ...(backOpens && backEpisode === first ? [backRow] : []),
            ];
            const opening = instructionOf(first, events);
            return (
              <Fold
                key={first.id}
                episodes={group}
                before={above.length > 0 ? above : null}
                folded={collapsed.includes(first.id)}
                toggle={() => toggle(first.id)}
                summary={
                  <span
                    data-event-seq={opening?.seq}
                    title={opening?.detail.kind === "prompt" ? opening.detail.text : undefined}
                  >
                    {keep(heading(first, episodes, events))}
                  </span>
                }
              >
                {group.map((episode) => {
                  const episodeEvents = events.filter((event) => event.episode === episode.id);
                  const instruction = instructionOf(episode, events);
                  const allSteps = steps
                    .filter((step) => step.episode === episode.id)
                    .map((step) => localTitle(step, episodeEvents, selected.approvals));
                  const owner = stepOfEvents(episodeEvents, allSteps);
                  // A DONE whose words say no more than that it is done (`Done.`) is no row: it
                  // would claim nothing beside its badge, and DOING says `Done` (N4-P2-32). Its
                  // events go with it; `Show all events` still lists them.
                  const silentSteps = allSteps.filter(saysOnlyDone);
                  const silent = new Set(silentSteps.map((step) => step.id));
                  ownReplies(
                    owner,
                    episodeEvents,
                    allSteps.filter((step) => !silent.has(step.id)),
                  );
                  // The reply such a DONE rests on is stored before it, so its own `step` is the
                  // step above: it goes too, wherever it would sit.
                  const unsaid = new Set(silentSteps.flatMap((step) => step.events));
                  const hidden = (event: JournalEvent) => {
                    const at = owner.get(event.id);
                    return (
                      asked.has(event.id) || unsaid.has(event.id) || (at != null && silent.has(at))
                    );
                  };
                  // The message that opened the episode is written under its heading, or whole in the
                  // WHY line: the fact of it (`You said: …`) is no row as well. What happened after
                  // it is linked to that fact by order only, and has rows of its own.
                  const repeated = new Set(
                    allSteps
                      .filter(
                        (step) =>
                          step.textCode?.code === "steps.fact.said" &&
                          instruction?.detail.kind === "prompt" &&
                          step.events.includes(instruction.id),
                      )
                      .map((step) => step.id),
                  );
                  const underRepeated = (event: JournalEvent) => {
                    const at = owner.get(event.id);
                    return at != null && repeated.has(at);
                  };
                  // An event a fact rests on is folded under it with the rest of its tool call; an
                  // event of the fact's own step that the fact does not state (an edit made after a
                  // failed check) is a row of its own after it, not a fold the line says nothing of
                  // (N-P2-3).
                  const stepById = new Map(allSteps.map((step) => [step.id, step]));
                  const ownBy = new Map<number, JournalEvent[]>();
                  for (const event of episodeEvents) {
                    const at = owner.get(event.id);
                    if (at != null) ownBy.set(at, [...(ownBy.get(at) ?? []), event]);
                  }
                  const quotedShown = new Set(quotedReply === null ? [] : [quotedReply]);
                  const apart = (event: JournalEvent) => {
                    if (underRepeated(event)) return !quietEvent(event);
                    const at = owner.get(event.id);
                    const step = at == null ? undefined : stepById.get(at);
                    return (
                      step !== undefined &&
                      step.provenance === "fact" &&
                      step.events.length > 0 &&
                      !saidByStep(event, step, { own: ownBy.get(step.id), shown: quotedShown })
                    );
                  };
                  const commandOf = (step: Step) =>
                    episodeEvents.some(
                      (event) =>
                        owner.get(event.id) === step.id &&
                        event.detail.kind === "command" &&
                        event.detail.exitCode !== null,
                    );
                  // A failed check whose command sits under it says `Exit 1` on its details line:
                  // its sentence leaves out its own `(exit 1)` (N4-P2-9, section 6.4).
                  const episodeSteps = allSteps
                    .filter((step) => !silent.has(step.id) && !repeated.has(step.id))
                    .map((step) =>
                      step.textCode?.code === "steps.fact.failed" && commandOf(step)
                        ? {
                            ...step,
                            textCode: {
                              ...step.textCode,
                              code: "steps.fact.failedNoExit",
                              args: { check: step.textCode.args.check ?? "" },
                            },
                          }
                        : step,
                    );
                  // The row stands in the episode of its edit, which need not be the newest one.
                  const newest = editingNow !== null && editingNow.episode === episode.id;
                  const edit = newest
                    ? episodeEvents.find((event) => event.id === editingNow.event)
                    : undefined;
                  // The edit of EDITING NOW is that row, and is not folded under a step as well
                  // (N-P2-3).
                  const stepped = episodeEvents
                    .filter(
                      (event) =>
                        event !== instruction &&
                        event !== edit &&
                        owner.get(event.id) !== null &&
                        !underRepeated(event) &&
                        !hidden(event) &&
                        !apart(event),
                    )
                    .map((event) => ({ ...event, step: owner.get(event.id) ?? null }));
                  const rows = episodeEvents.filter(
                    (event) =>
                      event !== instruction && event !== edit && !hidden(event) && apart(event),
                  );
                  // The edit of EDITING NOW is that row; the other events of no step stay raw. Raw
                  // events after the newest step have no step yet (the host derives it a moment
                  // later): they show as rows of their own until one takes them, so the newest
                  // activity is on screen at once (section 5.5). A token count and telemetry are
                  // never rows of their own (P2-5), with or without a step: they stay under Raw
                  // events, and so do the quiet events of a fact that is no row.
                  const unowned = episodeEvents.filter(
                    (event) =>
                      event !== instruction &&
                      event !== edit &&
                      (owner.get(event.id) === null || underRepeated(event)) &&
                      !hidden(event) &&
                      !apart(event),
                  );
                  const newestStep = Math.max(...allSteps.map((step) => step.at));
                  const inTail = (event: JournalEvent) =>
                    event.at > newestStep && !rowless(event) && !underRepeated(event);
                  const inside = missing.filter((gap) => gapIn(gap) === episode);
                  const cutsTail = (gap: Missing) => !(gap.last.at <= newestStep);
                  const unloaded = missingIn(episode, selected, missing);
                  const raw = unowned.filter((event) => !inTail(event));
                  const tail = unowned.filter(inTail);
                  const opensHere = backOpens && backEpisode === episode;
                  const extra: ExtraStepRow[] = [];
                  // Before the row of the first missed event, so it is given first.
                  if (backRow && backEpisode === episode && !opensHere)
                    extra.push({
                      key: "link-back",
                      at: placed?.at ?? Number.MAX_SAFE_INTEGER,
                      event: placed ?? undefined,
                      row: backRow,
                    });
                  if (newest)
                    extra.push({
                      key: "editing",
                      at: editingNow.at,
                      event: edit,
                      row: (sameTime) => (
                        <EditingRow
                          key="editing"
                          selected={selected}
                          started={episode.started}
                          edit={edit}
                          send={send}
                          sameTime={sameTime}
                          halt={halt}
                        />
                      ),
                    });
                  for (const event of rows) extra.push(eventRow(event, episode.started, risk));
                  for (const gap of inside) if (!cutsTail(gap)) extra.push(gapStep(gap));
                  // The time above the rows after the steps; under `Back at …` it is written again.
                  const last = inOrder(episodeSteps, extra).at(-1);
                  const lastAt =
                    last && "row" in last && last.row === backRow ? undefined : last?.at;
                  const listed = episodeSteps.length > 0 || extra.length > 0;
                  // Raw events that only repeat what another part of the window says (token
                  // counts, starts and stops, a model, risk signals) keep their fold out of sight,
                  // and a keyboard still reaches it (N-P2-3).
                  const quietRaw = raw.every(quietEvent);
                  const rawFold = raw.length > 0 && (
                    <details className="session-raw" data-said={quietRaw ? "" : undefined}>
                      <summary>{t("session.events")}</summary>
                      <EventRows events={raw} started={episode.started} risk={risk} />
                    </details>
                  );
                  // The prompt the WHY line quotes is not written again under its heading (P2-5,
                  // remote-connected-*.png), unless nothing else would be under it: a heading
                  // open over nothing reads as broken (N4-P2-35). An older prompt is written, and
                  // the heading's tooltip holds the words.
                  const empty = !listed && tail.length === 0 && quietRaw;
                  return (
                    <Fragment key={episode.id}>
                      {opensHere && episode !== first && <ol className="lm-steps">{backRow}</ol>}
                      {unloaded && (
                        <EpisodeGap what={unloaded} load={() => lead({ episode: episode.id })} />
                      )}
                      {instruction?.detail.kind === "prompt" &&
                        (instruction.id !== quoted || empty) && (
                          <p className="session-instruction">{instruction.detail.text}</p>
                        )}
                      <DeliveredNote event={instruction} />
                      <SentNote event={instruction} tool={session.tool} />
                      <UndeliveredNote
                        event={instruction}
                        selected={selected}
                        send={send}
                        held={held}
                      />
                      {listed && (
                        <StepList
                          steps={episodeSteps}
                          started={episode.started}
                          tool={stepTool(session.tool)}
                          events={stepped}
                          halt={ofPlan}
                          provenanceLabel={provenanceLabel}
                          details={(step, own) => (
                            <StepDetails
                              step={step}
                              events={own}
                              selected={selected}
                              send={send}
                              quoted={quotedReply}
                            />
                          )}
                          renderEvent={renderEvent}
                          extra={extra}
                        />
                      )}
                      {listed && rawFold}
                      {(tail.length > 0 || inside.some(cutsTail)) && (
                        <CutRows
                          events={tail}
                          breaks={inside.filter(cutsTail).map(gapBreak)}
                          started={episode.started}
                          risk={risk}
                          after={lastAt === undefined ? null : offset(lastAt - episode.started)}
                        />
                      )}
                      {!listed && rawFold}
                    </Fragment>
                  );
                })}
              </Fold>
            );
          })}
          {/* Nothing begins after it; without an episode the rows above have it among them. */}
          {trailing.length > 0 &&
            (episodes.length > 0 || !(others.length + early.length || lone)) && (
              <ol className="lm-steps">{trailing.map(gapRow)}</ol>
            )}
        </>
      )}
      {session.process?.state === "failed" && session.process.error && (
        <ol className="lm-steps">
          <FailedRow
            session={session}
            started={all ? session.started : (episodes.at(-1)?.started ?? session.started)}
          />
        </ol>
      )}
      {arrived > 0 && (
        <button
          type="button"
          className="session-timeline-new"
          onClick={() => {
            toBottom();
            setAway(null);
          }}
        >
          {t("session.newRows", { count: arrived })}
        </button>
      )}
      {lostRow && <ol className="lm-steps">{lostRow}</ol>}
    </div>
  );
}

export function Timeline(props: ComponentProps<typeof TimelineRows>) {
  return (
    <Requests.Provider value={props.selected.approvals}>
      <TimelineRows {...props} />
    </Requests.Provider>
  );
}
