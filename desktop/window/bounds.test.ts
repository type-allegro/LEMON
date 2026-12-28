import { describe, expect, it } from "vitest";
import { SETUP, middleOf, openingBounds } from "./bounds.ts";

const main = { x: 0, y: 32, width: 1920, height: 1048 };
const left = { x: -1280, y: 0, width: 1280, height: 720 };

describe("where the window opens", () => {
  it("starts at the size of the drafts, or as large as the screen", () => {
    for (const saved of [null, "x", {}, { width: Number.NaN, height: "900" }])
      expect(openingBounds(saved, [main])).toEqual({ width: 1440, height: 900, maximized: false });
    expect(openingBounds(null, [left])).toMatchObject({ width: 1280, height: 720 });
    expect(openingBounds(null, [])).toMatchObject({ width: 1440, height: 900 });
  });

  it("comes back to its place on any screen", () => {
    const saved = { x: -900, y: 40, width: 800, height: 660, maximized: true };
    expect(openingBounds(saved, [main, left])).toEqual(saved);
  });

  it("comes back onto a screen when its own is gone", () => {
    const saved = { x: -900, y: 40, width: 800, height: 660, maximized: false };
    expect(openingBounds(saved, [main])).toEqual({ width: 800, height: 660, maximized: false });
    // Only a corner that nobody can grab is left on the screen.
    const corner = openingBounds({ ...saved, x: 1900 }, [main]);
    expect(corner.x).toBeUndefined();
  });

  it("stands in the middle of a screen when it has no place", () => {
    const opening = openingBounds(null, [main]);
    expect(middleOf(opening, main)).toEqual({ x: 240, y: 106, width: 1440, height: 900 });
    expect(middleOf({ ...SETUP, maximized: false }, left)).toMatchObject({ x: -1200, y: 10 });
    expect(middleOf({ ...opening, width: 480 }, { ...main, width: 300 })).toMatchObject({ x: 0 });
  });

  it("is never smaller than it can be used, nor larger than its screen", () => {
    expect(openingBounds({ width: 10, height: 10 }, [main])).toMatchObject({
      width: 480,
      height: 640,
    });
    expect(openingBounds({ x: 0, y: 32, width: 9999, height: 9999 }, [main])).toMatchObject({
      width: 1920,
      height: 1048,
    });
  });
});
