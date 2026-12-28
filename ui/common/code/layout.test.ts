import { expect, test } from "vitest";
import {
  anchorOf,
  indexOf,
  layoutOf,
  lineNear,
  nameOf,
  nextStop,
  rowOf,
  stopsOf,
  topOf,
  type LaidFile,
} from "./layout.ts";
import { compareTexts } from "./lines.ts";
import { rowsOf } from "./rows.ts";

const NONE: ReadonlySet<number> = new Set();
const many = Array.from({ length: 40 }, (_, i) => `l${i + 1}`);
/** Two changes, at the lines 10 and 30: 34 + 24 + 8 lines + 24 + 8 lines + 24 pixels. */
const known = (id: string): LaidFile => ({
  id,
  rows: rowsOf(
    compareTexts(many.join("\n"), many.with(9, "ten").with(29, "thirty").join("\n")),
    NONE,
    false,
  ),
});
const waits = (id: string, lines = 100): LaidFile => ({
  id,
  rows: [{ kind: "wait", key: "wait", lines }],
});
const KNOWN = 34 + 24 + 8 * 21 + 24 + 8 * 21 + 24;

test("every row has its place, the heading of a file first", () => {
  const layout = layoutOf([known("a"), waits("b"), known("c")]);
  expect([...layout.heads]).toEqual([0, 20, 22, 42]);
  expect(layout.tops[20]).toBe(KNOWN);
  expect(layout.tops.at(-1)).toBe(2 * KNOWN + 34 + 24 + 100 * 21);
  expect(rowOf(layout, 20)).toMatchObject({ file: { id: "b" }, row: null });
  expect(rowOf(layout, 21).row?.kind).toBe("wait");
  for (const index of [0, 5, 20, 21, 41])
    expect(indexOf(layout, nameOf(layout, index))).toBe(index);
  expect(indexOf(layout, { file: "gone", key: null })).toBe(-1);
});

test("what is on screen stays when a file above it gets its lines", () => {
  const before = layoutOf([waits("a"), known("b")]);
  // The end of `a` is on screen, and `b` begins 50 pixels below the edge.
  const top = before.tops[before.heads[1]!]! - 50;
  const anchor = anchorOf(before, top, 400)!;
  expect(anchor).toEqual({ file: "b", key: null, below: 50 });
  const after = layoutOf([known("a"), known("b")]);
  expect(after.tops[after.heads[1]!]! - topOf(after, anchor)!).toBe(50);
});

test("a line stays when the lines above it change, and its file when the line is gone", () => {
  const layout = layoutOf([known("a"), known("b")]);
  const line = layout.heads[1]! + 5;
  const anchor = anchorOf(layout, layout.tops[line]! + 7, 400)!;
  expect(anchor.below).toBe(-7);
  const more = layoutOf([waits("new", 3), known("a"), known("b")]);
  expect(topOf(more, anchor)).toBe(more.tops[line + 2]! + 7);
  expect(topOf(layoutOf([waits("b")]), { ...anchor, below: 0 })).toBe(0);
  expect(topOf(layoutOf([known("a")]), anchor)).toBeNull();
});

test("in the middle of a file that waits its heading is what stays, at the top nothing is", () => {
  const layout = layoutOf([waits("a", 1000)]);
  expect(anchorOf(layout, 5000, 400)).toEqual({ file: "a", key: null, below: -5000 });
  expect(anchorOf(layout, 0, 400)).toBeNull();
});

test("up and down go from change to change and stop at a file without lines", () => {
  const layout = layoutOf([known("a"), waits("b"), known("c")]);
  const stops = stopsOf(layout);
  expect(stops).toEqual([5, 14, 20, 27, 36]);
  expect(nextStop(layout, null, 0, 1)).toBe(5);
  expect(nextStop(layout, 5, 0, 1)).toBe(14);
  expect(nextStop(layout, 14, 0, -1)).toBe(5);
  expect(nextStop(layout, 5, 0, -1)).toBeNull();
  expect(nextStop(layout, 36, 0, 1)).toBeNull();
  const top = layout.tops[25]!;
  expect(nextStop(layout, null, top, 1)).toBe(27);
  expect(nextStop(layout, null, top, -1)).toBe(20);
});

test("the editor opens at the line on screen, or at the next one that is still there", () => {
  const layout = layoutOf([known("a"), waits("b")]);
  expect(lineNear(layout, 0)).toEqual({ file: "a", line: 7 });
  expect(lineNear(layout, 4)).toEqual({ file: "a", line: 9 });
  // The removed line 10 is no more; the new one stands behind it.
  expect(lineNear(layout, 5)).toEqual({ file: "a", line: 10 });
  expect(lineNear(layout, 20)).toEqual({ file: "b", line: 1 });
});
