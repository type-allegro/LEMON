import { describe, expect, it } from "vitest";
import { ringOf } from "./ring.ts";

const around = (size: number) => 2 * Math.PI * (size / 2 - 1.5);

describe("the ring of a step that is being done", () => {
  it("is the part of the way around", () => {
    expect(ringOf(16, 0.5)).toEqual({ radius: 6.5, around: around(16), drawn: around(16) / 2 });
    expect(ringOf(24, 0.25).drawn).toBeCloseTo(around(24) / 4);
  });

  it("is seen when it has just begun", () => {
    expect(ringOf(16, 0).drawn).toBeCloseTo(around(16) * 0.06);
    expect(ringOf(16, 0.01).drawn).toBeCloseTo(around(16) * 0.06);
  });

  it("draws no part that nobody told", () => {
    expect(ringOf(16).drawn).toBe(ringOf(16, 0).drawn);
    expect(ringOf(16, Number.NaN).drawn).toBe(ringOf(16, 0).drawn);
  });

  it("is never more than all of it", () => {
    expect(ringOf(16, 1).drawn).toBeCloseTo(around(16));
    expect(ringOf(16, 7).drawn).toBeCloseTo(around(16));
  });
});
