// Why the end of the plan moved (docs/canvas-timeline.md section 4), each cause by itself. Minutes count
// from noon.
import { expect, it } from "vitest";
import type { PlanStep } from "../../shared/plan.ts";
import { driftOf } from "./drift.ts";
import { A, B, changed, did, madeCall, madeStep, min, MINUTE, told, waited } from "./testing.ts";

const reason = (kind: "added" | "dropped", at: number) => ({
  reason: { kind, text: "why", at: min(at), conversation: A },
});
const moves = (minutes: number, steps: PlanStep[], more?: Parameters<typeof told>[1]) =>
  driftOf(told(steps, more), min(minutes)).moves.map(({ cause, step, from, to, by, end }) => [
    ...[cause, step, (from - min(0)) / MINUTE, (to - min(0)) / MINUTE],
    ...[by / MINUTE, (end - min(0)) / MINUTE],
  ]);

it("says that a step began late", () => {
  const steps = [
    did("a", 0, 10, { minutes: 10 }),
    did("b", 14, null, { minutes: 5, after: ["a"] }),
  ];
  expect(moves(16, steps)).toEqual([["late", "b", 10, 14, 4, 19]]);
});

it("says that a step took longer than expected, once however long it took", () => {
  const steps = [
    did("a", 0, 17, { minutes: 10 }),
    did("b", 17, null, { minutes: 5, after: ["a"] }),
  ];
  expect(moves(18, steps)).toEqual([["over", "a", 10, 17, 7, 22]]);
  // It is told while it goes on.
  expect(moves(12, [did("a", 0, null, { minutes: 10 })])).toEqual([["over", "a", 10, 12, 2, 12]]);
});

it("says that work went faster", () => {
  const steps = [did("a", 0, 6, { minutes: 10 }), did("b", 6, null, { minutes: 5, after: ["a"] })];
  expect(moves(8, steps)).toEqual([["faster", "a", 5.75, 6, -4, 11]]);
});

it("says that the plan changed, with the step that was added", () => {
  const steps = [
    did("a", 0, null, { minutes: 10 }),
    madeStep("old", { minutes: 2, state: "dropped", ...reason("dropped", 4) }),
    madeStep("new", { minutes: 8, ...reason("added", 4) }),
  ];
  expect(moves(6, steps)).toEqual([["plan", "new", 3.75, 4, 6, 18]]);
  // A shorter plan has an earlier end, for the same cause.
  expect(moves(6, steps.slice(0, 2))).toEqual([["plan", "old", 3.75, 4, -2, 10]]);
});

it("says that a request waited, with the minutes that it cost in the end", () => {
  const steps = [did("a", 0, null, { minutes: 10 })];
  const events = [waited(1, "a", 3, 7)];
  expect(moves(9, steps, { events })).toEqual([["waited", "a", 2.75, 7, 4, 14]]);
  expect(driftOf(told(steps, { events }), min(9)).waited).toBe(4 * MINUTE);
  // While it is open, the minute until the answer is counted too.
  expect(moves(5, steps, { events: [waited(1, "a", 3, null)] })).toEqual([
    ["waited", "a", 2.75, 5, 3, 13],
  ]);
});

it("does not list a wait that the end does not hang on", () => {
  const steps = [
    did("a", 0, null, { minutes: 30 }),
    did("b", 0, null, { feature: "g", minutes: 5, owners: [B] }),
  ];
  const calls = [madeCall(A, { state: "working" }), madeCall(B, { state: "working" })];
  const drift = driftOf(told(steps, { calls, events: [waited(1, "b", 2, 6, B)] }), min(8));
  expect(drift).toMatchObject({ moves: [], waited: 4 * MINUTE, first: min(30), last: min(30) });
});

it("says that a step had stopped once the plan has an end again", () => {
  const calls = [
    madeCall(A, { state: "ended", ended: { at: min(5), how: "closed" } }),
    madeCall(B, { state: "working" }),
  ];
  const steps = [did("a", 0, 12, { minutes: 10, owners: [A, B] }), madeStep("b", { minutes: 4 })];
  const changes = [changed(3, "done", 12, "a", { conversation: B }), changed(1, "start", 0, "a")];
  const drift = driftOf(told(steps, { calls, changes }), min(12));
  expect(drift.ends.some(({ end }) => end === null)).toBe(true);
  expect(drift.moves).toMatchObject([{ cause: "stopped", step: "a", by: 2 * MINUTE }]);
});

it("says that a finished step was taken up again", () => {
  const changes = [
    changed(3, "reopen", 4, "a"),
    changed(2, "done", 3, "a"),
    changed(1, "start", 0, "a"),
  ];
  const steps = [did("a", 0, null, { minutes: 20 }), madeStep("b", { minutes: 4, after: ["a"] })];
  expect(moves(5, steps, { changes })).toEqual([
    ["faster", "a", 2.75, 3, -17, 7],
    ["late", "b", 3, 3.75, 0.75, 7.75],
    ["undone", "a", 3.75, 4, 16.25, 24],
  ]);
});

it("says that an undo set a finished step back", () => {
  const changes = [
    changed(3, "undo", 4, "a", { conversation: null }),
    changed(2, "done", 3, "a"),
    changed(1, "start", 0, "a"),
  ];
  const back = madeStep("a", { undone: min(4), minutes: 20 });
  const steps = [back, madeStep("b", { minutes: 4, after: ["a"] })];
  expect(moves(5, steps, { changes }).slice(-2)).toEqual([
    ["undone", "a", 3.75, 4, 20.25, 28],
    // Nobody took it up again since.
    ["late", "a", 4, 5, 1, 29],
  ]);
});

it("does not list a move of less than 0.45 minutes", () => {
  const steps = [did("a", 0, 10.4, { minutes: 10 }), did("b", 10.4, null, { minutes: 5 })];
  expect(moves(12, steps)).toEqual([]);
});

it("gives the way of the end as the moments at which it turns", () => {
  const steps = [
    did("a", 0, 12, { minutes: 10 }),
    did("b", 12, null, { minutes: 5, after: ["a"] }),
  ];
  expect(driftOf(told(steps), min(14)).ends).toEqual([
    { at: min(0), end: min(15) },
    { at: min(10), end: min(15) },
    { at: min(12), end: min(17) },
    { at: min(14), end: min(17) },
  ]);
});

it("begins when the person let the plan start", () => {
  const events = [waited(1, null, 0, 3)];
  const steps = [did("a", 3, null, { minutes: 5 })];
  expect(driftOf(told(steps, { events }), min(4)).ends[0]).toEqual({ at: min(3), end: min(8) });
  const of = { state: "proposed" as const };
  const asked = { of, events: [waited(1, null, 0, null)] };
  expect(driftOf(told([madeStep("a", { minutes: 5 })], asked), min(4)).ends).toEqual([]);
  expect(driftOf({ ...told([]), plan: null }, min(4)).ends).toEqual([]);
});
