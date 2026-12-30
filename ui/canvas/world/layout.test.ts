// Where the blocks stand (docs/canvas-timeline.md section 12): the rule gives the places of the
// reference for its plan, and keeps the blocks of every other plan apart.
import { describe, expect, it } from "vitest";
import type { StepLook } from "../../scene/types.ts";
import {
  bottom,
  layoutOf,
  right,
  roomOfLine,
  type Box,
  type Layout,
  type Standing,
} from "./layout.ts";
import { change, features, inReference, letters, now, step } from "./testing.ts";

const of = (steps: readonly Standing[], own?: readonly string[]): Layout =>
  layoutOf(
    (own ?? [...new Set(steps.map(({ feature }) => feature))]).map((id) => ({ id })),
    steps,
    letters,
  );
const box = (layout: Layout, id: string): Box => layout.blocks.get(id)!;
const places = (layout: Layout) =>
  Object.fromEntries([...layout.blocks].map(([id, one]) => [id, inReference(one)]));

/** Two blocks that touch, by their names. */
function touching({ blocks, plan, end }: Layout): string[] {
  const all = [...blocks, ["plan", plan] as const, ["end", end] as const];
  return all.flatMap(([a, one], i) =>
    all
      .slice(i + 1)
      .filter(
        ([, two]) =>
          one.x < right(two) + 8 &&
          two.x < right(one) + 8 &&
          one.y < bottom(two) + 8 &&
          two.y < bottom(one) + 8,
      )
      .map(([b]) => `${a} ${b}`),
  );
}

describe("the plan of the reference", () => {
  it("stands at 14:31 where SPEC.md chapter 17 has it", () => {
    const layout = layoutOf(features, now, letters);
    expect(places(layout)).toEqual({
      ...{ b1: [86, 232, 200, 58], b2: [36, 318, 138, 152], b3: [186, 318, 150, 152] },
      ...{ b4: [86, 502, 200, 46], b5: [86, 576, 200, 46] },
      ...{ d1: [364, 232, 220, 238], d2: [364, 502, 220, 46] },
      ...{ c1: [612, 232, 111, 78], c2: [733, 232, 111, 78] },
      ...{ c3: [612, 342, 232, 128], c4: [612, 502, 232, 46] },
      // The reference has 224 here: it keeps the room for a step that is dropped seven minutes later.
      ...{ s1: [872, 232, 220, 58], s2: [872, 314, 220, 58] },
      ...{ s3: [872, 396, 220, 180], s4: [872, 608, 220, 46] },
    });
    // For the same reason the middle is 2 to the left: 456 in the reference.
    expect(inReference(layout.plan)).toEqual([454, 66, 220, 58]);
    expect(inReference(layout.end)).toEqual([454, 716, 220, 58]);
    expect(layout.columns.map(({ x, w }) => [x, w])).toEqual([
      ...[
        [36, 300],
        [364, 220],
      ],
      ...[
        [612, 232],
        [872, 220],
      ],
    ]);
  });

  it("stands after its change where SPEC.md chapter 17 has it", () => {
    const layout = layoutOf(features, change, letters);
    expect(places(layout)).toEqual({
      ...{ b1: [86, 232, 200, 58], b2: [36, 318, 138, 78], b3: [186, 318, 150, 78] },
      ...{ b4: [86, 428, 200, 76], b5: [86, 536, 200, 46] },
      ...{ d1: [364, 232, 220, 58], d2: [364, 428, 220, 46] },
      ...{ c1: [612, 232, 111, 78], c2: [733, 232, 111, 78] },
      ...{ c3: [612, 342, 232, 58], c4: [612, 424, 232, 58] },
      ...{ s1: [872, 232, 224, 58], s2: [872, 314, 224, 58], s3: [872, 396, 224, 82] },
      ...{ s4: [1008, 512, 104, 66], s5: [846, 512, 150, 76], s6: [846, 620, 150, 46] },
    });
    expect(inReference(layout.plan)).toEqual([456, 66, 220, 58]);
    expect(inReference(layout.end)).toEqual([456, 728, 220, 58]);
    // The reference lays its plan out on 1132.
    expect(layout.width).toBe(1132);
  });
});

describe("a row", () => {
  it("is one below the lowest step of its feature that a step comes after", () => {
    const { columns } = of([
      step("a", "f"),
      step("b", "f", "todo", ["a"]),
      step("c", "f", "todo", ["b"]),
      step("d", "f", "todo", ["a", "c"]),
      step("e", "f"),
    ]);
    expect(columns[0]!.rows).toEqual([["a", "e"], ["b"], ["c"], ["d"]]);
  });

  it("is that of a dropped step for the one that takes its place, wherever that comes after", () => {
    const behind = (after: string) =>
      of([
        step("a", "f", "done"),
        step("old", "f", "dropped", ["a"]),
        step("new", "f", "todo", [after]),
        step("next", "f", "todo", ["old", "new"]),
      ]);
    for (const layout of [behind("a"), behind("old")]) {
      expect(layout.columns[0]!.rows).toEqual([["a"], ["new", "old"], ["next"]]);
      expect(layout.before.get("new")).toEqual(["a"]);
      expect(layout.before.get("next")).toEqual(["a", "new"]);
    }
  });

  it("keeps the order where a step of another feature stands between two of one", () => {
    const layout = of([
      step("a", "f"),
      step("x", "g", "todo", ["a"]),
      step("b", "f", "todo", ["x"]),
    ]);
    expect(layout.columns[0]!.rows).toEqual([["a"], ["b"]]);
    expect(box(layout, "x").y).toBeGreaterThanOrEqual(box(layout, "a").y);
    expect(box(layout, "b").y).toBeGreaterThanOrEqual(box(layout, "x").y);
  });
});

describe("the width of a feature", () => {
  const pair = (one: string, two: string) =>
    of([
      step("a", "f"),
      step("b", "f", "todo", ["a"], { name: one }),
      step("c", "f", "todo", ["a"], { name: two }),
    ]);

  it("is 220 for steps one by one, 232 for two side by side and 300 where their names are long", () => {
    expect(of([step("a", "f")]).columns[0]!.w).toBe(220);
    expect(pair("short", "one two").columns[0]!.w).toBe(232);
    expect(pair("short", "words that take more lines").columns[0]!.w).toBe(300);
  });

  it("is shared by two names as each needs it", () => {
    const layout = pair("words that take lines", "short");
    const [long, short] = [box(layout, "b"), box(layout, "c")];
    expect(long.w + 12 + short.w).toBe(300);
    expect(long.w).toBeGreaterThan(short.w);
    expect(short.w).toBeGreaterThanOrEqual(111);
    expect(long.h).toBe(short.h);
  });

  it("holds any number of steps side by side", () => {
    const layout = of(["a", "b", "c", "d", "e"].map((id) => step(id, "f")));
    expect(layout.columns[0]!.w).toBe(5 * 111 + 4 * 10);
    expect(touching(layout)).toEqual([]);
  });
});

describe("two features", () => {
  it("move apart where a dropped step stands out to blocks at the same height", () => {
    const beside = (id: string): Standing[] => [
      step(`${id}0`, id, "done"),
      step(`${id}1`, id, "doing", [`${id}0`]),
      step(`${id}2`, id, "dropped", [`${id}0`]),
    ];
    const layout = of([...beside("f"), ...beside("g"), ...beside("h")]);
    expect(touching(layout)).toEqual([]);
    expect(box(layout, "g1").x).toBeGreaterThanOrEqual(right(box(layout, "f2")) + 12);
  });

  it("can wait for each other in turn, and the plan still ends", () => {
    const layout = of([
      ...[step("a1", "f"), step("a3", "f", "todo", ["b2"]), step("a2", "f", "todo", ["a1"])],
      ...[step("b1", "g"), step("b3", "g", "todo", ["a2"]), step("b2", "g", "todo", ["b1"])],
    ]);
    expect(touching(layout)).toEqual([]);
    expect(layout.height).toBeLessThan(1000);
  });
});

describe("a step that an undo set back", () => {
  const plan = (more: Partial<Standing>[]): Standing[] => [
    step("a", "f", "done"),
    step("b", "f", "done", ["a"], { name: "a longer name of a step", ...more[0] }),
    step("c", "f", "done", ["b"], more[1]),
    step("d", "f", "done", ["b"]),
    step("e", "f", "done", ["c", "d"], more[2]),
    step("g", "f", "todo", ["e"]),
  ];
  const back = { look: "todo", undone: 1 } as const;

  it("moves nothing: it is as high as a done one, and as far from the others", () => {
    const before = of(plan([]));
    for (const more of [[back], [{}, back], [{}, {}, back], [back, back, back]])
      expect(of(plan(more))).toMatchObject({
        ...{ blocks: before.blocks, end: before.end, height: before.height },
      });
    // One that nobody began is lower.
    expect(of(plan([{ look: "todo" }])).height).not.toBe(before.height);
  });
});

describe("any plan", () => {
  /** The same numbers for the same seed. */
  const numbers = (seed: number) => () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const LOOKS: StepLook[] = ["todo", "doing", "waiting", "stopped", "done", "dropped"];
  const WORDS = ["a", "word", "longer", "unbelievable", "internationalisation", "of", "names"];

  it("keeps its blocks apart, each below what it comes after, in the size it says", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const next = numbers(seed);
      const upTo = (count: number) => Math.floor(next() * count);
      const steps = Array.from({ length: 1 + upTo(16) }, (_, i) =>
        step(
          `s${i}`,
          `f${upTo(1 + (seed % 5))}`,
          LOOKS[upTo(LOOKS.length)],
          Array.from({ length: upTo(3) }, () => `s${upTo(Math.max(1, i))}`).filter(
            (id) => id !== `s${i}`,
          ),
          {
            name: Array.from({ length: 1 + upTo(7) }, () => WORDS[upTo(WORDS.length)]).join(" "),
            shows: upTo(3) === 0 ? 72 + 18 * upTo(7) : 0,
          },
        ),
      );
      const layout = of(steps);
      expect(touching(layout), `plan ${seed}`).toEqual([]);
      const by = new Map(steps.map((one) => [one.id, one]));
      for (const [id, one] of layout.blocks) {
        expect(one.x, `plan ${seed} ${id}`).toBeGreaterThanOrEqual(0);
        expect(right(one)).toBeLessThanOrEqual(layout.width);
        expect(bottom(one)).toBeLessThanOrEqual(layout.end.y);
        for (const before of layout.before.get(id)!)
          if (by.get(before)!.feature === by.get(id)!.feature)
            expect(one.y, `plan ${seed} ${before} ${id}`).toBeGreaterThan(box(layout, before).y);
      }
    }
  });

  it("has a place for its two ends without any step", () => {
    const layout = of([], ["f"]);
    expect(layout.columns.map(({ rows }) => rows)).toEqual([[]]);
    expect(touching(layout)).toEqual([]);
    expect(touching(of([]))).toEqual([]);
  });
});

it("the name of a paired computer takes its room from the second line, and never most of it", () => {
  const plain = roomOfLine("doing", 220, 1);
  // The mark, the space before the name and the one after the marks of the agents.
  expect(roomOfLine("doing", 220, 1, 30)).toBe(plain - 52);
  expect(roomOfLine("doing", 220, 1, 900)).toBe(plain - 6 - 0.4 * 170);
  // A narrow block has the mark alone.
  expect(roomOfLine("doing", 150, 1, 30)).toBe(roomOfLine("doing", 150, 1) - 18);
});
