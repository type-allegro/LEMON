// Where the board stands and which level fits (docs/canvas-timeline.md section 12, and SPEC.md 7.1
// and 7.4 of the reference).
import { describe, expect, it } from "vitest";
import {
  centred,
  fitting,
  inView,
  keptIn,
  levelOf,
  liesOver,
  nextLevel,
  percentAt,
  restOf,
  rowsLieUnder,
} from "./moves.ts";

/** The plan of the reference in its window of 1440 by 900, with the panel at the right. */
const STORY = { width: 1132, height: 752 };
const WINDOW = { free: 1102, height: 856 };
const FEATURES = [5, 2, 4, 4];

describe("the levels", () => {
  it("are four, and two for a plan of five features or more", () => {
    expect(levelOf(null, 4)).toBe(100);
    expect(levelOf(null, 5)).toBe(70);
    expect(levelOf(200, 4)).toBe(200);
    // A level that the plan does not have since it grew.
    expect(levelOf(100, 5)).toBe(70);
    expect([nextLevel(100, 1, 4), nextLevel(100, -1, 4), nextLevel(200, 1, 4)]).toEqual([
      ...[200, 60, null],
    ]);
    expect([nextLevel(35, 1, 6), nextLevel(35, -1, 6)]).toEqual([70, null]);
  });

  it("fit as the reference has it", () => {
    expect(fitting(STORY, WINDOW, FEATURES)).toBe(100);
    expect(fitting(STORY, { free: 1102, height: 700 }, FEATURES)).toBe(60);
    expect(fitting(STORY, { free: 600, height: 700 }, FEATURES)).toBe(25);
    expect(fitting(STORY, { free: 1102, height: 340 }, FEATURES)).toBe(25);
    expect(fitting(null, WINDOW, [1, 1, 1, 1, 1])).toBe(70);
    expect(fitting(null, { free: 900, height: 856 }, [1, 1, 1, 1, 1])).toBe(35);
  });
});

describe("the place", () => {
  it("is the upper left corner for the plan of the reference, and the middle for a small one", () => {
    expect(restOf(STORY, 1102, 250)).toEqual({ x: 0, y: 0 });
    expect(restOf({ width: 292, height: 500 }, 1102, 250)).toEqual({ x: 405, y: 0 });
  });

  it("keeps the first block of a small plan clear of the percentage in a small window", () => {
    const world = { width: 292, height: 500 };
    const { x } = restOf(world, 720, 250);
    expect(x + world.width / 2 - 110).toBeGreaterThanOrEqual(270);
  });

  it("never leaves the plan out of view", () => {
    const far = 100_000;
    expect(keptIn({ x: -far, y: -far }, STORY, 1102, 856)).toEqual({ x: -1012, y: -632 });
    expect(keptIn({ x: far, y: far }, STORY, 1102, 856)).toEqual({ x: 982, y: 736 });
    expect(keptIn({ x: 5, y: -7 }, STORY, 1102, 856)).toEqual({ x: 5, y: -7 });
  });

  it("brings a block into view, by no more than it has to", () => {
    const part = { x: 872, y: 560, width: 224, height: 46 };
    const room = { free: 1102, height: 856 };
    expect(inView({ x: 0, y: 0 }, part, room)).toEqual({ x: -14, y: 0 });
    expect(inView({ x: 0, y: 0 }, part, { free: 700, height: 500 })).toEqual({ x: -416, y: -182 });
    expect(inView({ x: -900, y: -600 }, part, room)).toEqual({ x: -852, y: -540 });
    // One that is larger than the room begins at its edge.
    expect(
      inView({ x: 0, y: 0 }, { x: 30, y: 30, width: 900, height: 20 }, { free: 500, height: 856 }),
    ).toEqual({ x: -10, y: 0 });
  });

  it("puts a block in the middle at the closest level", () => {
    const { x, y } = centred({ x: 872, y: 352, width: 224, height: 180 }, 1102, 856);
    expect(x + 872 + 112).toBe(551);
    expect(y + 352 + 90).toBe(408);
  });

  it("gives the percentage a ground where the plan lies below it", () => {
    expect(liesOver({ x: 0, y: 0 }, STORY, 250)).toBe(false);
    expect(liesOver({ x: -30, y: 0 }, STORY, 250)).toBe(true);
    expect(liesOver({ x: 0, y: -30 }, STORY, 250)).toBe(true);
    // A small plan that was moved to the left, with its first block below the percentage.
    expect(liesOver({ x: 100, y: 0 }, { width: 292, height: 500 }, 250)).toBe(true);
    expect(liesOver({ x: 100, y: 90 }, { width: 292, height: 500 }, 250)).toBe(false);
  });

  it("has the percentage of a plan of many features at the right, above its rows", () => {
    expect(percentAt(20, 1102, true)).toBe(776);
    expect(percentAt(20, 1582, true)).toBe(776);
    // In a narrower window beside the place of the panel, and at the left once that has no place.
    expect(percentAt(20, 842, true)).toBe(582);
    expect(percentAt(20, 900, false)).toBe(36);
    expect(percentAt(4, 1102, true)).toBe(36);
  });

  it("gives that one a ground where the first row was moved below it", () => {
    expect([0, -34, -35, -400].map((y) => rowsLieUnder({ x: 0, y }, 126))).toEqual([
      ...[false, false, true, true],
    ]);
  });
});
