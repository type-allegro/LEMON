// How the height of the workbench is shared (SPEC.md 8.1 and chapter 12): the tree, the code and the
// right column above the bar with the buttons, the time board and its three rows below it.
import type { AppEvent } from "../../../shared/app.ts";
import type { RowGroup } from "../../scene/clips.ts";
import type { Grouping } from "../state.ts";

export const BAR = 46;
/** Of the board: what stands over its rows, what is left below them, and the three rows of events. */
const HEAD = 42;
const FOOT = 18;
const MARKS = 86;
/** Between two lanes of one row. */
const LANES = 5;
/** The lowest lane, and the highest, which is lower where a row is a file. */
const LEAST = 28;
const MOST = { row: 43, file: 30 } as const;
const GAP = { row: 10, file: 9 } as const;

/** Under this height of the right column the cards of requests are drawn low, and lower still. */
export const LOW = 250;
export const LOWEST = 232;
/** How low the cards of the right column have to be, by its height. */
export const lowOf = (top: number): "low" | "lowest" | null =>
  top < LOWEST ? "lowest" : top < LOW ? "low" : null;

/** The rows of the board, by the numbers of their lanes. */
export interface Rows {
  lanes: readonly number[];
  /** Lanes besides, for the steps that were dropped. */
  more?: number;
  group: Grouping;
}

/**
 * The lanes in what is seen of the time. A feature without any has a row all the same, but not the
 * work on no feature.
 */
export function lanesIn(
  groups: readonly RowGroup[],
  group: Grouping,
  from: number,
  to: number,
): number[] {
  return groups.flatMap(({ id, rows }) => {
    const seen = rows.filter(
      ({ done, expected }) =>
        done.some((clip) => clip.from < to && (clip.to ?? Infinity) > from) ||
        expected.some((clip) => clip.from < to && clip.to > from),
    ).length;
    return seen > 0 || (group === "feature" && id !== "") ? [Math.max(seen, 1)] : [];
  });
}

/**
 * A step that was dropped is drawn where it was expected, in the group of rows it stood in, until the
 * time it would have ended is over (SPEC.md 8.2).
 */
export interface Ghost {
  /** `RowGroup.id`. */
  group: string;
  from: number;
  to: number;
}

/** How many groups need one more lane, for a dropped step lies over what they do have. */
export const ghostLanes = (
  groups: readonly RowGroup[],
  ghosts: readonly Ghost[],
  { from, to, now }: { from: number; to: number; now: number },
): number =>
  groups.filter(({ id, rows }) =>
    ghosts.some(
      (ghost) =>
        ghost.group === id &&
        ghost.to > now &&
        ghost.from < to &&
        ghost.to > from &&
        rows.some(({ done, expected }) =>
          [...done, ...expected].some(
            (clip) => clip.from < ghost.to && (clip.to ?? Infinity) > ghost.from,
          ),
        ),
    ),
  ).length;

/** The lanes when a row is a file: the conversations that changed it in what is seen. */
export function fileLanesIn(events: readonly AppEvent[], from: number, to: number): number[] {
  const files = new Map<string, Set<string>>();
  for (const { kind, ok, call, at, until, files: paths } of events) {
    if (kind !== "edit" || ok === false || call === null) continue;
    if (at >= to || (until ?? Infinity) <= from) continue;
    for (const path of paths) files.set(path, (files.get(path) ?? new Set()).add(call));
  }
  return [...files.values()].map(({ size }) => size);
}

/** The height the rows take when each lane is so high. */
function rowsAt({ lanes, more = 0, group }: Rows, lane: number): number {
  const all = lanes.reduce((sum, count) => sum + count, more);
  const gap = GAP[group === "file" ? "file" : "row"];
  return all * lane + (all - lanes.length) * LANES + Math.max(0, lanes.length - 1) * gap;
}

export interface Shares {
  /** The height above the bar. */
  top: number;
  /** The three rows of events are folded away: a request needs their height. */
  folded: boolean;
  /** Between what the bar can be dragged. */
  least: number;
  most: number;
}

/** What the bar leaves above and below it at least. */
const ABOVE = 120;
const BELOW = 70;

/**
 * The height above the bar in a workbench so high. `split` is the share the person gave it, null
 * for as much as the rows of the board leave. `waiting`: something waits for an answer there.
 */
export function sharesOf(
  height: number,
  rows: Rows,
  { split, waiting }: { split: number | null; waiting: boolean },
): Shares {
  const all = height - BAR - HEAD - FOOT;
  const [least, most] = [LEAST, MOST[rows.group === "file" ? "file" : "row"]].map((lane) =>
    rowsAt(rows, lane),
  ) as [number, number];
  const folded = split === null && waiting && all - MARKS - least < LOW;
  const free = all - (folded ? 0 : MARKS);
  const room = { folded, least: ABOVE, most: Math.max(ABOVE, free - BELOW) };
  if (split !== null) {
    const top = Math.max(ABOVE, Math.min(split * height, room.most));
    return { top: Math.round(top), ...room };
  }
  // Lower lanes come before folded rows: a card that waits has its buttons in view.
  const lowest = folded
    ? Math.max(ABOVE, free - least)
    : waiting
      ? LOW
      : Math.min(200, Math.floor(free * 0.45));
  const top = Math.max(lowest, Math.min(free - most, Math.max(free * 0.62, 386)));
  return { top: Math.max(0, Math.round(top)), ...room };
}

/** What stands beside each other above the bar in a window so wide. */
export function columnsOf(width: number): { tree: number; code: number; right: number } {
  // A smaller window has the tree in a drawer over the code.
  const tree = width < 1180 ? 0 : 250;
  const right = width >= 1320 ? 420 : width >= 1180 ? 372 : 340;
  return { tree, code: width - (tree > 0 ? tree + 1 : 0) - right - 1, right };
}
