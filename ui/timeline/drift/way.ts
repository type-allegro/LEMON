// The way of the end of the plan (docs/canvas-timeline.md sections 4 and 13, SPEC.md 8.12): a line of
// steps over the time of the plan, the times in which the person was asked below it, and how much each
// cause took. Pure: no React, no DOM.
import type { Drift, Move, MoveCause } from "../../scene/drift.ts";
import { MINUTE, type Wait } from "../../scene/forecast.ts";

/** A place on the line: the end of the plan as it was expected at a moment. */
export interface Point {
  at: number;
  end: number;
}

export interface Way {
  /** The line, in more than one piece where the plan had no end for a while. */
  lines: readonly (readonly Point[])[];
  /** Where it begins, then where each move led: a circle stands there. */
  turns: readonly { point: Point; move: Move | null }[];
}

/** A shorter time is none: the end is told to the minute. */
const HALF = MINUTE / 2;

/** The times without an end, from the last moment that had one to the first that has one again. */
function gapsOf({ ends }: Pick<Drift, "ends">): { from: number; to: number }[] {
  const gaps: { from: number; to: number }[] = [];
  let open: { from: number; to: number } | null = null;
  for (const { at, end } of ends) {
    if (end === null) {
      if (!open) gaps.push((open = { from: at, to: Infinity }));
    } else if (open) {
      open.to = at;
      open = null;
    }
  }
  return gaps;
}

/** The line up to `until`, straight up or down at each move. Null when the plan never had an end. */
export function wayOf(drift: Pick<Drift, "ends" | "first" | "moves">, until: number): Way | null {
  const begin = drift.ends.find(({ end }) => end !== null);
  if (!begin || drift.first === null) return null;
  const start: Point = { at: begin.at, end: drift.first };
  const gaps = gapsOf(drift).filter(({ from }) => from > begin.at);
  const lines: Point[][] = [[start]];
  const turns: { point: Point; move: Move | null }[] = [{ point: start, move: null }];
  let end = drift.first;
  /** Goes straight on to a moment, and leaves out the times without an end. */
  const goTo = (at: number) => {
    while (gaps.length > 0 && gaps[0]!.from <= at) {
      const gap = gaps.shift()!;
      lines.at(-1)!.push({ at: gap.from, end });
      if (gap.to > at) return false;
      lines.push([{ at: gap.to, end }]);
    }
    lines.at(-1)!.push({ at, end });
    return true;
  };
  for (const move of drift.moves) {
    const goesOn = goTo(move.to);
    end = move.end;
    const point = { at: move.to, end };
    if (goesOn) lines.at(-1)!.push(point);
    else lines.push([point]);
    turns.push({ point, move });
  }
  goTo(until);
  return { lines: lines.map(withoutTwice).filter((line) => line.length > 0), turns };
}

const withoutTwice = (line: readonly Point[]): Point[] =>
  line.filter(({ at, end }, i) => i === 0 || at !== line[i - 1]!.at || end !== line[i - 1]!.end);

/** The end that the line has at a moment. */
export const endAt = ({ turns }: Way, at: number): number =>
  (turns.findLast(({ point }) => point.at <= at) ?? turns[0]!).point.end;

/** The ends between two moments, with both where the end moved: the upper edge of a span. */
export function endsIn(way: Way, from: number, to: number): Point[] {
  const turns = way.lines.flat().filter(({ at }) => at > from && at < to);
  return [{ at: from, end: endAt(way, from) }, ...turns, { at: to, end: endAt(way, to) }];
}

/** The times that are drawn: a little earlier than the earliest end, a little later than the latest. */
export function endsOf({ turns }: Way): { from: number; to: number } {
  const ends = turns.map(({ point }) => point.end);
  return { from: Math.min(...ends) - 3 * MINUTE, to: Math.max(...ends) + 2 * MINUTE };
}

const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 240, 480, 1440] as const;

/** The minutes between two lines across: the smallest step that keeps them `apart` px from each other. */
export const stepOf = (perMinute: number, apart = 56): number =>
  STEPS.find((minutes) => minutes * perMinute >= apart) ?? 2880;

/** A time in which somebody waited for the person. */
export interface Band {
  from: number;
  to: number;
  /** How many requests were open in it. */
  requests: number;
}

/** The waits at the steps of the plan up to `until`. Those that overlap are one time. */
export function bandsOf(waits: readonly Wait[], begin: number, until: number): Band[] {
  const bands: Band[] = [];
  const own = waits.filter(({ step, from, to }) => step !== null && from <= until && to > begin);
  for (const wait of own.toSorted((a, b) => a.from - b.from)) {
    const from = Math.max(wait.from, begin);
    const to = Math.min(wait.to, until);
    const last = bands.at(-1);
    if (last && from <= last.to) {
      last.to = Math.max(last.to, to);
      last.requests += 1;
    } else bands.push({ from, to, requests: 1 });
  }
  return bands;
}

/** How long, in ms, and in how much of it the end moved. */
export interface Sums {
  waited: number;
  /** How much later the waits made the end. */
  pushed: number;
  /** The other causes that made it later, in the order in which they are told. */
  later: readonly { cause: Exclude<MoveCause, "waited" | "faster">; by: number }[];
  /** How much earlier it became, whatever the cause was. */
  earlier: number;
}

const LATER = ["late", "over", "plan", "stopped", "undone"] as const;

/** The sum of each cause. One that did not occur is left out. */
export function sumsOf({ moves, waited }: Pick<Drift, "moves" | "waited">): Sums {
  const sum = (of: (move: Move) => boolean) =>
    moves.filter(of).reduce((all, { by }) => all + Math.abs(by), 0);
  const told = (by: number) => (by >= HALF ? by : 0);
  return {
    waited: told(waited),
    pushed: told(sum(({ cause, by }) => cause === "waited" && by > 0)),
    later: LATER.map((cause) => ({
      cause,
      by: told(sum((move) => move.cause === cause && move.by > 0)),
    })).filter(({ by }) => by > 0),
    earlier: told(sum(({ by }) => by < 0)),
  };
}

/** Whether the end is told as the one of the first plan. */
export const isAsPlanned = ({ first, last }: Pick<Drift, "first" | "last">): boolean =>
  first !== null && last !== null && Math.abs(last - first) < HALF;

/** Minutes as they are told of a move: what is listed took one at the least. */
export const minutesOf = (by: number): number => Math.max(1, Math.round(Math.abs(by) / MINUTE));
