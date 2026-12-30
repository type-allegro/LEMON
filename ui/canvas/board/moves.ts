// Where the board stands, and which level of the zoom fits (docs/canvas-timeline.md section 12, and
// SPEC.md 7.1 and 7.4 of the reference). Pure. Places are those of the upper left corner of the plan,
// from the upper left corner of the board.
import type { Point } from "../../lite/map/shape.ts";
import type { Level } from "../state.ts";

export interface Size {
  width: number;
  height: number;
}

const LEVELS: readonly Level[] = [25, 60, 100, 200];
/** Those of a plan with many features. */
const MANY_LEVELS: readonly Level[] = [35, 70];
const MANY = 5;

export const isMany = (features: number): boolean => features >= MANY;
export const levelsOf = (features: number): readonly Level[] =>
  isMany(features) ? MANY_LEVELS : LEVELS;

/** The level that is shown: the chosen one where the plan has it. */
export function levelOf(zoom: Level | null, features: number): Level {
  const levels = levelsOf(features);
  return zoom !== null && levels.includes(zoom) ? zoom : isMany(features) ? 70 : 100;
}

/** The next level that way, null at the end. */
export function nextLevel(level: Level, by: -1 | 1, features: number): Level | null {
  const levels = levelsOf(features);
  return levels[levels.indexOf(level) + by] ?? null;
}

/** The block of the plan is so wide and stands in the middle, as far down as the percentage. */
const PLAN = { width: 220, bottom: 80 };
/** Between the percentage and the block of the plan. */
const BESIDE = 20;

const planLeft = (world: Size) => world.width / 2 - PLAN.width / 2;

/**
 * Where the plan stands by itself: in the middle of the room, and in a small one so far to the right
 * that its first block stands clear of the percentage, which ends at `percent`.
 */
export function restOf(world: Size, free: number, percent: number): Point {
  const middle = Math.max(0, Math.floor((free - world.width) / 2));
  const clear = Math.ceil(percent + BESIDE - planLeft(world));
  return {
    x: Math.max(middle, Math.min(clear, Math.max(0, free - world.width + PLAN.width))),
    y: 0,
  };
}

/** So much of the plan stays in view, wherever it is moved to. */
const STAYS = 120;
export const keptIn = ({ x, y }: Point, world: Size, free: number, height: number): Point => ({
  x: Math.min(Math.max(x, STAYS - world.width), free - STAYS),
  y: Math.min(Math.max(y, STAYS - world.height), height - STAYS),
});

/** The edges a block is brought within: the pills stand at the lower one. */
const EDGE = 20;
const FOOT = 76;

/** Where the board has to stand so that this part of the plan is in view. */
export function inView(
  { x, y }: Point,
  part: Point & Size,
  { free, height }: { free: number; height: number },
): Point {
  const along = (at: number, from: number, size: number, end: number) => {
    const [low, high] = [at + from, at + from + size];
    if (low < EDGE) return at + EDGE - low;
    return high > end ? at + Math.max(EDGE - low, end - high) : at;
  };
  return {
    x: along(x, part.x, part.width, free - EDGE),
    y: along(y, part.y, part.height, height - FOOT),
  };
}

/** Where the board stands with this part of the plan in the middle. */
export const centred = (part: Point & Size, free: number, height: number): Point => ({
  x: Math.round(free / 2 - part.x - part.width / 2),
  y: Math.round((height - part.height) / 2 - 20 - part.y),
});

/** The percentage lies over the plan: over its lines, or over the block of the plan. */
const OVER = { x: -20, y: -16 };
export const liesOver = ({ x, y }: Point, world: Size, percent: number): boolean =>
  x < OVER.x ||
  y < OVER.y ||
  (planLeft(world) + x < percent + BESIDE && y < PLAN.bottom - EDGE / 2);

/** Where the percentage of a plan of many features begins, and what it needs beside the panel. */
const BESIDE_ROWS = { left: 776, room: 260 };
/** Where it ends below, with the ground it has of its own. */
const PERCENT_ENDS = 92;

/**
 * The left edge of the percentage. That of a plan of many features stands at the right, above the
 * rows that go down from the left; `isWide` is false where the panel lies over the plan.
 */
export const percentAt = (features: number, free: number, isWide: boolean): number =>
  isMany(features) && isWide ? Math.min(BESIDE_ROWS.left, free - BESIDE_ROWS.room) : 36;

/** The first row of such a plan, which begins at `top`, was moved below the percentage. */
export const rowsLieUnder = ({ y }: Point, top: number): boolean => y + top < PERCENT_ENDS;

/** The room below the plan for the pills, and what of the right edge may be missing. */
const FIT = { foot: 38, edge: 36 };
/** What the marks of the steps at 60 % need (SPEC.md 7.4), and the plan of many features at 70 %. */
const MARKS = { top: 186, step: 43, feature: 165 };
const LARGE = { height: 760, free: 1100 };

/** The level at which all of the plan is in view. `whole` is its size at 100 %. */
export function fitting(
  whole: Size | null,
  { free, height }: { free: number; height: number },
  /** How many steps each feature has. */
  features: readonly number[],
): Level {
  if (isMany(features.length)) return height >= LARGE.height && free >= LARGE.free ? 70 : 35;
  if (whole && whole.height <= height - FIT.foot && whole.width - FIT.edge <= free) return 100;
  const marks = MARKS.top + MARKS.step * Math.max(0, ...features);
  return height >= marks && free >= MARKS.feature * features.length ? 60 : 25;
}
