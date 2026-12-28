// The maps of a plan that changes (docs/desktop.md 11.3, 11.4 and 11.6).
import { describe, expect, it } from "vitest";
import { dice, invented, plan as planOf, sample, step, view } from "../../tests/ui/map/plans.ts";
import { layout } from "./map/layout.ts";
import { Maps } from "./maps.ts";

describe("the maps", () => {
  it("are worked out once for one state", () => {
    const [maps, plan, seen] = [new Maps(), sample(867), view()];
    expect(maps.see(plan, seen)).toBe(maps.see(plan, seen));
    expect(maps.see(plan, view())).not.toBe(maps.see(plan, seen));
  });

  it("give the rows of the last one to the next, and none to another plan", () => {
    const [before, after] = [sample(867), sample(878)];
    const maps = new Maps();
    const first = maps.see(before, view()).near;
    const alone = layout(after, view());
    const next = maps.see({ ...after, id: before.id }, view()).near;
    expect(next.rows).toEqual(layout(after, view({ rows: first.rows })).rows);
    const other = new Maps();
    other.see(before, view());
    expect(other.see({ ...after, id: "another" }, view()).near).toEqual(alone);
  });

  it("stay in steps when the requests take their place, and in features too", () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    const chain = planOf(
      "Chain",
      [{ id: "one" }],
      names.map((id, i) => step(id, "one", i, { after: names.slice(Math.max(0, i - 1), i) })),
    );
    const seen = (width: number, panel: boolean, maps = new Maps()) =>
      maps.see(chain, view({ width, panel }));
    // Six columns fit into the window, and not beside the panel, also not at 75%.
    const [alone, beside] = [seen(1440, false), seen(1440, true)];
    expect(alone.near.fit).toBeGreaterThan(0.75);
    expect(beside.near.fit).toBeLessThan(0.75);
    expect([alone.standing, beside.standing]).toEqual(["near", "near"]);
    expect(beside.near.scale).toBe(0.75);
    // To and fro with every request, and nothing turns over.
    const maps = new Maps();
    const kinds = [false, true, false, true].map((panel) => seen(1440, panel, maps).standing);
    expect(new Set(kinds)).toEqual(new Set(["near"]));
    // What stands in features without the panel does so beside it.
    expect([seen(1000, false).standing, seen(1000, true).standing]).toEqual(["far", "far"]);
  });

  it("change from the steps to the features below 75%, and back from 80%", () => {
    const plan = invented(dice(106), 40);
    const { fit } = layout(plan, view());
    // The window in which the plan is drawn at this size.
    const at = (part: number) =>
      view({ width: Math.round((1440 / fit) * part), height: Math.round((861 / fit) * part) });
    const sizes = [1, 0.78, 0.7, 0.78, 0.9].map(at);
    const fits = sizes.map((size) => layout(plan, size).fit);
    const maps = new Maps();
    const seen = sizes.map((size) => maps.see(plan, size).standing);
    let was: "near" | "far" = "near";
    const wanted = fits.map((one) => (was = one < (was === "far" ? 0.8 : 0.75) ? "far" : "near"));
    expect(seen).toEqual(wanted);
    expect(new Set(seen)).toEqual(new Set(["near", "far"]));
  });
});
