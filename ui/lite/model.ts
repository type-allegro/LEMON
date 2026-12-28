// What the map and the narrow list show, read from the plan, the conversations and the requests
// (docs/desktop.md 8 and 11.2). Nothing here is drawn, and nothing is made up: a value that nobody
// reported stays empty.
import type { AppRequest, Call } from "../../shared/app.ts";
import type { Tool } from "../../shared/journal.ts";
import type { Feature, Plan, PlanStep } from "../../shared/plan.ts";
import { AGENTS } from "../base/product.ts";
import { inOrder, type Look } from "./map/shape.ts";

/** An added step carries its reason for this long, also when it starts meanwhile (11.2). */
export const REASON_MS = 10 * 60_000;

/** The agents of some conversations, each once: a conversation is named `<agent>/<id>`. */
export function agentsOf(owners: readonly string[]): Tool[] {
  const tools = owners.map((owner) => owner.slice(0, Math.max(0, owner.indexOf("/"))));
  return [...new Set(tools)].filter((tool): tool is Tool => tool in AGENTS);
}

/**
 * The steps that are marked as new and as dropped. A new one is marked until it is finished or
 * `REASON_MS` passed, a dropped one until the plan is changed again: a report of progress is no
 * change of the plan, and all changes of one report have the same time.
 */
export function marks(plan: Plan, now: number): { came: string[]; went: string[] } {
  const last = Math.max(...plan.steps.map((step) => step.reason?.at ?? -Infinity));
  const came: string[] = [];
  const went: string[] = [];
  for (const { id, state, reason } of plan.steps) {
    if (!reason) continue;
    if (state === "dropped") {
      if (reason.at >= last) went.push(id);
    } else if (state !== "done" && (reason.kind === "added" || reason.kind === "split")) {
      if (now - reason.at < REASON_MS) came.push(id);
    }
  }
  return { came, went };
}

/**
 * The oldest request that waits on each step of a project. A question whose agent goes on without the
 * answer (7.4) holds no step.
 */
export function waitsOn(open: readonly AppRequest[], project: string): Map<string, AppRequest> {
  const map = new Map<string, AppRequest>();
  for (const request of open)
    if (
      request.project === project &&
      request.step !== null &&
      !request.goesOn &&
      !map.has(request.step)
    )
      map.set(request.step, request);
  return map;
}

/**
 * The work in a copy that a request is about: its result, or versions that do not fit (7.14). Such a
 * request names no conversation: it belongs to all agents of the Run.
 */
export const runOf = ({ detail }: AppRequest): string | null =>
  detail.kind === "apply" || detail.kind === "conflict" ? detail.run : null;

/**
 * The agents with a turn. One that waits has it when the request is its own: with a result that waits
 * for the person it is through.
 */
export function atWork(calls: readonly Call[], open: readonly AppRequest[]): Tool[] {
  const asks = new Set(open.map(({ call }) => call));
  const works = calls.filter(
    ({ id, state }) => state === "working" || (state === "waiting" && asks.has(id)),
  );
  return agentsOf(works.map(({ id }) => id));
}

/** The request on top of the panel: the one the person opened, else the oldest (7.12). */
export const onTop = (open: readonly AppRequest[], chosen: string | null): AppRequest | null =>
  open.find((request) => request.id === chosen) ?? open[0] ?? null;

export const endedCalls = (calls: readonly Call[]): ReadonlySet<string> =>
  new Set(calls.filter((call) => call.state === "ended").map((call) => call.id));

/** Everyone who worked on it has left (5.9). A conversation LEMON does not know has not. */
export const isStopped = (
  { state, owners }: Pick<PlanStep, "state" | "owners">,
  ended: ReadonlySet<string>,
): boolean => state === "doing" && owners.length > 0 && owners.every((owner) => ended.has(owner));

/**
 * The agent of each finished step that needs one (11.2): steps of a feature that wait for the same
 * steps were done beside each other, and when several agents did them the mark says who did which.
 */
export function doneBy(plan: Plan): Map<string, Tool> {
  const beside = new Map<string, PlanStep[]>();
  for (const step of plan.steps) {
    if (step.state === "dropped") continue;
    const key = JSON.stringify([step.feature, [...step.after].sort()]);
    beside.set(key, [...(beside.get(key) ?? []), step]);
  }
  const by = new Map<string, Tool>();
  for (const steps of beside.values()) {
    if (new Set(steps.flatMap((step) => agentsOf(step.owners))).size < 2) continue;
    for (const { id, state, owners } of steps) {
      const [one, other] = agentsOf(owners);
      if (state === "done" && one && !other) by.set(id, one);
    }
  }
  return by;
}

/** The step the map follows (11.6): the one the person is asked about, else what began last. */
export function workOf(
  steps: readonly PlanStep[],
  asking: string | null,
  ended: ReadonlySet<string>,
): PlanStep | null {
  const asked = steps.find((step) => step.id === asking);
  if (asked) return asked;
  return steps
    .filter((step) => step.state === "doing" && !isStopped(step, ended))
    .reduce<PlanStep | null>(
      (last, step) => (last && (last.started ?? 0) >= (step.started ?? 0) ? last : step),
      null,
    );
}

const VERSION =
  /^(?:(?:version|release|버전|릴리스|출시)\s*)?v?(\d+(?:\.\d+)+)(?:\s*(?:version|release|버전|릴리스|출시))?$/i;

/** The number of a plan whose title is a version and nothing else (11.1). */
export const versionOf = (title: string): string | null => VERSION.exec(title.trim())?.[1] ?? null;

/** The steps that count. A plan without one has no percentage. */
export const counted = (plan: Plan): number =>
  plan.steps.filter((step) => step.state !== "dropped").length;

/** One row of the narrow window (11.8). */
export interface FeatureRow {
  feature: Feature;
  look: Exclude<Look, "dropped">;
  /** It waits, but the request on top is another one. */
  later: boolean;
  /** Everyone who worked on it has left. */
  stopped: boolean;
  /** What is being done, and by whom. */
  step: PlanStep | null;
}

/** The features with what is being done in each. One without a step that counts has no row. */
export function featureRows(
  plan: Plan,
  waits: ReadonlyMap<string, AppRequest>,
  asking: string | null,
  ended: ReadonlySet<string>,
): FeatureRow[] {
  return inOrder(plan.features).flatMap((feature): FeatureRow[] => {
    const steps = plan.steps.filter(
      (step) => step.feature === feature.id && step.state !== "dropped",
    );
    if (steps.length === 0) return [];
    const waiting = steps.filter((step) => step.state !== "done" && waits.has(step.id));
    const asked = waiting.find((step) => step.id === asking) ?? waiting[0];
    const doing = steps.filter((step) => step.state === "doing");
    const look = asked
      ? "waiting"
      : steps.every((step) => step.state === "done")
        ? "done"
        : steps.some((step) => step.state !== "todo")
          ? "doing"
          : "todo";
    return [
      {
        feature,
        look,
        later: asked !== undefined && asking !== null && asked.id !== asking,
        stopped: !asked && doing.length > 0 && doing.every((step) => isStopped(step, ended)),
        step: asked ?? workOf(steps, null, ended) ?? doing[0] ?? null,
      },
    ];
  });
}
