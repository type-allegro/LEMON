// What a feature is as a whole at 25 %, and the step the next level begins with.
import { describe, expect, it } from "vitest";
import type { SceneStep, StepLook } from "../../scene/types.ts";
import { nas } from "../../scene/testing.ts";
import { beginOf, lookOf, numberOf, waitsOf } from "./feature.ts";

const none = { todo: 0, doing: 0, waiting: 0, stopped: 0, done: 0, dropped: 0 };
const look = (looks: Partial<Record<StepLook, number>>) => lookOf({ looks: { ...none, ...looks } });
type Its = Pick<SceneStep, "id" | "look" | "number">;
const its = (...all: [string, StepLook, number?][]): Its[] =>
  all.map(([id, look, number = null]) => ({ id, look, number }));

describe("a feature", () => {
  it("waits while one of its steps does, whatever the others are", () => {
    expect(look({ waiting: 1, stopped: 1, doing: 1, done: 1 })).toBe("waiting");
    expect(look({ stopped: 1, doing: 1 })).toBe("stopped");
    expect(look({ doing: 1, todo: 2 })).toBe("doing");
  });

  it("is begun while some of its steps are done, also when nobody works on it", () => {
    expect(look({ done: 1, todo: 1 })).toBe("doing");
    expect(look({ todo: 2, dropped: 1 })).toBe("todo");
  });

  it("is done when nothing is left, and dropped when nothing was done", () => {
    expect(look({ done: 2, dropped: 1 })).toBe("done");
    expect(look({ dropped: 1 })).toBe("dropped");
    expect(look({})).toBe("todo");
  });
});

describe("the number of a feature", () => {
  it("is that of its oldest request", () => {
    expect(numberOf(its(["a", "waiting", 3], ["b", "waiting", 2], ["c", "done"]))).toBe(2);
  });
  it("is not there while no step waits", () => {
    expect(numberOf(its(["a", "doing", 1], ["b", "todo"]))).toBeNull();
  });
});

describe("what a feature waits for", () => {
  const waiting = (id: string, number: number, away?: number | null) => ({
    ...{ id, number, look: "waiting" as const },
    ...(away !== undefined && { place: nas(away) }),
  });
  it("is asked of the person while its computer is connected", () => {
    expect(waitsOf([waiting("a", 2)])).toEqual({ number: 2, isMute: false });
    expect(waitsOf([waiting("a", 2, null)])).toEqual({ number: 2, isMute: false });
    expect(waitsOf([waiting("a", 1, 5), waiting("b", 2)])).toEqual({ number: 2, isMute: false });
  });
  it("keeps its number alone while that is away", () => {
    expect(waitsOf([waiting("a", 2, 5), waiting("b", 1, 5)])).toEqual({ number: 1, isMute: true });
    expect(waitsOf(its(["a", "done"]))).toEqual({ number: null, isMute: false });
  });
});

describe("the step a feature begins with", () => {
  it("is the one of its oldest request", () => {
    expect(beginOf(its(["a", "doing"], ["b", "waiting", 3], ["c", "waiting", 2]))).toBe("c");
  });
  it("is else the one to look at, the one that goes on and the one that comes next", () => {
    expect(beginOf(its(["a", "doing"], ["b", "stopped"]))).toBe("b");
    expect(beginOf(its(["a", "done"], ["b", "todo"], ["c", "doing"]))).toBe("c");
    expect(beginOf(its(["a", "done"], ["b", "todo"], ["c", "todo"]))).toBe("b");
  });
  it("is the first one when all are done, and none without steps", () => {
    expect(beginOf(its(["a", "dropped"], ["b", "done"], ["c", "done"]))).toBe("b");
    expect(beginOf(its(["a", "dropped"]))).toBe("a");
    expect(beginOf([])).toBeNull();
  });
});
