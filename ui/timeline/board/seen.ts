// What the time board shows of the time (docs/design/canvas-timeline/SPEC.md 8.2). Pure: the times are
// the host's milliseconds, a span is said in minutes.
import { SPAN } from "../scale.ts";

export const MINUTE = 60_000;

/** The time at the two edges of the board. */
export interface Seen {
  from: number;
  to: number;
}

/** What the rules go by. */
export interface Course {
  /** When what is drawn began. */
  start: number;
  now: number;
  /** When the plan is expected to end, null where nobody can say. */
  end: number | null;
}

/** The line of now stands at this share of the board at most, and this far from its end at least. */
const LINE = 0.54;
const AHEAD = 0.2;
/** How much is seen behind the end of the plan, and before the start when the board is moved. */
const BEHIND_END = 6 * MINUTE;
const BEFORE_START = 2 * MINUTE;
/** What `Show all` leaves behind the end. */
const MARGIN = 3 * MINUTE;
/** An earlier moment that comes so near to an edge moves the board, to this share from that edge. */
const NEAR = MINUTE;
const IN = 0.3;
/** What a turn of the wheel zooms, and a press of the two buttons. */
const WHEEL = 0.004;
export const SMALLER = 1.25;
export const LARGER = 0.8;

const clamp = (value: number, least: number, most: number): number =>
  Math.min(most, Math.max(least, value));
export const spanWithin = (span: number): number => clamp(span, SPAN.least, SPAN.most);

/** The last thing that is known to come: the end of the plan, or now. */
const farOf = ({ now, end }: Course): number => Math.max(now, end ?? now);
/** The earliest time the left edge can be moved to. */
const earliest = ({ start }: Course): number => start - BEFORE_START;

/** What is seen while the board follows now. */
function following(course: Course, span: number): Seen {
  const width = span * MINUTE;
  const { start, now } = course;
  const to = Math.max(
    Math.min(now + width * LINE, farOf(course) + BEHIND_END),
    now + width * AHEAD,
  );
  const from = Math.max(start, to - width);
  return { from, to: from + width };
}

/** What is seen. `from` is null while the board follows now. */
export const seenOf = (course: Course, span: number, from: number | null): Seen =>
  from === null ? following(course, span) : { from, to: from + span * MINUTE };

/** Where the left edge has to be for the earlier moment `at` to be seen: where it is, if it is. */
export function kept(course: Course, { from, to }: Seen, at: number): number {
  const width = to - from;
  if (at < from + NEAR) return Math.max(earliest(course), at - width * IN);
  if (at > to - NEAR) return at - width * (1 - IN);
  return from;
}

/** The board was moved by so much time, to later where it is more than nothing. */
export const moved = (course: Course, from: number, by: number): number =>
  Math.max(earliest(course), from + by);

/** What the state is told: the span, and the left edge, null to go on following. */
export interface Move {
  span: number;
  from: number | null;
}

/** The wheel turned by `turn` px with Ctrl over the moment `around`, which stays where it is. */
export function wheeled(course: Course, { from, to }: Seen, around: number, turn: number): Move {
  const before = (to - from) / MINUTE;
  const span = spanWithin(before * Math.exp(turn * WHEEL));
  return { span, from: Math.max(earliest(course), around - ((around - from) * span) / before) };
}

/**
 * The bar of the zoom was set to `span`. That does not end the following. A board that was moved keeps
 * the shown moment `line` where it is, or its own middle while that moment is outside.
 */
export function zoomed(
  course: Course,
  span: number,
  from: number | null,
  next: number,
  line: number,
): Move {
  const to = spanWithin(next);
  if (from === null) return { span: to, from };
  const seen = seenOf(course, span, from);
  const isIn = line >= seen.from && line <= seen.to;
  const left = isIn
    ? line - ((line - from) * to) / span
    : (seen.from + seen.to) / 2 - (to * MINUTE) / 2;
  return { span: to, from: Math.max(earliest(course), left) };
}

/** Where the whole time in small ends. */
export const wholeEnd = (course: Course): number => farOf(course) + MARGIN;

/**
 * `Show all`: from the start to a little behind the end. Of what is longer than the longest span the
 * last part is seen, so that now is always in it.
 */
export function whole(course: Course): Move {
  const end = wholeEnd(course);
  const span = spanWithin((end - course.start) / MINUTE);
  return { span, from: Math.max(course.start, end - span * MINUTE) };
}

/** A press on the whole time in small brings its moment into the middle. */
export const centred = ({ start }: Course, time: number, span: number): number =>
  Math.max(start, time - (span * MINUTE) / 2);

/** So near to now the line of an earlier moment is at now again. */
const AT_NOW = 0.02 * MINUTE;

/** The earlier moment for a place of the line, null for now. `heard`: nothing is known after it. */
export function momentAt(start: number, heard: number, time: number): number | null {
  const at = clamp(time, Math.min(start, heard), heard);
  return at >= heard - AT_NOW ? null : Math.round(at);
}
