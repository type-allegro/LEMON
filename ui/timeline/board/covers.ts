// The name over a clip that waits, in the wide board.
import { FONTS, measureIn } from "./name.ts";

/**
 * Where the name stands: from the left edge of the clip or up to its right edge. Null when it would
 * cover something in the row above, whose places are `above`.
 */
export function covers(
  name: string,
  left: number,
  width: number,
  above: readonly (readonly [number, number])[],
): "left" | "right" | null {
  const wide = measureIn(FONTS.done)(name);
  const isRight = width < Math.max(60, wide);
  const [from, to] = isRight ? [left + width - wide, left + width] : [left, left + wide];
  const hits = above.some(([begin, end]) => end > from - 2 && begin < to + 2);
  return hits ? null : isRight ? "right" : "left";
}
