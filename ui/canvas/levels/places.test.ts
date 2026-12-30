// The places of the other levels (docs/canvas-timeline.md section 12): those the reference has for its
// story (SPEC.md 7.4 and 17), and that nothing lies over another thing in a plan of any order.
import { describe, expect, it } from "vitest";
import type { StepLook } from "../../scene/types.ts";
import { bottom, layoutOf, right, type Box, type Standing } from "../world/layout.ts";
import { wiresOf, type Wire } from "../world/paths.ts";
import { features, letters, now, step } from "../world/testing.ts";
import { DEEP, DEEP_WAYS, deepOf, farOf, heightOf, linesIn, midOf } from "./places.ts";

/** The corners of a way: where it starts, turns and ends. */
const corners = ({ d }: Wire): [number, number][] =>
  [...d.matchAll(/(?:^M|Q|L(?=[^LQ]*$))([\d.-]+) ([\d.-]+)/g)].map(([, x, y]) => [
    Number(x),
    Number(y),
  ]);
const by = (wires: readonly Wire[], id: string) => wires.find((wire) => wire.id === id)!;
const begun = { isAccepted: true, isDone: false };

describe("25 %", () => {
  it("has a card of 146 x 150 for each feature, 16 apart, a little above the middle", () => {
    const { cards, width } = farOf(features, 856, begun);
    expect([...cards.values()]).toEqual([
      { x: 0, y: 323, w: 146, h: 150 },
      { x: 162, y: 323, w: 146, h: 150 },
      { x: 324, y: 323, w: 146, h: 150 },
      { x: 486, y: 323, w: 146, h: 150 },
    ]);
    expect(width).toBe(632);
  });

  it("has the bar of the plan above them and that of the end below, in their middle", () => {
    const { plan, end, height } = farOf(features, 856, begun);
    expect(plan).toEqual({ x: 276, y: 271, w: 80, h: 14 });
    expect(end).toEqual({ x: 276, y: 511, w: 80, h: 14 });
    expect(height).toBeGreaterThan(bottom(end));
  });

  it("stays clear of the large percentage on a low board", () => {
    expect(farOf(features, 300, begun).cards.get("bud")!.y).toBe(130);
  });

  it("leads from the plan to each card and from there to the end", () => {
    const { wires } = farOf(features, 856, begun);
    expect(corners(by(wires, "plan-bud"))).toEqual([
      ...[
        [316, 285],
        [316, 303],
      ],
      ...[
        [73, 303],
        [73, 323],
      ],
    ]);
    expect(corners(by(wires, "end-spd"))).toEqual([
      ...[
        [559, 473],
        [559, 493],
      ],
      ...[
        [316, 493],
        [316, 511],
      ],
    ]);
  });

  it("has solid lines once the plan is accepted, and to the end once it is done", () => {
    const looks = (isAccepted: boolean, isDone: boolean) =>
      farOf([{ id: "a" }], 856, { isAccepted, isDone }).wires.map(({ look }) => look);
    expect(looks(false, false)).toEqual(["todo", "todo"]);
    expect(looks(true, false)).toEqual(["done", "todo"]);
    expect(looks(true, true)).toEqual(["done", "done"]);
  });

  it("is a bar between two others without a feature", () => {
    expect(farOf([], 856, begun)).toMatchObject({ width: 80, wires: [] });
  });
});

describe("60 %", () => {
  const listed = features.map(({ id }) => ({
    ...{ id, steps: now.filter(({ feature }) => feature === id) },
  }));
  const mid = midOf(listed);

  it("has a column of 140 for each feature, 172 from one to the next", () => {
    expect(mid.lists.map(({ head }) => head)).toEqual([
      { x: 0, y: 126, w: 140, h: 40 },
      { x: 172, y: 126, w: 140, h: 40 },
      { x: 344, y: 126, w: 140, h: 40 },
      { x: 516, y: 126, w: 140, h: 40 },
    ]);
    expect(mid.width).toBe(656);
  });

  it("has the steps of each in the order of the plan, 43 from one to the next", () => {
    const [first] = mid.lists;
    expect(first!.steps.map(({ id, x, y }) => [id, x, y])).toEqual([
      ["b1", 0, 186],
      ["b2", 0, 229],
      ["b3", 0, 272],
      ["b4", 0, 315],
      ["b5", 0, 358],
    ]);
    expect(mid.height).toBeGreaterThan(358 + 21);
  });

  it("has a dashed line to a step that has not begun, and none below the last one", () => {
    expect(mid.lists[0]!.steps.map(({ next }) => next?.look ?? null)).toEqual([
      ...["done", "done", "todo", "todo", null],
    ]);
    expect(mid.lists[0]!.steps[0]!.next).toEqual({ x: 8, y: 207, h: 18, look: "done" });
  });

  it("gives a name the room up to the next step in its row", () => {
    const roomOf = (id: string) =>
      mid.lists.flatMap(({ steps }) => steps).find((one) => one.id === id)!.room;
    // The second feature has two steps, so the third row is free there.
    expect(roomOf("b1")).toBe(134);
    expect(roomOf("b3")).toBe(306);
    expect(roomOf("b5")).toBe(650);
    expect(roomOf("s3")).toBe(134);
  });

  it("is a head alone for a feature without steps", () => {
    expect(midOf([{ id: "a", steps: [] }])).toMatchObject({ width: 140, height: 188 });
  });
});

describe("the height of a block at 200 %", () => {
  const nothing = { lead: 0, code: null, tasks: 0, results: 0 };

  it("is that of the reference: a step to do, and one with code and a result", () => {
    expect(heightOf({ ...nothing, lead: 1 })).toBe(118);
    // Nine lines, how many more there are, and a command with one line below it.
    const code = { rows: 9, gaps: 0, hasMore: true };
    expect(heightOf({ ...nothing, code, results: 1 })).toBe(22 + 34 + 30 + 250 + 114 + 22);
  });

  it("counts a place where lines are left out lower than a line", () => {
    const code = { rows: 9, gaps: 2, hasMore: false };
    expect(heightOf({ ...nothing, code })).toBe(78 + 30 + 7 * 25 + 2 * 17);
  });
});

describe("the lines some words take", () => {
  const width = (text: string) => 10 * text.length;
  it("are counted by whole words", () => {
    expect(linesIn("aaa bbb ccc", 110, width)).toBe(1);
    expect(linesIn("aaa bbb ccc", 100, width)).toBe(2);
    expect(linesIn("aaa bbb ccc", 30, width)).toBe(3);
  });
  it("break a word only where it is longer than a line", () => {
    expect(linesIn("aaaaaaaaaaaa", 50, width)).toBe(3);
    expect(linesIn("aaaaaaa bb", 50, width)).toBe(2);
  });
});

describe("200 %", () => {
  const deep = (
    steps: readonly Standing[],
    heights: Readonly<Record<string, number>> = {},
    own = [...new Set(steps.map(({ feature }) => feature))].map((id) => ({ id })),
  ) => {
    const plan = layoutOf(own, steps, letters);
    const layout = deepOf(plan, new Map(steps.map(({ id }) => [id, heights[id] ?? 118])));
    const tied = steps.map((one) => ({ ...one, agents: [] }));
    const wires = wiresOf(layout, tied, { isDone: false, held: new Set() }, DEEP_WAYS);
    return { plan, layout, wires };
  };
  const place = (layout: { blocks: ReadonlyMap<string, Box> }, id: string) => {
    const { x, y } = layout.blocks.get(id)!;
    return [x, y];
  };

  it("has the rows of 100 % with blocks 720 wide, 56 beside and 60 below each other", () => {
    const { layout } = deep(now, { b1: 450, b2: 564, b3: 210 }, features);
    expect(place(layout, "b1")).toEqual([388, 0]);
    expect(place(layout, "b2")).toEqual([0, 510]);
    expect(place(layout, "b3")).toEqual([776, 510]);
    expect(place(layout, "b4")).toEqual([388, 510 + 564 + 60]);
    // The next feature begins 120 behind the widest row.
    expect(place(layout, "d1")).toEqual([1496 + 120, 0]);
    expect([...layout.blocks.values()].every(({ w }) => w === DEEP.w)).toBe(true);
  });

  it("keeps a step no higher than one of another feature that it comes after", () => {
    const { layout } = deep(now, { b1: 450, b2: 564 }, features);
    expect(place(layout, "d2")[1]).toBe(place(layout, "b4")[1]);
  });

  it("has the lines between the blocks, and none to the plan and to the end", () => {
    const { plan, wires } = deep(now, {}, features);
    const all = wiresOf(
      plan,
      now.map((one) => ({ ...one, agents: [] })),
      { isDone: false, held: new Set() },
    );
    const between = all.map(({ id }) => id).filter((id) => !/^(?:plan|head|end)-/.test(id));
    expect(wires.map(({ id }) => id).sort()).toEqual(between.sort());
  });

  it("turns each line 24 above the block it leads to, in corners of 16", () => {
    const { layout, wires } = deep(now, { b1: 450 }, features);
    const way = by(wires, "b1-b2");
    expect(corners(way)[1]).toEqual([748, layout.blocks.get("b2")!.y - 24]);
    expect(way.d).toContain(`L748 ${510 - 24 - 16}`);
  });

  it("is empty for a plan without a step", () => {
    const { layout } = deep([], {}, [{ id: "a" }]);
    expect(layout).toMatchObject({ width: 0, height: 0 });
  });

  it("lays no block over another and no line over a block, in a plan of any order", () => {
    const LOOKS: StepLook[] = ["todo", "doing", "done", "dropped"];
    for (let seed = 1; seed <= 300; seed++) {
      let at = seed;
      const upTo = (count: number) => {
        at = (at * 16807) % 2147483647;
        return Math.floor((at / 2147483647) * count);
      };
      const steps = Array.from({ length: 2 + upTo(11) }, (_, i) =>
        step(
          `s${i}`,
          `f${upTo(1 + (seed % 4))}`,
          LOOKS[upTo(4)],
          i === 0 ? [] : [...new Set(Array.from({ length: upTo(3) }, () => `s${upTo(i)}`))],
        ),
      );
      const heights = Object.fromEntries(steps.map(({ id }) => [id, 78 + upTo(600)]));
      const { layout, plan, wires } = deep(steps, heights);
      const blocks = [...layout.blocks];
      for (const [id, box] of blocks) {
        for (const [other, its] of blocks)
          expect(
            id !== other &&
              box.x < right(its) &&
              its.x < right(box) &&
              box.y < bottom(its) &&
              its.y < bottom(box),
            `plan ${seed}: ${id} and ${other}`,
          ).toBe(false);
        for (const one of plan.before.get(id) ?? [])
          if (plan.blocks.get(one)!.y <= plan.blocks.get(id)!.y)
            expect(layout.blocks.get(one)!.y, `plan ${seed}: ${one} before ${id}`).toBeLessThan(
              box.y + 1,
            );
      }
      for (const wire of wires) {
        const points = corners(wire);
        for (const [id, box] of blocks)
          points.forEach((from, i) => {
            const to = points[i + 1];
            if (!to) return;
            const isOver =
              Math.min(from[0], to[0]) < right(box) - 1 &&
              Math.max(from[0], to[0]) > box.x + 1 &&
              Math.min(from[1], to[1]) < bottom(box) - 1 &&
              Math.max(from[1], to[1]) > box.y + 1;
            expect(isOver, `plan ${seed}: ${wire.id} over ${id}: ${wire.d}`).toBe(false);
          });
      }
    }
  });
});
