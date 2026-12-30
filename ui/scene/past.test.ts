// The scene at an earlier moment (docs/canvas-timeline.md section 6). Minutes count from noon.
import { describe, expect, it } from "vitest";
import type { PlanStep } from "../../shared/plan.ts";
import { scenePast } from "./past.ts";
import {
  A,
  B,
  asks,
  changed,
  did,
  made,
  madeCall,
  madeStep,
  min,
  told,
  waited,
} from "./testing.ts";

const reason = (kind: "added" | "dropped" | "split" | "resized", at: number) => ({
  reason: { kind, text: `why ${kind}`, at: min(at), conversation: A },
});

const steps = [
  did("a", 1, 5, { tasks: [{ name: "t", done: true }] }),
  did("b", 5, 12, { after: ["a"], minutes: 9, tasks: [{ name: "t", done: true }] }),
  madeStep("gone", { state: "dropped", ...reason("dropped", 8) }),
  madeStep("later", { ...reason("added", 8), feature: "more" }),
];
const changes = [
  changed(6, "done", 12, "b", { before: 60, after: 100 }),
  changed(5, "add", 8, "later", { before: 70, after: 60 }),
  changed(4, "drop", 8, "gone", { before: 50, after: 70 }),
  changed(3, "done", 5, "a", { before: 30, after: 50 }),
  changed(1, "set", 0, null),
];
const events = [
  made(1, "prompt", min(0)),
  waited(2, "b", 6, 9),
  made(3, "edit", min(10)),
  made(4, "prompt", min(20)),
  made(5, "read", min(21)),
];
const all = told(steps, { changes, events });

it("tells the steps by their times", () => {
  const then = scenePast(all, min(7));
  expect(then).toMatchObject({ past: true, at: min(7) });
  expect(then.steps.map(({ id, look }) => [id, look])).toEqual([
    ["a", "done"],
    ["b", "waiting"],
    ["gone", "todo"],
  ]);
  expect(then.features.map(({ id }) => id)).toEqual(["f"]);
  expect(scenePast(all, min(10)).steps.map(({ look }) => look)).toEqual([
    ...["done", "doing", "dropped", "todo"],
  ]);
});

it("does not say how far an unfinished step was", () => {
  const [a, b, gone] = scenePast(all, min(7)).steps;
  expect([a!.part, b!.part, gone!.part]).toEqual([1, null, 0]);
  expect([a!.tasks, b!.tasks]).toEqual([[{ name: "t", done: true }], [{ name: "t", done: null }]]);
  expect(b).toMatchObject({ now: null, started: min(5), ended: null, calls: [A] });
});

it("takes the percentage from the changes, and that of a feature only at its two ends", () => {
  const value = (at: number) => scenePast(all, min(at)).percent!.value;
  expect([0, 5, 8, 11, 12].map(value)).toEqual([0, 50, 60, 60, 100]);
  // The oldest changes are not kept for ever.
  expect(
    scenePast(told(steps, { changes: changes.slice(0, 2) }), min(5)).percent!.value,
  ).toBeNull();
  const of = (at: number) => scenePast(all, min(at)).features[0]!.percent;
  expect([0, 7, 12].map(of)).toEqual([0, null, 100]);
});

it("shows what waited then, and cannot answer it", () => {
  const { requests, steps: then } = scenePast(all, min(8));
  expect(requests).toMatchObject([
    { id: "2", number: 1, minutes: 2, step: "b", agent: "claude-code", request: null },
  ]);
  expect(then[1]).toMatchObject({ request: "2", number: 1, since: min(6) });
  // What waits now did not wait then.
  const now = told(steps, { changes, events, requests: [asks("q", "b", 30)] });
  expect(scenePast(now, min(10)).requests).toEqual([]);
});

it("tells the end as it was expected then", () => {
  // 9 minutes and 2 of the wait so far, a minute until the answer.
  expect(scenePast(all, min(8)).end!.steps["b"]).toMatchObject({ why: "waiting", end: min(17) });
  expect(scenePast(all, min(10)).end!.steps["b"]!.end).toBe(min(17));
});

it("says who was there and whether they worked", () => {
  const ended = madeCall(B, {
    state: "ended",
    ended: { at: min(15), how: "closed" },
    called: min(3),
  });
  const more = told([...steps, did("c", 3, 4, { owners: [B] })], {
    ...{ changes, calls: [madeCall(A, { state: "idle", called: min(20) }), ended] },
    events: [...events, made(6, "read", min(13), { call: B })],
  });
  const states = (at: number) => scenePast(more, min(at)).calls.map(({ id, state }) => [id, state]);
  expect(states(1)).toEqual([[A, "working"]]);
  expect(states(7)).toEqual([
    [A, "waiting"],
    [B, "idle"],
  ]);
  expect(states(14)[1]).toEqual([B, "idle"]);
  // The next thing that happened was a new instruction: its turn was over.
  expect(states(16)).toEqual([
    [A, "idle"],
    [B, "ended"],
  ]);
});

it("lets a step that was taken up again be done before", () => {
  const again = [did("a", 1, null)];
  const log = [
    changed(3, "reopen", 9, "a"),
    changed(2, "done", 4, "a"),
    changed(1, "start", 1, "a"),
  ];
  const look = (at: number) => scenePast(told(again, { changes: log }), min(at)).steps[0]!;
  expect([look(3).look, look(6).look, look(10).look]).toEqual(["doing", "done", "doing"]);
  expect(look(6).ended).toBe(min(4));
});

describe("a step that an undo set back", () => {
  const log = [
    changed(4, "undo", 9, "a", { conversation: null }),
    changed(3, "done", 4, "a"),
    changed(2, "task_done", 3, "a"),
    changed(1, "start", 1, "a"),
  ];
  const tasks = [{ name: "t", done: false }];
  /** What the host keeps of it: nothing of the work that was taken back. */
  const back = madeStep("a", { undone: min(9), tasks });
  const then = (step: PlanStep, at: number, changes = log) =>
    scenePast(told([step], { changes }), min(at)).steps[0]!;

  it("is as it was before the undo, and to do again from then on", () => {
    const looks = [0, 2, 6, 8.9, 9, 12].map((at) => {
      const { look, undone } = then(back, at);
      return [look, undone];
    });
    expect(looks).toEqual([
      ["todo", null],
      ["doing", null],
      ["done", null],
      ["done", null],
      ["todo", min(9)],
      ["todo", min(9)],
    ]);
    expect(then(back, 6)).toMatchObject({
      ...{ started: min(1), ended: min(4), since: min(4), part: 1, calls: [A] },
      tasks: [{ name: "t", done: true }],
    });
    expect(then(back, 12)).toMatchObject({
      ...{ ended: null, since: min(9), part: 0, tasks: [{ name: "t", done: false }] },
    });
  });

  it("goes on when an agent took it up again", () => {
    const again = did("a", 12, null, { undone: null, tasks });
    const changes = [changed(5, "start", 12, "a"), ...log];
    const looks = [2, 6, 10, 12].map((at) => then(again, at, changes));
    expect(looks.map(({ look, undone, started }) => [look, undone, started])).toEqual([
      ["doing", null, min(1)],
      ["done", null, min(1)],
      ["todo", min(9), null],
      ["doing", null, min(12)],
    ]);
    // It is finished again, and was set back again.
    const twice = [changed(7, "undo", 16, "a"), changed(6, "done", 15, "a"), ...changes];
    const more = [6, 10, 13, 15, 16].map((at) => then({ ...back, undone: min(16) }, at, twice));
    expect(more.map(({ look, undone, ended }) => [look, undone, ended])).toEqual([
      ["done", null, min(4)],
      ["todo", min(9), null],
      ["doing", null, null],
      ["done", null, min(15)],
      ["todo", min(16), null],
    ]);
  });

  it("was being done before when nobody had finished it", () => {
    const changes = [log[0]!, log[3]!];
    expect([0, 6, 9].map((at) => then(back, at, changes).look)).toEqual(["todo", "doing", "todo"]);
  });

  it("is told by the plan when its changes are not kept any more", () => {
    expect(then(back, 12, []).undone).toBe(min(9));
    // That it was done is still in the undo.
    expect(then(back, 8, log.slice(0, 1))).toMatchObject({ look: "done", ended: null });
  });

  it("is one of two that went back together", () => {
    const both = [
      changed(6, "undo", 9, "b", { conversation: null, before: 40, after: 0 }),
      changed(5, "undo", 9, "a", { conversation: null, before: 80, after: 40 }),
      changed(4, "done", 7, "b", { before: 40, after: 80 }),
      changed(3, "done", 4, "a", { before: 0, after: 40 }),
      changed(2, "start", 4, "b"),
      changed(1, "start", 1, "a"),
    ];
    const all = told([back, { ...back, id: "b" }], { changes: both });
    const at = (minutes: number) => {
      const { steps, percent } = scenePast(all, min(minutes));
      return [...steps.map(({ look }) => look), percent!.value, percent!.done];
    };
    expect([5, 8, 9].map(at)).toEqual([
      ["done", "doing", 40, 1],
      ["done", "done", 80, 2],
      ["todo", "todo", 0, 0],
    ]);
  });
});

it("lets the parts of a split step stand for it before", () => {
  const parts = [did("a", 6, null, reason("split", 5)), madeStep("b", reason("split", 5))];
  const then = scenePast(told(parts), min(3));
  expect(then.steps.map(({ look, came }) => [look, came])).toEqual([
    ["todo", null],
    ["todo", null],
  ]);
});

it("knows a step as added also when it got another reason since", () => {
  const step = madeStep("a", reason("resized", 9));
  const log = [changed(2, "resize", 9, "a"), changed(1, "add", 4, "a", { reason: "needed" })];
  const at = (minutes: number) => scenePast(told([step], { changes: log }), min(minutes)).steps;
  expect(at(3)).toEqual([]);
  expect(at(5)[0]!.came).toEqual({ at: min(4), why: "needed", isNew: true });
});

it("has no plan before it was made", () => {
  const then = scenePast(all, min(-1));
  expect(then).toMatchObject({ plan: null, percent: null, end: null, steps: [] });
});
