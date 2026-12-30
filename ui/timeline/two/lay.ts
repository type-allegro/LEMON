// How the work of two agents lies on one line of time (docs/canvas-timeline.md section 6 and
// SPEC.md 8.5): from when to when it goes, its ticks, and the pattern inside a clip. Pure: no React,
// no DOM.
import type { Part } from "../../scene/clips.ts";
import { tick, type Scale } from "../scale.ts";

const MINUTE = 60_000;

/**
 * The time that is seen: from a little before the work began to now. The line does not begin before
 * the plan did, unless the work is older than it.
 */
export function spanOf(began: number, now: number, planned: number | null) {
  const to = Math.max(now, began + MINUTE);
  const before = began - (to - began) / 10;
  const from = planned !== null && planned <= began ? Math.max(planned, before) : before;
  return { from, to };
}

/** The ticks of a line, at round times of the day here, with room for their labels between them. */
export function ticksOf({
  from,
  to,
  perMinute,
}: Pick<Scale, "from" | "to" | "perMinute">): number[] {
  const step = tick(perMinute) * MINUTE;
  const midnight = new Date(from).setHours(0, 0, 0, 0);
  const first = midnight + Math.ceil((from - midnight) / step) * step;
  const count = Math.max(0, Math.floor((to - first) / step) + 1);
  return Array.from({ length: count }, (_, i) => first + i * step);
}

/** The lines of the largest edit in some parts: the pattern of every row has the same measure. */
export const mostLines = (parts: readonly Part[]): number =>
  Math.max(
    1,
    ...parts.flatMap(({ edits, lines }) =>
      edits.length > 0 ? edits.map((edit) => edit.lines) : [lines],
    ),
  );

export interface Wave {
  d: string;
  /** How wide its strokes are. */
  weight: number;
  round: boolean;
}

/** Between two bars of an edit, and the height of the lowest bar. */
const BAR = 4;
const LEAST = 2.5;
const range = (length: number) =>
  Array.from({ length: Math.max(0, Math.floor(length)) }, (_, i) => i);
const short = (value: number) => String(Math.round(value * 10) / 10);

/**
 * What was done in a part, as a pattern: dots for reading, short lines for planning, even bars for a
 * check, low bars for another command, and for an edit bars as high as the lines it changed.
 */
export function waveOf(part: Part, width: number, height: number, most: number): Wave {
  const middle = height / 2;
  switch (part.kind) {
    case "read":
      return {
        d: range(width / 7)
          .map((i) => `M${i * 7 + 3} ${short(middle)}h.01`)
          .join(""),
        ...{ weight: 2.6, round: true },
      };
    case "plan":
      return {
        d: range(width / 12)
          .map((i) => `M${i * 12 + 1} ${short(middle)}h8`)
          .join(""),
        ...{ weight: 3, round: false },
      };
    case "check":
      return {
        d: range(width / 6)
          .map((i) => `M${i * 6 + 2.5} ${short(height * 0.2)}V${short(height * 0.8)}`)
          .join(""),
        ...{ weight: 3, round: false },
      };
    default:
      return { d: bars(part, width, height, most), weight: 2.4, round: true };
  }
}

function bars({ kind, from, to, edits, lines }: Part, width: number, height: number, most: number) {
  const count = Math.floor(width / BAR);
  const span = (to ?? from) - from;
  /** The edit that was made at a bar: the last one that had begun there. */
  const at = (bar: number) => {
    const time = from + (span * bar) / Math.max(1, count);
    return Math.max(
      0,
      edits.findLastIndex((edit) => edit.at <= time),
    );
  };
  return range(count)
    .map((bar) => {
      if (kind !== "edit") return rise(bar, 0.12, height);
      if (edits.length === 0) return rise(bar, lines / most, height);
      // One bar is left out where the next edit begins.
      if (bar > 0 && at(bar) !== at(bar - 1)) return "";
      return rise(bar, edits[at(bar)]!.lines / most, height);
    })
    .join("");
}

/** One bar round the middle. Its round ends are a part of its height. */
function rise(bar: number, part: number, height: number): string {
  const long = Math.max(LEAST, Math.min(1, part) * height * 0.96) - 2.4;
  return `M${short(bar * BAR + 2.2)} ${short((height - long) / 2)}v${short(Math.max(0.1, long))}`;
}
