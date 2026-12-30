import { describe, expect, it } from "vitest";
import { handleOf, scale, SPAN, spanOf, tick } from "./scale.ts";

describe("the scale of time", () => {
  it("puts a time at its place and finds the time of a place", () => {
    const s = scale(100, 600, 0, 50 * 60_000);
    expect(s.perMinute).toBe(12);
    expect(s.at(25 * 60_000)).toBe(400);
    expect(s.time(400)).toBe(25 * 60_000);
  });

  it("takes the smallest step whose labels do not touch", () => {
    expect(tick(90)).toBe(1);
    expect(tick(12)).toBe(10);
    expect(tick(17.9)).toBe(10);
    expect(tick(18)).toBe(5);
    expect(tick(0.5)).toBe(240);
    expect(tick(12, 54)).toBe(5);
  });

  it("has the handle of the zoom on a scale of logarithms", () => {
    expect(handleOf(SPAN.most)).toBe(0);
    expect(handleOf(SPAN.least)).toBeCloseTo(100);
    expect(spanOf(0)).toBe(SPAN.most);
    expect(spanOf(100)).toBeCloseTo(SPAN.least);
    expect(spanOf(handleOf(SPAN.first))).toBeCloseTo(SPAN.first);
  });
});
