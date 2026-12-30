// What the block of a feature says (docs/canvas-timeline.md section 12): how it is drawn, how far it is
// and for how long. Nothing is said that the host did not say.
import { describe, expect, it } from "vitest";
import { byStep } from "../../scene/forecast.ts";
import { sceneNow } from "../../scene/scene.ts";
import { A, asks, B, did, feature, madeStep, min, told, waited } from "../../scene/testing.ts";
import { waitsOf } from "../../scene/then.ts";
import type { SceneFeature, StepLook } from "../../scene/types.ts";
import { countOf, drawnOf, featuresOf, isKept, lineOf, lookOf, type Shown } from "./shown.ts";

const NONE = { todo: 0, doing: 0, waiting: 0, stopped: 0, done: 0, dropped: 0 };
const looks = (some: Partial<Record<StepLook, number>>): SceneFeature["looks"] => ({
  ...NONE,
  ...some,
});
const at = (of: ReturnType<typeof told>, minute: number): Shown[] =>
  featuresOf(sceneNow(of, min(minute)), byStep(waitsOf(of)));
const one = (more: Partial<Shown>): Shown => ({
  ...{ id: "f", name: "f", after: [], look: "todo", percent: 0, isWorked: false, agents: [] },
  ...{ minutes: null, since: null, number: null, ...more },
});

describe("the state", () => {
  it("is that of the step that needs the person most, then of the one that goes on", () => {
    expect(lookOf(looks({ waiting: 1, stopped: 1, doing: 1, done: 1, todo: 1 }))).toBe("waiting");
    expect(lookOf(looks({ stopped: 1, doing: 1, done: 1 }))).toBe("stopped");
    expect(lookOf(looks({ doing: 1, done: 1, todo: 1 }))).toBe("doing");
    expect(lookOf(looks({ done: 2, dropped: 1 }))).toBe("done");
    expect(lookOf(looks({ todo: 2 }))).toBe("todo");
  });

  it("goes on between two steps, and is that of the dropped ones when there are no others", () => {
    expect(lookOf(looks({ done: 1, todo: 1 }))).toBe("doing");
    expect(lookOf(looks({ dropped: 2 }))).toBe("dropped");
    expect(lookOf(NONE)).toBe("todo");
  });

  it("is what the filter goes by", () => {
    const kept = (filter: "all" | "moving" | "mine") =>
      (["todo", "doing", "waiting", "stopped", "done"] as const).filter((look) =>
        isKept(one({ look }), filter),
      );
    expect(kept("all")).toHaveLength(5);
    expect(kept("moving")).toEqual(["doing", "waiting", "stopped"]);
    expect(kept("mine")).toEqual(["waiting"]);
  });
});

describe("a feature of several steps", () => {
  const f = { feature: "f" };

  it("was worked on while one of its steps was, without the time the person was asked", () => {
    const all = told(
      [
        // Ten minutes, two of them at the same time as the next step, and three the person was asked.
        did("a", 0, 10, f),
        did("b", 8, null, { ...f, owners: [B] }),
        madeStep("c", f),
      ],
      { events: [waited(1, "a", 2, 5)] },
    );
    expect(at(all, 20)).toEqual([
      expect.objectContaining({ look: "doing", minutes: 17, agents: ["codex"], number: null }),
    ]);
  });

  it("is worked on only while a step is being done, whoever does it", () => {
    const [between] = at(told([did("a", 0, 10, f), madeStep("b", f)]), 20);
    expect(between).toMatchObject({ look: "doing", isWorked: false, agents: [], minutes: 10 });
    const [alone] = at(told([did("a", 0, null, { ...f, owners: [] })]), 20);
    expect(alone).toMatchObject({ look: "doing", isWorked: true, agents: [] });
  });

  it("says nothing of a time nobody saw", () => {
    const [shown] = at(told([{ ...did("a", 0, null, f), started: null }]), 20);
    expect(shown).toMatchObject({ look: "doing", minutes: null });
  });

  it("waits since its oldest request, with the number of that one", () => {
    const all = told([did("a", 0, null, f), did("b", 0, null, { ...f, owners: [B] })], {
      // The host gives the oldest first.
      requests: [asks("early", "b", 4, { call: B, agent: "codex" }), asks("late", "a", 9)],
    });
    expect(at(all, 12)).toEqual([
      expect.objectContaining({ look: "waiting", minutes: 8, number: 1 }),
    ]);
  });

  it("has nobody at it while it is to do or done", () => {
    const [todo] = at(told([madeStep("a", { ...f, owners: [A] })]), 5);
    expect(todo).toMatchObject({ look: "todo", agents: [], minutes: null });
    expect(at({ ...told([]), plan: null }, 5)).toEqual([]);
  });
});

describe("the second line", () => {
  it("says how far it is and for how long", () => {
    expect(lineOf(one({ look: "doing", percent: 85, minutes: 9 }))).toBe("85%, 9 min");
    expect(lineOf(one({ look: "doing", percent: 0, minutes: 0 }))).toBe("0%, just now");
    expect(lineOf(one({ look: "doing", percent: 40 }))).toBe("40%");
    expect(lineOf(one({ look: "doing", percent: null }))).toBeNull();
    expect(lineOf(one({ look: "waiting", minutes: 3 }))).toBe("Waiting 3 min");
    expect(lineOf(one({ look: "waiting", minutes: 0 }))).toBe("Waiting, just now");
    expect(lineOf(one({ look: "stopped", since: min(134) }))).toMatch(/^Stopped at \d\d:\d\d$/);
    expect(lineOf(one({ look: "done", percent: 100 }))).toBeNull();
  });
});

describe("the line into a feature", () => {
  it("flows only where somebody is at it", () => {
    const works = { look: "doing", isWorked: true } as const;
    expect(drawnOf(one({ ...works, agents: ["codex"] }))).toEqual({
      ...{ look: "doing", agent: "codex" },
    });
    expect(drawnOf(one(works))).toEqual({ look: "doing", agent: null });
    // Between two of its steps.
    expect(drawnOf(one({ look: "doing" })).look).toBe("done");
    expect(drawnOf(one({ look: "waiting", agents: ["codex"] }))).toEqual({
      ...{ look: "held", agent: null },
    });
    expect(
      (["stopped", "done", "todo", "dropped"] as const).map((look) => drawnOf(one({ look })).look),
    ).toEqual(["done", "done", "todo", "off"]);
  });
});

describe("the count", () => {
  it("leaves out a feature whose steps were all dropped", () => {
    const of = (id: string, some: Partial<Record<StepLook, number>>) => ({
      ...{ ...feature(id), looks: looks(some), steps: [], calls: [] },
    });
    expect(
      countOf([of("a", { done: 1 }), of("b", { done: 1, todo: 1 }), of("c", { dropped: 1 })]),
    ).toEqual({ count: 2, done: 1 });
  });
});
