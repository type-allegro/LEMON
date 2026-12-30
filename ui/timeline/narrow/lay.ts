// Where everything stands in the narrow timeline (docs/design/canvas-timeline/SPEC.md chapter 12): the
// time runs downwards, each feature has a column, and conversations that worked at the same time share
// it. Pure.
import type { Group, Piece } from "../board/pieces.ts";
import { MINUTE } from "../board/seen.ts";

/** The px of a minute, and of a millisecond. */
export const PER_MINUTE = 12.65;
const PER_MS = PER_MINUTE / MINUTE;

/** The first column begins here; left of it stands the scale. */
export const FIRST = 78;
/** What the columns do not share: the scale, and what is free at the right. */
const AROUND = 72;
/** From one column to the next, so narrow at least. */
export const LEAST = 68;
/** Free between two columns, and between the parts of one. */
const APART = 20;
const BETWEEN = 3;

export interface Columns {
  /** From one column to the next. */
  pitch: number;
  /** A column. */
  wide: number;
  /** All of them with the scale: more than the window has when they do not fit. */
  width: number;
}

/** The columns of `count` groups in a window of `width` px. */
export function columnsIn(width: number, count: number): Columns {
  const all = Math.max(1, count);
  const pitch = Math.max(LEAST, Math.floor((width - AROUND) / all));
  return { pitch, wide: pitch - APART, width: Math.max(width, AROUND + pitch * all) };
}

/** The left edge of a column. */
export const leftOf = ({ pitch }: Columns, i: number): number => FIRST + i * pitch;

// ---- the parts of a column ---------------------------------------------------------------------

/** The part of its column a piece has: the `nth` of so many. */
export interface Part {
  nth: number;
  of: number;
}
const WHOLE: Part = { nth: 0, of: 1 };

/** So near two pieces touch and do not stand beside each other. */
const TOUCHES = MINUTE / 60;

/**
 * The parts of the pieces of a group. A piece has the whole column unless another conversation had
 * work at the same time: those that hang together share it in as many parts as it takes, and each
 * conversation stays in its own. `heard` is the end of what goes on.
 */
export function partsOf(lanes: Group["lanes"], heard: number): ReadonlyMap<Piece, Part> {
  const parts = new Map<Piece, Part>();
  const all = lanes
    .flatMap(({ pieces }, lane) =>
      pieces.map((piece) => ({ piece, lane, from: piece.from, to: piece.to ?? heard })),
    )
    .sort((a, b) => a.from - b.from || a.lane - b.lane);

  /** The pieces that hang together, with when each part is free again. */
  let own: { piece: Piece; nth: number }[] = [];
  let free: number[] = [];
  let places = new Map<number, number>();
  const close = () => {
    for (const { piece, nth } of own)
      parts.set(piece, free.length === 1 ? WHOLE : { nth, of: free.length });
    own = [];
    free = [];
    places = new Map();
  };
  for (const { piece, lane, from, to } of all) {
    const isFree = (nth: number | undefined) =>
      nth !== undefined && nth >= 0 && free[nth]! <= from + TOUCHES;
    if (free.every((end) => end <= from + TOUCHES)) close();
    const before = places.get(lane);
    const first = free.findIndex((_, i) => isFree(i));
    const nth = isFree(before) ? before! : first >= 0 ? first : free.length;
    places.set(lane, nth);
    free[nth] = Math.max(free[nth] ?? 0, to);
    own.push({ piece, nth });
  }
  close();
  return parts;
}

// ---- the pieces --------------------------------------------------------------------------------

/** A piece in its place. What crosses the line of an earlier moment stands above and below it. */
export interface Placed {
  piece: Piece;
  left: number;
  width: number;
  /** From the top of its side: that of what was is `start`, that of what follows the line. */
  top: number;
  height: number;
  /** It is the rest of one that stands above the line. */
  isRest: boolean;
  /** It goes on behind the line. */
  isOpen: boolean;
  /** It began after the moment that is shown. */
  isPale: boolean;
  /** Where the time of the end of a conversation stands, null where it has no room. */
  tag: "below" | "above" | null;
}

export interface Course {
  /** The first time that is drawn. */
  start: number;
  /** The time of the line. */
  line: number;
  /** Nothing is known after it. */
  heard: number;
  /** The line stands at an earlier moment. */
  isPast: boolean;
}

/** So high at least: what took no time is seen too. */
const LEAST_HIGH = 3;
/** Free below a piece. */
const FREE = 2;

/** The pieces of a column above the line and below it, each in the order of the time. */
export function placedIn(
  lanes: Group["lanes"],
  { left, wide }: { left: number; wide: number },
  { start, line, heard, isPast }: Course,
): { above: Placed[]; below: Placed[] } {
  const above: Placed[] = [];
  const below: Placed[] = [];
  const parts = partsOf(lanes, heard);
  for (const [piece, { nth, of }] of parts) {
    const width = Math.max(LEAST_HIGH, Math.floor((wide - BETWEEN * (of - 1)) / of));
    const end = piece.to ?? heard;
    const at = { piece, left: left + nth * (width + BETWEEN), width, tag: null };
    const tall = (from: number, to: number) => Math.max(LEAST_HIGH, (to - from) * PER_MS - FREE);
    const from = Math.max(piece.from, start);
    const isBefore = piece.from < line || (piece.from === line && end === line);
    if (isBefore && end >= start)
      above.push({
        ...at,
        ...{ top: (from - start) * PER_MS, height: tall(from, Math.min(end, line)) },
        ...{ isRest: false, isOpen: piece.to === null || end > line, isPale: false },
      });
    if (end <= line || (isBefore && !isPast)) continue;
    const begin = Math.max(from, line);
    below.push({
      ...at,
      ...{ top: (begin - line) * PER_MS, height: tall(begin, end) },
      ...{ isRest: isBefore, isOpen: false, isPale: isPast && !isBefore },
    });
  }
  for (const all of [above, below])
    all.forEach((one, i) => {
      if (one.piece.look === "end")
        one.tag = tagOf(all, i, all === above ? between(start, line) : null);
    });
  return { above, below };
}

/** The time where a conversation ended has so much room. */
const TAG = { wide: 50, high: 26 };
/** Or it stands in the piece before it, below a name of some lines. */
const HOLDS_BOTH = 80;

function tagOf(all: readonly Placed[], i: number, floor: number | null): Placed["tag"] {
  const { left, width, top } = all[i]!;
  if (width < TAG.wide) return null;
  const isUnder = (one: Placed) => one.left < left + width && one.left + one.width > left;
  const next = all.slice(i + 1).find(isUnder)?.top ?? floor ?? Infinity;
  if (next - top >= TAG.high) return "below";
  const before = all.slice(0, i).findLast(isUnder);
  return top - (before?.top ?? 0) >= HOLDS_BOTH ? "above" : null;
}

// ---- the scale ---------------------------------------------------------------------------------

const EACH = 5 * MINUTE;
/** The line has its own time: one of the scale that is nearer is not written. */
const NEAR = 24;

/** The times of the scale between two others, without those near the line. */
export function ticksIn(from: number, to: number, line: number): number[] {
  const ticks: number[] = [];
  for (let at = Math.ceil(from / EACH) * EACH; at <= to; at += EACH)
    if (Math.abs(at - line) * PER_MS >= NEAR) ticks.push(at);
  return ticks;
}

/** The px between two times. */
export const between = (from: number, to: number): number => (to - from) * PER_MS;

/** What follows the end, or the line when it is later or nothing is expected. */
const AFTER_END = 2 * MINUTE;
const AFTER_LINE = 6 * MINUTE;

/** The last time that is drawn below the line. */
export function untilOf(
  groups: readonly Group[],
  { line, heard, isPast }: Pick<Course, "line" | "heard" | "isPast">,
  end: number | null,
): number {
  if (isPast) return heard + AFTER_END;
  let last = Math.max(line + AFTER_LINE, (end ?? line) + AFTER_END);
  for (const { lanes } of groups)
    for (const { pieces } of lanes)
      for (const { to } of pieces) if (to !== null && to > last) last = to;
  return last;
}
