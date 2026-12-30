// The columns take turns while the board is zoomed (columns.ts, takeTurns).
import { useEffect, useReducer, useRef } from "react";
import { takeTurns, type Column, type Turn } from "./columns.ts";

/** So many clips or marks are drawn anew in one picture. A project has seldom as many on the board. */
const AT_ONCE = 50;

/** What the columns are drawn as: as they are now, as soon as the board is at rest. */
export function useTurns<T>(columns: readonly Column<T>[], perMs: number): Turn<T>[] {
  const drawn = useRef(new Map<number, Turn<T>>());
  const [, again] = useReducer((count: number) => count + 1, 0);
  const isDone = takeTurns(columns, drawn.current, perMs, AT_ONCE);
  useEffect(() => {
    if (isDone) return;
    const frame = requestAnimationFrame(again);
    return () => cancelAnimationFrame(frame);
  });
  // In the order of time, or the browser would have to put them in other places at each turn.
  return [...drawn.current.values()].sort((a, b) => a.column.key - b.column.key);
}

/** Where a column stands. One that waits for its turn is as wide as it was drawn, and stretched. */
export function placeOf({ column, perMs: own }: Turn<unknown>, origin: number, perMs: number) {
  return {
    left: (column.from - origin) * perMs,
    width: (column.until - column.from) * own,
    ...(own !== perMs && { transform: `scaleX(${perMs / own})` }),
  };
}
