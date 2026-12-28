// The changed lines between two texts of a file (docs/desktop.md section 12.7). `compareLines` of
// ui/model/diff.ts compares them, here and on the map.
import type { Mark } from "../../base/index.ts";
import { compareLines, type Compared } from "../../model/diff.ts";

export { linesOf } from "../../model/diff.ts";

export interface CodeLine {
  /** Added, removed, or the same before and after. */
  sign: "+" | "-" | " ";
  text: string;
  /** Its number before and after, null on the side that does not have it. */
  before: number | null;
  after: number | null;
}

const SIGNS = { add: "+", del: "-", ctx: " " } as const satisfies Record<Compared["type"], string>;

/** Every line of both texts in the order in which they are read. */
export const compareTexts = (before: string, after: string): CodeLine[] =>
  compareLines(before, after).map(({ type, ...line }) => ({ sign: SIGNS[type], ...line }));

// ---- what of a line changed ------------------------------------------------------------------

/** The part that is the same at both ends has to be this much of a line to show the rest. */
const ALIKE = 0.45;

const isHalf = (text: string, at: number) => /^[\uDC00-\uDFFF]/.test(text.slice(at, at + 1));

/**
 * What changed inside a line that took the place of another, in each of the two. Null for a line
 * that was written anew: marking all of it says nothing.
 */
export function marksOf(before: string, after: string): [Mark | null, Mark | null] {
  const least = Math.min(before.length, after.length);
  let start = 0;
  while (start < least && before[start] === after[start]) start += 1;
  if (isHalf(before, start) || isHalf(after, start)) start -= 1;
  let end = 0;
  while (end < least - start && before.at(-1 - end) === after.at(-1 - end)) end += 1;
  if (isHalf(before, before.length - end) || isHalf(after, after.length - end)) end -= 1;
  const mark = ({ length }: string): Mark | null =>
    start + end > length * ALIKE && length > start + end ? [start, length - end] : null;
  return [mark(before), mark(after)];
}
