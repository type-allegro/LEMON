// What stands on the board is put into columns of time. Its place in a column is a part of the width, so
// a column stays as it is while the board is moved or zoomed: only those at the two edges are drawn
// again, and what hangs on the width of a clip. Pure.
import { MINUTE } from "./seen.ts";

export interface Column<T> {
  key: number;
  /** The stretch of time whose things it has, by when they began. */
  from: number;
  until: number;
  /** When the last of them ends: it can be later than the stretch. */
  end: number;
  items: readonly T[];
}

/**
 * About so much time, in steps of a double. What is put together by it stays together while the board is
 * zoomed, but for a few times.
 */
export const stepped = (time: number): number => 2 ** Math.round(Math.log2(time / MINUTE)) * MINUTE;

/** So much time has a column, however much is seen: none is made anew when the board is zoomed. */
export const STRETCH = 16 * MINUTE;

/** A stretch of time as a part of the width of its column. */
export const partOf = (time: number): string => `${Math.round((time / STRETCH) * 1e6) / 1e4}%`;

/** What a column was last drawn as: with these things, for this scale. */
export interface Turn<T> {
  column: Column<T>;
  perMs: number;
}

/**
 * Which columns are drawn in one picture: those that came in, then those that wait longest. They are all
 * drawn when they have few things, else as many as one picture has time for, and at least one. One that
 * came in is not there until its turn, and the others are only stretched. `drawn` has what each was last
 * drawn as, in the order in which that was, and is changed. The answer is false when some are left.
 */
export function takeTurns<T>(
  columns: readonly Column<T>[],
  drawn: Map<number, Turn<T>>,
  perMs: number,
  atOnce: number,
): boolean {
  const shown = new Map(columns.map((column) => [column.key, column]));
  for (const key of drawn.keys()) if (!shown.has(key)) drawn.delete(key);
  let room = atOnce;
  const draw = (column: Column<T>) => {
    drawn.delete(column.key);
    drawn.set(column.key, { column, perMs });
    room -= column.items.length;
  };
  const isNew = columns.filter(({ key }) => !drawn.has(key));
  const late = [...drawn].flatMap(([key, last]) => {
    const column = shown.get(key)!;
    return last.column === column && last.perMs === perMs ? [] : [column];
  });
  for (const [i, column] of [...isNew, ...late].entries()) {
    if (i > 0 && room < column.items.length) return false;
    draw(column);
  }
  return true;
}

/** The columns in the order of time, without the empty ones. An end of null goes on. */
export function columnsOf<T>(
  items: readonly T[],
  timesOf: (item: T) => { from: number; to: number | null },
): Column<T>[] {
  const all = new Map<number, { end: number; items: T[] }>();
  for (const item of items) {
    const { from, to } = timesOf(item);
    const key = Math.floor(from / STRETCH);
    const known = all.get(key) ?? { end: -Infinity, items: [] };
    known.end = Math.max(known.end, to ?? Infinity);
    known.items.push(item);
    all.set(key, known);
  }
  return [...all]
    .sort(([a], [b]) => a - b)
    .map(([key, own]) => ({ key, from: key * STRETCH, until: (key + 1) * STRETCH, ...own }));
}

/** The columns that have something between two times. */
export const columnsIn = <T>(columns: readonly Column<T>[], from: number, to: number) =>
  columns.filter((column) => column.from <= to && column.end >= from);

/**
 * `time` for the column it lies in, and the same edge of a column for every time before or after it. So
 * a column is told only of what changes it.
 */
export const timeFor = <T>({ from, until }: Column<T>, time: number): number =>
  Math.min(until, Math.max(from, time));
