// What the small map of a large plan shows, and where a press on it leads (SPEC.md 7.5 of the
// reference). Pure. The map is drawn in the pixels of the plan at 70 %.
import type { Box } from "../world/layout.ts";
import type { Point } from "../world/paths.ts";
import { aroundOf, onMap, type BigLevel } from "./boxes.ts";

/** The part of the board that nothing covers. */
export interface Room {
  width: number;
  height: number;
}

/** What the map has around the blocks. */
const AROUND = { left: 16, right: 60, top: 40, bottom: 8 };
/** The part in view is drawn so far inside the map. */
const INSIDE = 4;

const overlap = (from: number, to: number, least: number, most: number) =>
  [Math.max(from, least), Math.min(to, most)] as const;

/** The part of the plane the map shows. Null for a plan without a feature. */
export function edgeOf(near: Iterable<Box>): Box | null {
  const all = aroundOf(near);
  return (
    all && {
      ...{ x: all.x - AROUND.left, y: all.y - AROUND.top },
      ...{ w: all.w + AROUND.left + AROUND.right, h: all.h + AROUND.top + AROUND.bottom },
    }
  );
}

/** The part of the plan in view, null while every block is in view or none is. */
export function seenOf(
  blocks: Iterable<Box>,
  edge: Box,
  level: BigLevel,
  { x, y }: Point,
  { width, height }: Room,
): Box | null {
  const all = aroundOf(blocks);
  if (!all) return null;
  const isWhole =
    all.x + x >= 0 && all.y + y >= 0 && all.x + all.w + x <= width && all.y + all.h + y <= height;
  if (isWhole) return null;
  const [from, to] = [
    onMap({ x: -x, y: -y }, level),
    onMap({ x: width - x, y: height - y }, level),
  ];
  const [left, right] = overlap(from.x, to.x, edge.x + INSIDE, edge.x + edge.w - INSIDE);
  const [top, bottom] = overlap(from.y, to.y, edge.y + INSIDE, edge.y + edge.h - INSIDE);
  return right > left && bottom > top
    ? { x: left, y: top, w: right - left, h: bottom - top }
    : null;
}

/** Where the plan has to stand at 70 % to have this place of it in the middle of the room. */
export function placeFor({ x, y }: Point, near: Iterable<Box>, { width, height }: Room): Point {
  const all = aroundOf(near) ?? { x, y, w: 0, h: 0 };
  // The map has a little more than the plan: a press beside the blocks leads to the nearest place.
  const within = (at: number, from: number, size: number) =>
    Math.min(Math.max(at, from), from + size);
  return {
    x: Math.round(width / 2 - within(x, all.x, all.w)),
    y: Math.round(height / 2 - within(y, all.y, all.h)),
  };
}
