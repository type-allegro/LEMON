// What holds for any plan (docs/desktop.md 11.3), tried with some thousand made-up ones.
// `tests/ui/map/touch.ts` checks a map without knowing how its places were worked out.
import { describe, expect, it } from "vitest";
import { dice, invented, inventedView, view } from "../../../tests/ui/map/plans.ts";
import { touching, untrue } from "../../../tests/ui/map/touch.ts";
import { layout } from "./layout.ts";

/** Seeds in parts, so that a failure names the first one. */
const parts = (count: number, size: number): [number, number][] =>
  Array.from({ length: count }, (_, i) => [i * size + 1, (i + 1) * size]);

/** 400 plans are checked in one test, which a slow computer beside other tests does in some seconds. */
const LONG = 60_000;

describe("made-up plans of 1 to 400 steps", () => {
  it.each(parts(8, 400))(
    "nothing touches and all of it is there, %i to %i",
    (first, last) => {
      for (let seed = first; seed <= last; seed++) {
        const roll = dice(seed);
        const plan = invented(roll);
        const seen = inventedView(roll, plan);
        const map = layout(plan, seen);
        expect([...touching(map), ...untrue(map, plan, seen)], "seed " + seed).toEqual([]);
      }
    },
    LONG,
  );
});

describe("speed", () => {
  it("a plan of 400 steps in 40 features takes less than 8 ms", () => {
    const roll = dice(1);
    const steps = Array.from({ length: 400 }, (_, i) => i);
    const made = invented(roll, 1);
    const plan = {
      ...made,
      features: Array.from({ length: 40 }, (_, g) => ({
        ...made.features[0]!,
        id: "f" + g,
        order: g,
      })),
      steps: steps.map((i) => ({
        ...made.steps[0]!,
        id: "s" + i,
        feature: "f" + Math.floor(i / 10),
        order: i,
        state: i < 200 ? ("done" as const) : i % 40 === 0 ? ("doing" as const) : ("todo" as const),
        after: i % 10 ? ["s" + (i - roll.between(1, i % 10))] : i ? ["s" + roll.upTo(i)] : [],
      })),
    };
    const times = Array.from({ length: 50 }, () => {
      const start = performance.now();
      layout(plan, view());
      return performance.now() - start;
    }).sort((a, b) => a - b);
    expect(times[25]).toBeLessThan(8);
  });
});
