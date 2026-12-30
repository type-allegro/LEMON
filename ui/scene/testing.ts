// Made-up data for the tests of the scene, and the story of the reference (docs/design/canvas-timeline/
// SPEC.md chapter 16) as the host would tell it at each moment of it.
import type { AppEvent, AppRequest, Call } from "../../shared/app.ts";
import type { Feature, Plan, PlanChange, PlanOp, PlanStep, StepSize } from "../../shared/plan.ts";
import type { Place } from "../state/far.ts";
import { request } from "../state/testing.ts";
import {
  made,
  madeCall,
  madePlan,
  madeStep,
  MINUTE,
  NOON,
} from "../pro/timeline/calc/madeEvents.ts";
import type { Told } from "./then.ts";

export { made, madeCall, madePlan, madeStep, MINUTE, NOON, request };

export const A = "claude-code/a";
export const B = "codex/b";

/** So many minutes after noon. */
export const min = (minutes: number): number => NOON + Math.round(minutes * MINUTE);

export const feature = (id: string, more: Partial<Feature> = {}): Feature => ({
  ...{ id, name: id, after: [], order: 0, percent: 0, ...more },
});

/** A step that was worked on from one minute to another, by A unless something else is said. */
export const did = (
  id: string,
  from: number,
  to: number | null,
  more: Partial<PlanStep> = {},
): PlanStep =>
  madeStep(id, {
    ...{ state: to === null ? "doing" : "done", owners: [A], started: min(from) },
    ...{ ended: to === null ? null : min(to), part: to === null ? 0 : 1, ...more },
  });

/** The person is asked from one minute to another. */
export const waited = (
  id: number,
  step: string | null,
  from: number,
  to: number | null,
  call = A,
) => made(id, "wait", min(from), { until: to === null ? null : min(to), step, call });

export const asks = (id: string, step: string | null, at: number, more: Partial<AppRequest> = {}) =>
  request(id, { project: "p", call: A, agent: "claude-code", step, at: min(at), ...more });

export function changed(
  id: number,
  op: PlanOp,
  at: number,
  step: string | null,
  more: Partial<PlanChange> = {},
): PlanChange {
  return {
    ...{ id, plan: "plan", at: min(at), conversation: A, op, step },
    ...{ reason: null, before: 0, after: 0, ...more },
  };
}

/** A paired computer that is connected, or was read last at a minute after noon. */
export const nas = (away: number | null = null): Place => ({
  ...{ computer: "h-0000000000000001", name: "nas", project: "far" },
  away: away === null ? null : min(away),
});

/** What the host said of steps that stand in the order of the list. */
export function told(
  steps: readonly PlanStep[],
  more: Partial<Told> & { of?: Partial<Plan> } = {},
) {
  const { of, ...rest } = more;
  const all: Told = {
    project: "p",
    plan: madePlan(
      steps.map((step, order) => ({ ...step, order })),
      { features: [...new Set(steps.map((step) => step.feature))].map((id) => feature(id)), ...of },
    ),
    calls: [madeCall(A, { state: "working" })],
    requests: [],
    events: [],
    whole: true,
    changes: [],
    ...rest,
  };
  return all;
}

// ---- the reference ---------------------------------------------------------------------------

/** 13:50, when its plan is made. Its minutes count from here. */
export const START = min(110);
export const at = (minutes: number): number => START + Math.round(minutes * MINUTE);

const [T1, T2, T3, T4, T5] = [
  ...(["claude-code/1", "codex/2", "codex/3", "claude-code/4", "cursor/5"] as const),
];
interface Row {
  feature: string;
  calls: readonly string[];
  size: StepSize;
  minutes: number;
  after?: readonly string[];
  began: number;
  ended?: number;
  /** When it was added. */
  came?: number;
  /** When it was dropped. */
  went?: number;
}
/** The steps in the order of the chapter, with the times at which the demo has them. */
const ROWS: Record<string, Row> = {
  b1: { feature: "bud", calls: [T1], size: 5, minutes: 12, began: 12, ended: 34 },
  b2: { feature: "bud", calls: [T1], size: 3, minutes: 7, after: ["b1"], began: 34, ended: 39 },
  b3: {
    ...{ feature: "bud", calls: [T1], size: 3, minutes: 3, after: ["b1"] },
    ...{ began: 39, ended: 46.4, came: 34 },
  },
  b4: {
    ...{ feature: "bud", calls: [T1], size: 3, minutes: 5, after: ["b2", "b3"] },
    ...{ began: 46.5, ended: 52.5 },
  },
  b5: { feature: "bud", calls: [T1], size: 3, minutes: 7, after: ["b4"], began: 52.6, ended: 59 },
  d1: { feature: "doc", calls: [T5], size: 2, minutes: 9, began: 35, ended: 44 },
  d2: {
    feature: "doc",
    calls: [T5],
    size: 1,
    minutes: 6,
    after: ["d1", "b4"],
    began: 52.6,
    ended: 58,
  },
  c1: { feature: "csv", calls: [T3], size: 4, minutes: 22, began: 2, ended: 33 },
  c2: { feature: "csv", calls: [T4], size: 4, minutes: 22, began: 2, ended: 38 },
  c3: {
    feature: "csv",
    calls: [T3, T4],
    size: 1,
    minutes: 0,
    after: ["c1", "c2"],
    began: 40,
    ended: 42,
  },
  c4: { feature: "csv", calls: [T3], size: 4, minutes: 4, after: ["c3"], began: 43, ended: 47 },
  s1: { feature: "spd", calls: [T2], size: 2, minutes: 7, began: 18, ended: 25 },
  s2: { feature: "spd", calls: [T2], size: 3, minutes: 11, after: ["s1"], began: 25, ended: 36 },
  s3: { feature: "spd", calls: [T2], size: 3, minutes: 8, after: ["s2"], began: 37, ended: 46 },
  s4: { feature: "spd", calls: [T2], size: 3, minutes: 17, after: ["s3"], began: 46, went: 48 },
  s5: {
    feature: "spd",
    calls: [T2],
    size: 3,
    minutes: 12,
    after: ["s3"],
    began: 48,
    ended: 60,
    came: 48,
  },
  s6: {
    feature: "spd",
    calls: [T2],
    size: 2,
    minutes: 6,
    after: ["s5"],
    began: 60,
    ended: 65.4,
    came: 48,
  },
};
/** The two things the person is asked: the step, since when, and the minute of the answer. */
const ASKED = [
  { id: "dep", step: "b3", call: T1, from: 39, to: 42 },
  { id: "date", step: "c3", call: T3, from: 40, to: 42 },
];

/** What the host says of the reference `minutes` after its plan was made. */
export function story(minutes: number): Told {
  const known = (time: number | undefined): number | null =>
    time !== undefined && time <= minutes ? at(time) : null;
  const steps = Object.entries(ROWS).flatMap(([id, row], order): PlanStep[] => {
    if ((row.came ?? 0) > minutes) return [];
    const [started, ended, went] = [known(row.began), known(row.ended), known(row.went)];
    const state = went ? "dropped" : ended ? "done" : started ? "doing" : "todo";
    const reason = went ? "dropped" : row.came !== undefined ? "added" : null;
    return [
      madeStep(id, {
        ...{
          feature: row.feature,
          size: row.size,
          minutes: row.minutes,
          after: [...(row.after ?? [])],
        },
        ...{ state, order, started, ended, owners: started ? [...row.calls] : [] },
        part: state === "done" ? 1 : 0,
        reason: reason && {
          ...{ kind: reason, text: `why ${id}`, conversation: row.calls[0]! },
          at: went ?? at(row.came!),
        },
      }),
    ];
  });
  return {
    ...{ project: "p", whole: true, changes: [] },
    plan: madePlan(steps, {
      created: START,
      features: ["bud", "doc", "csv", "spd"].map((id, order) => feature(id, { order })),
    }),
    calls: [T1, T2, T3, T4, T5].map((id) => madeCall(id, { state: "working", called: START })),
    requests: ASKED.filter(({ from, to }) => from <= minutes && minutes < to).map(
      ({ id, step, call, from }) =>
        request(id, {
          project: "p",
          step,
          call,
          agent: call.split("/")[0] as Call["agent"],
          at: at(from),
        }),
    ),
    events: ASKED.filter(({ from }) => from <= minutes).map(
      ({ step, call, from, to }, i): AppEvent =>
        made(i + 1, "wait", at(from), { step, call, until: known(to) }),
    ),
  };
}
