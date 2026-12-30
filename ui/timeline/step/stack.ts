// Where the pieces of a step stand that would lie on each other (docs/canvas-timeline.md section 13):
// below each other, each in the first line that has room for it. Pure: no React, no DOM.

export interface Piece {
  left: number;
  width: number;
}

/** The line of each piece, 0 for the first. `apart`: the least px between two in one line. */
export function linesOf(pieces: readonly Piece[], apart = 1): number[] {
  const ends: number[] = [];
  const lines = pieces.map(() => 0);
  const order = pieces.map((_, i) => i).sort((a, b) => pieces[a]!.left - pieces[b]!.left || a - b);
  for (const i of order) {
    const { left, width } = pieces[i]!;
    const free = ends.findIndex((end) => end + apart <= left);
    const line = free === -1 ? ends.length : free;
    ends[line] = left + width;
    lines[i] = line;
  }
  return lines;
}

/** How many lines there are: one at the least. */
export const countOf = (lines: readonly number[]): number => Math.max(0, ...lines) + 1;

export interface Words extends Piece {
  line: number;
}

/** The px between two texts, the least and the most width of one, and the room one is given at first. */
const APART = 16;
const LEAST = 150;
const MOST = 420;
const ROOM = 220;

/**
 * Where the words of an agent stand. A text begins at its time and moves to the left when what comes
 * after it, or the right edge, leaves it too little room. One that would have to move further than its
 * own room stands in the next line. `wants` are the places of the times, from the first to the last.
 */
export function wordsAt(wants: readonly number[], left: number, right: number): Words[] {
  /** The left edge of the first text in each line. */
  const edges: number[] = [];
  const placed: Words[] = [];
  for (const want of wants.toReversed()) {
    const at = (end: number) => ({ end, left: Math.max(left, Math.min(want, end - ROOM)) });
    let line = edges.findIndex((edge) => {
      const place = at(edge - APART);
      return place.end - place.left >= LEAST && want - place.left <= ROOM;
    });
    if (line === -1) line = edges.length;
    const place = at(line === edges.length ? right : edges[line]! - APART);
    edges[line] = place.left;
    const width = Math.min(MOST, Math.max(LEAST, place.end - place.left));
    placed.push({ left: place.left, width, line });
  }
  return placed.reverse();
}
