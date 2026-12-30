// What was known of a project at a moment (docs/canvas-timeline.md section 6): its steps by their times
// and by the changes the plan keeps, who was there, and what the person was asked. The scene of now, an
// earlier one and the ends of the past are all worked out of it.
import type { AppEvent, AppRequest, Call, CallId } from "../../shared/app.ts";
import type { Plan, PlanChange, PlanOp } from "../../shared/plan.ts";
import { endedCalls } from "../lite/model.ts";
import { inOrder } from "../lite/map/shape.ts";
import { endOf, endsOf, onceOf, type Timeline } from "../pro/timeline/calc/index.ts";
import type { Place } from "../state/far.ts";
import { byStep, cameAt, MINUTE, type Known, type KnownStep, type Wait } from "./forecast.ts";

/** What the host said of a project. */
export interface Told {
  project: string;
  plan: Plan | null;
  /** The conversations of the project. */
  calls: readonly Call[];
  /** Where those of paired computers are. Absent for a project that none of them has. */
  places?: Readonly<Record<CallId, Place>>;
  /** Its open requests, the oldest first. */
  requests: readonly AppRequest[];
  /** In the order of time: every event, or only the waits. */
  events: readonly AppEvent[];
  /** Whether `events` are all of them. Of the waits alone nobody can say what was done last. */
  whole: boolean;
  /** `plan.changes`, the newest first, or nothing when nobody asked for them. */
  changes: readonly PlanChange[];
}

/** Where a conversation is, for what is drawn of it: nothing for one of this computer. */
export const placed = ({ places }: Pick<Told, "places">, call: CallId): { place?: Place } => {
  const place = places?.[call];
  return place ? { place } : {};
};

/** The events that say that the person was asked. */
export const waitEvents = onceOf((events: readonly AppEvent[]) =>
  events.filter(({ kind }) => kind === "wait"),
);

/** The times in which the person was asked, by the events. */
export const waitsOf = ({ events, calls }: Pick<Told, "events" | "calls">): Wait[] => {
  const ends = endsOf(calls);
  return waitEvents(events).map((event) => ({
    ...{ id: String(event.id), call: event.call, step: event.step },
    ...{ from: event.at, to: endOf(event, ends) },
  }));
};

/**
 * The events up to a moment as they stood then: what ended later went on, and nobody knew how it
 * would end.
 */
export function eventsAt(
  { events, calls }: Pick<Timeline, "events" | "calls">,
  at: number,
): AppEvent[] {
  const ends = endsOf(calls);
  return events
    .filter((event) => event.at <= at)
    .map((event) =>
      event.until !== null && endOf(event, ends) > at ? { ...event, until: null, ok: null } : event,
    );
}

// ---- the steps -------------------------------------------------------------------------------

/** The reports that say that a conversation works on a step. */
const WORKS: ReadonlySet<PlanOp> = new Set(["start", "now", "task_done", "done", "reopen"]);

/** The changes of each step, the oldest first. */
const changesOf = onceOf((changes: readonly PlanChange[]) => {
  const all = new Map<string, PlanChange[]>();
  for (const change of changes.toReversed()) {
    if (change.step === null) continue;
    const known = all.get(change.step);
    if (known) known.push(change);
    else all.set(change.step, [change]);
  }
  return all;
});

/**
 * When a step was done, as far as it was so at the moment: undefined when it was not, null when nobody
 * saw it end. The step keeps its last end alone. That it was done before, and taken up again or set back
 * by an undo, is in the changes.
 */
function doneAt(
  { state, ended }: KnownStep,
  changes: readonly PlanChange[],
  at: number,
): number | null | undefined {
  let done: number | null | undefined;
  // Work whose beginning is still in the changes would have its end there too.
  let isKept = false;
  for (const { op, at: when } of changes) {
    if (op === "start" || op === "now") isKept = true;
    if (op !== "done" && op !== "reopen" && op !== "undo") continue;
    if (when > at) {
      if (op === "done") return undefined;
      return done ?? (op === "undo" && isKept ? undefined : null);
    }
    // Finished twice: the first end stays (docs/desktop.md 8.3).
    done = op === "done" ? (done ?? when) : undefined;
  }
  if (done !== undefined) return done;
  if (state !== "done" || (ended !== null && ended > at)) return undefined;
  return ended;
}

/**
 * Where a step stood between two undos: the reports up to the moment since the last one that set it
 * back, and when that was, as long as nobody took it up again. What the step itself says of its work is
 * that of now, and the next undo took it back (`isPassed`).
 */
function turnAt({ undone = null }: KnownStep, changes: readonly PlanChange[], at: number) {
  const known = changes.filter((change) => change.at <= at);
  const back = known.findLastIndex(({ op }) => op === "undo");
  const works = known.slice(back + 1).filter(({ op }) => WORKS.has(op));
  // The oldest changes are not kept for ever.
  const last = known[back]?.at ?? (undone !== null && undone <= at ? undone : null);
  return {
    works,
    undone: works.length > 0 ? null : last,
    isPassed: changes.some(({ op, at: when }) => op === "undo" && when > at),
  };
}

/**
 * The steps as they were. One that was added later is absent. The parts of a step that was split stand
 * for it before the split: the plan does not keep the step they were made of. The name of a step, its
 * size, what it comes after and what it is expected to take are those of now for the same reason.
 */
function stepsAt(plan: Plan, changes: readonly PlanChange[], at: number): KnownStep[] {
  return inOrder(plan.steps).flatMap((step): KnownStep[] => {
    const { reason, started, owners } = step;
    const own = changesOf(changes).get(step.id) ?? [];
    // A later reason takes the place of the one it was added with.
    const added = own.find(({ op }) => op === "add");
    const came = added?.at ?? cameAt(step, plan.created);
    const isPart = reason?.kind === "split";
    if (came > at && !isPart) return [];

    const why =
      reason && reason.at <= at
        ? reason
        : added && !isPart
          ? {
              ...{ kind: "added" as const, text: added.reason ?? "", at: added.at },
              conversation: added.conversation ?? "",
            }
          : null;
    const { works, undone, isPassed } = turnAt(step, own, at);
    const done = came > at ? undefined : doneAt(step, own, at);
    const first = works.find(({ op }) => op !== "done")?.at ?? null;
    const start = isPassed ? first : started !== null && started <= at ? started : null;
    // One without a start came as begun, or was finished in one report.
    const begun =
      undone === null &&
      (started !== null && !isPassed
        ? started <= at
        : first !== null || (step.state === "doing" && own.length === 0 && came <= at));
    const isDropped = step.state === "dropped" && (reason?.kind !== "dropped" || reason.at <= at);
    const state = isDropped ? "dropped" : done !== undefined ? "done" : begun ? "doing" : "todo";
    const named = works.flatMap(({ conversation }) => conversation ?? []);
    const by = isPassed ? [...new Set(named)] : owners.filter((owner) => named.includes(owner));
    // How far it was is not kept. One that nobody had begun was not begun.
    const part = done !== undefined ? 1 : begun ? null : 0;
    return [
      {
        ...step,
        ...{ state, part, now: null, share: null, reason: why, ended: done ?? null, undone },
        owners: part === 0 ? [] : by.length > 0 ? by : owners,
        started: start,
        tasks: step.tasks.map(({ name }) => ({ name, done: part === null ? null : part === 1 })),
      },
    ];
  });
}

// ---- who was there ---------------------------------------------------------------------------

/**
 * Since when each conversation that takes part in the plan is there. It takes part when it reported on
 * the plan or has a turn now: one whose turn is over and that never touched the plan is there for
 * something else. `Call.called` is the last call, so an earlier report counts too.
 */
export function joinedOf({ calls, changes }: Told, plan: Plan): { call: Call; at: number }[] {
  const named = new Set(
    plan.steps.flatMap(({ owners, by }) => [
      ...owners,
      ...(by.conversation ? [by.conversation] : []),
    ]),
  );
  return calls
    .filter(({ id, state }) => named.has(id) || state === "working" || state === "waiting")
    .map((call) => {
      const reports = changes.filter(({ conversation }) => conversation === call.id);
      const starts = plan.steps.flatMap(({ owners, started }) =>
        owners.length === 1 && owners[0] === call.id && started !== null ? [started] : [],
      );
      return { call, at: Math.min(call.called, ...reports.map(({ at }) => at), ...starts) };
    })
    .sort((a, b) => a.at - b.at);
}

export const isThere = ({ state, ended }: Call, at: number): boolean =>
  ended === null ? state !== "ended" : ended.at > at;

// ---- the whole -------------------------------------------------------------------------------

/** The plan asks for its start right after it was made. */
const ASKS_WITHIN = MINUTE;

/**
 * When the plan began: when the person let it start, else when it was made. The plan does not keep it,
 * so it is the end of the wait without a step that came with the plan and before its first step.
 * `Infinity` while it waits for that.
 */
export function beganAt(plan: Plan, waits: readonly Wait[]): { at: number; asked: Wait | null } {
  const { created } = plan;
  const first = Math.min(...plan.steps.map(({ started }) => started ?? Infinity));
  const asked = waits.find(
    ({ step, from, to }) =>
      step === null &&
      from >= created &&
      from - created <= ASKS_WITHIN &&
      (to === Infinity ? plan.state === "proposed" : to <= first),
  );
  if (plan.state === "proposed") return { at: Infinity, asked: asked ?? null };
  return { at: asked?.to ?? created, asked: asked ?? null };
}

/** What is known now: the plan as the host says it, and the requests that are open. */
export function knownNow(told: Told, plan: Plan, at: number): Known {
  const { calls, requests } = told;
  // The state of the project tells of a request before its event is read.
  const open = requests.flatMap(({ id, call, step, at: from, goesOn }): Wait[] =>
    step === null || goesOn ? [] : [{ id, call, step, from, to: Infinity }],
  );
  const start = requests.find(({ detail }) => detail.kind === "plan");
  return {
    at,
    steps: inOrder(plan.steps),
    created: plan.created,
    proposed: plan.state === "proposed" ? { request: start?.id ?? null } : null,
    calls: joinedOf(told, plan).flatMap(({ call }) => (isThere(call, at) ? [call.id] : [])),
    ended: endedCalls(calls),
    waits: byStep([...waitsOf(told), ...open]),
    open,
  };
}

/** What was known at each earlier moment. What all moments need is put in order once. */
export function knownThen(told: Told, plan: Plan): (at: number) => Known {
  const { calls, changes } = told;
  const waits = waitsOf(told);
  const joined = joinedOf(told, plan);
  const began = beganAt(plan, waits);
  const known = byStep(waits);
  const holding = [...known.values()].flat().sort((a, b) => a.from - b.from);
  return (at) => {
    return {
      at,
      steps: stepsAt(plan, changes, at),
      created: plan.created,
      proposed: at < began.at ? { request: began.asked?.id ?? null } : null,
      calls: joined.flatMap((one) => (one.at <= at && isThere(one.call, at) ? [one.call.id] : [])),
      ended: new Set(calls.flatMap((call) => (isThere(call, at) ? [] : [call.id]))),
      waits: known,
      open: holding.filter(({ from, to }) => from <= at && to > at),
    };
  };
}

/** Every moment at which something of what `knownThen` tells became another. */
export function turnsOf(told: Told, plan: Plan): number[] {
  const { calls, changes } = told;
  return [
    ...plan.steps.flatMap(({ started, ended, undone, reason }) => [
      ...[started, ended, undone ?? null, reason?.at ?? null],
    ]),
    ...changes.map(({ at }) => at),
    ...waitsOf(told).flatMap(({ step, from, to }) => (step === null ? [] : [from, to])),
    ...joinedOf(told, plan).map(({ at }) => at),
    ...calls.map(({ ended }) => ended?.at ?? null),
  ].filter((at): at is number => at !== null && at !== Infinity);
}
