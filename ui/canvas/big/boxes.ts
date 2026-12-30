// The blocks of a large plan in pixels, at 70 % and at 35 % (SPEC.md 7.5 of the reference). Pure.
// Everything is counted from the upper left corner of the plan, which at first lies right below the
// title bar.
import type { Box } from "../world/layout.ts";
import type { Places } from "./places.ts";

export type BigLevel = 35 | 70;

interface Measures {
  /** The upper edge of the first row, clear of the percentage. */
  top: number;
  width: number;
  /** A block that says how far it is, for how long it waits or since when it stands still. */
  tall: number;
  low: number;
  /** From one row to the next, from the first column to the second, and from there on. */
  row: number;
  first: number;
  column: number;
}

/** The edge at the left and at the right. */
export const EDGE = 36;
/** What 35 % takes of the way across at 70 %. */
const CLOSER = 0.62;
export const MEASURES: Readonly<Record<BigLevel, Measures>> = {
  70: { top: 126, width: 158, tall: 72, low: 46, row: 108, first: 176, column: 180 },
  35: {
    ...{ top: 132, width: 96, tall: 26, low: 26, row: 58 },
    ...{ first: 176 * CLOSER, column: 180 * CLOSER },
  },
};

export interface Boxes {
  /** By the ID of the feature, in the order of the plan. */
  blocks: ReadonlyMap<string, Box>;
  /** The size of all of it with its edges. */
  width: number;
  height: number;
}

/** The left edge of a column. */
export function leftOf(level: BigLevel, at: number): number {
  const { first, column } = MEASURES[level];
  return EDGE + (at === 0 ? 0 : first + column * (at - 1));
}

export function boxesOf(
  { at, columns, rows }: Places,
  level: BigLevel,
  isTall: (id: string) => boolean,
): Boxes {
  const own = MEASURES[level];
  return {
    blocks: new Map(
      [...at].map(([id, { column, row }]) => [
        id,
        {
          ...{ x: leftOf(level, column), y: own.top + row * own.row },
          ...{ w: own.width, h: isTall(id) ? own.tall : own.low },
        },
      ]),
    ),
    width: leftOf(level, columns - 1) + own.width + EDGE,
    height: own.top + rows * own.row,
  };
}

/** What all blocks together take, null for a plan without one. */
export function aroundOf(blocks: Iterable<Box>): Box | null {
  const all = [...blocks];
  if (all.length === 0) return null;
  const [x, y] = [Math.min(...all.map((box) => box.x)), Math.min(...all.map((box) => box.y))];
  return {
    ...{ x, y },
    w: Math.max(...all.map((box) => box.x + box.w)) - x,
    h: Math.max(...all.map((box) => box.y + box.h)) - y,
  };
}

/** Where a point of the plan at a level lies on the plan of 70 %, which the small map draws. */
export function onMap({ x, y }: { x: number; y: number }, level: BigLevel) {
  const [from, to] = [MEASURES[level], MEASURES[70]];
  return {
    x: EDGE + ((x - EDGE) * to.column) / from.column,
    y: to.top + ((y - from.top) * to.row) / from.row,
  };
}
