// The pattern in a clip that says what was done (docs/canvas-timeline.md section 6, SPEC.md 8.2): dots
// for reading, short lines for planning, even bars for a check, low bars for a command, and bars as high
// as the lines that changed for editing. A check that failed is a red field instead. Pure: px from the
// left edge of the clip.
import type { Part } from "../../scene/clips.ts";

/** The lines of each look, as paths of one clip. */
export interface Pattern {
  dots: string;
  dashes: string;
  even: string;
  bars: string;
  failed: readonly { left: number; width: number }[];
}

export interface Ground {
  /** The time at the left edge of what is seen of the clip. */
  from: number;
  /** The end of a part that goes on. */
  now: number;
  /** The px of one ms. */
  perMs: number;
  width: number;
  height: number;
}

/** The px from one mark to the next, and from there to its middle or its beginning. */
const DOT = { step: 7, at: 3, needs: 5 };
const DASH = { step: 12, at: 0, needs: 11, long: 8 };
const EVEN = { step: 6, at: 1.5, needs: 5, top: 0.2, bottom: 0.8 };
const BAR = { step: 4, at: 2.2, needs: 4, thick: 2.4, least: 2.5, most: 0.96 };
/** The px that stay free behind a part. */
const FREE = 3;
/** A failed check is seen also when it took no time. */
const LEAST = 4;
/** A command says nothing of what it changes: its bars are all as low. */
const LOW = 0.34;

/** So many lines and more are a bar of the full height. */
const FULL = 32;
/** What the bars beside the moment of an edit have of its height. */
const BESIDE = [1, 0.84, 0.62, 0.4, 0.22, 0.1];

/** Most edits change a few lines, and those have to be told apart too. */
const SMALL = 0.7;

/** The height of a bar for lines that changed at once, 0 to 1. The first lines count the most. */
export const levelOf = (lines: number): number =>
  Math.min(1, (Math.log2(1 + Math.max(0, lines)) / Math.log2(1 + FULL)) ** SMALL);

const round = (value: number): number => Math.round(value * 10) / 10;

/** How high each of `count` bars from the bar `first` on is. */
function levels(part: Part, first: number, count: number, perMs: number): number[] {
  const all = Array.from({ length: count }, () => 0);
  for (const { at, lines } of part.edits) {
    const middle = Math.round(((at - part.from) * perMs - BAR.at) / BAR.step) - first;
    if (middle < -BESIDE.length || middle >= count + BESIDE.length) continue;
    const level = levelOf(lines);
    BESIDE.forEach((share, beside) => {
      for (const i of beside === 0 ? [middle] : [middle - beside, middle + beside])
        if (i >= 0 && i < count) all[i] = Math.max(all[i]!, level * share);
    });
  }
  return all;
}

const bar = (x: number, level: number, height: number): string => {
  const high = Math.max(BAR.least, Math.min(1, level) * height * BAR.most) - BAR.thick;
  return `M${round(x)} ${round((height - high) / 2)}v${Math.max(0.01, round(high))}`;
};

/** The marks stand where their part begins, so they move with it when the board is moved. */
export function patternOf(parts: readonly Part[], ground: Ground): Pattern {
  const { from, now, perMs, width, height } = ground;
  const paths = { dots: "", dashes: "", even: "", bars: "" };
  const failed: { left: number; width: number }[] = [];
  /** Up to here something is drawn. */
  let drawn = 0;
  for (const [i, part] of parts.entries()) {
    const begin = (part.from - from) * perMs;
    const end = Math.min(width, ((part.to ?? now) - from) * perMs);
    const left = Math.max(begin, drawn);
    if (begin >= width || end < 0) continue;
    if (part.kind === "check" && part.ok === false) {
      const wide = Math.max(LEAST, end - left);
      failed.push({ left: round(left), width: round(Math.min(wide, width - left)) });
      drawn = left + wide;
      continue;
    }
    const look =
      part.kind === "read" ? DOT : part.kind === "plan" ? DASH : part.kind === "check" ? EVEN : BAR;
    // What took next to no time, as a word to the plan, has its mark only where nothing else begins.
    const next = parts[i + 1];
    const free = Math.min(width, next ? (next.from - from) * perMs : width) - left;
    if (end - left < look.needs && free < look.needs) continue;
    const first = Math.max(0, Math.floor((left - begin) / look.step));
    const count = Math.max(1, Math.floor((end - FREE - begin) / look.step) - first);
    const place = (n: number) => begin + (first + n) * look.step + look.at;
    if (look === DOT)
      for (let n = 0; n < count; n++) paths.dots += `M${round(place(n))} ${height / 2}h.01`;
    else if (look === DASH)
      for (let n = 0; n < count; n++)
        paths.dashes += `M${round(place(n))} ${height / 2}h${DASH.long}`;
    else if (look === EVEN)
      for (let n = 0; n < count; n++)
        paths.even += `M${round(place(n))} ${round(height * EVEN.top)}V${round(height * EVEN.bottom)}`;
    else {
      const high = part.kind === "edit" ? levels(part, first, count, perMs) : null;
      for (let n = 0; n < count; n++) paths.bars += bar(place(n), high ? high[n]! : LOW, height);
    }
    drawn = Math.max(end, left + look.needs);
  }
  return { ...paths, failed };
}
