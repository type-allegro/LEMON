// Where the two rows of the view of a request stand, and what is drawn in them
// (docs/design/canvas-timeline/SPEC.md 8.4). Pure: the times are the host's milliseconds, the places px.
// `now` is the last moment that is known: the one of the clock, an earlier one that is looked at, or the
// one the host was there last.
import type { CallId } from "../../../shared/app.ts";
import type { Scene } from "../../scene/types.ts";
import type { Piece } from "../board/pieces.ts";
import { scale, type Scale } from "../scale.ts";

const MINUTE = 60_000;

// ---- what is expected ------------------------------------------------------------------------

/** A step that goes on once the request is allowed, and the conversation that is expected to do it. */
export interface Ahead {
  call: CallId | null;
  piece: Piece;
}

/**
 * The steps that begin with the answer, by their begin. The forecast lets the step that waits go on a
 * moment from now, and the end after an answer (`end`) counts from now itself. Where the last of these
 * steps would end behind that end, all of them begin so much earlier, but none before now.
 */
export function aheadOf(
  { at: now, steps, calls, end }: Pick<Scene, "at" | "steps" | "calls" | "end">,
  waiting: readonly string[],
  answered: number | null,
): Ahead[] {
  const agents = new Map(calls.map(({ id, agent }) => [id, agent]));
  const all = waiting.flatMap((id): Ahead[] => {
    const step = steps.find((one) => one.id === id);
    const expected = end?.steps[id];
    if (!step || !expected || expected.begin === null || expected.end === null) return [];
    const [from, to] = [Math.max(now, expected.begin), expected.end];
    if (to <= from) return [];
    return [
      {
        call: expected.call,
        piece: {
          ...{ id: `ahead:${id}`, look: "ahead", step: id, name: step.name, named: true, from, to },
          agent: (expected.call !== null && agents.get(expected.call)) || null,
          ...{ file: null, parts: [], faint: false, number: null, held: false },
          ...{ isNew: step.came?.isNew ?? false, minutes: to - from },
          alike: waiting.some(
            (other) => other !== id && steps.find((one) => one.id === other)?.name === step.name,
          ),
        },
      },
    ];
  });
  const [first, last] = [
    Math.min(...all.map(({ piece }) => piece.from)),
    Math.max(...all.map(({ piece }) => piece.to!)),
  ];
  const early = answered === null ? 0 : Math.min(Math.max(0, last - answered), first - now);
  return all
    .map(({ call, piece }) => ({
      call,
      piece: early > 0 ? { ...piece, from: piece.from - early, to: piece.to! - early } : piece,
    }))
    .sort((a, b) => a.piece.from - b.piece.from);
}

/**
 * The lanes of a row: what the conversation that asks did and will do stands in the first one, the steps
 * of the others below, so that none lies on another. A conversation keeps its lane where it can.
 */
export function lanesOf(
  past: readonly Piece[],
  ahead: readonly Ahead[],
  call: CallId | null,
): Piece[][] {
  const lanes: { call: CallId | null; pieces: Piece[] }[] = [{ call, pieces: [...past] }];
  const isFree = ({ pieces }: { pieces: Piece[] }, from: number): boolean => {
    const last = pieces.at(-1);
    return last === undefined || last.look !== "ahead" || last.to! <= from;
  };
  for (const { call: by, piece } of ahead) {
    const free = lanes.filter(
      (lane, i) => isFree(lane, piece.from) && (i > 0 || (by !== null && by === call)),
    );
    const lane = free.find((one) => one.call === by) ?? free[0];
    if (lane) lane.pieces.push(piece);
    else lanes.push({ call: by, pieces: [piece] });
  }
  return lanes.map(({ pieces }) => pieces);
}

// ---- the scale -------------------------------------------------------------------------------

/** So much is seen before now, of the last work of the conversation, and behind the end. */
const BEFORE = 11 * MINUTE;
const WORK = 5 * MINUTE;
const BEHIND = 3 * MINUTE;
/** The fewest minutes that are seen. */
const LEAST = 40 * MINUTE;
/** The px behind the line of the end that its time takes. */
const END_LABEL = 62;

export interface Course {
  now: number;
  /** What the conversation that asks did last. */
  work: { from: number; to: number | null } | null;
  /** When the last step in the rows ends, and the end that the first row says. */
  last: number | null;
  end: number | null;
  /** Something can be expected. Else the scale ends with now. */
  isOpen: boolean;
}

/** The times at both ends of a line of `width` px. */
export function spanOf({ now, work, last, end, isOpen }: Course, width: number) {
  const worked = work ? Math.max(work.from, (work.to ?? now) - WORK) : now;
  const from = Math.min(now - BEFORE, worked);
  if (!isOpen) return { from: Math.min(from, now - LEAST), to: now };
  const to = Math.max(from + LEAST, Math.max(now, last ?? now, end ?? now) + BEHIND);
  // The words at the end have room before the edge, however long the time is.
  const isRoomy = end !== null && width > 2 * END_LABEL;
  return {
    from,
    to: isRoomy ? Math.max(to, from + ((end - from) * width) / (width - END_LABEL)) : to,
  };
}

// ---- the places ------------------------------------------------------------------------------

/** The free edge of the view, and where the rows begin: behind their names. */
export const EDGE = 24;
const NAMES = { wide: 214, less: 150 };
/** From the lower edge of the request: the line of now, the ruler, and the first row. */
export const LINE = 20;
export const RULER = 56;
const FIRST = RULER + 46;
/** The height of a lane, and what is free between two. */
const LANE = { least: 44, most: 74, gap: 5 };
/** Each row has the height of two lanes: the answers stand in the second one where it is free. */
const LANES = 2;
/** The free height below the first row, and what the rows leave for all of it. */
const GAP = { beside: 72, below: 58 };
const REST = { beside: 58 + 86, below: 58 + 116 };
/** The answers stand so far below the upper edge of the second lane, or below the last one. */
const ANSWERS = { beside: 16, below: 8 };
const RULE = 7;
const BOTTOM = 20;
/** The answers begin so far behind the line of now, and have so much room at least. */
const CLEAR = 12;
const ROOM = 350;
/** What stands beside the answers is so far from them. */
const APART = 8;

/** The line of the time, with the places of a view of `width` px. */
export function lineOf(course: Course, width: number, isWide: boolean): Scale {
  const x = isWide ? NAMES.wide : NAMES.less;
  const wide = Math.max(1, width - x - EDGE);
  const { from, to } = spanOf(course, wide);
  return scale(x, wide, from, to);
}

export interface Size {
  width: number;
  height: number;
}

export interface Standing {
  scale: Scale;
  now: number;
  end: number | null;
  /** The lanes of the first row. */
  lanes: readonly (readonly Piece[])[];
  /** The height that is left below the request. */
  height: number;
  isWide: boolean;
  /** How large the answers of both rows are. */
  answers: readonly [Size, Size];
}

export interface Row {
  top: number;
  height: number;
  /** Where its answers begin, from its own upper edge. */
  answers: number;
}

export interface Places {
  lane: number;
  rows: readonly [Row, Row];
  /** The left edge of the answers and the width they can take. */
  left: number;
  room: number;
  /** The answers of the first row stand below its last lane. */
  isBelow: boolean;
  /** The line between the two rows. */
  rule: number;
  /** All of it. */
  height: number;
}

/** The upper edge of a lane in its row. */
export const topOf = (lane: number, i: number): number => i * (lane + LANE.gap);
const heightOf = (lane: number, count: number): number => topOf(lane, count) - LANE.gap;

/** The left edge of the answers: that of the first step to come, where they have room there. */
function besideOf({ scale, now, lanes }: Standing): { left: number; room: number } {
  const right = scale.x + scale.width;
  const line = scale.at(now);
  const first = Math.min(
    ...lanes.flatMap((lane) =>
      lane.flatMap(({ look, from }) => (look === "ahead" ? [scale.at(from)] : [])),
    ),
  );
  const least = line + CLEAR;
  if (right - least >= ROOM) {
    const wished = Number.isFinite(first) ? Math.max(least, first) : least;
    const left = Math.round(Math.min(wished, right - ROOM));
    return { left, room: right - left };
  }
  // The line of now is too near to the edge: they stand before it.
  const left = Math.max(EDGE, Math.round(line - CLEAR - ROOM));
  return { left, room: Math.max(0, Math.floor(line - CLEAR - left)) };
}

export function placesOf(standing: Standing): Places {
  const { scale, now, end, lanes, height, isWide, answers } = standing;
  const [allow, deny] = answers;
  const { left, room } = besideOf(standing);
  const [from, to] = [left - APART, left + allow.width + APART];
  const isIn = (begin: number, until: number) => begin < to && until > from;
  const isBelow =
    !isWide ||
    lanes
      .slice(1)
      .some((lane) => lane.some((one) => isIn(scale.at(one.from), scale.at(one.to ?? now)))) ||
    (end !== null && isIn(scale.at(end), scale.at(end) + END_LABEL));
  const way = isBelow ? "below" : "beside";

  const count = Math.max(LANES, lanes.length);
  const free = height - RULER - REST[way] - (count - LANES) * LANE.gap;
  const lane = Math.min(LANE.most, Math.max(LANE.least, Math.floor(free / (count + LANES))));
  const second = topOf(lane, 1) + ANSWERS.beside;

  const own = heightOf(lane, count);
  const first: Row = {
    ...{ top: FIRST, height: own },
    answers: isBelow ? own + ANSWERS.below : second,
  };
  const rule = Math.max(own, first.answers + allow.height) + RULE;
  const other: Row = {
    top: FIRST + Math.max(own + GAP[way], rule + RULE),
    height: heightOf(lane, LANES),
    answers: second,
  };
  return {
    ...{ lane, left, room, isBelow, rows: [first, other], rule: FIRST + rule },
    height: other.top + Math.max(other.height, other.answers + deny.height) + BOTTOM,
  };
}
