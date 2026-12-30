// Made-up events for the tests of the timeline and for its measurements (tests/ui/timeline).
import type { AppEvent, Call } from "../../../../shared/app.ts";
import type { Plan, PlanStep } from "../../../../shared/plan.ts";

export const MINUTE = 60_000;
/** A fixed day, noon on the person's clock. */
export const NOON = new Date(2026, 2, 18, 12).getTime();

/** An event with only what a test says about it; it took no time unless `until` is given. */
export function made(id: number, kind: AppEvent["kind"], at: number, more: Partial<AppEvent> = {}) {
  const event: AppEvent = {
    id,
    at,
    until: at,
    call: "claude-code/a",
    actor: "claude-code",
    subagent: null,
    kind,
    ok: null,
    text: { code: "made", args: {}, text: `${kind} ${id}` },
    files: [],
    created: [],
    deleted: [],
    lines: null,
    tests: null,
    step: null,
    prompt: 1,
    ...more,
  };
  return event;
}

export function madeCall(id: string, more: Partial<Call> = {}): Call {
  const [agent, conversation = ""] = id.split("/");
  return {
    id,
    project: "p",
    origin: "called",
    run: null,
    agent: agent as Call["agent"],
    conversation,
    session: 1,
    title: `Title of ${id}`,
    state: "idle",
    called: NOON,
    ended: null,
    resume: null,
    reading: null,
    reach: { by: "hooks", send: "takes", why: null, hold: null },
    ...more,
  };
}

export function madeStep(id: string, more: Partial<PlanStep> = {}): PlanStep {
  return {
    id,
    feature: "f",
    name: `Step ${id}`,
    size: 2,
    after: [],
    state: "todo",
    now: null,
    share: null,
    tasks: [],
    owners: [],
    started: null,
    ended: null,
    order: 0,
    by: { kind: "claim", conversation: null, at: NOON },
    reason: null,
    part: 0,
    ...more,
  };
}

export function madePlan(steps: PlanStep[], more: Partial<Plan> = {}): Plan {
  return {
    id: "plan",
    workspace: "p",
    number: 1,
    title: "Plan",
    state: "active",
    from: "reported",
    features: [],
    steps,
    percent: { value: 0, done: 0, total: 1, estimate: true, was: null },
    created: NOON,
    updated: NOON,
    seq: 1,
    ...more,
  };
}

/** Numbers from 0 to 1 that are the same in every run (mulberry32). */
export function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const KINDS: readonly AppEvent["kind"][] = [
  ...(["read", "read", "read", "edit", "edit", "plan", "check", "run", "message"] as const),
  ...(["merge", "wait", "commit", "undo", "decision", "session"] as const),
];
const AGENTS = ["claude-code", "codex", "cursor"] as const;

export interface MadeProject {
  events: AppEvent[];
  plan: Plan;
  calls: Call[];
  now: number;
}

/** A project of `count` events and `steps` steps, `apart` milliseconds between two on average. */
export function madeProject(
  seed: number,
  count: number,
  steps: number,
  apart = 20_000,
): MadeProject {
  const next = random(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const calls = Array.from({ length: 6 }, (_, i) =>
    madeCall(`${AGENTS[i % 3]!}/${i}`, { state: i < 2 ? "working" : "idle" }),
  );
  calls[5]!.ended = { at: NOON + (count * apart) / 2, how: "closed" };
  const events: AppEvent[] = [];
  const prompts = new Map<string, number>();
  let at = NOON;
  for (let id = 1; id <= count; id++) {
    at += Math.floor(next() * 2 * apart * (next() < 0.02 ? 20 : 1));
    const call = pick(calls);
    const own = next() < 0.02;
    let kind = own ? pick(["edit", "commit"] as const) : pick(KINDS);
    if (!own && next() < 0.01) kind = "prompt";
    if (kind === "prompt") prompts.set(call.id, id);
    const long = ["check", "run", "wait", "merge"].includes(kind);
    const open = long && next() < 0.02;
    // The steps are worked on one after the other, a few at a time.
    const step = Math.floor((id / count) * steps + next() * 3 - 1);
    events.push(
      made(id, kind, at, {
        until: open ? null : long ? at + Math.floor(next() * 4 * MINUTE) : at,
        ok: open || kind !== "check" ? null : next() < 0.8,
        call: own || kind === "merge" ? null : call.id,
        actor: own ? "person" : kind === "merge" ? "other" : call.agent,
        subagent: next() < 0.1 ? "Explore" : null,
        files: next() < 0.6 ? [`src/${Math.floor(next() * 400)}.ts`] : [],
        step: !own && step >= 0 && step < steps && next() < 0.9 ? `s${step}` : null,
        prompt: own ? null : (prompts.get(call.id) ?? null),
      }),
    );
  }
  const plan = madePlan(
    Array.from({ length: steps }, (_, i) =>
      madeStep(`s${i}`, { order: i, owners: [calls[i % 6]!.id], started: NOON, state: "doing" }),
    ),
  );
  return { events, plan, calls, now: at + MINUTE };
}
