// The lines from the cards of the features down to the block of the result (SPEC.md 7.8). Pure.

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type Point = readonly [x: number, y: number];

const near = (from: Point, to: Point, by: number): string => {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const part = length === 0 ? 0 : by / length;
  return `${from[0] + (to[0] - from[0]) * part} ${from[1] + (to[1] - from[1]) * part}`;
};

/** A line through points with round corners. */
export function rounded(points: readonly Point[], radius: number): string {
  // Two points in one place have no corner.
  const all = points.filter(
    ([x, y], i) => i === 0 || x !== points[i - 1]![0] || y !== points[i - 1]![1],
  );
  const path = all.map((point, i) => {
    const [before, after] = [all[i - 1], all[i + 1]];
    if (!before) return `M${point[0]} ${point[1]}`;
    if (!after) return `L${point[0]} ${point[1]}`;
    const half = (other: Point) => Math.hypot(other[0] - point[0], other[1] - point[1]) / 2;
    const by = Math.min(radius, half(before), half(after));
    return `L${near(point, before, by)}Q${point[0]} ${point[1]} ${near(point, after, by)}`;
  });
  return path.join("");
}

/** Between the cards and the line of main. */
export const DROP = 76;
const TURN = 30;
const RADIUS = 12;

/**
 * The line of a card to the place `x` on the line of main. `below` is the lower edge of all cards. A
 * card with others below it goes round them, between two columns that are `gap` px from each other.
 */
export function wireOf(card: Box, below: number, x: number, gap: number): string {
  const middle = card.x + card.width / 2;
  const foot = card.y + card.height;
  const turn = below + TURN;
  const end: Point = [x, below + DROP];
  if (foot >= below - 1) return rounded([[middle, foot], [middle, turn], [x, turn], end], RADIUS);
  const aside = card.x > 0 ? card.x - gap / 2 : card.x + card.width + gap / 2;
  const between = foot + gap / 2;
  return rounded(
    [[middle, foot], [middle, between], [aside, between], [aside, turn], [x, turn], end],
    RADIUS,
  );
}

/** The blocks of the line of main are as wide as each other, with the line between them. */
export const LINK = 20;
export const blockWidth = (width: number): number =>
  Math.max(0, Math.min(196, Math.floor((width - 74) / 4)));

/** So wide a card has to be for the name of a file and its lines. */
const LEAST = 180;
const USUAL = 4;

/** Four cards in a line as the reference has them, more of them where there is room for all. */
export function columnsOf(count: number, width: number, gap: number): number {
  const most = Math.floor((width + gap) / (LEAST + gap));
  return count > USUAL && count <= most ? count : USUAL;
}
