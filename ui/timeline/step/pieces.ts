// What a step holds, as pieces of time (docs/canvas-timeline.md section 13, SPEC.md 8.6): the files
// that were read and changed, the checks and the words of its agents. Pure: no React, no DOM.
import type { AppEvent, Call, CallId } from "../../../shared/app.ts";
import { clipKindOf, endOf, endsOf, isCheck } from "../../pro/timeline/calc/index.ts";
import { NEIGHBOUR_MS } from "../../pro/timeline/calc/events.ts";
import { MINUTE, waitedFor } from "../../scene/forecast.ts";
import { eventsAt } from "../../scene/then.ts";
import type { SceneClip } from "../../scene/clips.ts";
import type { SceneStep } from "../../scene/types.ts";

export interface Counts {
  added: number;
  removed: number;
}

/** A file that one conversation read or changed without a pause. */
export interface FilePiece {
  /** Its first event and the file. */
  id: string;
  file: string;
  call: CallId | null;
  from: number;
  to: number;
  /** Null where nobody can say, as for a file that was only read. */
  lines: Counts | null;
}

export interface CheckPiece {
  id: number;
  from: number;
  to: number;
  /** Null while it runs, and where nobody can say. */
  ok: boolean | null;
  running: boolean;
  tests: { passed: number; total: number } | null;
}

/**
 * The events as they were known at a moment. What went on then had no result yet: neither how a check
 * ended nor how many lines an edit changed.
 */
export function knownAt(
  events: readonly AppEvent[],
  calls: readonly Call[],
  at: number | null,
): readonly AppEvent[] {
  if (at === null) return events;
  const known = new Map(events.map((event) => [event.id, event]));
  return eventsAt({ events, calls }, at).map((event) =>
    known.get(event.id)!.until !== null && event.until === null
      ? { ...event, tests: null, lines: null }
      : event,
  );
}

/** Whether it changed files: an edit that failed or was not let through did not. */
const isEdit = ({ kind, ok, denied }: AppEvent): boolean =>
  kind === "edit" && ok !== false && !denied;

/**
 * When the work of each event ended. As in the tracks of the workbench a file that is read or changed
 * lasts until its conversation does the next thing, when that is within 90 s: the agent works on it
 * and the event itself takes no time.
 */
function reachesOf(events: readonly AppEvent[], calls: readonly Call[], now: number) {
  const ends = endsOf(calls);
  /** The moment each conversation did something next, and the one after that. */
  const next = new Map<CallId | null, { at: number; after: number | null }>();
  const reaches = new Map<number, number>();
  for (const event of events.toReversed()) {
    const end = Math.max(event.at, Math.min(endOf(event, ends), now));
    const known = next.get(event.call) ?? null;
    // Of several at one moment each lasts until the next moment.
    const after = known && known.at === event.at ? known.after : (known?.at ?? null);
    const isNear = after !== null && after > end && after - end <= NEIGHBOUR_MS;
    reaches.set(event.id, isNear ? after : end);
    if (clipKindOf(event) !== null) next.set(event.call, { at: event.at, after });
  }
  return reaches;
}

/** The files of the events of one kind. A file that is taken up again within 90 s goes on. */
export function filesOf(
  events: readonly AppEvent[],
  calls: readonly Call[],
  kind: "read" | "edit",
  now: number,
): FilePiece[] {
  const reaches = reachesOf(events, calls, now);
  const pieces: FilePiece[] = [];
  /** The last piece of each conversation and file. */
  const last = new Map<string, FilePiece>();
  for (const event of events) {
    if (kind === "edit" ? !isEdit(event) : event.kind !== "read" || event.denied) continue;
    const to = reaches.get(event.id)!;
    // The lines are those of the whole event: which of several files has them is not said.
    const lines = event.files.length === 1 ? event.lines : null;
    for (const file of event.files) {
      const key = `${event.call} ${file}`;
      const before = last.get(key);
      if (before && event.at - before.to <= NEIGHBOUR_MS) {
        before.to = Math.max(before.to, to);
        before.lines = before.lines && lines && sumOf([before.lines, lines]);
        continue;
      }
      const piece = {
        ...{ id: `${event.id}:${file}`, file, call: event.call, from: event.at, to, lines },
      };
      last.set(key, piece);
      pieces.push(piece);
    }
  }
  return pieces;
}

const sumOf = (all: readonly Counts[]): Counts => ({
  added: all.reduce((sum, { added }) => sum + added, 0),
  removed: all.reduce((sum, { removed }) => sum + removed, 0),
});

/** The checks that ran, in the order in which they began. */
export function checksOf(
  events: readonly AppEvent[],
  calls: readonly Call[],
  now: number,
): CheckPiece[] {
  const ends = endsOf(calls);
  return events.filter(isCheck).map((event) => {
    const { id, at: from, ok, tests } = event;
    const end = endOf(event, ends);
    const to = Math.max(from, Math.min(end, now));
    return { id, from, to, ok, running: event.until === null && end >= now, tests };
  });
}

export const wordsOf = (events: readonly AppEvent[]): readonly AppEvent[] =>
  events.filter(({ kind }) => kind === "message");

export interface Sums extends Counts {
  files: number;
  checks: number;
  /** How the last check that ended did. Null when none did, or nobody can say. */
  passed: boolean | null;
}

/** How much a step did: its files, its lines and its checks. */
export function sumsOf(events: readonly AppEvent[]): Sums {
  const edits = events.filter(isEdit);
  const checks = events.filter(isCheck);
  return {
    ...sumOf(edits.flatMap(({ lines }) => (lines ? [lines] : []))),
    files: new Set(edits.flatMap(({ files }) => files)).size,
    checks: checks.length,
    passed: checks.findLast(({ ok }) => ok !== null)?.ok ?? null,
  };
}

/** From the first thing that was done in a step to the last, or to now. */
export interface Span {
  from: number;
  to: number;
  /** It goes on. */
  open: boolean;
}

/** Null for a step in which nothing is known to have happened. */
export function spanOf(
  step: Pick<SceneStep, "look" | "started" | "ended">,
  clips: readonly Pick<SceneClip, "from" | "to">[],
  now: number,
): Span | null {
  const begins = clips.map(({ from }) => from);
  if (step.started !== null) begins.push(step.started);
  if (begins.length === 0) return null;
  const open = step.look === "doing" || step.look === "waiting";
  const ends = clips.map(({ to }) => to ?? now);
  if (step.ended !== null) ends.push(step.ended);
  const from = Math.min(...begins);
  return { from, to: Math.max(from, open ? now : Math.max(...ends, from)), open };
}

/** The time that is drawn: a minute before the step and two or three after it, six at the least. */
export function rangeOf({ from, to, open }: Span): { from: number; to: number } {
  const begin = from - MINUTE;
  return { from: begin, to: Math.max(to + (open ? 2 : 3) * MINUTE, begin + 6 * MINUTE) };
}

/** The minutes that were worked on a step: without the time in which it waited (section 4). */
export function workedMinutes(
  { started, ended }: Pick<SceneStep, "started" | "ended">,
  clips: readonly SceneClip[],
  until: number,
): number {
  if (started === null) return 0;
  const end = ended ?? until;
  const waits = clips
    .filter(({ kind }) => kind === "wait")
    .map(({ id, call, step, from, to }) => ({ id, call, step, from, to: to ?? Infinity }))
    .sort((a, b) => a.from - b.from);
  return Math.max(0, end - started - waitedFor(waits, started, end)) / MINUTE;
}

/**
 * The conversation the step is spoken of with: the one that did the last thing in it. One that is
 * still there goes before one that ended.
 */
export function speaksOf(
  step: Pick<SceneStep, "calls">,
  events: readonly Pick<AppEvent, "call">[],
  calls: readonly Call[],
): Call | null {
  const order = [...events.map(({ call }) => call).toReversed(), ...step.calls];
  const own = [...new Set(order)].flatMap((id) => calls.find((call) => call.id === id) ?? []);
  return own.find(({ ended }) => ended === null) ?? own[0] ?? null;
}
