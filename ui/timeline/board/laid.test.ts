import { describe, expect, it } from "vitest";
import { ABOVE, laidOut, laneTop, RULER, type Place } from "./laid.ts";

/** The place of the workbench in the window of the reference (SPEC.md chapter 17). */
const bench: Place = { width: 1440, height: 310, wide: false, byFile: false };
const wide: Place = { width: 1440, height: 596, wide: true, byFile: false };
const STORY = [1, 1, 2, 1];

describe("the rows of the workbench", () => {
  it("stand where the reference has them", () => {
    const laid = laidOut(STORY, bench);
    expect([laid.x, laid.names, laid.row]).toEqual([178, 142, 43]);
    // From the top of the window, whose board begins at 476.
    const tops = laid.groups.map(({ top }) => 476 + ABOVE + RULER + top);
    expect(tops).toEqual([518, 571, 624, 725]);
    expect(laid.groups[2]!.height).toBe(91);
    expect(laneTop(1, laid.row)).toBe(48);
  });

  it("get lower when the room is short, down to 28, and then scroll", () => {
    expect(laidOut(STORY, { ...bench, height: 260 }).row).toBe(33);
    const short = laidOut(STORY, { ...bench, height: 160 });
    expect(short.row).toBe(28);
    expect(short.height).toBeGreaterThan(short.room);
  });

  it("are lower by file", () => {
    expect(laidOut([1, 2], { ...bench, byFile: true }).row).toBe(30);
  });

  it("say how high the board would like to be", () => {
    expect(laidOut(STORY, { ...bench, height: 160 }).needs).toEqual({ least: 235, most: 310 });
  });

  it("leave less room for the names in a narrow window", () => {
    expect(laidOut(STORY, { ...bench, width: 996 })).toMatchObject({ x: 132, names: 96 });
    expect(laidOut(STORY, { ...bench, width: 996, height: 240 })).toMatchObject({ x: 156 });
  });
});

describe("the rows of the wide board", () => {
  it("stand where the reference has them", () => {
    const laid = laidOut(STORY, wide);
    expect([laid.x, laid.row, laid.gap]).toEqual([214, 64, 40]);
    const tops = laid.groups.map(({ top }) => 252 + RULER + top);
    expect(tops).toEqual([310, 414, 518, 691]);
    expect(laid.groups[2]!.height).toBe(133);
  });

  it("give of their gaps first when the room is short", () => {
    const laid = laidOut(STORY, { ...wide, height: 470 });
    expect([laid.gap, laid.row]).toEqual([24, 64]);
    const shorter = laidOut(STORY, { ...wide, height: 340 });
    expect(shorter.gap).toBe(24);
    expect(shorter.row).toBeLessThan(64);
  });
});

it("a board without rows has its ruler", () => {
  expect(laidOut([], bench)).toMatchObject({ groups: [], height: 8 });
});
