// The rules of docs/canvas-timeline.md section 4, one by one. Minutes count from noon.
import { expect, it } from "vitest";
import type { PlanStep } from "../../shared/plan.ts";
import { sceneNow } from "./scene.ts";
import { A, B, asks, did, madeCall, madeStep, min, MINUTE, told, waited } from "./testing.ts";
import type { Told } from "./then.ts";
import type { End } from "./types.ts";

const endAt = (minutes: number, steps: PlanStep[], more?: Parameters<typeof told>[1]): End =>
  sceneNow(told(steps, more), min(minutes)).end!;

/** The minutes since noon. */
const since = (time: number | null | undefined) => (time == null ? time : (time - min(0)) / MINUTE);
const spans = (end: End) =>
  Object.fromEntries(
    Object.entries(end.steps).map(([id, { begin, end }]) => [id, [since(begin), since(end)]]),
  );
const both: Partial<Told> = {
  calls: [madeCall(A, { state: "working" }), madeCall(B, { agent: "codex", state: "working" })],
};

it("ends a step that is being done at its start and its expected minutes", () => {
  const end = endAt(4, [did("a", 0, null, { minutes: 10 })]);
  expect(end.steps["a"]).toEqual({
    ...{ why: "doing", begin: min(0), end: min(10), call: A, behind: null },
  });
  expect(end).toMatchObject({ at: min(10), none: null, estimate: true, last: "a" });
});

it("ends one that took its time already now, not before", () => {
  const end = endAt(15, [did("a", 0, null, { minutes: 10 })]);
  expect(end.steps["a"]).toMatchObject({ why: "over", end: min(15) });
  expect(end.at).toBe(min(15));
});

it("takes the median of the minutes for each size where a step has none", () => {
  // 2, 3 and 10 minutes for a unit of size.
  const done = [
    did("a", 0, 4, { size: 2 }),
    did("b", 4, 7, { size: 1 }),
    did("c", 7, 17, { size: 1 }),
  ];
  expect(since(endAt(20, [...done, did("d", 20, null, { size: 4 })]).at)).toBe(32);
  // With another one of 5 minutes it lies between the two in the middle.
  const more = [...done, did("e", 17, 22, { size: 1 })];
  expect(since(endAt(22, [...more, did("d", 22, null, { size: 2 })]).at)).toBe(30);
});

it("counts the time a request held a step neither as work nor as pace", () => {
  const events = [waited(1, "a", 2, 6), waited(2, "a", 4, 8)];
  // 10 minutes, of which 6 were a wait.
  const steps = [did("a", 0, 10, { size: 2 }), did("b", 10, null, { size: 2 })];
  expect(since(endAt(10, steps, { events }).at)).toBe(14);
  expect(since(endAt(9, [did("a", 0, null, { minutes: 5 })], { events }).at)).toBe(11);
});

it("takes no pace from a step that began and ended in one report", () => {
  const steps = [did("a", 3, 3), madeStep("b")];
  expect(endAt(5, steps)).toMatchObject({ at: null, none: { why: "unknown", step: "b" } });
});

it("says nothing without minutes and without a step that is done", () => {
  const end = endAt(5, [did("a", 0, null, { minutes: 10 }), madeStep("b", { after: ["a"] })]);
  expect(end).toMatchObject({ at: null, none: { why: "unknown", step: "b" }, last: null });
  expect(end.steps["a"]!.end).toBe(min(10));
  expect(end.steps["b"]).toMatchObject({ why: "todo", begin: min(10), end: null });
});

it("lets a step that waits go on a minute from now with what is left of it", () => {
  const steps = [did("a", 0, null, { minutes: 10 })];
  const more = { requests: [asks("q", "a", 4)], events: [waited(1, "a", 4, null)] };
  const end = endAt(7, steps, more);
  expect(end.steps["a"]).toMatchObject({ why: "waiting", begin: min(8), end: min(14) });
  // Answered now it would go on now.
  expect(end.answered).toEqual({ q: min(13) });
  // The time it was asked is known from the request alone too.
  expect(endAt(7, steps, { requests: more.requests }).at).toBe(min(14));
  // Nothing is left of one that took its time.
  expect(since(endAt(30, [did("a", 0, null, { minutes: 3 })], more).at)).toBe(31);
});

it("waits for each request of a step before it goes on", () => {
  const requests = [asks("q", "a", 1), asks("r", "a", 2)];
  const end = endAt(3, [did("a", 0, null, { minutes: 10 })], { requests });
  expect(end.answered).toEqual({ q: end.at, r: end.at });
});

it("has no end while a step stands still, and none for that step", () => {
  const calls = [
    madeCall(A, { state: "ended", ended: { at: min(5), how: "closed" } }),
    both.calls![1]!,
  ];
  const steps = [
    did("a", 0, null, { minutes: 10 }),
    madeStep("b", { minutes: 5 }),
    madeStep("c", { minutes: 5, after: ["a"] }),
  ];
  const end = endAt(6, steps, { calls });
  expect(end).toMatchObject({ at: null, none: { why: "stopped", step: "a" } });
  expect(end.steps["a"]).toMatchObject({ why: "stopped", end: null, call: null });
  // The feature goes to who is there. What comes after the step that stands still has no time.
  expect(end.steps["b"]).toMatchObject({ call: B, begin: min(6), end: min(11) });
  expect(end.steps["c"]).toMatchObject({ begin: null, end: null });
});

it("begins a step when those before it ended and its conversation is free", () => {
  const steps = [
    did("a", 0, null, { minutes: 10 }),
    madeStep("b", { minutes: 5 }),
    madeStep("c", { minutes: 1, after: ["a", "b"] }),
  ];
  const end = endAt(4, steps);
  expect(spans(end)).toEqual({ a: [0, 10], b: [10, 15], c: [15, 16] });
  expect(end.steps["b"]).toMatchObject({ why: "todo", call: A, behind: "a" });
  expect(end.last).toBe("c");
});

it("gives a feature to the conversation that works on it, and one of nobody to who is free first", () => {
  const steps = [
    did("a", 0, null, { feature: "one", minutes: 10 }),
    did("x", 0, null, { feature: "two", minutes: 6, owners: [B] }),
    madeStep("b", { feature: "one", minutes: 5 }),
    madeStep("n", { feature: "new", minutes: 20 }),
    madeStep("m", { feature: "new", minutes: 1 }),
    madeStep("y", { feature: "two", minutes: 1 }),
  ];
  const end = endAt(1, steps, both);
  // B is free at 6: the new feature stands before `y` in the plan, and stays with B.
  expect(spans(end)).toMatchObject({ n: [6, 26], b: [10, 15], m: [26, 27], y: [27, 28] });
  expect(end.steps["n"]!.call).toBe(B);
  expect(end.steps["m"]!.call).toBe(B);
  expect(end.steps["b"]!.call).toBe(A);
});

it("lets a step that can begin go before an earlier one that cannot yet", () => {
  const steps = [
    did("x", 0, null, { feature: "two", minutes: 30, owners: [B] }),
    did("a", 0, 1, { feature: "one" }),
    madeStep("b", { feature: "one", minutes: 5, after: ["x"] }),
    madeStep("c", { feature: "one", minutes: 5 }),
  ];
  expect(spans(endAt(2, steps, both))).toMatchObject({ c: [2, 7], b: [30, 35] });
});

it("puts the steps behind each other where no conversation is there", () => {
  const steps = [
    madeStep("a", { feature: "one", minutes: 5 }),
    madeStep("b", { feature: "two", minutes: 5 }),
  ];
  const end = endAt(2, steps, { calls: [] });
  expect(spans(end)).toEqual({ a: [2, 7], b: [7, 12] });
  expect(end.steps["b"]).toMatchObject({ call: null, behind: "a" });
  // One whose turn is over and that never touched the plan is there for something else.
  expect(spans(endAt(2, steps, { calls: [madeCall(B)] }))).toEqual(spans(end));
});

it("does not count a dropped step, and nothing waits for it", () => {
  const steps = [
    madeStep("a", { state: "dropped", minutes: 60 }),
    madeStep("b", { minutes: 5, after: ["a"] }),
  ];
  expect(spans(endAt(2, steps))).toEqual({ b: [2, 7] });
  const none = endAt(2, [steps[0]!]);
  expect(none).toMatchObject({ at: null, none: { why: "empty", step: null }, estimate: false });
});

it("expects a plan that waits for its start to begin a minute from now", () => {
  const of = { state: "proposed" as const };
  const steps = [madeStep("a", { minutes: 5 })];
  expect(spans(endAt(2, steps, { of }))).toEqual({ a: [3, 8] });
  const detail = { kind: "plan", plan: "plan" } as never;
  const end = endAt(2, steps, { of, requests: [asks("q", null, 1, { detail })] });
  expect(end.answered).toEqual({ q: min(7) });
});

it("ends a plan that is done when the last step did", () => {
  const end = endAt(60, [did("a", 0, 20), did("b", 5, 12)]);
  expect(end).toEqual({
    ...{ at: min(20), none: null, estimate: false, last: "a", steps: {}, answered: {} },
  });
  // Nobody saw it when every step came as done.
  expect(endAt(60, [madeStep("a", { state: "done" })])).toMatchObject({ at: null });
});
