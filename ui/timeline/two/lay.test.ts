import { describe, expect, it } from "vitest";
import type { Part } from "../../scene/clips.ts";
import { scale } from "../scale.ts";
import { mostLines, spanOf, ticksOf, waveOf } from "./lay.ts";

const MINUTE = 60_000;
const NOON = new Date(2026, 5, 1, 12, 0).getTime();
const min = (minutes: number) => NOON + minutes * MINUTE;
const part = (kind: Part["kind"], more: Partial<Part> = {}): Part => ({
  ...{ kind, from: min(0), to: min(10), ok: null, edits: [], lines: 0, ...more },
});
/** The heights of the bars, and `x` in px where each stands. */
const barsOf = (d: string) =>
  [...d.matchAll(/M([\d.]+) [\d.]+v([\d.]+)/g)].map(([, x, long]) => [Number(x), Number(long)]);

describe("the time that is seen", () => {
  it("begins a tenth before the work", () => {
    expect(spanOf(min(0), min(50), null)).toEqual({ from: min(-5), to: min(50) });
  });

  it("does not begin before the plan, unless the work did", () => {
    expect(spanOf(min(0), min(50), min(-2)).from).toBe(min(-2));
    expect(spanOf(min(0), min(50), min(-30)).from).toBe(min(-5));
    expect(spanOf(min(0), min(50), min(3)).from).toBe(min(-5));
  });

  it("has a length also for work that has just begun", () => {
    const { from, to } = spanOf(min(0), min(0), null);
    expect(to - from).toBeGreaterThanOrEqual(MINUTE);
  });
});

describe("the ticks", () => {
  it("stand at round times with room for their labels", () => {
    const line = scale(0, 640, min(-7), min(33));
    expect(ticksOf(line).map((at) => (at - NOON) / MINUTE)).toEqual([0, 10, 20, 30]);
  });

  it("begin with the line when it begins at a round time", () => {
    const line = scale(0, 640, min(-10), min(30));
    expect(ticksOf(line).map((at) => (at - NOON) / MINUTE)).toEqual([-10, 0, 10, 20, 30]);
  });
});

describe("the pattern of a clip", () => {
  const edits = [
    { at: min(0), lines: 5 },
    { at: min(5), lines: 1 },
  ];

  it("has bars as high as the lines an edit changed", () => {
    const { d } = waveOf(part("edit", { edits, lines: 6 }), 80, 100, 5);
    const bars = barsOf(d);
    const [first, last] = [bars[0]![1]!, bars.at(-1)![1]!];
    expect(first).toBeCloseTo(93.6, 0);
    expect(last).toBeCloseTo(100 * 0.96 * 0.2 - 2.4, 0);
    // The bar where the second edit begins is left out.
    expect(bars).toHaveLength(19);
  });

  it("has one measure for every row", () => {
    expect(mostLines([part("edit", { edits, lines: 6 }), part("read")])).toBe(5);
    expect(mostLines([part("edit", { lines: 7 })])).toBe(7);
    expect(mostLines([])).toBe(1);
  });

  it("is the same line for an edit nobody counted", () => {
    const { d } = waveOf(part("edit"), 40, 100, 5);
    expect(new Set(barsOf(d).map(([, long]) => long)).size).toBe(1);
  });

  it("has dots for reading, even bars for a check and nothing where there is no room", () => {
    expect(waveOf(part("read"), 70, 100, 1).d.match(/h\.01/g)).toHaveLength(10);
    expect(waveOf(part("check"), 60, 100, 1).d.match(/V80/g)).toHaveLength(10);
    expect(waveOf(part("plan"), 24, 100, 1).d.match(/h8/g)).toHaveLength(2);
    expect(waveOf(part("read"), 2, 100, 1).d).toBe("");
  });

  it("is low for another command", () => {
    const long = barsOf(waveOf(part("run"), 40, 100, 1).d).map(([, one]) => one!);
    expect(Math.max(...long)).toBeLessThan(20);
  });
});
