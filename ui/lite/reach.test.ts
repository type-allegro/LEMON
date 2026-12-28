// The arrow keys on the map (docs/desktop.md 15.4), on the sample of the drafts.
import { describe, expect, it } from "vitest";
import { dice, invented, sample, view } from "../../tests/ui/map/plans.ts";
import { layout } from "./map/layout.ts";
import { reach } from "./reach.ts";

const map = layout(sample(871), view());
const go = (from: string, ...keys: string[]) =>
  keys.reduce((at, key) => reach(map, at, "Arrow" + key) ?? at, from);

describe("an arrow key", () => {
  it("follows the line to the right and back", () => {
    expect(go("a1", "Right")).toBe("a2");
    expect(go("a1", "Right", "Right", "Right")).toBe("a4");
    expect(go("a4", "Left", "Left", "Left")).toBe("a1");
    expect(go("b3", "Right")).toBe("b4");
  });
  it("takes the nearest of several lines", () => {
    expect(go("ax", "Left")).toBe("a1");
    expect(go("d2", "Left")).toBe("d1");
    expect(["b1", "b2"]).toContain(go("b3", "Left"));
  });
  it("goes up and down in the column", () => {
    expect(go("a1", "Down")).toBe("d1");
    expect(go("a2", "Down")).toBe("ax");
    expect(go("c1", "Up")).toBe("b2");
  });
  it("stays where nothing stands that way", () => {
    expect(reach(map, "a1", "ArrowLeft")).toBeNull();
    expect(reach(map, "a1", "ArrowUp")).toBeNull();
    expect(reach(map, "c4", "ArrowRight")).toBeNull();
    expect(reach(map, "a1", "Enter")).toBeNull();
    expect(reach(map, "gone", "ArrowDown")).toBeNull();
  });
  it("reaches the first and the last block, and every block of any plan", () => {
    expect(reach(map, "b1", "Home")).toBe(map.blocks[0]?.id);
    expect(reach(map, "b1", "End")).toBe(map.blocks.at(-1)?.id);
    for (const seed of [11, 106, 195]) {
      const all = layout(invented(dice(seed), 60), view());
      const seen = new Set([all.blocks[0]!.id]);
      for (const id of seen)
        for (const key of ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "End"]) {
          const next = reach(all, id, key);
          if (next) seen.add(next);
        }
      expect(seen.size, String(seed)).toBe(all.blocks.length);
    }
  });
});
