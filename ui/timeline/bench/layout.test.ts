// How the height and the width of the workbench are shared (docs/design/canvas-timeline/SPEC.md 8.1 and
// chapter 12).
import { describe, expect, it } from "vitest";
import type { RowGroup } from "../../scene/clips.ts";
import { made, min } from "../../scene/testing.ts";
import { columnsOf, fileLanesIn, ghostLanes, lanesIn, lowOf, sharesOf } from "./layout.ts";

const clip = (from: number, to: number | null) => ({
  from: min(from),
  to: to === null ? to : min(to),
});
const group = (id: string, ...rows: { done?: object[]; expected?: object[] }[]) =>
  ({
    id,
    rows: rows.map(({ done = [], expected = [] }) => ({ done, expected })),
  }) as unknown as RowGroup;

describe("the lanes", () => {
  const groups = [
    group("a", { done: [clip(0, 10)] }, { done: [clip(40, null)] }),
    group("b", { expected: [clip(80, 90)] }),
    group("", { done: [clip(0, 5)] }),
  ];

  it("are those with something in what is seen of the time", () => {
    expect(lanesIn(groups, "agent", min(0), min(50))).toEqual([2, 1]);
    expect(lanesIn(groups, "agent", min(20), min(30))).toEqual([]);
    expect(lanesIn(groups, "agent", min(50), min(95))).toEqual([1, 1]);
  });

  it("are at least one for a feature, but none for work on no feature", () => {
    expect(lanesIn(groups, "feature", min(20), min(30))).toEqual([1, 1]);
    expect(lanesIn(groups, "feature", min(0), min(4))).toEqual([1, 1, 1]);
  });

  it("have one more for a step that was dropped, where something else is in its time", () => {
    const ghost = (id: string, from: number, to: number) => ({
      group: id,
      from: min(from),
      to: min(to),
    });
    const seen = { from: min(0), to: min(50), now: min(6) };
    expect(ghostLanes(groups, [ghost("a", 5, 12)], seen)).toBe(1);
    expect(ghostLanes(groups, [ghost("a", 5, 12), ghost("a", 8, 12)], seen)).toBe(1);
    expect(ghostLanes(groups, [ghost("a", 12, 30)], seen)).toBe(0);
    expect(ghostLanes(groups, [ghost("a", 5, 12)], { ...seen, from: min(20) })).toBe(0);
    // The time it would have ended is over: it is drawn no more.
    expect(ghostLanes(groups, [ghost("a", 5, 12)], { ...seen, now: min(12) })).toBe(0);
  });

  it("are the files that were saved, where a row is a file", () => {
    const events = [
      made(1, "edit", min(1), { files: ["a", "b"], ok: true }),
      made(2, "edit", min(2), { files: ["a"], ok: true }),
      made(3, "edit", min(60), { files: ["c"], ok: true }),
    ];
    expect(fileLanesIn(events, min(0), min(50))).toEqual([1, 1]);
  });
});

describe("the height above the bar", () => {
  const rows = { lanes: [1, 1, 2, 1], group: "feature" } as const;
  const top = (height: number, more: object = {}) =>
    sharesOf(height, rows, { split: null, waiting: true, ...more });

  it("is as in the reference at 900, and lower for each lane more", () => {
    expect(top(828)).toMatchObject({ top: 386, folded: false });
    const more = { split: null, waiting: false };
    expect(sharesOf(828, { ...rows, more: 1 }, more).top).toBe(338);
    expect(sharesOf(828, { ...rows, lanes: [1, 1, 2, 2] }, more).top).toBe(338);
  });

  it("stays high enough for a card that waits, with lower lanes first and then without the rows", () => {
    expect(top(628)).toMatchObject({ top: 250, folded: false });
    expect(top(628, { waiting: false })).toMatchObject({ top: 196, folded: false });
    expect(top(560)).toMatchObject({ top: 279, folded: true });
    expect(top(560, { waiting: false }).folded).toBe(false);
  });

  it("is what the person made it, within what both sides need", () => {
    expect(top(828, { split: 0.5 })).toMatchObject({ top: 414, folded: false });
    expect(top(828, { split: 0 }).top).toBe(120);
    expect(top(828, { split: 1 }).top).toBe(top(828).most);
  });

  it("says how low the cards have to be", () => {
    expect([260, 250, 249, 232, 231].map(lowOf)).toEqual([null, null, "low", "low", "lowest"]);
  });
});

it("the columns are those of chapter 12", () => {
  expect(columnsOf(1440)).toEqual({ tree: 250, code: 768, right: 420 });
  expect(columnsOf(1319)).toEqual({ tree: 250, code: 695, right: 372 });
  expect(columnsOf(1179)).toEqual({ tree: 0, code: 838, right: 340 });
});
