// The project as both screens draw it now (docs/canvas-timeline.md sections 3 to 5). A pure function of
// what the host said and of the moment. `past.ts` draws an earlier one with the same hand.
import type { AppEvent, AppRequest, CallId } from "../../shared/app.ts";
import type { Feature, Plan, PlanChange } from "../../shared/plan.ts";
import { agentsOf } from "../lite/model.ts";
import { inOrder } from "../lite/map/shape.ts";
import { onceOf } from "../pro/timeline/calc/index.ts";
import { isAtLimit } from "../say/standing.ts";
import { cameAt, forecast, lookOf, MINUTE, type Known, type KnownStep } from "./forecast.ts";
import { knownNow, knownThen, placed, type Told } from "./then.ts";
import type {
  ChangedStep,
  End,
  PlanChanged,
  Scene,
  SceneCall,
  SceneFeature,
  SceneRequest,
  SceneStep,
  StepLook,
} from "./types.ts";

/** How long an added step is marked as new (SPEC.md chapter 5). */
export const NEW_MS = 4 * MINUTE;

/** A request before the plan says what waits for it. */
export type Asked = Omit<SceneRequest, "number" | "minutes" | "blocks">;

/** What a scene is drawn from beside what is known of the plan. */
export interface Moment {
  past: boolean;
  state: Plan["state"];
  calls: readonly Omit<SceneCall, "step">[];
  /** The oldest first. */
  asked: readonly Asked[];
  value: number | null;
  was: Plan["percent"]["was"];
  /** The percentage of a feature whose steps these are. */
  percentOf: (feature: Feature, looks: SceneFeature["looks"]) => number | null;
}

const LOOKS: readonly StepLook[] = ["todo", "doing", "waiting", "stopped", "done", "dropped"];
/** A step with one of these has a conversation. */
const WORKED: ReadonlySet<StepLook> = new Set(["doing", "waiting", "stopped", "done"]);

/** The last event of each conversation, of its sub-agents too. */
const lastOf = onceOf((events: readonly AppEvent[]) => {
  const last = new Map<CallId, AppEvent>();
  for (const event of events) if (event.call !== null) last.set(event.call, event);
  return last;
});

const askedNow = (request: AppRequest): Asked => ({
  ...{ id: request.id, at: request.at, title: request.title, step: request.step },
  ...{ call: request.call, agent: request.agent, holds: !request.goesOn, request },
});

/** The scene of now. */
export function sceneNow(told: Told, at: number): Scene {
  const { plan, calls, events, whole } = told;
  return drawn(told, at, plan && knownNow(told, plan, at), {
    past: false,
    state: plan?.state ?? "active",
    calls: calls.map((call) => ({
      ...{ id: call.id, agent: call.agent, title: call.title, state: call.state },
      ...{ ended: call.ended, does: whole ? (lastOf(events).get(call.id)?.kind ?? null) : null },
      limit: isAtLimit(call) ? call.limit.at : null,
      ...placed(told, call.id),
    })),
    asked: told.requests.map(askedNow),
    value: plan?.percent.value ?? null,
    was: plan?.percent.was ?? null,
    percentOf: (feature) => feature.percent,
  });
}

/** The scene of a moment of which this much is known. `known` is null without a plan. */
export function drawn(told: Told, at: number, known: Known | null, moment: Moment): Scene {
  const { plan, project } = told;
  const { past, asked } = moment;
  const drafts = known ? stepsOf(known, moment) : [];
  const calls = moment.calls.map((call) => ({ ...call, step: stepOf(call, drafts, asked) }));
  const steps = drafts.map((step) => ({ ...step, limit: limitOf(step, calls) }));
  const count = steps.filter(({ look }) => look !== "dropped");
  const done = count.filter(({ look }) => look === "done").length;
  const isThere = plan !== null && plan.created <= at;
  /** What was read of a conversation of a paired computer goes no further than that. */
  const awayOf = (call: CallId | null) =>
    moment.calls.find(({ id }) => id === call)?.place?.away ?? null;
  return {
    ...{ at, past, project },
    plan: isThere
      ? {
          ...{ id: plan.id, title: plan.title, number: plan.number, state: moment.state },
          ...{ from: plan.from, created: plan.created },
        }
      : null,
    percent: isThere
      ? {
          ...{ value: moment.value, was: moment.was, steps: count.length, done },
          undone: undoneBy(told.changes, moment.was),
          estimate: past ? done < count.length || done === 0 : plan.percent.estimate,
        }
      : null,
    features: isThere ? featuresOf(plan, steps, moment) : [],
    ...{ steps, calls },
    requests: asked.map((one, i) => ({
      ...one,
      number: i + 1,
      minutes: Math.max(0, Math.floor((Math.min(at, awayOf(one.call) ?? at) - one.at) / MINUTE)),
      blocks: one.holds && one.step !== null ? blockedBy(one.step, steps) : [],
    })),
    changed: isThere && known ? changedAt(told, plan, known) : null,
    end: isThere && known ? endOf(known) : null,
  };
}

/**
 * How many steps an undo set back, when it was one that made the percentage fall. All changes of one
 * undo have the time of the fall. A later one makes the same fall deeper, and its steps count too.
 */
function undoneBy(changes: readonly PlanChange[], was: Plan["percent"]["was"]): number {
  if (!was) return 0;
  const undos = changes.filter(({ op, at }) => op === "undo" && at >= was.at);
  if (!undos.some(({ at }) => at === was.at)) return 0;
  return new Set(undos.map(({ step }) => step)).size;
}

function stepsOf(known: Known, { past, asked, calls }: Moment): SceneStep[] {
  const { at, created, ended, open } = known;
  const leftAt = (owners: readonly CallId[]): number | null =>
    owners.reduce<number | null>((last, owner) => {
      const left = calls.find(({ id }) => id === owner)?.ended?.at ?? null;
      return left !== null && (last === null || left > last) ? left : last;
    }, null);
  return known.steps.map((step: KnownStep): SceneStep => {
    const { id, owners, reason, started } = step;
    // Of a past moment the request is the event that waited.
    const wait = open.find((one) => one.step === id);
    const look = lookOf(step, wait !== undefined, ended);
    const number = look === "waiting" ? asked.findIndex((one) => one.id === wait!.id) + 1 : 0;
    const came = reason?.kind === "added" || reason?.kind === "split" ? reason : null;
    const undone = look === "todo" ? (step.undone ?? null) : null;
    const by = (look === "waiting" ? wait!.call : null) ?? owners.at(-1);
    const place = WORKED.has(look) ? calls.find((call) => call.id === by)?.place : undefined;
    const since: Record<StepLook, number | null> = {
      todo: undone ?? cameAt(step, created),
      doing: started,
      waiting: wait?.from ?? null,
      stopped: look === "stopped" ? leftAt(owners) : null,
      done: step.ended,
      dropped: reason?.kind === "dropped" ? reason.at : null,
    };
    return {
      ...{ id, feature: step.feature, name: step.name, size: step.size, after: step.after },
      ...{ look, since: since[look], undone, limit: null, part: step.part, tasks: step.tasks },
      now: past ? null : step.now,
      ...{ calls: owners, agents: agentsOf(owners), started, ended: step.ended },
      ...(place && { place }),
      minutes: step.minutes ?? null,
      ...(number > 0 ? { request: wait!.id, number } : { request: null, number: null }),
      came: came && {
        ...{ at: came.at, why: came.text },
        isNew: at - came.at < NEW_MS && look !== "done" && undone === null,
      },
      went: reason?.kind === "dropped" ? { at: reason.at, why: reason.text } : null,
      by: step.by,
    };
  });
}

function featuresOf(plan: Plan, steps: readonly SceneStep[], { past, percentOf }: Moment) {
  return inOrder(plan.features).flatMap((feature): SceneFeature[] => {
    const own = steps.filter((step) => step.feature === feature.id);
    // It came with its first step.
    if (past && own.length === 0 && plan.steps.some((step) => step.feature === feature.id))
      return [];
    const looks = Object.fromEntries(
      LOOKS.map((look) => [look, own.filter((step) => step.look === look).length]),
    ) as Record<StepLook, number>;
    return [
      {
        ...{ id: feature.id, name: feature.name, after: feature.after, looks },
        percent: percentOf(feature, looks),
        steps: own.map(({ id }) => id),
        calls: [...new Set(own.flatMap(({ calls }) => calls))],
      },
    ];
  });
}

/** The step a conversation is on: the one its oldest request names, else the one it began last. */
function stepOf(
  { id, state }: Pick<SceneCall, "id" | "state">,
  steps: readonly SceneStep[],
  asked: readonly Asked[],
): string | null {
  if (state === "ended") return null;
  const asks = asked.find((one) => one.call === id && one.holds && one.step !== null);
  if (asks) return asks.step;
  return (
    steps
      .filter(({ look, calls }) => (look === "doing" || look === "waiting") && calls.includes(id))
      .reduce<SceneStep | null>(
        (last, step) => (last && (last.started ?? 0) > (step.started ?? 0) ? last : step),
        null,
      )?.id ?? null
  );
}

/**
 * Since when nobody works on a step because of a usage limit: every conversation that is on it is at
 * one. Of a step that its conversations left for another one, all of them that are still there count.
 */
function limitOf({ id, look, calls: owners }: SceneStep, calls: readonly SceneCall[]) {
  if (look !== "doing") return null;
  const on = calls.filter(({ step }) => step === id);
  const theirs = calls.filter((call) => owners.includes(call.id) && call.state !== "ended");
  const limits = (on.length > 0 ? on : theirs).map(({ limit }) => limit);
  return limits.reduce(
    (a, b) => (a === null || b === null ? null : Math.max(a, b)),
    limits[0] ?? null,
  );
}

/**
 * The steps that are still to do and come after this one, directly or through others that are to do.
 * What has begun already waits for nothing.
 */
export function blockedBy(id: string, steps: readonly SceneStep[]): string[] {
  if (steps.find((step) => step.id === id)?.look !== "waiting") return [];
  const seen = [id];
  for (const before of seen)
    for (const step of steps)
      if (step.look === "todo" && step.after.includes(before) && !seen.includes(step.id))
        seen.push(step.id);
  return seen.slice(1);
}

function endOf(known: Known): End {
  const asks = [
    ...known.open.map(({ id }) => id),
    ...(known.proposed?.request ? [known.proposed.request] : []),
  ];
  return {
    ...forecast(known),
    answered: Object.fromEntries(asks.map((id) => [id, forecast(known, id).at])),
  };
}

/** The last change of the plan up to the moment. All changes of one report have the same time. */
function changedAt(told: Told, plan: Plan, { steps }: Known): PlanChanged | null {
  const at = Math.max(...steps.map(({ reason }) => reason?.at ?? -Infinity));
  if (at === -Infinity) return null;
  const then = knownThen(told, plan);
  const before = forecast(then(at - 1));
  const changed = steps.flatMap(({ id, name, reason }): ChangedStep[] =>
    reason?.at === at
      ? [{ id, kind: reason.kind, name, why: reason.text, was: before.steps[id] ?? null }]
      : [],
  );
  const kinds = (...of: ChangedStep["kind"][]) => changed.filter(({ kind }) => of.includes(kind));
  // What a step was before it got another size or was split is not kept, so nobody can say its end.
  const isKept = changed.every(({ kind }) => kind === "added" || kind === "dropped");
  // The newest is the first.
  const rows = told.changes.filter((change) => change.at === at);
  return {
    at,
    added: kinds("added", "split"),
    dropped: kinds("dropped"),
    altered: kinds("resized", "moved"),
    percent: rows.length > 0 ? { before: rows.at(-1)!.before, after: rows[0]!.after } : null,
    end: { before: isKept ? before.at : null, after: forecast(then(at)).at },
  };
}
