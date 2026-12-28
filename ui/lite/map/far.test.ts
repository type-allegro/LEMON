// The map from afar (docs/desktop.md 11.4).
import { describe, expect, it } from "vitest";
import draft from "../../../tests/ui/map/draft.json" with { type: "json" };
import { differences, stepNames } from "../../../tests/ui/map/compare.ts";
import type { DraftPlaces } from "../../../tests/ui/map/compare.ts";
import {
  dice,
  invented,
  inventedView,
  plan,
  shop,
  step,
  view,
} from "../../../tests/ui/map/plans.ts";
import { touching } from "../../../tests/ui/map/touch.ts";
import { depth, far } from "./far.ts";
import { layout } from "./layout.ts";

const places = draft as unknown as Record<string, DraftPlaces>;

describe("far", () => {
  it("shows the large plan as the draft does", () => {
    const map = far(shop(), view());
    expect(differences(map, stepNames(shop()), places["far"]!, 0)).toEqual([]);
    expect([map.scale, map.fit]).toEqual([1, 1]);
    expect(touching(map)).toEqual([]);
  });

  it("says who works in a feature, and which one waits", () => {
    const steps = [
      step("a", "one", 0, { state: "done", owners: ["claude/1"] }),
      step("b", "one", 1, { state: "doing", part: 0.5, owners: ["codex/2"], after: ["a"] }),
      step("c", "two", 2, { state: "doing", owners: ["cursor/3"] }),
      step("d", "three", 3),
    ];
    const made = plan("Plan", [{ id: "one" }, { id: "two" }, { id: "three" }], steps);
    const map = far(made, view({ waiting: ["b", "c"], asking: "c" }));
    expect(
      map.blocks.map(({ look, share, owners, later }) => ({ look, share, owners, later })),
    ).toEqual([
      { look: "waiting", share: 0.75, owners: ["codex/2"], later: true },
      { look: "waiting", share: 0, owners: ["cursor/3"], later: false },
      { look: "todo", share: 0, owners: [], later: false },
    ]);
  });

  it("has no block for a feature without a step that counts", () => {
    // Three came after two by its name, and two after one by a step that was dropped with the rest.
    const steps = [
      step("a", "one", 0, { state: "done" }),
      step("b", "two", 1, { state: "dropped", after: ["a"] }),
      step("c", "more", 2, { state: "dropped" }),
      step("d", "three", 3, { state: "done" }),
      step("e", "four", 4, { state: "done" }),
    ];
    const features = [
      ...[{ id: "one" }, { id: "two" }, { id: "more", after: ["two"] }],
      ...[{ id: "three", after: ["more"] }, { id: "four" }],
    ];
    const map = far(plan("Plan", features, steps), view());
    expect(map.blocks.map(({ id, look, x }) => [id, look, x])).toEqual([
      ["one", "done", 60],
      ["three", "done", 268],
      ["four", "done", 60],
    ]);
    expect(map.goal!.done).toBe(true);
    expect(map.lines.map((l) => [l.from, l.to, l.gone])).toEqual([
      [null, "one", true],
      ["one", "three", true],
      ["three", null, true],
      [null, "four", true],
      ["four", null, true],
    ]);
    expect([...map.rows.keys()]).toEqual(["one", "three", "four"]);
    expect(touching(map)).toEqual([]);
  });

  it("leads straight to the goal without a feature, as the near map does", () => {
    const dropped = ["a", "b"].map((id, i) => step(id, "one", i, { state: "dropped" }));
    const nothing = plan("Plan", [{ id: "one" }], dropped);
    const [map, near] = [far(nothing, view()), layout(nothing, view())];
    expect([map.blocks, near.blocks]).toEqual([[], []]);
    expect(near.lines.map((l) => [l.from, l.to, l.gone])).toEqual([[null, null, false]]);
    expect(map.lines.map((l) => [l.from, l.to, l.gone])).toEqual([[null, null, false]]);
    const [points, wanted] = [map.lines[0]!.points, near.lines[0]!.points];
    expect(points.slice(0, 2)).toEqual(wanted.slice(0, 2));
    const goal = map.goal!;
    expect(points.at(-1)).toEqual({ x: goal.x, y: goal.y + goal.height / 2 });
    expect([goal.x, goal.y, goal.done]).toEqual([near.goal!.x, near.goal!.y, false]);
    expect(map.trunk).toEqual(near.trunk);
    expect(touching(map)).toEqual([]);
  });

  it("opens a circle of features at the first of them", () => {
    // One waits for two, and a step of two waits for a step of one.
    const steps = [
      step("a", "one", 0),
      step("b", "one", 1, { after: ["c"] }),
      step("c", "two", 2, { after: ["a"] }),
    ];
    const map = far(plan("Plan", [{ id: "one" }, { id: "two" }], steps), view());
    expect(map.blocks.map((b) => b.x)).toEqual([60, 268]);
    expect(map.lines.map((l) => [l.from, l.to])).toEqual([
      [null, "one"],
      ["one", "two"],
      ["two", null],
    ]);
  });

  it("keeps the row of a feature when others come and go", () => {
    const features = ["a", "b", "c"].map((id) => ({ id }));
    const steps = ["a", "b", "c"].map((id, i) => step(id + "1", id, i));
    const before = far(plan("Plan", features, steps), view());
    const more = plan("Plan", [{ id: "new" }, ...features], [...steps, step("n", "new", 3)]);
    const after = far(more, view({ rows: before.rows }));
    for (const id of ["a", "b", "c"]) expect(after.rows.get(id)).toEqual(before.rows.get(id));
    expect(after.rows.get("new")).toEqual({ lo: 3, hi: 3 });
    // The steps of one are dropped: the others stay on their rows, and in their order.
    const fewer = more.steps.map((s) =>
      s.feature === "b" ? { ...s, state: "dropped" as const } : s,
    );
    const left = far({ ...more, steps: fewer }, view({ rows: after.rows }));
    for (const id of ["a", "c", "new"]) expect(left.rows.get(id)).toEqual(after.rows.get(id));
    const down = [...left.blocks].sort((a, b) => a.y - b.y);
    expect(down.map(({ id }) => id)).toEqual(["a", "c", "new"]);
  });

  it("lets nothing touch, for any plan", () => {
    for (let seed = 1; seed <= 1000; seed++) {
      const roll = dice(seed);
      const made = invented(roll);
      const map = far(made, inventedView(roll, made));
      expect(touching(map), "seed " + seed).toEqual([]);
      const counted = new Set(
        made.steps.filter((s) => s.state !== "dropped").map((s) => s.feature),
      );
      const features = made.features.map((f) => f.id).filter((id) => counted.has(id));
      expect(map.blocks.map((b) => b.id)).toEqual(features);
      expect(map.scale).toBe(Math.max(0.75, map.fit));
      expect(map.fit).toBeLessThanOrEqual(1);
    }
  });
});

describe("depth", () => {
  it("shows the features below 75% and the steps again from 80%", () => {
    expect([0.74, 0.75, 1].map((scale) => depth(scale, null))).toEqual(["far", "near", "near"]);
    expect([0.74, 0.75, 0.79].map((scale) => depth(scale, "near"))).toEqual([
      "far",
      "near",
      "near",
    ]);
    expect([0.75, 0.79, 0.8].map((scale) => depth(scale, "far"))).toEqual(["far", "far", "near"]);
  });

  it("does not change to and fro while a window at the border is moved by a pixel", () => {
    const made = invented(dice(8), 24);
    let border = 600;
    while (depth(layout(made, view({ width: border, height: 1400 })).fit, null) === "far") border++;
    let was = depth(1, null);
    let changes = 0;
    for (let i = 0; i < 40; i++) {
      const map = layout(made, view({ width: border - (i % 2), height: 1400 }));
      const now = depth(map.fit, was);
      if (now !== was) changes++;
      was = now;
    }
    expect(changes).toBe(1);
  });
});
