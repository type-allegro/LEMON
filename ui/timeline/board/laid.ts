// The places of the rows on the time board (docs/design/canvas-timeline/SPEC.md 8.2 and chapter 17).
// Pure: px from the left and from the lower edge of the ruler.

/** The ruler, and the room above it in the workbench, where the bar with the buttons ends. */
export const RULER = 24;
export const ABOVE = 10;
/** The names begin here and end so far before the clips; the clips end so far from the right edge. */
export const LEFT = 24;
const BESIDE = 12;
export const RIGHT = 24;
/** Between two rows of a group. */
const LANE_GAP = 5;
/** The rows of the workbench end so far above the three rows below. */
const BELOW = 18;
const LEAST_ROW = 28;
/** A window that is narrower has less room for the names. */
const NARROW = 1180;
/** The gap between groups of the wide board where the room is short. */
const SHORT_GAP = { least: 10, most: 24 };

const SIZES = {
  bench: { steps: { row: 43, gap: 10 }, files: { row: 30, gap: 9 }, top: 8 },
  wide: { steps: { row: 64, gap: 40 }, files: { row: 32, gap: 12 }, top: 34 },
} as const;

export interface Place {
  width: number;
  /** Of the whole board, with the ruler. */
  height: number;
  /** Only the timeline, without the workbench round it. */
  wide: boolean;
  byFile: boolean;
}

export interface Laid {
  row: number;
  gap: number;
  /** Where the clips begin, and how wide the names before them are. */
  x: number;
  names: number;
  /** Each group in turn: where it begins and how high it is. */
  groups: readonly { top: number; height: number }[];
  /** The height of all of them, and of the place they are seen in. */
  height: number;
  room: number;
  /** The height the whole board would like to have, and the one it can do with. */
  needs: Needs;
}

export interface Needs {
  least: number;
  most: number;
}

const clamp = (value: number, least: number, most: number) =>
  Math.min(most, Math.max(least, value));

/** `lanes`: how many rows each group has. */
export function laidOut(lanes: readonly number[], { width, height, wide, byFile }: Place): Laid {
  const size = SIZES[wide ? "wide" : "bench"];
  const { row: most, gap: usual } = size[byFile ? "files" : "steps"];
  const room = Math.max(0, height - RULER - (wide ? 0 : ABOVE));
  const all = lanes.reduce((sum, count) => sum + count, 0);
  const between = lanes.reduce((sum, count) => sum + (count - 1) * LANE_GAP, 0);
  const round = size.top + (wide ? 0 : BELOW) + between;
  const free = room - round;
  const gaps = Math.max(0, lanes.length - 1);
  const heightFor = (row: number) => height - room + round + all * row + gaps * usual;
  let gap: number = usual;
  // The wide board gives of its gaps first.
  if (wide && all * most + gaps * gap > free) gap = clamp(gap, SHORT_GAP.least, SHORT_GAP.most);
  const row = clamp(Math.floor((free - gaps * gap) / Math.max(1, all)), LEAST_ROW, most);

  let top: number = size.top;
  const groups = lanes.map((count) => {
    const group = { top, height: count * row + (count - 1) * LANE_GAP };
    top += group.height + gap;
    return group;
  });
  const isNarrow = width < NARROW;
  const x = wide ? (isNarrow ? 150 : 214) : isNarrow ? (row < 40 ? 156 : 132) : 178;
  return {
    ...{ row, gap, x, names: x - LEFT - BESIDE, groups, room },
    height: lanes.length === 0 ? size.top : top - gap,
    needs: { least: heightFor(LEAST_ROW), most: heightFor(most) },
  };
}

/** Where a row of a group begins below the top of the group. */
export const laneTop = (index: number, row: number): number => index * (row + LANE_GAP);
