// The places of the near map (docs/desktop.md 11.2, 11.3, 11.5): those of the approved drafts, and
// the rules one by one for plans the drafts do not have.
import { describe, expect, it } from "vitest";
import draft from "../../../tests/ui/map/draft.json" with { type: "json" };
import { differences, stepNames } from "../../../tests/ui/map/compare.ts";
import type { DraftPlaces } from "../../../tests/ui/map/compare.ts";
import { SCREENS, plan, sample, step, view } from "../../../tests/ui/map/plans.ts";
import { touching, untrue } from "../../../tests/ui/map/touch.ts";
import { layout } from "./layout.ts";
import type { Layout, View } from "./shape.ts";

const places = draft as unknown as Record<string, DraftPlaces>;

describe("the sample stands as in the drafts", () => {
  // Section 11.3 asks for 6 px. The rules give the numbers of the drafts themselves.
  it.each(Object.keys(SCREENS))("%s", (name) => {
    const { plan, view } = SCREENS[name]!;
    const map = layout(plan, view);
    expect(differences(map, stepNames(plan), places[name]!, 0)).toEqual([]);
    expect([map.scale, map.fit]).toEqual([1, 1]);
    expect(touching(map)).toEqual([]);
  });

  it("is compared with every block, line and text of the draft", () => {
    const { plan, view } = SCREENS["ask"]!;
    const map = layout(plan, view);
    const names = stepNames(plan);
    const moved = (more: Partial<Layout>): string[] =>
      differences({ ...map, ...more }, names, places["ask"]!);
    const shifted = <T extends { x: number }>([first, ...rest]: readonly T[]): T[] => [
      { ...first!, x: first!.x + 7 },
      ...rest,
    ];
    expect(moved({ blocks: shifted(map.blocks) })).not.toEqual([]);
    expect(moved({ headings: shifted(map.headings) })).not.toEqual([]);
    expect(moved({ reasons: shifted(map.reasons) })).not.toEqual([]);
    expect(moved({ goal: { ...map.goal!, y: 0 } })).not.toEqual([]);
    expect(moved({ lines: map.lines.slice(1) })).not.toEqual([]);
    expect(moved({ lines: map.lines.map((l) => ({ ...l, gone: true })) })).not.toEqual([]);
  });
});

/** The rows and columns of a plan with one feature `f` for each list of steps. */
function draw(lists: Record<string, string[]>[], more: Partial<View> = {}) {
  let order = 0;
  const steps = lists.flatMap((list, g) =>
    Object.entries(list).map(([id, after]) => step(id, "f" + g, order++, { after })),
  );
  const made = plan(
    "Plan",
    lists.map((_, g) => ({ id: "f" + g })),
    steps,
  );
  const seen = view(more);
  const map = layout(made, seen);
  expect([...touching(map), ...untrue(map, made, seen)]).toEqual([]);
  const block = (id: string) => map.blocks.find((b) => b.id === id)!;
  return {
    map,
    made,
    x: (id: string) => block(id).x,
    row: (id: string) => block(id).y + block(id).height / 2,
    way: (from: string | null, to: string | null) =>
      map.lines.find((l) => l.from === from && l.to === to)?.points.map((p) => [p.x, p.y]),
  };
}

describe("columns and rows (11.3)", () => {
  it("puts a step one column behind the largest of the steps before it, in any feature", () => {
    const { x } = draw([
      { a: [], b: ["a"], c: ["b"] },
      { d: [], e: ["d", "c"] },
    ]);
    expect(["a", "b", "c", "d", "e"].map(x)).toEqual([60, 360, 660, 60, 960]);
  });

  it("continues the row, branches 100 below, and joins the first row again", () => {
    const { row } = draw([{ a: [], b: ["a"], c: ["a"], d: ["c", "b"], e: ["d"] }]);
    expect(["a", "b", "c", "d", "e"].map(row)).toEqual([180, 180, 280, 180, 180]);
  });

  it("goes on in the middle where rows meet that began apart, 80 from each other", () => {
    const two = draw([{ a: [], b: [], c: ["a", "b"], d: ["c"] }]);
    expect(["a", "b", "c", "d"].map(two.row)).toEqual([180, 260, 220, 220]);
    const three = draw([{ a: [], b: [], c: [], d: ["a", "b", "c"] }]);
    expect(["a", "b", "c", "d"].map(three.row)).toEqual([180, 260, 340, 260]);
  });

  it("does not go into the middle through a row that is still needed", () => {
    const { row } = draw([{ a: [], b: [], c: [], d: ["a", "c"] }]);
    expect(["a", "b", "c", "d"].map(row)).toEqual([180, 260, 340, 180]);
  });

  it("uses a row again behind a branch that has joined", () => {
    const { row } = draw([
      { a: [], b: ["a"], c: ["a"], d: ["b", "c"], e: ["d"], f: ["d"], g: ["e", "f"] },
    ]);
    expect(["c", "f"].map(row)).toEqual([280, 280]);
  });

  it("keeps the plan's order from top to bottom, whatever column a row begins in", () => {
    const { row } = draw([
      { a: [], b: ["a"] },
      { c: ["b"], d: [], e: [] },
    ]);
    expect(row("c")).toBeLessThan(row("d"));
    expect(row("d")).toBeLessThan(row("e"));
  });

  it("draws no second line to a step that comes before through another one", () => {
    const { way } = draw([{ a: [], b: ["a"], c: ["a", "b"] }]);
    expect(way("a", "c")).toBeUndefined();
    expect(way("b", "c")).toEqual([
      [540, 180],
      [660, 180],
    ]);
  });
});

describe("lines between features (11.3)", () => {
  it("leave at the lower edge, or at the upper one, and join at the left", () => {
    const down = draw([
      { a: [], b: ["a"] },
      { c: [], d: ["c", "b"] },
    ]);
    expect(down.way("b", "d")).toEqual([
      [450, 200],
      [450, 320],
      [660, 320],
    ]);
    const up = draw([
      { a: [], b: ["a", "d"] },
      { c: [], d: ["c"] },
    ]);
    expect(up.way("d", "b")).toEqual([
      [450, 300],
      [450, 180],
      [660, 180],
    ]);
  });

  it("leave behind the block when the way from its edge is not free", () => {
    // Below a stands the heading of the next feature, and its first step.
    const { way } = draw([{ a: [] }, { b: [], c: ["b", "a"] }]);
    expect(way("a", "c")).toEqual([
      [240, 180],
      [252, 180],
      [252, 320],
      [360, 320],
    ]);
  });

  it("pass between the blocks when both rows are taken", () => {
    // Behind a2 stands b2, and before f stand e and g on its own row.
    const { way, row } = draw([
      { a: [], b: ["a"], c: ["b"], z: ["a"] },
      { d: [], e: ["d"], g: ["e"], f: ["g", "z", "a2"] },
      { a2: [], b2: ["a2"] },
    ]);
    const points = way("a2", "f")!;
    expect(points).toHaveLength(6);
    expect(points[2]![1]).toBe(points[3]![1]);
    expect([row("a2"), row("f")]).not.toContain(points[2]![1]);
  });
});

describe("gaps and spaces (11.3)", () => {
  const chain = (length: number): Record<string, string[]> =>
    Object.fromEntries(Array.from({ length }, (_, i) => ["s" + i, i ? ["s" + (i - 1)] : []]));
  const gap = (length: number, more: Partial<View>): number => {
    const { x } = draw([chain(length)], more);
    return x("s1") - x("s0") - 180;
  };

  it("divides what the width leaves, 40 to 120, and the panel takes 360 of it", () => {
    expect(gap(4, {})).toBe(120);
    expect(gap(5, {})).toBe(64);
    expect(gap(4, { panel: true })).toBe(40);
    expect(gap(4, { width: 1620, panel: true })).toBe(80);
    expect(gap(2, { width: 2560 })).toBe(120);
  });

  it("draws a plan smaller that does not fit at the least gap, and says when 75% is not enough", () => {
    const { map: smaller } = draw([chain(7)]);
    expect(smaller.scale).toBeCloseTo(1400 / 1700);
    expect(smaller.fit).toBe(smaller.scale);
    const { map: far } = draw([chain(9)]);
    expect(far.scale).toBe(0.75);
    expect(far.fit).toBeCloseTo(1400 / 2140);
    const { map: low } = draw([{ a: [] }, { b: [] }, { c: [] }], { height: 400 });
    expect(low.scale).toBeCloseTo(340 / 420);
  });

  it("divides the free height between the features, 100 to 140, on the grid", () => {
    const rows = (count: number, height: number): number[] => {
      const lists = Array.from({ length: count }, (_, g) => ({ ["s" + g]: [] }));
      const { row } = draw(lists, { height });
      return lists.map((_, g) => row("s" + g));
    };
    expect(rows(3, 1300)).toEqual([180, 320, 460]);
    expect(rows(5, 861)).toEqual([180, 300, 420, 540, 640]);
    expect(rows(5, 700)).toEqual([180, 280, 380, 480, 580]);
  });
});

describe("what a step is doing (11.2)", () => {
  const at = (state: Partial<ReturnType<typeof step>>, more: Partial<View> = {}) => {
    const steps = [step("a", "f", 0, state), step("b", "f", 1, { after: ["a"] })];
    return layout(plan("Plan", [{ id: "f" }], steps), view(more));
  };

  it("gives the look, the height and the filled part", () => {
    const look = (map: Layout) => {
      const { look, height, share, y } = map.blocks[0]!;
      return { look, height, share, y };
    };
    expect(look(at({}))).toEqual({ look: "todo", height: 40, share: 0, y: 160 });
    expect(look(at({ state: "done" }))).toEqual({ look: "done", height: 40, share: 1, y: 160 });
    const doing = { state: "doing", part: 0.4 } as const;
    expect(look(at(doing))).toEqual({ look: "doing", height: 80, share: 0.4, y: 140 });
    const waits = { look: "waiting", height: 80, share: 0.4, y: 140 };
    expect(look(at(doing, { waiting: ["a"] }))).toEqual(waits);
    // A step that is finished does not wait any more, whatever request is still open.
    expect(look(at({ state: "done" }, { waiting: ["a"] })).look).toBe("done");
  });

  it("marks the waiting steps that are not on top of the panel", () => {
    const later = (asking: string | null): boolean[] =>
      at({ state: "doing" }, { waiting: ["a", "b"], asking }).blocks.map((b) => b.later);
    expect(later(null)).toEqual([false, false]);
    expect(later("a")).toEqual([false, true]);
    expect(later("b")).toEqual([true, false]);
  });

  it("shows the reason of a new step above it, and the heading above that", () => {
    const reason = { kind: "added", text: "Why", at: 0, conversation: "claude/1" } as const;
    const map = at({ reason }, { came: ["a"] });
    expect(map.blocks.map((b) => b.fresh)).toEqual([true, false]);
    expect(map.reasons).toEqual([
      expect.objectContaining({ step: "a", place: "above", text: "Why", y: 138 }),
    ]);
    expect(map.headings[0]!.y).toBe(114);
    // The mark is the view's: without it the plan's reason is not shown.
    expect(at({ reason }).reasons).toEqual([]);
  });

  it("says the name once when a feature is one step of the same name", () => {
    const [a, b] = [
      { id: "f", name: "Read dates" },
      { id: "g", name: "Exports" },
    ];
    const steps = (second: string) => [
      step("one", "f", 0, { name: "Read dates" }),
      step("two", "g", 1, { name: second }),
    ];
    const once = layout(plan("Dates", [a, b], steps("Export dates")), view());
    expect(once.headings.map(({ feature }) => feature)).toEqual(["g"]);
    expect(once.blocks.map(({ id }) => id)).toEqual(["one", "two"]);
    expect(touching(once)).toEqual([]);
    // With a second step the name is that of both.
    const both = [...steps("Exports"), step("three", "f", 2, { name: "Read times" })];
    const two = layout(plan("Dates", [a, b], both), view());
    expect(two.headings.map(({ feature }) => feature)).toEqual(["f"]);
  });

  it("ends the heading of a feature 12 before a block that stands beside it", () => {
    const map = layout(sample(867), view());
    const [heading] = map.headings;
    // The second step is in progress, so it is as high as the heading.
    const beside = map.blocks.find((block) => block.id === "a2")!;
    expect(beside.y).toBeLessThan(heading!.y + heading!.height);
    expect(heading!.x + heading!.width).toBe(beside.x - 12);
  });

  it("shows a dropped step only while it is marked, without a line", () => {
    const steps = sample(878);
    const map = layout(steps, view());
    expect(map.blocks.some((b) => b.look === "dropped")).toBe(false);
    expect(map.reasons).toEqual([]);
    const marked = layout(steps, view({ went: ["c4"] }));
    expect(marked.blocks.filter((b) => b.look === "dropped").map((b) => b.id)).toEqual(["c4"]);
    expect(marked.lines).toEqual(map.lines);
  });

  it("goes past a dropped step to what came before it (8.3)", () => {
    const steps = [
      step("a", "f", 0),
      step("b", "f", 1, { after: ["a"], state: "dropped" }),
      step("c", "f", 2, { after: ["b"] }),
    ];
    const map = layout(plan("Plan", [{ id: "f" }], steps), view());
    expect(map.lines.map((l) => [l.from, l.to])).toEqual([
      [null, "a"],
      ["a", "c"],
      ["c", null],
    ]);
  });
});

describe("a block opened (11.5)", () => {
  const open = (tasks: number, more: Partial<View> = {}, height: number | null = null) => {
    const { plan: made } = SCREENS["run"]!;
    const list = Array.from({ length: tasks }, (_, i) => ({ name: "Task " + i, done: false }));
    const steps = made.steps.map((s) => (s.id === "a2" ? { ...s, tasks: list } : s));
    const map = layout({ ...made, steps }, view({ opened: { step: "a2", height }, ...more }));
    expect(touching(map)).toEqual([]);
    return map;
  };
  const block = (map: Layout, id: string) => map.blocks.find((b) => b.id === id)!;

  it("grows downwards in its place, and moves nothing when there is room", () => {
    const map = open(3);
    expect(block(map, "a2")).toMatchObject({ x: 360, y: 140, width: 264, height: 176 });
    const closed = layout(SCREENS["run"]!.plan, view());
    const others = (m: Layout) => m.blocks.filter((b) => b.id !== "a2");
    expect(others(map)).toEqual(others(closed));
  });

  it("lets what is below make way when there is not", () => {
    expect(block(open(4), "d2").y).toBe(340);
    // Eight tasks are seen at once; the rest is there by scrolling.
    expect(block(open(40), "a2").height).toBe(296);
    // The component knows the real height once it has drawn the block.
    expect(block(open(3, {}, 210), "a2").height).toBe(210);
  });

  it("is not wider than the gap allows", () => {
    expect(block(open(3, { panel: true }), "a2").width).toBe(196);
  });
});

describe("a plan without steps", () => {
  it("leads straight to its goal", () => {
    const map = layout(plan("Plan", [], []), view());
    expect(map.blocks).toEqual([]);
    expect(map.goal).toMatchObject({ x: 60, y: 150, done: false });
    expect(map.lines).toHaveLength(1);
  });

  it("has a goal without a way when all of them were dropped", () => {
    const steps = [step("a", "f", 0, { state: "dropped" })];
    const map = layout(plan("Plan", [{ id: "f" }], steps), view({ went: ["a"] }));
    expect(map.blocks.map((b) => b.look)).toEqual(["dropped"]);
    expect(map.lines).toEqual([]);
    expect(touching(map)).toEqual([]);
  });
});
