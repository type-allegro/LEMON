// The movement between two layouts and following the work (docs/desktop.md 11.6).
import { describe, expect, it } from "vitest";
import {
  SCREENS,
  TURNS,
  changed,
  dice,
  invented,
  plan,
  sample,
  step,
  view,
} from "../../../tests/ui/map/plans.ts";
import { far } from "./far.ts";
import { free } from "./free.ts";
import { layout } from "./layout.ts";
import { follow, move } from "./move.ts";
import type { Box, Layout } from "./shape.ts";

const drawn = (name: string): Layout => layout(SCREENS[name]!.plan, SCREENS[name]!.view);
const by = <T extends { id: string }>(list: readonly T[], id: string): T =>
  list.find((item) => item.id === id)!;

/** What is wrong with a map in the middle of a change: slanted pieces, lines beside their blocks. */
function broken(map: Layout): string[] {
  const wrong: string[] = [];
  const blocks = new Map<string | null, Box>(map.blocks.map((b) => [b.id, b]));
  if (map.goal) blocks.set(null, map.goal);
  const beside = (box: Box, x: number, y: number): boolean =>
    x < box.x - 0.01 ||
    x > box.x + box.width + 0.01 ||
    y < box.y - 0.01 ||
    y > box.y + box.height + 0.01;
  for (const { from, to, points, shown } of map.lines) {
    const name = from + " > " + to;
    points.slice(1).forEach((q, i) => {
      const p = points[i]!;
      if (Math.abs(p.x - q.x) > 0.001 && Math.abs(p.y - q.y) > 0.001)
        wrong.push(name + " is slanted");
    });
    const [start, end] = [points[0]!, points.at(-1)!];
    if (from !== null && beside(blocks.get(from)!, start.x, start.y))
      wrong.push(name + " starts beside");
    if (beside(blocks.get(to)!, end.x, end.y)) wrong.push(name + " ends beside");
    if (shown < 0 || shown > 1) wrong.push(name + " shown " + shown);
  }
  return wrong;
}

const distance = (a: Box, b: Box): number => Math.hypot(a.x - b.x, a.y - b.y);

describe("move", () => {
  it("begins at the one layout and ends at the other", () => {
    const [before, after] = [drawn("at867"), drawn("at871")];
    expect(move(before, after, 1)).toBe(after);
    const start = move(before, after, 0);
    for (const block of before.blocks) {
      const { x, y, width, height, shown } = by(start.blocks, block.id);
      expect({ x, y, width, height, shown }).toEqual({
        ...{ x: block.x, y: block.y, width: block.width, height: block.height },
        shown: 1,
      });
    }
    // The new step is where it will stand, and not seen yet.
    expect(by(start.blocks, "ax")).toMatchObject({ x: 360, y: 240, shown: 0 });
    expect(start.lines.filter((l) => l.shown === 1).map((l) => l.points)).toEqual(
      expect.arrayContaining(before.lines.map((l) => l.points)),
    );
    expect(start.goal).toMatchObject({ x: before.goal!.x, y: before.goal!.y });
  });

  it("moves what stays, and shows and hides the rest at its place", () => {
    const before = drawn("at873");
    const after = drawn("at878");
    const half = move(before, after, 0.5);
    const [from, to, now] = [before, after, half].map((map) => by(map.blocks, "c2"));
    expect(now!.x).toBeLessThan(from!.x);
    expect(now!.x).toBeGreaterThan(to!.x);
    const fresh = by(half.blocks, "cx");
    expect(fresh).toMatchObject({ x: by(after.blocks, "cx").x, y: by(after.blocks, "cx").y });
    expect(fresh.shown).toBeGreaterThan(0.5);
    // When its mark goes, the dropped step fades where it stood.
    const later = layout(sample(878), view());
    const gone = by(move(after, later, 0.5).blocks, "c4");
    expect(gone).toMatchObject({ x: by(after.blocks, "c4").x, y: by(after.blocks, "c4").y });
    expect(gone.shown).toBeLessThan(0.5);
  });

  it("follows the panel: the gap shrinks and no line leaves its blocks", () => {
    const [wide, panel] = [layout(sample(871), view()), layout(sample(871), view({ panel: true }))];
    let last = Infinity;
    for (let t = 0; t <= 1; t += 0.05) {
      const map = move(wide, panel, t);
      expect(broken(map)).toEqual([]);
      expect(map.goal!.x).toBeLessThanOrEqual(last);
      last = map.goal!.x;
    }
  });

  // In parts, so that none comes near the time limit on a busy computer.
  const parts = [1, 51, 101, 151, 201].map((first) => [first, first + 49] as const);
  it.each(parts)("jumps nowhere and stays whole, for any change, %i to %i", (from, to) => {
    const wrong: string[] = [];
    for (let seed = from; seed <= to; seed++) {
      const check = (when: string, map: Layout): void => {
        for (const fault of broken(map)) wrong.push(`seed ${seed}, ${when}: ${fault}`);
      };
      const roll = dice(seed);
      const first = invented(roll, 40);
      const before = layout(first, view());
      const change = changed(roll, first);
      const marks = { came: change.came, went: change.went };
      const after = layout(change.plan, view({ ...marks, rows: before.rows }));
      const steps = 24;
      let last = move(before, after, 0);
      check("0", last);
      const [here, there] = [before, after].map((map) => new Map(map.blocks.map((b) => [b.id, b])));
      for (let i = 1; i <= steps; i++) {
        const now = move(before, after, i / steps);
        const old = new Map(last.blocks.map((b) => [b.id, b]));
        for (const block of now.blocks) {
          const was = old.get(block.id);
          if (!was) throw new Error("seed " + seed + ": " + block.id + " was not there");
          const whole = here!.get(block.id);
          const way = whole ? distance(whole, there!.get(block.id) ?? whole) : 0;
          // The quickest part of the movement is its beginning, three times the average.
          if (
            distance(block, was) > (way * 3) / steps + 0.01 ||
            Math.abs(block.shown - was.shown) > 3 / steps + 0.01
          )
            wrong.push(`seed ${seed}, ${i}: ${block.id} jumps`);
        }
        if (i < steps) check(String(i), now);
        last = now;
      }
      // Another change begins where the first one is.
      const third = changed(roll, change.plan);
      const next = layout(
        third.plan,
        view({ came: third.came, went: third.went, rows: after.rows }),
      );
      const half = move(before, after, 0.4);
      const start = move(half, next, 0);
      check("another change", start);
      check("half of another change", move(half, next, 0.5));
      const begins = new Map(start.blocks.map((b) => [b.id, b]));
      for (const block of half.blocks) {
        const now = begins.get(block.id);
        if (!now || distance(now, block) > 0.001 || Math.abs(now.shown - block.shown) > 0.001)
          wrong.push(`seed ${seed}: ${block.id} jumps when another change comes`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("keeps a line at the edge of its block while the block grows", () => {
    // b begins, and a step of another feature now waits for it: its line leaves at b's lower edge.
    const at = (state: "todo" | "doing", more: string[]): Layout => {
      const steps = [
        step("a", "one", 0),
        step("b", "one", 1, { after: ["a"], state }),
        step("c", "two", 2),
        step("d", "two", 3, { after: ["c", ...more] }),
      ];
      return layout(plan("Plan", [{ id: "one" }, { id: "two" }], steps), view());
    };
    const [before, after] = [at("todo", []), at("doing", ["b"])];
    const edges = (from: Layout, to: Layout): void => {
      for (const t of [0, 0.2, 0.5, 0.9]) {
        const map = move(from, to, t);
        const line = map.lines.find((l) => l.from === "b" && l.to === "d")!;
        const block = by(map.blocks, "b");
        expect(line.points[0]!.y).toBeCloseTo(block.y + block.height);
      }
    };
    edges(before, after);
    edges(after, before);
  });

  it("lets the filled part of a block glide", () => {
    const at = (part: number): Layout =>
      layout(plan("Plan", [{ id: "f" }], [step("a", "f", 0, { state: "doing", part })]), view());
    const share = (t: number): number => by(move(at(0.2), at(0.8), t).blocks, "a").share;
    expect(share(0)).toBeCloseTo(0.2);
    expect(share(0.5)).toBeGreaterThan(0.2);
    expect(share(0.5)).toBeLessThan(0.8);
    expect(share(1)).toBe(0.8);
  });

  it("shows a trunk that is new at its place", () => {
    const [before, after] = [free([], view()), free(TURNS, view())];
    expect(before.trunk).toBeNull();
    expect(move(before, after, 0.2).trunk).toEqual(after.trunk);
  });

  it("does not mix steps with features", () => {
    const made = sample(867);
    const [near, away] = [layout(made, view()), far(made, view())];
    const half = move(near, away, 0.5);
    expect(half.kind).toBe("far");
    expect(half.blocks.map((b) => b.id)).toEqual(["a", "d", "b", "c"]);
    expect(half.blocks.every((b) => b.shown < 1)).toBe(true);
  });
});

describe("follow", () => {
  const map = drawn("grow");
  const seen = { x: 0, y: 0, width: 700, height: 400 };

  it("stays when the block is in view", () => {
    expect(follow(map, seen, "a2")).toBe(seen);
    expect(follow(map, seen, "nothing")).toBe(seen);
    // Also close to the border: the margin is for a map that has to move anyway.
    const close = { ...seen, x: 280, y: 310 };
    expect(follow(map, close, "cx")).toBe(close);
  });

  it("moves as little as possible, with a margin", () => {
    // cx stands at 792 to 972, its reason begins at 598 and it ends at 700.
    expect(follow(map, seen, "cx")).toEqual({ ...seen, x: 292, y: 320 });
    // Only the direction that is needed.
    expect(follow(map, { ...seen, y: 380 }, "cx")).toEqual({ ...seen, x: 292, y: 380 });
    expect(follow(map, { ...seen, x: 1000, y: 900 }, "cx")).toEqual({ ...seen, x: 772, y: 578 });
    expect(follow(map, follow(map, seen, "cx"), "cx")).toEqual({ ...seen, x: 292, y: 320 });
  });

  it("shows the beginning of a block that is larger than the visible part", () => {
    const small = { x: 0, y: 0, width: 100, height: 60 };
    expect(follow(map, small, "cx")).toEqual({ ...small, x: 792, y: 598 });
  });
});
