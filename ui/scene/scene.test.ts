// The scene of now: the looks of the steps, the requests with their numbers, who is there, and the last
// change of the plan (docs/canvas-timeline.md sections 3 and 5). Minutes count from noon.
import { expect, it } from "vitest";
import type { Reason } from "../../shared/plan.ts";
import { sceneNow } from "./scene.ts";
import {
  A,
  B,
  asks,
  changed,
  did,
  feature,
  made,
  madeCall,
  madeStep,
  min,
  MINUTE,
  nas,
  NOON,
  told,
} from "./testing.ts";

const because = (kind: Reason["kind"], at: number): Reason => ({
  ...{ kind, text: `why ${kind}`, at: min(at), conversation: A },
});

it("gives each step its look and since when it has it", () => {
  const left = "cursor/gone";
  const steps = [
    did("done", 0, 5),
    did("doing", 5, null),
    did("waiting", 6, null, { owners: [B] }),
    did("stopped", 2, null, { owners: [left] }),
    madeStep("todo"),
    madeStep("asked"),
    madeStep("added", { reason: because("added", 7) }),
    madeStep("dropped", { state: "dropped", reason: because("dropped", 8) }),
  ];
  const calls = [
    madeCall(A, { state: "working" }),
    madeCall(B, { state: "waiting" }),
    madeCall(left, { state: "ended", ended: { at: min(4), how: "closed" } }),
  ];
  const requests = [asks("q", "waiting", 8, { call: B }), asks("r", "asked", 9)];
  const scene = sceneNow(told(steps, { calls, requests }), min(10));
  expect(scene.steps.map(({ look, since }) => [look, (since! - NOON) / MINUTE])).toEqual([
    ["done", 5],
    ["doing", 5],
    ["waiting", 8],
    ["stopped", 4],
    ["todo", 0],
    ["waiting", 9],
    ["todo", 7],
    ["dropped", 8],
  ]);
  expect(scene.steps[2]).toMatchObject({ request: "q", number: 1, calls: [B], agents: ["codex"] });
  expect(scene.steps[1]).toMatchObject({ request: null, number: null });
  expect(scene.features[0]!.looks).toEqual({
    ...{ todo: 2, doing: 1, waiting: 2, stopped: 1, done: 1, dropped: 1 },
  });
  expect(scene.percent).toMatchObject({ steps: 7, done: 1 });
});

it("keeps the check of a step that is done while a request names it", () => {
  const scene = sceneNow(told([did("a", 0, 5)], { requests: [asks("q", "a", 6)] }), min(8));
  expect(scene.steps[0]).toMatchObject({ look: "done", request: null });
});

it("does not know since when a step is done that came as done", () => {
  expect(sceneNow(told([madeStep("a", { state: "done" })]), min(1)).steps[0]!.since).toBeNull();
});

it("marks a step as new for four minutes, until it is done", () => {
  const isNew = (minutes: number, step = madeStep("a", { reason: because("added", 1) })) =>
    sceneNow(told([step]), min(minutes)).steps[0]!.came;
  expect(isNew(4.9)).toEqual({ at: min(1), why: "why added", isNew: true });
  expect(isNew(5)!.isNew).toBe(false);
  expect(isNew(3, did("a", 1, 2, { reason: because("split", 1) }))!.isNew).toBe(false);
  expect(isNew(3, madeStep("a", { reason: because("resized", 1) }))).toBeNull();
});

it("says of a step to do that an undo set it back, and since when", () => {
  const back = madeStep("back", { undone: min(8), reason: because("added", 7) });
  const steps = [
    back,
    madeStep("never"),
    did("again", 9, null, { undone: null }),
    { ...back, id: "asked" },
    madeStep("dropped", { state: "dropped", undone: min(8), reason: because("dropped", 9) }),
  ];
  const { steps: now } = sceneNow(told(steps, { requests: [asks("q", "asked", 9)] }), min(10));
  expect(now.map(({ look, undone }) => [look, undone])).toEqual([
    ["todo", min(8)],
    ["todo", null],
    ["doing", null],
    // What it asks the person goes before that it was set back.
    ["waiting", null],
    ["dropped", null],
  ]);
  expect(now[0]!.since).toBe(min(8));
  // It was done once, so it is not new any more.
  expect(now[0]!.came).toMatchObject({ isNew: false });
});

it("numbers the requests from the oldest and says what waits for each", () => {
  const steps = [
    did("a", 0, null),
    madeStep("b", { after: ["a"] }),
    madeStep("c", { after: ["b"] }),
    did("d", 0, 2, { after: ["a"] }),
    madeStep("e", { after: ["d"] }),
    madeStep("f", { after: ["a"], state: "dropped" }),
    madeStep("g", { after: ["f", "h"] }),
    did("h", 1, null),
  ];
  const requests = [
    asks("first", "a", 2),
    asks("question", "h", 3, { goesOn: true }),
    asks("second", "a", 4.5),
    asks("none", null, 5),
  ];
  const scene = sceneNow(told(steps, { requests }), min(5.9));
  expect(
    scene.requests.map(({ id, number, minutes, holds, blocks }) => [
      id,
      number,
      minutes,
      holds,
      blocks,
    ]),
  ).toEqual([
    ["first", 1, 3, true, ["b", "c"]],
    ["question", 2, 2, false, []],
    ["second", 3, 1, true, ["b", "c"]],
    ["none", 4, 0, true, []],
  ]);
  // The agent goes on without the answer.
  expect(scene.steps.at(-1)!.look).toBe("doing");
  expect(scene.steps[0]).toMatchObject({ request: "first", number: 1 });
});

it("says what each conversation is on, and what it did last where every event is given", () => {
  const steps = [did("a", 0, null), did("b", 3, null), did("c", 1, null, { owners: [B] })];
  const calls = [
    madeCall(A, { state: "working" }),
    madeCall(B, { state: "waiting" }),
    madeCall("cursor/c", { state: "idle" }),
  ];
  const events = [
    made(1, "edit", min(1)),
    made(2, "check", min(2)),
    made(3, "read", min(3), { call: B }),
  ];
  const more = { calls, events, requests: [asks("q", "c", 4, { call: B })] };
  const on = (whole: boolean) =>
    sceneNow(told(steps, { ...more, whole }), min(5)).calls.map(({ step, does }) => [step, does]);
  expect(on(true)).toEqual([
    ["b", "check"],
    ["c", "read"],
    [null, null],
  ]);
  expect(on(false)[0]).toEqual(["b", null]);
});

it("tells the percentages as the host does", () => {
  const was = { value: 80, reason: "more", at: min(2) };
  const of = {
    percent: { value: 60, done: 3, total: 5, estimate: true, was },
    features: [feature("late", { order: 1, percent: 10 }), feature("f", { percent: 90 })],
  };
  const scene = sceneNow(told([did("a", 0, 1)], { of }), min(3));
  expect(scene.percent).toEqual({ value: 60, estimate: true, steps: 1, done: 1, was, undone: 0 });
  expect(scene.features.map(({ id, percent, steps }) => [id, percent, steps])).toEqual([
    ["f", 90, ["a"]],
    ["late", 10, []],
  ]);
});

it("counts the steps an undo set back when the percentage fell", () => {
  const steps = [madeStep("a", { undone: min(4) }), madeStep("b", { undone: min(4) })];
  const undone = (at: number, ...changes: ReturnType<typeof changed>[]) => {
    const was = { value: 54, reason: "undone", at: min(at) };
    const percent = { value: 20, done: 0, total: 2, estimate: true, was };
    return sceneNow(told(steps, { changes, of: { percent } }), min(9)).percent!.undone;
  };
  const both = [changed(3, "undo", 4, "b"), changed(2, "undo", 4, "a")];
  expect(undone(4, ...both)).toBe(2);
  // The next undo made it fall further. A step that went back twice is one step.
  expect(undone(4, changed(5, "undo", 7, "a"), changed(4, "undo", 7, "c"), ...both)).toBe(3);
  // The plan grew first, and that is why it fell.
  expect(undone(3, ...both, changed(1, "add", 3, "b"))).toBe(0);
  // An undo before the fall made another one.
  expect(undone(6, changed(4, "add", 6, "c"), ...both)).toBe(0);
  expect(undone(4)).toBe(0);
});

it("tells the last change of the plan with the end before and after it", () => {
  const steps = [
    did("a", 0, null, { minutes: 10 }),
    madeStep("old", { state: "dropped", minutes: 5, after: ["a"], reason: because("dropped", 4) }),
    madeStep("new", { minutes: 12, after: ["a"], reason: because("added", 4) }),
    madeStep("before", { minutes: 1, reason: because("added", 2) }),
  ];
  const changes = [
    changed(5, "now", 5, "a", { before: 40, after: 41 }),
    changed(4, "add", 4, "new", { before: 50, after: 40 }),
    changed(3, "drop", 4, "old", { before: 45, after: 50 }),
    changed(2, "add", 2, "before", { before: 50, after: 45 }),
  ];
  const { changed: last } = sceneNow(told(steps, { changes }), min(6));
  expect(last).toMatchObject({
    at: min(4),
    added: [{ id: "new", kind: "added", name: "Step new", why: "why added", was: null }],
    dropped: [{ id: "old", why: "why dropped", was: { begin: min(10), end: min(15) } }],
    altered: [],
    percent: { before: 45, after: 40 },
    end: { before: min(16), after: min(23) },
  });
  expect(sceneNow(told(steps), min(6)).changed!.percent).toBeNull();
});

it("does not say the end before a change whose steps are not kept as they were", () => {
  const steps = [madeStep("a", { minutes: 5, reason: because("resized", 4) })];
  expect(sceneNow(told(steps), min(6)).changed).toMatchObject({
    altered: [{ id: "a", kind: "resized" }],
    end: { before: null, after: min(9) },
  });
});

it("has no steps, no percentage and no end without a plan", () => {
  const scene = sceneNow({ ...told([]), plan: null, requests: [asks("q", null, 1)] }, min(3));
  expect(scene).toMatchObject({
    ...{ plan: null, percent: null, features: [], steps: [], changed: null, end: null },
    requests: [{ id: "q", number: 1, minutes: 2 }],
    calls: [{ id: A, step: null }],
  });
});

it("says on which paired computer a conversation is, and the step it is at or was at last", () => {
  const place = nas();
  const steps = [
    did("here", 0, null),
    did("there", 0, null, { owners: [A, B] }),
    did("asked", 0, null, { owners: [A, B] }),
    did("back", 0, 5, { owners: [B, A] }),
    madeStep("todo", { owners: [B] }),
  ];
  const calls = [madeCall(A, { state: "working" }), madeCall(B, { state: "working" })];
  const all = told(steps, {
    ...{ calls, requests: [asks("q", "asked", 8)], places: { [B]: place } },
  });
  const scene = sceneNow(all, min(10));
  expect(scene.calls.map((call) => call.place)).toEqual([undefined, place]);
  expect(scene.steps.map((step) => [step.id, step.place])).toEqual([
    ["here", undefined],
    ["there", place],
    // It waits for an answer to the one that is here.
    ["asked", undefined],
    ["back", undefined],
    ["todo", undefined],
  ]);
  const plain = sceneNow(told(steps, { calls }), min(10));
  expect([...plain.calls, ...plain.steps].some((one) => "place" in one)).toBe(false);
});
