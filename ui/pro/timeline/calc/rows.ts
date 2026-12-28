// The heads and places of the tracks on screen (docs/desktop.md section 12.5), now or at an earlier
// time (12.9): what waits first, then what runs, what was ahead then, and what ended last.
import type { Coded } from "../../../../shared/journal.ts";
import type { PlanStep } from "../../../../shared/plan.ts";
import { clipAt, type Clip } from "./clips.ts";
import {
  endOf,
  endsOf,
  eventIndex,
  firstIndex,
  isLost,
  taskOf,
  trackKeyOf,
  whoOf,
  type Ends,
  type TrackKind,
  type Who,
} from "./events.ts";
import { eventOf, onceOf, trackOf, type Lane, type Timeline, type Track } from "./model.ts";

/**
 * `stopped`: the step is in progress and every conversation that worked on it has ended (section
 * 14.2). `ahead`: it had not begun at the moment that is shown.
 */
export type RowState = "waits" | "runs" | "stopped" | "ended" | "ahead";

/** A lane and where it stands in its track, in pixels. */
export interface RowLane {
  who: Who;
  /** Null for an owner of the step of whom no event is known. */
  lane: Lane | null;
  top: number;
  height: number;
}

/** One track as it stands on screen. */
export interface TrackRow {
  key: string;
  kind: TrackKind;
  id: string;
  /**
   * The step's name, the text of the instruction or the title of the conversation. Null for the
   * person's own edits, which the catalog names, and for what nothing names yet.
   */
  name: string | Coded | null;
  /** The agents in it, each once, in the order of the lanes. */
  who: readonly Who[];
  state: RowState;
  /** Somebody is at work on it now. A step that is in progress runs between two turns too. */
  works: boolean;
  /** Since when it waits, or does what it does now. The head shows the minutes since then. */
  since: number | null;
  /** When the task began, null when that is not known. */
  began: number | null;
  ended: number | null;
  /** It ended and its work was merged: the head says that it is on main. */
  merged: boolean;
  /** It ended as an instruction that the agent did not finish (section 8.7): the head says so. */
  cut: boolean;
  /** Its work was started in LEMON (section 12.10). */
  started: boolean;
  chosen: boolean;
  /** From the top of the first track, in pixels. */
  top: number;
  height: number;
  lanes: readonly RowLane[];
  /** What is drawn over all lanes. */
  whole: RowLane | null;
}

export interface RowsAt {
  now: number;
  /** An earlier time (section 12.9), null for now. */
  at?: number | null;
  /** The key of the track that is chosen. */
  chosen?: string | null;
}

// The sizes of the drafts, in pixels.
const ONE = { row: 36, top: 5, height: 26 };
const MANY = { top: 4, height: 21, gap: 2 };

/** What has stopped stands still, also in its place among the running ones. */
const ORDER: Readonly<Record<RowState, number>> = {
  waits: 0,
  runs: 1,
  stopped: 1,
  ahead: 2,
  ended: 3,
};

interface Task {
  key: string;
  kind: TrackKind;
  id: string;
  step: PlanStep | null;
  /** Null for a step that somebody took up and of which no event is known yet. */
  track: Track | null;
}

const tasksOf = onceOf(({ tracks, plan }: Pick<Timeline, "tracks" | "plan">): Task[] => {
  const steps = new Map(plan?.steps.map((step) => [step.id, step]));
  const known = new Set(tracks.map((track) => track.key));
  return [
    ...tracks.map((track) => {
      const { key, kind, id } = track;
      return { key, kind, id, step: kind === "step" ? (steps.get(id) ?? null) : null, track };
    }),
    // The plan gave a step as done in which nothing happened: there is nothing to draw.
    ...[...steps.values()]
      .filter(
        ({ id, owners, state }) =>
          owners.length > 0 && state !== "done" && !known.has(`step:${id}`),
      )
      .map((step) => ({
        ...{ key: `step:${step.id}`, kind: "step" as const, id: step.id, step },
        track: null,
      })),
  ];
});

/** What a row says of its task at any time. A project of two weeks has a thousand of them. */
const headsOf = onceOf((model: Timeline) => {
  const here = new Set(model.calls.flatMap((call) => (call.origin === "app" ? [call.id] : [])));
  const isHere = (call: string | null | undefined) => call != null && here.has(call);
  return tasksOf(model).map(({ key, kind, id, step, track }) => {
    const lanes: { who: Who; lane: Lane | null }[] =
      track?.lanes.map((lane) => ({ who: lane.who, lane })) ?? [];
    for (const owner of step?.owners ?? []) {
      const who = whoOf({ actor: "other", call: owner });
      if (!lanes.some((lane) => lane.who === who)) lanes.push({ who, lane: null });
    }
    // All work in a copy stands on the track of its first instruction.
    const prompt = kind === "prompt" ? eventOf(model, Number(id)) : null;
    return {
      ...{ key, kind, id },
      name: nameOf(model, kind, id, step, track),
      cutAt: (prompt?.whole === undefined ? prompt?.stopped : prompt.whole) ?? null,
      who: lanes.map((lane) => lane.who),
      started:
        (step?.owners.some(isHere) ?? false) ||
        lanes.some(({ lane }) => isHere(lane?.events[0]?.call)),
      ...placed(lanes, track?.whole ?? null),
    };
  });
});

/** The answer for the last earlier time: the tracks and the status bar ask for the same one. */
let known: { model: Timeline; at: number; states: readonly State[] } | null = null;

/** What each task of `tasksOf` did at `at`, or does now. */
function statesAt(model: Timeline, now: number, at: number | null): readonly State[] {
  if (at !== null && known?.model === model && known.at === at) return known.states;
  const ends = endsOf(model.calls);
  const steps = new Set(model.plan?.steps.map(({ id }) => id));
  const active = at === null ? activeOf(model, steps) : heldAt(model, at);
  const states = tasksOf(model).map(({ key, step, track }) =>
    stateOf(track, step, at, now, active.has(key), ends),
  );
  if (at !== null) known = { model, at, states };
  return states;
}

/** How many tasks wait or go on: those rows of `rowsOf`, without the work of placing them. */
export function goingAt(model: Timeline, { now, at = null }: Omit<RowsAt, "chosen">): number {
  return statesAt(model, now, at).filter(({ state }) => state === "waits" || state === "runs")
    .length;
}

/** Every track in the order of the screen, with its place. */
export function rowsOf(model: Timeline, { now, at = null, chosen = null }: RowsAt): TrackRow[] {
  const states = statesAt(model, now, at);
  const rows = headsOf(model).map(({ cutAt, ...head }, i): TrackRow => {
    const did = states[i]!;
    return {
      ...head,
      ...did,
      cut: cutAt !== null && did.state === "ended" && (at === null || cutAt <= at),
      chosen: head.key === chosen,
      top: 0,
    };
  });
  rows.sort(inOrder);
  let top = 0;
  for (const row of rows) {
    row.top = top;
    top += row.height;
  }
  return rows;
}

/**
 * What waits longest first, then what runs, what was ahead, and what ended last. The work that was
 * started in LEMON comes first and the newest of it on top: the person has just begun it here. The
 * rest has its oldest task first, so that a row keeps its place while its agent goes from one kind
 * of work to the next, and one that was ahead comes to stand below those that run.
 */
function inOrder(a: TrackRow, b: TrackRow): number {
  const by =
    a.state === "waits"
      ? (a.since ?? 0) - (b.since ?? 0)
      : a.state === "ended"
        ? (b.ended ?? 0) - (a.ended ?? 0)
        : a.started !== b.started
          ? Number(b.started) - Number(a.started)
          : ((a.began ?? Infinity) - (b.began ?? Infinity)) * (a.started ? -1 : 1);
  // Two tasks without a known beginning give NaN and stand by their keys.
  return ORDER[a.state] - ORDER[b.state] || by || (a.key < b.key ? -1 : 1);
}

/** The tracks that conversations with a turn in progress work on: those of their last events. */
function activeOf(model: Timeline, steps: ReadonlySet<string>): Set<string> {
  const left = new Set(
    model.calls
      .filter((call) => call.state === "working" || call.state === "waiting")
      .map((call) => call.id),
  );
  const keys = new Set<string>();
  for (let i = model.events.length - 1; i >= 0 && left.size > 0; i--) {
    const event = model.events[i]!;
    if (event.call === null || !left.has(event.call) || isLost(event)) continue;
    const key = trackKeyOf(event, steps);
    if (key === null) continue;
    keys.add(key);
    left.delete(event.call);
  }
  return keys;
}

/**
 * What each conversation worked on, and from when: one entry for each change, in the order of time.
 * Null from the end of a turn to the next words of the person, before which nothing else came.
 */
const turnsOf = onceOf((model: Timeline) => {
  const steps = new Set(model.plan?.steps.map(({ id }) => id));
  const over = endsOf(model.calls);
  const turns = new Map<string, { entries: { at: number; key: string | null }[]; end: number }>();
  for (const event of model.events) {
    const key = event.call === null || isLost(event) ? null : trackKeyOf(event, steps);
    if (key === null) continue;
    const known = turns.get(event.call!) ?? { entries: [], end: -Infinity };
    turns.set(event.call!, known);
    if (event.kind === "prompt" && known.entries.length > 0 && known.end < event.at)
      known.entries.push({ at: known.end, key: null });
    if (known.entries.at(-1)?.key !== key) known.entries.push({ at: event.at, key });
    known.end = Math.max(known.end, endOf(event, over));
  }
  return turns;
});

/** The tracks that conversations worked on at an earlier time: those of their last events then. */
function heldAt(model: Timeline, at: number): Set<string> {
  const keys = new Set<string>();
  for (const { entries } of turnsOf(model).values()) {
    const last = entries[firstIndex(entries.length, (i) => entries[i]!.at > at) - 1];
    if (last && last.key !== null) keys.add(last.key);
  }
  return keys;
}

/** What a task is called, by the key of its track: the `name` of its row. */
export function titleOf(model: Timeline, key: string): string | Coded | null {
  const { kind, id } = taskOf(key);
  const step = kind === "step" ? (model.plan?.steps.find((one) => one.id === id) ?? null) : null;
  return nameOf(model, kind, id, step, trackOf(model, key));
}

function nameOf(
  model: Timeline,
  kind: TrackKind,
  id: string,
  step: PlanStep | null,
  track: Track | null,
): string | Coded | null {
  if (step) return step.name;
  const prompt = kind === "prompt" ? eventOf(model, Number(id)) : null;
  if (prompt) return prompt.text;
  // An instruction older than what was read is named by its conversation.
  const call = kind === "call" ? id : (track?.lanes[0]?.events[0]?.call ?? null);
  return kind === "own" ? null : (model.calls.find((known) => known.id === call)?.title ?? null);
}

type State = Pick<TrackRow, "state" | "works" | "since" | "began" | "ended" | "merged">;

function stateOf(
  track: Track | null,
  step: PlanStep | null,
  at: number | null,
  now: number,
  active: boolean,
  ends: Ends,
): State {
  const moment = at ?? now;
  const first = Math.min(track?.first ?? Infinity, step?.started ?? Infinity);
  const began = first === Infinity ? null : first;
  const none = { works: false, since: null, began, ended: null, merged: false };
  if (began === null ? at !== null : began > moment) return { ...none, state: "ahead" };

  const lanes = track ? [...track.lanes, ...(track.whole ? [track.whole] : [])] : [];
  const waits = Math.min(...lanes.map((lane) => waitingSince(lane, moment, ends)));
  if (waits < Infinity) return { ...none, state: "waits", since: waits };

  const last = track?.last ?? step?.started ?? null;
  const over = step?.ended ?? (step?.state === "dropped" ? last : null);
  const works = lanes.some((lane) => clipAt(lane.clips, moment) !== null);
  if (step && !works && (over ?? Infinity) > moment && isLeft(step, moment, ends))
    return { ...none, state: "stopped", ended: last === null ? null : Math.min(last, moment) };
  // A step goes on until its plan calls it done, also while its conversation works on another one.
  const goesOn = over === null && step?.state === "doing";
  // An instruction does not: the step tells what its conversation works on now.
  const held = active || step !== null || track?.kind === "own";
  const atWork = at === null && over === null && (active || last === Infinity);
  const runs =
    goesOn || (at === null ? atWork : (over ?? last ?? Infinity) > moment && (held || works));
  if (runs)
    return {
      ...none,
      ...{ state: "runs", works: atWork, since: doingSince(lanes, moment) ?? began },
    };
  const ended = over ?? (last === null || last <= moment ? last : lastEventAt(lanes, moment));
  return { ...none, state: "ended", ended, merged: track !== null && mergedBy(track, moment) };
}

/** When the last event of the lanes up to `at` came. */
const lastEventAt = (lanes: readonly Lane[], at: number): number =>
  Math.max(
    ...lanes.map(
      ({ events }) => events[firstIndex(events.length, (i) => events[i]!.at > at) - 1]?.at ?? 0,
    ),
  );

/** Whether all who worked on a step that is in progress had left at `at`. */
const isLeft = ({ state, owners }: PlanStep, at: number, ends: Ends): boolean =>
  state !== "todo" &&
  owners.length > 0 &&
  owners.every((owner) => (ends.get(owner) ?? Infinity) <= at);

/** When the request began that waits in the lane at `at`, `Infinity` without one. */
function waitingSince(lane: Lane, at: number, ends: Ends): number {
  const clip = clipAt(lane.clips, at);
  if (clip?.kind !== "wait") return Infinity;
  // A request that was answered shortly before is in the same clip and does not count.
  for (let i = eventIndex(lane.events, clip.from); i < lane.events.length; i++) {
    const event = lane.events[i]!;
    if (event.at > at) break;
    if (event.kind === "wait" && endOf(event, ends) > at) return event.at;
  }
  return Infinity;
}

/** Since when the lanes do what they do at `at`: the oldest clip there, else the last before it. */
function doingSince(lanes: readonly Lane[], at: number): number | null {
  const going = lanes.flatMap((lane) => clipAt(lane.clips, at)?.from ?? []);
  if (going.length > 0) return Math.min(...going);
  const past = lanes.flatMap((lane) => lastBefore(lane.clips, at)?.from ?? []);
  return past.length > 0 ? Math.max(...past) : null;
}

const lastBefore = (clips: readonly Clip[], at: number): Clip | null =>
  clips[firstIndex(clips.length, (i) => clips[i]!.from > at) - 1] ?? null;

const mergesOf = onceOf(({ lanes, whole }: Track) =>
  [...lanes, ...(whole ? [whole] : [])].flatMap(({ clips }) =>
    clips.filter(({ kind }) => kind === "merge"),
  ),
);

/** Whether the last merge before `at` went well. */
function mergedBy(track: Track, at: number): boolean {
  let last: Clip | null = null;
  for (const clip of mergesOf(track))
    if (clip.to <= at && (!last || clip.to > last.to)) last = clip;
  return last?.ok === true;
}

/** The heights of the drafts: one agent has a line of 26 px, several have lines of 21 px. */
function placed(
  lanes: readonly { who: Who; lane: Lane | null }[],
  whole: Lane | null,
): Pick<TrackRow, "height" | "lanes" | "whole"> {
  const single = { top: ONE.top, height: ONE.height };
  if (lanes.length < 2)
    return {
      height: ONE.row,
      lanes: lanes.map((lane) => ({ ...lane, ...single })),
      whole: whole && { who: whole.who, lane: whole, ...single },
    };
  const step = MANY.height + MANY.gap;
  const height = lanes.length * step - MANY.gap;
  return {
    height: height + 2 * MANY.top,
    lanes: lanes.map((lane, i) => ({ ...lane, top: MANY.top + i * step, height: MANY.height })),
    whole: whole && { who: whole.who, lane: whole, top: MANY.top, height },
  };
}
