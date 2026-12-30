import { describe, expect, it } from "vitest";
import type { Part } from "../../scene/clips.ts";
import { levelOf, patternOf, type Ground } from "./pattern.ts";

/** One px is one second. */
const ground: Ground = { from: 0, now: 400_000, perMs: 0.001, width: 400, height: 20 };
const part = (kind: Part["kind"], from: number, to: number | null, more: Partial<Part> = {}) => ({
  ...{ kind, from: from * 1000, to: to === null ? null : to * 1000 },
  ...{ ok: null, edits: [], lines: 0, ...more },
});
const count = (path: string) => (path.match(/M/g) ?? []).length;
/** The place and the height of each bar. */
const bars = (path: string) =>
  [...path.matchAll(/M([\d.-]+) [\d.]+v([\d.]+)/g)].map(([, x, high]) => [Number(x), Number(high)]);

describe("the pattern of a clip", () => {
  it("is dots for reading, short lines for planning, even bars for a check", () => {
    const made = patternOf(
      [part("read", 0, 73), part("plan", 100, 199), part("check", 200, 263, { ok: true })],
      ground,
    );
    expect([made.dots, made.dashes, made.even].map(count)).toEqual([10, 8, 10]);
    expect(made.dots).toMatch(/^M3 10h\.01M10 10h\.01/);
    expect(made.dashes).toMatch(/^M100 10h8M112 10h8/);
    expect(made.even).toMatch(/^M201\.5 4V16/);
    expect([made.bars, made.failed]).toEqual(["", []]);
  });

  it("is as high as the lines that changed at that moment", () => {
    const edits = [
      { at: 50_000, lines: 2 },
      { at: 150_000, lines: 40 },
    ];
    const high = bars(patternOf([part("edit", 0, 200, { edits, lines: 42 })], ground).bars);
    expect(high).toHaveLength(49);
    const near = (x: number) => high.find(([place]) => Math.abs(place! - x) <= 2)![1]!;
    expect(near(150)).toBeCloseTo(20 * 0.96 - 2.4);
    expect(near(50)).toBeGreaterThan(near(100));
    expect(near(150)).toBeGreaterThan(near(50));
    // Nothing changed there: a point.
    expect(near(100)).toBeCloseTo(0.1);
  });

  it("grows with the lines up to the full height", () => {
    const some = [0, 1, 5, 16, 32, 500].map(levelOf);
    expect(some[0]).toBe(0);
    expect(some.toSorted((a, b) => a - b)).toEqual(some);
    expect(some.at(-1)).toBe(1);
  });

  it("is low for a command, which says no lines", () => {
    const high = bars(patternOf([part("run", 0, 100)], ground).bars).map(([, one]) => one);
    expect(new Set(high).size).toBe(1);
    expect(high[0]).toBeLessThan(6);
  });

  it("is a red field where a check failed", () => {
    const made = patternOf([part("read", 0, 100), part("check", 100, 140, { ok: false })], ground);
    expect(made.failed).toEqual([{ left: 100, width: 40 }]);
    expect(made.even).toBe("");
  });

  it("goes to now while the part goes on", () => {
    expect(count(patternOf([part("check", 300, null)], ground).even)).toBe(16);
  });

  it("keeps its marks on their part when the clip is cut at the left", () => {
    const edits = [{ at: 150_000, lines: 9 }];
    const of = (from: number) =>
      bars(patternOf([part("edit", 0, 300, { edits })], { ...ground, from }).bars);
    const whole = of(0).filter(([x]) => x! > 61);
    const cut = of(61_000).filter(([x]) => x! > 0.2);
    expect(cut.map(([x]) => Math.round((x! + 61) * 10))).toEqual(
      whole.map(([x]) => Math.round(x! * 10)),
    );
    expect(cut.map(([, high]) => high)).toEqual(whole.map(([, high]) => high));
  });

  it("has one mark for what took no time where nothing else begins", () => {
    const word = part("plan", 10, 10);
    expect(count(patternOf([word], ground).dashes)).toBe(1);
    expect(count(patternOf([word, part("read", 30, 60)], ground).dashes)).toBe(1);
    expect(count(patternOf([word, part("read", 10, 60)], ground).dashes)).toBe(0);
    expect(count(patternOf([word, part("read", 14, 60)], ground).dashes)).toBe(0);
  });

  it("shows a failed check also when it took no time", () => {
    const parts = [part("check", 10, 10, { ok: false }), part("read", 10, 60)];
    expect(patternOf(parts, ground).failed).toEqual([{ left: 10, width: 4 }]);
  });
});
