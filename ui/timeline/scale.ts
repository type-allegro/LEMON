// The scale of the time board and of every view that draws time along a line (docs/canvas-timeline.md
// section 6, SPEC.md 8.2). A time is the host's milliseconds; a span is said in minutes.

const MINUTE = 60_000;
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120] as const;

/** The minutes between two ticks: the smallest step whose labels stand `apart` px from each other. */
export function tick(perMinute: number, apart = 90): number {
  return STEPS.find((minutes) => minutes * perMinute >= apart) ?? 240;
}

export interface Scale {
  /** Where the line begins and how wide it is, in px. */
  x: number;
  width: number;
  /** The times at its two ends. */
  from: number;
  to: number;
  /** The px of one minute. */
  perMinute: number;
  /** The place of a time. */
  at(time: number): number;
  /** The time of a place. */
  time(place: number): number;
}

export function scale(x: number, width: number, from: number, to: number): Scale {
  const perMs = width / (to - from);
  return {
    x,
    width,
    from,
    to,
    perMinute: perMs * MINUTE,
    at: (time) => x + (time - from) * perMs,
    time: (place) => from + (place - x) / perMs,
  };
}

/** The minutes that can be seen at once: the fewest, the most, and what a board begins with. */
export const SPAN = { least: 15, most: 360, first: 50 } as const;

const RANGE = Math.log(SPAN.most / SPAN.least);

/** Where the handle of the zoom stands for a span: 0 for six hours, 100 for fifteen minutes. */
export function handleOf(span: number): number {
  return (Math.log(SPAN.most / span) / RANGE) * 100;
}

/** The span of a place of the handle. */
export function spanOf(handle: number): number {
  return SPAN.most / Math.exp((RANGE * handle) / 100);
}
