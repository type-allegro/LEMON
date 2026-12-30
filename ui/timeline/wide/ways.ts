// The lines from the cards of the large timeline to the pieces they are about (SPEC.md 8.3): out of the
// left side of the card, and out of its lower edge where there is no room for that or something stands
// in the way. Pure: px from the upper left corner of the view.
import type { Point } from "../../canvas/apply/wires.ts";
import { RULER } from "../board/laid.ts";
import { ASKS, CARD } from "./places.ts";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * What a line is about: a piece that waits (`asks`), reached from the right at its end, or one that is
 * expected, reached from the left at its begin: the first step of a plan, or the first new one.
 */
export type About = "asks" | "plan" | "changed";

export interface Goal {
  about: About;
  /** The place on the piece where the line ends. */
  x: number;
  y: number;
}

export interface Given {
  /** The cards from the left, each with what it is about. Null for one without a line. */
  cards: readonly { box: Box; goal: Goal | null }[];
  /** The place of now, where the clips begin, and the upper edge of the scale. */
  now: number;
  begin: number;
  scale: number;
  /** What no line crosses: the percentage, the small picture and the end. */
  keep: readonly Box[];
}

/** The line leaves the side of a card so far below its upper edge; that of a changed plan is higher. */
const SIDE = 44;
const CHANGED_SIDE = 70;
/** The line of a card that reaches down to the scale leaves so far above the scale, and its foot. */
const ABOVE_SCALE = 6;
const ABOVE_FOOT = 4;
/** Where a line leaves the lower edge, and how far below the cards it runs. */
const IN = 40;
const BELOW = 4;
/** So far from a line everything stands that it does not cross. */
const FREE = 8;
/** A line that turns has so much room for its corner. */
const TURN = 5;

const meets = ([ax, ay]: Point, [bx, by]: Point, { x, y, width, height }: Box): boolean =>
  Math.min(ax, bx) < x + width + FREE &&
  Math.max(ax, bx) > x - FREE &&
  Math.min(ay, by) < y + height + FREE &&
  Math.max(ay, by) > y - FREE;

/** Whether a way of straight parts crosses one of the boxes, or comes too near to it. */
export const crosses = (points: readonly Point[], boxes: readonly Box[]): boolean =>
  points.some((to, i) => i > 0 && boxes.some((box) => meets(points[i - 1]!, to, box)));

/** The place at which the line runs down to its row. The second one stands beside the first. */
function columnOf(card: Box, { about, x }: Goal, { now, begin }: Given, place: number): number {
  if (about === "asks") return Math.max(now, x) + 8 + place * 8;
  const column =
    about === "plan" ? Math.min(now + 9, x - 6) : Math.max(now + 7, Math.min(card.x, x) - 12);
  // It does not run through the names at the left.
  return Math.max(begin - 6, column);
}

function wayOf(given: Given, place: number): readonly Point[] | null {
  const { cards, keep, scale } = given;
  const { box, goal } = cards[place]!;
  if (!goal) return null;
  const { about, y } = goal;
  const column = columnOf(box, goal, given, place);
  const end: Point = [about === "asks" ? goal.x : Math.max(goal.x, column + 2), y];
  const from = (...begin: Point[]): Point[] => [...begin, [column, y], end];
  const foot = box.y + box.height;

  // The second card has the first one at its side.
  if (place === 0 && box.x > column + 2) {
    const side = box.y + (about === "changed" ? CHANGED_SIDE : SIDE);
    const low = Math.min(scale - ABOVE_SCALE, foot - ABOVE_FOOT);
    const heights = foot > ASKS + CARD ? [side, low] : [side];
    for (const height of heights) {
      const way = from([box.x, height], [column, height]);
      if (height < foot && height + TURN < y && !crosses(way, keep)) return way;
    }
  }
  const out = box.x + IN;
  const [left, right] = [Math.min(out, column), Math.max(out, column)];
  const passed = cards.filter(({ box: { x, width } }) => x < right && x + width > left);
  // Not higher than below a usual card: the end stands at the left of it.
  const lowest = Math.max(ASKS + CARD, ...passed.map((one) => one.box.y + one.box.height));
  const near = lowest + BELOW * (1 + place);
  // Where a card covers the scale it runs below the times and not through them.
  const run = near > scale ? Math.max(near, scale + RULER + BELOW * (1 + place)) : near;
  // A card that covers the row has no way to it.
  if (run + TURN >= y) return null;
  return from([out, foot], [out, run], [column, run]);
}

/** The way of each card, null for one that has none. */
export const waysOf = (given: Given): (readonly Point[] | null)[] =>
  given.cards.map((_, place) => wayOf(given, place));
