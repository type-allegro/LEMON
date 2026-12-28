// All files of a view of code as one long list of rows, each at its height, so that only those on
// screen are drawn (docs/desktop.md sections 9.4 and 17), and what stays in its place when rows come
// or go above it.
import { rowAt, topsOf } from "../../base/index.ts";
import { changesIn, lineAt, type LaidRow } from "./rows.ts";

export interface LaidFile {
  id: string;
  rows: readonly LaidRow[];
}

// The sizes of the drafts, in pixels.
const HEAD = 34;
const HEIGHTS = { place: 24, rest: 24, line: 21, pair: 21, note: 40 } as const;
const heightOf = (row: LaidRow) =>
  row.kind === "wait" ? HEIGHTS.place + row.lines * HEIGHTS.line : HEIGHTS[row.kind];

export interface Layout {
  files: readonly LaidFile[];
  /** The index of the heading of each file, and behind the last one the number of all rows. */
  heads: Float64Array;
  /** Where each row begins, and behind the last one where it ends. */
  tops: Float64Array;
}

export function layoutOf(files: readonly LaidFile[]): Layout {
  const heads = topsOf(files.length, (i) => 1 + files[i]!.rows.length);
  const tops = new Float64Array(heads[files.length]! + 1);
  let i = 0;
  const add = (height: number) => (tops[i + 1] = tops[i++]! + height);
  for (const { rows } of files) {
    add(HEAD);
    for (const row of rows) add(heightOf(row));
  }
  return { files, heads, tops };
}

/** The file a row belongs to, and the row; null for the heading of the file. */
export function rowOf(
  { files, heads }: Layout,
  index: number,
): { file: LaidFile; row: LaidRow | null } {
  const at = rowAt(heads, index);
  const file = files[at]!;
  return { file, row: file.rows[index - heads[at]! - 1] ?? null };
}

/** A row by what stays the same when others come or go. */
export interface RowName {
  file: string;
  /** Null for the heading. */
  key: string | null;
}

export function nameOf(layout: Layout, index: number): RowName {
  const { file, row } = rowOf(layout, index);
  return { file: file.id, key: row?.key ?? null };
}

/** The index of a row, that of the heading when only the file is there, -1 without the file. */
export function indexOf({ files, heads }: Layout, { file, key }: RowName): number {
  const at = files.findIndex(({ id }) => id === file);
  if (at < 0) return -1;
  return heads[at]! + 1 + (key === null ? -1 : files[at]!.rows.findIndex((row) => row.key === key));
}

// ---- what stays in its place -----------------------------------------------------------------

/** A row on screen and how far it stands below the upper edge. */
export interface Anchor extends RowName {
  below: number;
}

/**
 * What must not move while other rows change: the first row on screen that is not waiting for its
 * texts, because that one will have another height. Null at the very top, where what comes new is
 * to be seen.
 */
export function anchorOf(layout: Layout, top: number, height: number): Anchor | null {
  const { tops } = layout;
  if (top <= 0 || tops.length < 2) return null;
  const first = rowAt(tops, top);
  let index = first;
  while (index < tops.length - 1 && rowOf(layout, index).row?.kind === "wait") index += 1;
  if (index === tops.length - 1 || tops[index]! >= top + height) index = first;
  const name = nameOf(layout, index);
  // Nothing but a waiting row is on screen: the heading above it stays where it is.
  if (rowOf(layout, index).row?.kind === "wait") index = indexOf(layout, { ...name, key: null });
  return { ...nameOf(layout, index), below: tops[index]! - top };
}

/** Where to scroll to, so that the anchor stands where it stood; null when its file is gone. */
export function topOf(layout: Layout, anchor: Anchor): number | null {
  const index = indexOf(layout, anchor);
  return index < 0 ? null : Math.max(0, layout.tops[index]! - anchor.below);
}

// ---- from change to change -------------------------------------------------------------------

/** Where up and down stop: the first row of each change, the heading of a file without lines. */
export const stopsOf = ({ files, heads }: Layout): number[] =>
  files.flatMap(({ rows }, i) => {
    const head = heads[i]!;
    const changes = changesIn(rows);
    return changes.length > 0 ? changes.map((row) => head + 1 + row) : [head];
  });

/**
 * The stop after (1) or before (-1) the one the person is at. Without one, the first that begins
 * on screen or below it, or the last above it. Null at the end.
 */
export function nextStop(
  layout: Layout,
  at: number | null,
  top: number,
  step: 1 | -1,
): number | null {
  const stops = stopsOf(layout);
  const here = at === null ? -1 : stops.indexOf(at);
  if (here >= 0) return stops[here + step] ?? null;
  const isBelow = (stop: number) => layout.tops[stop]! >= top;
  return (step === 1 ? stops.find(isBelow) : stops.findLast((stop) => !isBelow(stop))) ?? null;
}

/** The file and the number of the line at `index`, or of the next one that the file has now. */
export function lineNear(layout: Layout, index: number): { file: string; line: number } {
  const { file } = rowOf(layout, index);
  const start = Math.max(0, index - indexOf(layout, { file: file.id, key: null }) - 1);
  const numbers = (rows: readonly LaidRow[]) => rows.flatMap((row) => lineAt(row) ?? []);
  const line = numbers(file.rows.slice(start))[0] ?? numbers(file.rows).at(-1);
  return { file: file.id, line: line ?? 1 };
}
