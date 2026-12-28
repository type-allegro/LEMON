// What a change of the plan does to the map (docs/desktop.md 11.6), tried with made-up plans that
// change several times.
import { describe, expect, it } from "vitest";
import { changed, dice, invented, inventedView, view } from "../../../tests/ui/map/plans.ts";
import { touching, untrue } from "../../../tests/ui/map/touch.ts";
import { layout } from "./layout.ts";
import type { Layout, Rows } from "./shape.ts";

const parts = (count: number, size: number): [number, number][] =>
  Array.from({ length: count }, (_, i) => [i * size + 1, (i + 1) * size]);

const moved = (before: Rows, after: Rows): string[] =>
  [...before]
    .filter(([id, row]) => {
      const now = after.get(id);
      return now && (now.lo !== row.lo || now.hi !== row.hi);
    })
    .map(([id]) => id);

describe("plans that change", () => {
  it.each(parts(6, 100))("a step keeps its row, %i to %i", (first, last) => {
    const count = { all: 0, kept: 0 };
    for (let seed = first; seed <= last; seed++) {
      const roll = dice(seed);
      let plan = invented(roll, 40);
      const size = { width: roll.between(900, 2400), height: roll.between(600, 1400) };
      let map = layout(plan, view(size));
      for (let i = 0; i < 8; i++) {
        const change = changed(roll, plan);
        const { came, went, op } = change;
        const seen = view({ ...size, came, went, rows: map.rows });
        const now = layout(change.plan, seen);
        const at = `seed ${seed}, change ${i}: ${op}`;
        expect([...touching(now), ...untrue(now, change.plan, seen)], at).toEqual([]);
        // A step that is moved behind another one, dropped or split takes what is left; whatever
        // else happens, no step changes its row.
        const others = moved(map.rows, now.rows);
        if (["state", "name", "add", "between"].includes(op)) expect(others, at).toEqual([]);
        count.all += map.rows.size;
        count.kept += map.rows.size - others.length;
        // The rows of a layout give the same layout again.
        expect(layout(change.plan, { ...seen, rows: now.rows }), at).toEqual(now);
        [plan, map] = [change.plan, now];
      }
    }
    expect(count.kept / count.all).toBeGreaterThan(0.98);
  });

  it("a state or a text moves nothing but what has to make way", () => {
    let scaled = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const roll = dice(seed);
      const plan = invented(roll, 40);
      const seen = { ...inventedView(roll, plan), opened: null };
      const before = layout(plan, seen);
      const step = roll.one(
        plan.steps.filter((s) => s.state !== "dropped" || plan.steps.length === 1),
      );
      const change = (more: Partial<typeof step>) => ({
        ...plan,
        steps: plan.steps.map((s) => (s === step ? { ...s, ...more } : s)),
      });
      const named = layout(change({ name: "Another name", now: "Something else" }), seen);
      expect(named, "seed " + seed).toEqual(before);
      if (step.state === "dropped") continue;

      const state = step.state === "doing" ? "done" : "doing";
      const after = layout(change({ state, part: 0.5 }), { ...seen, rows: before.rows });
      expect(moved(before.rows, after.rows)).toEqual([]);
      if (after.scale !== before.scale) {
        // Only when the blocks would not be seen whole any more.
        scaled++;
        const full = (map: Layout): boolean =>
          Math.abs(map.fit * map.height - (seen.height - 20)) < 0.01;
        expect(full(before) || full(after), "seed " + seed).toBe(true);
        continue;
      }
      expect(after.goal).toEqual({ ...before.goal, done: after.goal!.done });
      const feature = new Map(
        plan.steps.map((s) => [s.id, plan.features.findIndex((f) => f.id === s.feature)]),
      );
      const row = (map: Layout) => new Map(map.blocks.map((b) => [b.id, b]));
      const [old, now] = [row(before), row(after)];
      for (const [id, block] of now) {
        const was = old.get(id)!;
        expect(block.x).toBe(was.x);
        // What stands above the feature has nothing to make way for.
        if (feature.get(id)! < feature.get(step.id)!) expect(block.y, "seed " + seed).toBe(was.y);
        if (id !== step.id) expect(block.height).toBe(was.height);
      }
    }
    expect(scaled).toBeLessThan(12);
  });
});
