// When the steps of a plan are expected to begin and to end (docs/canvas-timeline.md section 4). It is
// worked out of what is known at a moment and of nothing else, so an earlier moment has its end too.
import type { CallId } from "../../shared/app.ts";
import type { PlanStep } from "../../shared/plan.ts";
import { isStopped } from "../lite/model.ts";
import type { Expected, Forecast, StepLook } from "./types.ts";

export const MINUTE = 60_000;
/** A request is expected to be answered so long from now. */
const ANSWER_MS = MINUTE;

/** A step as it is known at a moment: how far an unfinished one was is not kept (section 6). */
export type KnownStep = Omit<PlanStep, "part" | "tasks"> & {
  part: number | null;
  tasks: readonly { name: string; done: boolean | null }[];
};

/** A time in which the person was asked. */
export interface Wait {
  id: string;
  call: CallId | null;
  step: string | null;
  from: number;
  /** `Infinity` while it is open. */
  to: number;
}

/** What is known at a moment. */
export interface Known {
  at: number;
  /** In the order of the plan. */
  steps: readonly KnownStep[];
  /** When the plan was made. */
  created: number;
  /** The plan waits for the person's start, with the request that asks for it when there is one. */
  proposed: { request: string | null } | null;
  /** The conversations that are there to work on it, the first called first. */
  calls: readonly CallId[];
  ended: ReadonlySet<CallId>;
  /** The waits at each step, in the order in which they began. Later ones may be among them. */
  waits: ReadonlyMap<string, readonly Wait[]>;
  /** Those that hold a step now. */
  open: readonly Wait[];
}

/** How a step is drawn (section 3). A step that is done or dropped waits for nobody. */
export function lookOf(
  step: Pick<KnownStep, "state" | "owners">,
  waits: boolean,
  ended: ReadonlySet<CallId>,
): StepLook {
  if (step.state === "done" || step.state === "dropped") return step.state;
  if (waits) return "waiting";
  return isStopped(step, ended) ? "stopped" : step.state;
}

/** When a step came into the plan. */
export const cameAt = ({ reason }: Pick<KnownStep, "reason">, created: number): number =>
  reason?.kind === "added" || reason?.kind === "split" ? reason.at : created;

/** How long somebody waited between two moments. Waits at the same time count once. */
export function waitedFor(waits: readonly Wait[], from: number, to: number): number {
  let all = 0;
  let reached = from;
  for (const wait of waits) {
    const end = Math.min(wait.to, to);
    if (end <= reached || wait.from >= to) continue;
    all += end - Math.max(wait.from, reached);
    reached = end;
  }
  return all;
}

const heldFor = ({ waits }: Known, step: string, from: number, to: number): number =>
  waitedFor(waits.get(step) ?? [], from, to);

/** The waits at each step. */
export function byStep(waits: readonly Wait[]): Map<string, Wait[]> {
  const all = new Map<string, Wait[]>();
  for (const wait of waits.toSorted((a, b) => a.from - b.from)) {
    if (wait.step === null) continue;
    const own = all.get(wait.step);
    if (own) own.push(wait);
    else all.set(wait.step, [wait]);
  }
  return all;
}

/**
 * The milliseconds a unit of size takes in this plan: the median of its steps that are done. One that
 * began and ended in the same report says nothing of it. Null when no step tells it.
 */
export function paceOf(known: Known): number | null {
  const paces = known.steps
    .flatMap(({ id, state, started, ended, size }) => {
      if (state !== "done" || started === null || ended === null) return [];
      const worked = ended - started - heldFor(known, id, started, ended);
      return worked > 0 ? [worked / size] : [];
    })
    .sort((a, b) => a - b);
  const middle = paces.length >> 1;
  if (paces.length === 0) return null;
  return paces.length % 2 === 1 ? paces[middle]! : (paces[middle - 1]! + paces[middle]!) / 2;
}

/**
 * The conversation that works on each feature: of those that are there the one that began a step of it
 * last, and of several on that step the first.
 */
function workersOf({ steps }: Known, there: ReadonlySet<CallId>): Map<string, CallId> {
  const workers = new Map<string, { call: CallId; at: number }>();
  for (const { feature, owners, started } of steps) {
    const call = owners.find((owner) => there.has(owner));
    const at = started ?? 0;
    if (call !== undefined && at >= (workers.get(feature)?.at ?? 0))
      workers.set(feature, { call, at });
  }
  return new Map([...workers].map(([feature, { call }]) => [feature, call]));
}

/** `Infinity` stands for a time nobody can say. */
const told = (at: number): number | null => (at === Infinity ? null : at);

/**
 * The end of the plan and of each step that is not done. With `answered` it is what it would be if
 * that request were answered now.
 */
export function forecast(known: Known, answered: string | null = null): Forecast {
  const { at, created, ended } = known;
  const pace = paceOf(known);
  const expected = ({ minutes, size }: KnownStep) =>
    typeof minutes === "number" ? minutes * MINUTE : pace === null ? Infinity : size * pace;
  const held = new Set(known.open.filter(({ id }) => id !== answered).map(({ step }) => step));
  const freed = new Set(known.open.map(({ step }) => step).filter((step) => !held.has(step)));

  const steps: Record<string, Expected> = {};
  const ends = new Map<string, number>();
  /** When each conversation is free, and the step it does until then. */
  const free = new Map<CallId | null, { at: number; step: string | null }>();
  for (const call of known.calls) free.set(call, { at, step: null });
  const put = (
    { id }: KnownStep,
    why: Expected["why"],
    [begin, end]: [number, number],
    call: CallId | null,
    behind: string | null = null,
  ) => {
    steps[id] = { why, begin: told(begin), end: told(end), call, behind };
    ends.set(id, end);
  };

  // What is being done or waits. Every conversation on it is busy until its end.
  const queue: KnownStep[] = [];
  let still: string | null = null;
  for (const step of known.steps) {
    const { id, owners, started } = step;
    const look = lookOf(step, held.has(id), ended);
    if (look === "done" || look === "dropped") continue;
    if (look === "todo" && !freed.has(id)) {
      queue.push(step);
      continue;
    }
    const here = owners.filter((owner) => !ended.has(owner));
    const call = here[0] ?? known.open.find((wait) => wait.step === id)?.call ?? null;
    // A step that came as begun has no start: it began before it was told of.
    const began = started ?? (step.state === "doing" ? cameAt(step, created) : at);
    const waited = heldFor(known, id, began, at);
    if (look === "stopped") {
      put(step, "stopped", [began, Infinity], null);
      still ??= id;
      continue;
    }
    if (look === "waiting") {
      const left = Math.max(0, expected(step) - Math.max(0, at - began - waited));
      put(step, "waiting", [at + ANSWER_MS, at + ANSWER_MS + left], call);
    } else {
      const due = began + expected(step) + waited;
      put(step, due < at ? "over" : "doing", [began, Math.max(due, at)], call);
    }
    for (const one of here.length > 0 ? here : call === null ? [] : [call]) {
      const end = ends.get(id)!;
      if (end >= (free.get(one)?.at ?? -Infinity)) free.set(one, { at: end, step: id });
    }
  }

  // What is to do. The step that can begin first is the next, of several the first in the plan. The
  // steps follow each other where no conversation is there.
  const start =
    known.proposed && (answered === null || known.proposed.request !== answered)
      ? at + ANSWER_MS
      : at;
  if (free.size === 0) free.set(null, { at, step: null });
  const workers: Map<string, CallId | null> = workersOf(
    known,
    new Set(free.keys() as Iterable<CallId>),
  );
  const open = new Set(queue.map(({ id }) => id));
  while (open.size > 0) {
    const [first] = [...free].reduce((best, one) => (one[1].at < best[1].at ? one : best));
    let next: {
      step: KnownStep;
      begin: number;
      call: CallId | null;
      behind: string | null;
    } | null = null;
    for (const step of queue) {
      if (!open.has(step.id) || step.after.some((id) => open.has(id))) continue;
      const call = workers.has(step.feature) ? workers.get(step.feature)! : first;
      const turn = free.get(call)!;
      let begin = Math.max(start, turn.at);
      let behind = turn.step !== null && turn.at >= start ? turn.step : null;
      for (const id of step.after) {
        const end = ends.get(id);
        if (end === undefined || end < begin) continue;
        [begin, behind] = [end, id];
      }
      if (next === null || begin < next.begin) next = { step, begin, call, behind };
    }
    // The host lets no steps wait for each other in a circle. If it did, nobody could say their end.
    if (next === null) {
      for (const step of queue)
        if (open.has(step.id)) put(step, "todo", [Infinity, Infinity], null);
      break;
    }
    const { step, begin, call, behind } = next;
    const end = begin + expected(step);
    put(step, "todo", [begin, end], call, behind);
    workers.set(step.feature, call);
    free.set(call, { at: end, step: step.id });
    open.delete(step.id);
  }
  const silent = known.steps.find(
    (one) => ends.get(one.id) === Infinity && expected(one) === Infinity,
  );
  return { ...endOf(known, ends, still, silent?.id ?? null), steps };
}

/** The latest end of all, or why there is none: `still` stands still, `silent` says nothing of its time. */
function endOf(
  { steps }: Known,
  ends: ReadonlyMap<string, number>,
  still: string | null,
  silent: string | null,
): Omit<Forecast, "steps"> {
  const count = steps.filter(({ state }) => state !== "dropped");
  const estimate = count.some(({ state }) => state !== "done");
  const none = (why: "stopped" | "unknown" | "empty", step: string | null = null) => ({
    ...{ at: null, none: { why, step }, estimate, last: null },
  });
  if (count.length === 0) return none("empty");
  if (still !== null) return none("stopped", still);
  let last: { at: number; step: string } | null = null;
  for (const { id, ended } of count) {
    const at = ends.get(id) ?? ended;
    if (at === Infinity) return none("unknown", silent ?? id);
    if (at !== null && (last === null || at > last.at)) last = { at, step: id };
  }
  // Every step came as done, and nobody saw when.
  if (last === null) return none("unknown");
  return { at: last.at, none: null, estimate, last: last.step };
}
