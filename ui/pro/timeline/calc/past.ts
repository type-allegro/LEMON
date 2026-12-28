// The project as it was at an earlier time (docs/desktop.md section 12.9), told from the events up to
// that moment and the times of the plan. Nothing in the project changes. The playhead runs through a
// day of 50,000 events (section 17), so what the moments need of them is put in order once for a
// timeline, and each moment only looks it up.
import type { AppEvent, Call, CallId } from "../../../../shared/app.ts";
import type { PlanStep, PlanStepState } from "../../../../shared/plan.ts";
import {
  NEIGHBOUR_MS,
  clipKindOf,
  endOf,
  endsOf,
  eventIndex,
  firstIndex,
  isCheck,
  trackKeyOf,
  whoOf,
  type ClipKind,
  type Who,
} from "./events.ts";
import { onceOf, type Timeline } from "./model.ts";

/** A file somebody worked on. */
export interface FileAt {
  path: string;
  who: Who;
  call: CallId | null;
  subagent: string | null;
  kind: ClipKind;
  /** When this work on it began, and its last event before the moment. */
  since: number;
  at: number;
  /** It was going on then; else it was the last the conversation had done with a file. */
  going: boolean;
}

/** A step of the plan as it was. A step that was added later is absent. */
export interface StepAt {
  id: string;
  /** `waiting`: a request of its conversation was open. */
  state: PlanStepState | "waiting";
}

/** A file that changed after the moment, once, with its last change. */
export interface ChangedFile {
  path: string;
  at: number;
  /** `other` for the result of a copy, which LEMON applied. */
  who: Who;
  call: CallId | null;
  /** The track of that change, which is also the name of its set (`ChangeSet.task`). */
  task: string | null;
  /** The event of that change. */
  event: number;
}

export interface Past {
  at: number;
  files: FileAt[];
  /** The requests that were open, the oldest first. */
  waiting: AppEvent[];
  /** The last checks that had ended, null when there were none. */
  checks: AppEvent | null;
  steps: StepAt[];
  /** In the order of time. */
  changed: ChangedFile[];
  /** When a file changed next, null when none did. */
  next: number | null;
  /** The files that existed then are those of now without these, by the time each came… */
  notYet: ReadonlyMap<string, number>;
  /** …and with these, which were deleted since. */
  gone: readonly string[];
}

/** What every moment is told from beside the plan. */
type Told = Pick<Timeline, "events" | "calls">;

/** Everything the window shows of the moment `at`. */
export function pastAt(model: Timeline, at: number): Past {
  const after = eventIndex(model.events, at + 1);
  const waiting = waitingAt(model, at);
  return {
    at,
    files: filesAt(model, at, after),
    waiting,
    checks: checksAt(model, at),
    steps: stepsAt(model, at, waiting),
    ...changedAfter(model, after),
    ...existedAt(model, after),
  };
}

// ---- the copies ------------------------------------------------------------------------------

/** The conversations that work in a copy of the project. */
type Copies = ReadonlySet<CallId>;

const copiesOf = (calls: readonly Call[]): Copies =>
  new Set(calls.flatMap(({ id, run }) => (run === null ? [] : [id])));

/**
 * Whether what an event did is in the project. What is made in a copy counts from the moment its
 * result was applied, and never when the copy was thrown away (section 12.9). A merge that went well
 * was applied; before that the copies were only put together.
 */
const isInProject = ({ kind, ok, call }: AppEvent, copies: Copies): boolean =>
  kind === "merge" ? ok === true : !copies.has(call ?? "");

// ---- the requests and the checks -------------------------------------------------------------

const waitsOf = onceOf(({ events, calls }: Told) => {
  const over = endsOf(calls);
  let latest = -Infinity;
  return events.flatMap((event) => {
    if (event.kind !== "wait") return [];
    const end = endOf(event, over);
    latest = Math.max(latest, end);
    // `latest`: when the last of those up to this one ended.
    return [{ event, end, latest }];
  });
});

function waitingAt(model: Told, at: number): AppEvent[] {
  const all = waitsOf(model);
  const open: AppEvent[] = [];
  for (let i = firstIndex(all.length, (k) => all[k]!.event.at > at) - 1; i >= 0; i--) {
    const { event, end, latest } = all[i]!;
    if (latest <= at) break;
    if (end > at) open.push(event);
  }
  return open.reverse();
}

/** The checks of the project that have a result, in the order in which they ended. */
const checksOf = onceOf(({ events, calls }: Told) => {
  const over = endsOf(calls);
  const copies = copiesOf(calls);
  return events
    .filter((event) => isCheck(event) && event.ok !== null && !copies.has(event.call ?? ""))
    .map((event) => ({ event, end: endOf(event, over) }))
    .filter(({ end }) => end < Infinity)
    .sort((a, b) => a.end - b.end);
});

/**
 * The checks that had ended last at `at`; with `is` the last of those it accepts. What an agent ran
 * in its copy says nothing about the project; LEMON's own checks of a merged result do.
 */
export function checksAt(
  model: Told,
  at: number,
  is: (event: AppEvent) => boolean = () => true,
): AppEvent | null {
  const all = checksOf(model);
  for (let i = firstIndex(all.length, (k) => all[k]!.end > at) - 1; i >= 0; i--)
    if (is(all[i]!.event)) return all[i]!.event;
  return null;
}

// ---- who worked where ------------------------------------------------------------------------

/** What a conversation did that makes a clip. */
interface Work {
  event: AppEvent;
  kind: ClipKind;
  end: number;
  /** When the last of those up to this one ended. */
  latest: number;
  /** Since when it did the same without a pause. */
  since: number;
  /** The last one up to this that names files. */
  named: Work | null;
}

interface Worker {
  works: Work[];
  /** By instruction, where in the timeline its last event is. */
  lasts: Map<number, number>;
}

/** Each conversation. A sub-agent works beside the one that started it (section 7.10). */
const workersOf = onceOf(({ events, calls }: Told): Worker[] => {
  const over = endsOf(calls);
  const workers = new Map<string, Worker>();
  events.forEach((event, place) => {
    const by = event.call ?? whoOf(event);
    const key = event.subagent === null ? by : `${by} ${event.subagent}`;
    let worker = workers.get(key);
    if (!worker) workers.set(key, (worker = { works: [], lasts: new Map() }));
    if (event.call !== null && event.prompt !== null) worker.lasts.set(event.prompt, place);
    const kind = clipKindOf(event);
    if (kind === null) return;
    const last = worker.works.at(-1);
    const end = endOf(event, over);
    const goesOn = last?.kind === kind && event.at - last.end <= NEIGHBOUR_MS;
    const work: Work = {
      ...{ event, kind, end },
      latest: Math.max(last?.latest ?? -Infinity, end),
      since: goesOn ? last.since : event.at,
      named: last?.named ?? null,
    };
    if (event.files.length > 0) work.named = work;
    worker.works.push(work);
  });
  return [...workers.values()];
});

/**
 * The files each conversation worked on last, as long as it was at work: it did something just
 * then, or went on with the same instruction afterwards.
 */
function filesAt(model: Told, at: number, after: number): FileAt[] {
  const files: FileAt[] = [];
  for (const { works, lasts } of workersOf(model)) {
    const last = works[firstIndex(works.length, (i) => works[i]!.event.at > at) - 1];
    if (!last?.named) continue;
    const { event, kind, since, end } = last.named;
    const goesOn = event.prompt !== null && (lasts.get(event.prompt) ?? -1) >= after;
    if (!goesOn && last.latest + NEIGHBOUR_MS <= at) continue;
    const { call, subagent } = event;
    for (const path of new Set(event.files))
      files.push({
        ...{ path, who: whoOf(event), call, subagent, kind, since },
        ...{ at: event.at, going: end > at },
      });
  }
  return files.sort((a, b) => b.at - a.at || (a.path < b.path ? -1 : 1));
}

// ---- the plan --------------------------------------------------------------------------------

/** A result of several steps names none: it waits at the one its agents were on last (section 12.5). */
const waitsAt = (events: readonly AppEvent[], { step, call, prompt, at }: AppEvent) =>
  step !== null || call !== null || prompt === null
    ? step
    : events.findLast((one) => one.step !== null && one.prompt === prompt && one.at <= at)?.step;

function stepsAt({ plan, events }: Timeline, at: number, waiting: readonly AppEvent[]): StepAt[] {
  if (!plan || plan.created > at) return [];
  const waits = new Set(waiting.map((event) => waitsAt(events, event)));
  return plan.steps.flatMap((step) => {
    const { reason } = step;
    const came = reason?.kind === "added" || reason?.kind === "split" ? reason.at : plan.created;
    if (came > at) return [];
    const state = stateAt(step, at);
    return [{ id: step.id, state: waits.has(step.id) && state === "doing" ? "waiting" : state }];
  });
}

/** By the times of the step: the plan keeps no time for a step that was taken up again. */
function stateAt({ state, started, ended, reason }: PlanStep, at: number): PlanStepState {
  if (state === "dropped" && (reason?.kind !== "dropped" || reason.at <= at)) return "dropped";
  if (state === "done" && ended !== null && ended <= at) return "done";
  return started !== null && started <= at ? "doing" : "todo";
}

// ---- the files -------------------------------------------------------------------------------

/** What changes the files of the project. */
const CHANGES: ReadonlySet<AppEvent["kind"]> = new Set(["edit", "merge", "undo"]);

/** A file that an event names. */
interface Named {
  path: string;
  event: AppEvent;
  /** Where in the timeline the event is, and the one before it that names the file; -1 for none. */
  place: number;
  former: number;
}

/** The files each event names, in the order of time. */
function namedIn(events: readonly AppEvent[], of: (event: AppEvent) => readonly string[]): Named[] {
  const last = new Map<string, number>();
  return events.flatMap((event, place) =>
    of(event).map((path) => {
      const former = last.get(path) ?? -1;
      last.set(path, place);
      return { path, event, place, former };
    }),
  );
}

/** Of each file the first time it is named from `after` on. */
function firstsAfter(named: readonly Named[], after: number): Named[] {
  const out: Named[] = [];
  for (let i = firstIndex(named.length, (k) => named[k]!.place >= after); i < named.length; i++)
    if (named[i]!.former < after) out.push(named[i]!);
  return out;
}

type Existed = Pick<Past, "notYet" | "gone">;

/** `last`: the answer for the moments before the one at `next` and after the one before it. */
const madeOrDeleted = onceOf(({ events, calls }: Told) => {
  const copies = copiesOf(calls);
  const named = namedIn(events, (event) =>
    isInProject(event, copies) ? [...event.created, ...event.deleted] : [],
  );
  return { named, last: null as { next: number; existed: Existed } | null };
});

/**
 * The first time a file was made or deleted after the moment tells whether it was there. Between two
 * of these times it is the very same answer, so that what is made of it stays too.
 */
function existedAt(model: Told, after: number): Existed {
  const known = madeOrDeleted(model);
  const { named, last } = known;
  const next = firstIndex(named.length, (i) => named[i]!.place >= after);
  if (last?.next === next) return last.existed;
  const notYet = new Map<string, number>();
  const gone: string[] = [];
  for (const { path, event } of firstsAfter(named, after))
    if (event.created.includes(path)) notYet.set(path, event.at);
    else gone.push(path);
  known.last = { next, existed: { notYet, gone } };
  return known.last.existed;
}

/** Where in the timeline the files changed, and each file with its last change. */
const changesOf = onceOf(({ events, calls, plan }: Timeline) => {
  const copies = copiesOf(calls);
  const steps = new Set(plan?.steps.map((step) => step.id));
  const named = namedIn(events, (event) =>
    CHANGES.has(event.kind) && event.ok !== false && isInProject(event, copies) ? event.files : [],
  );
  const last = new Map(named.map(({ path }, i) => [path, i]));
  const lasts = named.filter(({ path }, i) => last.get(path) === i);
  return {
    named,
    places: lasts.map(({ place }) => place),
    files: lasts.map(({ path, event }): ChangedFile => ({
      ...{ path, at: event.at, who: whoOf(event), call: event.call },
      ...{ task: trackKeyOf(event, steps), event: event.id },
    })),
  };
});

function changedAfter(model: Timeline, after: number): Pick<Past, "changed" | "next"> {
  const { named, places, files } = changesOf(model);
  const next = named[firstIndex(named.length, (i) => named[i]!.place >= after)];
  return {
    changed: files.slice(firstIndex(places.length, (i) => places[i]! >= after)),
    next: next?.event.at ?? null,
  };
}
