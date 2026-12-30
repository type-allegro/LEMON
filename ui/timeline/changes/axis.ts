// The time across the tab of the changes (docs/design/canvas-timeline/SPEC.md 8.9). The reference
// drew the day of its story by hand: two stretches of work, and what lies between them as a narrow
// band. Here the times of the sets alone say where work was, so any day is drawn by one rule.
import { dayStart } from "../../pro/timeline/calc/index.ts";
import { scale, tick, type Scale } from "../scale.ts";

const MINUTE = 60_000;

/** Between two changes that stand further apart than this nothing was worked on for a while. */
const APART = 90 * MINUTE;
/** The time that is drawn round a stretch: a change is told at its end, so more of it lies before. */
const ROUND = { before: 40 * MINUTE, after: 20 * MINUTE } as const;
/** The day begins at a half hour, and a first change does not stand on the very edge. */
const HALF = 30 * MINUTE;
const EDGE = 5 * MINUTE;
/** What is drawn after the last change. */
const END = 6 * MINUTE;

/** The share of the width that a pause takes, and the least it needs for its word. */
const PAUSE = { share: 0.0326, least: 30 } as const;
/** The room at the right for the name of the last change. */
const NAMES = 190;
/** Labels stand this far from each other, and from the word of a pause. */
const LABELS = 150;
const BESIDE_PAUSE = 40;

/** A place on the line that no time belongs to. */
export interface Pause {
  x: number;
  width: number;
}

export interface Axis {
  /** The stretches of work, the first one first. */
  stretches: readonly Scale[];
  /** What lies between two of them. */
  pauses: readonly Pause[];
  /** The place of a time. */
  at(time: number): number;
  /** The times that are written over the line. */
  ticks: readonly { at: number; x: number }[];
}

interface Span {
  from: number;
  to: number;
}

/** When there was work, by the times of the changes, the oldest first. */
export function spansOf(times: readonly number[]): Span[] {
  const [first] = times;
  if (first === undefined) return [];
  const day = dayStart(first);
  const begin = day + Math.max(0, Math.floor((first - EDGE - day) / HALF) * HALF);
  const spans: Span[] = [{ from: begin, to: first }];
  for (const time of times) {
    const last = spans.at(-1)!;
    if (time - last.to > APART) {
      last.to += ROUND.after;
      spans.push({ from: time - ROUND.before, to: time });
    } else last.to = Math.max(last.to, time);
  }
  spans.at(-1)!.to += END;
  return spans;
}

/**
 * Lays the times out from `x` on over `width`. A long stretch gets more room than a short one, but
 * less for each of its minutes: the reference divides its two so, by the root of their length.
 */
export function axisOf(times: readonly number[], x: number, width: number): Axis {
  const spans = spansOf(times);
  const pause = Math.max(PAUSE.least, width * PAUSE.share);
  const room = Math.max(0, width - NAMES - pause * Math.max(0, spans.length - 1));
  const weights = spans.map(({ from, to }) => Math.sqrt(to - from));
  const all = weights.reduce((sum, one) => sum + one, 0);

  let place = x;
  const stretches = spans.map(({ from, to }, i) => {
    const one = scale(place, (room * weights[i]!) / all, from, to);
    place += one.width + pause;
    return one;
  });
  const pauses = stretches.slice(1).map((next): Pause => ({ x: next.x - pause, width: pause }));
  return {
    ...{ stretches, pauses, ticks: ticksOf(stretches, pauses) },
    at: (time) => (stretches.findLast(({ from }) => time >= from) ?? stretches[0])?.at(time) ?? x,
  };
}

function ticksOf(stretches: readonly Scale[], pauses: readonly Pause[]): Axis["ticks"] {
  const words = pauses.map((pause) => pause.x + pause.width / 2);
  return stretches.flatMap((one) => {
    const step = tick(one.perMinute, LABELS) * MINUTE;
    const day = dayStart(one.from);
    const ticks = [];
    for (let at = day + Math.ceil((one.from - day) / step) * step; at <= one.to; at += step) {
      const x = one.at(at);
      if (words.every((word) => Math.abs(word - x) > BESIDE_PAUSE)) ticks.push({ at, x });
    }
    return ticks;
  });
}
