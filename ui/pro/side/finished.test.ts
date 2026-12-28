import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEvent } from "../../../shared/app.ts";
import type { PlanStep } from "../../../shared/plan.ts";
import { MINUTE, NOON, made, madeCall, madePlan, madeStep } from "../timeline/calc/madeEvents.ts";
import { build } from "../timeline/calc/index.ts";
import { doneToday } from "./finished.ts";

const min = (minutes: number) => NOON + minutes * MINUTE;
beforeEach(() => vi.useFakeTimers({ now: min(30) }));
afterEach(() => vi.useRealTimers());

const CALL = "claude-code/a";
const step = (id: string, state: PlanStep["state"], ended: number | null = null) =>
  madeStep(id, { state, owners: [CALL], started: min(0), ended });
const at = (id: number, minute: number, of: string | null) =>
  made(id, "edit", min(minute), {
    step: of,
    ...(of === null ? { prompt: 91, call: "codex/b" } : { prompt: 90, call: CALL }),
  });

it("names what the plan calls done, the newest first, and no step without an event (12.4, 12.5)", () => {
  const plan = madePlan([
    step("first", "done", min(5)),
    step("second", "done", min(9)),
    // Its conversation went on with another step.
    step("open", "doing"),
    step("next", "doing"),
    step("given", "done", min(1)),
    step("dropped", "dropped"),
    step("again", "todo"),
  ]);
  const events = [
    ...[at(1, 1, "first"), at(2, 6, "second"), at(3, 10, "open"), at(4, 12, "dropped")],
    ...[at(5, 13, "again"), at(6, 20, "next"), at(7, 21, null)],
  ];
  const calls = [madeCall(CALL, { state: "working" }), madeCall("codex/b")];
  // The last one is an instruction without a plan, whose turn is over.
  expect(doneToday(build(events, plan, calls)).map(({ key }) => key)).toEqual([
    "prompt:91",
    "step:second",
    "step:first",
  ]);
});

it("names no instruction whose turn goes on after a message that did not arrive", () => {
  const events = [
    made(90, "prompt", min(0), { prompt: null, call: CALL }),
    made(1, "edit", min(1), { prompt: 90, call: CALL }),
    made(92, "prompt", min(2), { prompt: null, call: CALL, calls: [], stopped: min(2) }),
  ];
  const names = (state: "working" | "idle") =>
    doneToday(build(events, null, [madeCall(CALL, { state })])).map(({ key }) => key);
  expect(names("working")).toEqual([]);
  expect(names("idle")).toEqual(["prompt:90"]);
});

it("names an instruction once its turn and the steps it went on with are over", () => {
  const events = [
    made(90, "prompt", min(0), { prompt: null, call: CALL }),
    made(1, "read", min(1), { prompt: 90, call: CALL }),
    made(2, "edit", min(4), { step: "first", prompt: 90, call: CALL }),
  ];
  const names = (state: PlanStep["state"], turn: "working" | "waiting" | "idle") =>
    doneToday(
      build(events, madePlan([step("first", state, state === "done" ? min(5) : null)]), [
        madeCall(CALL, { state: turn }),
      ]),
    ).map(({ key }) => key);
  expect(names("doing", "working")).toEqual([]);
  // The plan waits half done for the next message.
  expect(names("doing", "idle")).toEqual([]);
  // The last step is done, and the agent still sums it up or asks.
  expect(names("done", "working")).toEqual(["step:first"]);
  expect(names("done", "waiting")).toEqual(["step:first"]);
  // The step says all that came of it: "go on" beside it would say nothing.
  expect(names("done", "idle")).toEqual(["step:first"]);
  // Nobody goes on with a step that was dropped.
  expect(names("dropped", "idle")).toEqual(["prompt:90"]);
});

it("says how the last check of a task ended, and that nobody told it only when no other one was", () => {
  const checked = (...checks: [minute: number, ok: boolean | null, denied?: true][]) => {
    const events = [
      made(90, "prompt", min(0), { prompt: null, call: CALL }),
      made(1, "edit", min(1), { prompt: 90, call: CALL }),
      ...checks.map(([minute, ok, denied], i) =>
        made(2 + i, "check", min(minute), {
          ...{ prompt: 90, call: CALL, until: min(minute), ok },
          ...(denied && { denied }),
        }),
      ),
    ];
    return doneToday(build(events, null, [madeCall(CALL, { state: "idle" })]))[0]!.checks;
  };
  expect(checked()).toBeNull();
  expect(checked([2, null])).toEqual({ ok: null, tests: null });
  expect(checked([2, true], [3, null])?.ok).toBe(true);
  expect(checked([2, null], [3, false], [4, null])?.ok).toBe(false);
  expect(checked([2, false], [3, true])?.ok).toBe(true);
  // One that was not let run is none.
  expect(checked([2, false, true])).toBeNull();
  expect(checked([2, true], [3, false, true])?.ok).toBe(true);
});

it("does not name an instruction that the agent did not finish", () => {
  const names = (more: Partial<AppEvent>) =>
    doneToday(
      build(
        [
          made(90, "prompt", min(0), { prompt: null, call: CALL, ...more }),
          made(1, "edit", min(4), { prompt: 90, call: CALL }),
        ],
        null,
        [madeCall(CALL, { state: "idle" })],
      ),
    ).map(({ key }) => key);
  expect(names({})).toEqual(["prompt:90"]);
  expect(names({ stopped: NOON })).toEqual([]);
});

it("leaves an instruction that only made the plan to the steps it planned", () => {
  // Each report about a step makes it a newer claim, so only the event of the plan says who planned it.
  const by = { kind: "claim", conversation: CALL, at: min(6) } as const;
  const planned = { text: { text: "Plan: A", code: "event.plan.set", args: { title: "A" } } };
  const events = [
    made(89, "prompt", min(0), { prompt: null, call: "codex/b" }),
    made(90, "prompt", min(0), { prompt: null, call: CALL }),
    made(1, "wait", min(1), { prompt: 90, call: CALL }),
    made(3, "plan", min(2), { prompt: 90, call: CALL, ...planned }),
    // The turn ended there, and the next words began the work.
    made(91, "prompt", min(3), { prompt: null, call: CALL }),
    made(2, "edit", min(4), { step: "first", prompt: 91, call: CALL }),
  ];
  const names = (first: PlanStep["state"], second: PlanStep["state"]) => {
    const steps = [
      { ...step("first", first, first === "done" ? min(5) : null), by },
      { ...step("second", second), by },
    ];
    return doneToday(
      build(events, madePlan(steps, { created: min(2) }), [madeCall(CALL), madeCall("codex/b")]),
    ).map(({ key }) => key);
  };
  expect(names("doing", "todo")).toEqual(["prompt:89"]);
  expect(names("done", "todo")).toEqual(["step:first", "prompt:89"]);
  expect(names("done", "done")).toEqual(["step:first", "prompt:89"]);
  // No step tells it then.
  expect(names("dropped", "dropped")).toEqual(["prompt:91", "prompt:90", "prompt:89"]);
});

it("still names what was done at the steps of a plan that another one replaced", () => {
  const events = [
    made(90, "prompt", min(0), { prompt: null, call: CALL }),
    made(1, "plan", min(1), { prompt: 90, call: CALL }),
    made(2, "edit", min(2), { step: "old", prompt: 90, call: CALL }),
    made(3, "check", min(3), { step: "old", prompt: 90, call: CALL, ok: true }),
    made(91, "prompt", min(5), { prompt: null, call: CALL }),
    made(4, "edit", min(7), { step: "first", prompt: 91, call: CALL }),
  ];
  const plan = madePlan([step("first", "done", min(8))], { created: min(6) });
  const done = doneToday(build(events, plan, [madeCall(CALL)]));
  expect(done.map(({ key }) => key)).toEqual(["step:first", "prompt:90"]);
  expect(done[1]!.checks?.ok).toBe(true);
});

it("names an instruction beside its steps where something came of it outside of them", () => {
  const plan = madePlan([step("first", "done", min(5))]);
  const names = (kind: AppEvent["kind"]) => {
    const events = [
      made(90, "prompt", min(0), { prompt: null, call: CALL }),
      made(1, kind, min(1), { prompt: 90, call: CALL }),
      made(2, "edit", min(4), { step: "first", prompt: 90, call: CALL }),
    ];
    return doneToday(build(events, plan, [madeCall(CALL)])).map(({ key }) => key);
  };
  for (const kind of ["read", "wait", "plan", "message"] as const)
    expect(names(kind), kind).toEqual(["step:first"]);
  for (const kind of ["edit", "check", "commit", "merge"] as const)
    expect(names(kind), kind).toEqual(["step:first", "prompt:90"]);
});
