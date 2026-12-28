// The playhead of the timeline (docs/desktop.md sections 12.9 and 15.4): the keys move it from event
// to event, and `Play from here` runs it forward to now. Its place is a moment, null for now.
import type { AppEvent } from "../../../../shared/app.ts";
import { NEIGHBOUR_MS, eventIndex } from "./events.ts";
import type { Timeline } from "./model.ts";

/** The keys that move the playhead; `previous` and `next` are also the buttons beside the clock. */
export type HeadStep = "previous" | "next" | "first" | "now";

/**
 * Where the playhead goes from `at`. Events of the same moment are one step, and the step after the
 * last event is now.
 */
export function stepped(model: Timeline, at: number | null, step: HeadStep): number | null {
  const { events } = model;
  switch (step) {
    case "now":
      return null;
    case "first":
      return events[0]?.at ?? null;
    case "previous": {
      const index = at === null ? events.length : eventIndex(events, at);
      return events[index - 1]?.at ?? at;
    }
    case "next":
      return at === null ? null : (events[eventIndex(events, at + 1)]?.at ?? null);
  }
}

/** Where the playhead goes by `ms` from `at`: not before the first event, and now is null. */
export function moved(
  { events }: Timeline,
  at: number | null,
  ms: number,
  now: number,
): number | null {
  const to = Math.max((at ?? now) + ms, Math.min(events[0]?.at ?? now, at ?? now));
  return to >= now ? null : to;
}

/** So many times faster than it happened: a minute takes a second. */
const SPEED = 60;
/** A stretch without an event takes no longer than one of this length. */
const QUIET_MS = NEIGHBOUR_MS;

/** A run of the playhead from an earlier time to now. */
export interface Playback {
  /** How long it takes. */
  length: number;
  /** The moments it passes and when it is at each, both ascending and of one length. */
  moments: Float64Array;
  played: Float64Array;
}

/** `Play from here`: from `from` to `now`, with the quiet stretches shortened. */
export function playback(events: readonly AppEvent[], from: number, now: number): Playback {
  const moments = [from];
  const played = [0];
  const put = (at: number) => {
    const last = moments.length - 1;
    const gap = at - moments[last]!;
    if (gap <= 0) return;
    moments.push(at);
    played.push(played[last]! + Math.min(gap, QUIET_MS) / SPEED);
  };
  for (let i = eventIndex(events, from); i < events.length && events[i]!.at < now; i++)
    put(events[i]!.at);
  put(now);
  return {
    length: played.at(-1)!,
    moments: Float64Array.from(moments),
    played: Float64Array.from(played),
  };
}

/** The moment `elapsed` milliseconds after the start of the run, null once it reached now. */
export function playedAt({ length, moments, played }: Playback, elapsed: number): number | null {
  if (elapsed >= length) return null;
  let low = 0;
  let high = played.length - 1;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (played[middle]! <= elapsed) low = middle;
    else high = middle;
  }
  const part = Math.max(elapsed - played[low]!, 0) / (played[high]! - played[low]!);
  return moments[low]! + part * (moments[high]! - moments[low]!);
}
