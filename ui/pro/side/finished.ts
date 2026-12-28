// The tasks that ended today (docs/desktop.md section 12.4), with what their last checks said.
import type { AppEvent } from "../../../shared/app.ts";
import {
  OWN,
  dayStart,
  isCheck,
  isLost,
  rowsOf,
  trackOf,
  type Timeline,
  type Who,
} from "../timeline/calc/index.ts";
import { kept } from "./kept.ts";

export interface Done {
  /** The key of its track. */
  key: string;
  who: readonly Who[];
  checks: Checked | null;
}

/** How a check ended, null when nobody told. `tests` is null where its output does not say how many ran. */
export type Checked = Pick<AppEvent, "ok" | "tests">;

/**
 * The check of the task that ended last, also one in a copy: there it did its work. One that is not told
 * how it ended counts only when no other one is.
 */
function lastCheck(model: Timeline, key: string): Checked | null {
  const track = trackOf(model, key);
  let last: AppEvent | null = null;
  for (const lane of track ? [...track.lanes, ...(track.whole ? [track.whole] : [])] : [])
    for (const event of lane.events) {
      if (!isCheck(event) || event.until === null) continue;
      const isTold = event.ok !== null;
      const wasTold = last !== null && last.ok !== null;
      if (last === null || (isTold === wasTold ? event.until >= last.until! : isTold)) last = event;
    }
  return last && { ok: last.ok, tests: last.tests };
}

/** What an agent plans, as the events of the plan call it. */
const PLANNED = new Set(["event.plan.set", "event.plan.add", "event.plan.split"]);

/** The instructions under which the plan on screen was made, or steps were added to it. */
function planningOf({ events, plan }: Timeline): readonly number[] {
  if (!plan) return [];
  const isPlanned = ({ code }: AppEvent["text"]) =>
    code !== null && (PLANNED.has(code) || (plan.from === "todo" && code === "event.plan.list"));
  return events.flatMap(({ kind, prompt, at, text }) =>
    kind === "plan" && prompt !== null && at >= plan.created && isPlanned(text) ? [prompt] : [],
  );
}

/**
 * The tasks whose work goes on, by the key of their track: the steps that the plan does not call done,
 * and the instructions whose turn is not over, whose work went on in such a step, or that planned
 * while the plan goes on. The track of an instruction holds only what was done before the agent took
 * up a step.
 */
function goingOn({ calls, events, plan }: Timeline, planning: readonly number[]): Set<string> {
  const steps = new Map(plan?.steps.map(({ id, state }) => [id, state]));
  const open = new Set(
    [...steps].flatMap(([id, state]) => (state === "done" ? [] : [`step:${id}`])),
  );
  if ([...steps.values()].some((state) => state !== "done" && state !== "dropped"))
    for (const prompt of planning) open.add(`prompt:${prompt}`);
  const turns = new Set(
    calls.flatMap(({ id, state }) => (state === "working" || state === "waiting" ? [id] : [])),
  );
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    const { id, kind, call, step, prompt } = event;
    const task = prompt ?? (kind === "prompt" ? id : null);
    if (task === null || isLost(event)) continue;
    const state = step === null ? undefined : steps.get(step);
    // The last instruction of a conversation is the one its turn is about.
    const isLast = call !== null && turns.delete(call);
    if (isLast || (state !== undefined && state !== "done" && state !== "dropped"))
      open.add(`prompt:${task}`);
  }
  return open;
}

/** What a task leaves behind, unlike what it only looked at, said or asked. */
const RESULTS: readonly AppEvent["kind"][] = ["edit", "check", "commit", "merge"];

/**
 * The instructions, by the key of their track, that steps of the plan tell whole: they planned them or
 * went on with them, and nothing came of them outside of the steps, as with "go on". The work at a step
 * of an earlier plan stands with its instruction (section 12.5), so it is told nowhere else.
 */
function toldBySteps({ events, plan }: Timeline, planning: readonly number[]): Set<string> {
  const steps = new Map(plan?.steps.map(({ id, state }) => [id, state]));
  const told = new Set([...steps.values()].some((state) => state !== "dropped") ? planning : []);
  const own = new Set<number>();
  for (const { kind, prompt, step } of events) {
    if (prompt === null) continue;
    const state = step === null ? undefined : steps.get(step);
    if (state === undefined && RESULTS.includes(kind)) own.add(prompt);
    else if (state !== undefined && state !== "dropped") told.add(prompt);
  }
  return new Set([...told].filter((one) => !own.has(one)).map((one) => `prompt:${one}`));
}

/**
 * The newest first. Of the steps only those that the plan calls done: one that was dropped, or that
 * waits to be taken up again, is not finished, nor is an instruction whose turn was cut. What the
 * person changed without an agent is no task that ends.
 */
export const doneSince = kept((model: Timeline, since: number): Done[] => {
  const planning = planningOf(model);
  const open = goingOn(model, planning);
  const told = toldBySteps(model, planning);
  return rowsOf(model, { now: Date.now() })
    .filter(
      ({ key, state, ended, cut }) =>
        key !== OWN &&
        !open.has(key) &&
        !told.has(key) &&
        state === "ended" &&
        !cut &&
        (ended ?? 0) >= since,
    )
    .map(({ key, who }) => ({ key, who, checks: lastCheck(model, key) }));
});

export const doneToday = (model: Timeline): Done[] => doneSince(model, dayStart(Date.now()));
