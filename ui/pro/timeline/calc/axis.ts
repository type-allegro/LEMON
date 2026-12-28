// The marks and labels of the time axis (docs/desktop.md section 12.5) and the way the timeline
// writes a time: the 24 hour clock of the drafts, in the person's own time zone. Another day is
// always named, so that a time never reads as one of today.
import type { Language } from "../../../../shared/l10n.ts";
import { firstIndex } from "./events.ts";
import { xOf, type Scale } from "./scale.ts";

export interface Mark {
  at: number;
  x: number;
  /** A longer line; only these have a label. */
  big: boolean;
  /** Null when the label would lie under the time of the playhead or over the right edge. */
  label: string | null;
  /** The label names a day: the mark is its midnight. */
  day: boolean;
}

export interface Axis {
  marks: Mark[];
  /** The day at the left edge when it is not today, for the corner over the heads; null for today. */
  day: string | null;
  /** The playhead, or now: its place, its time, and where the middle of that stands to be whole. */
  head: { x: number; label: string; middle: number };
  /** Where the time that has not come begins. */
  ahead: number;
}

export interface AxisAt {
  now: number;
  at?: number | null;
  language: Language;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The distance of the labels and of the short marks between them. */
const STEPS: readonly (readonly [big: number, small: number])[] = [
  [SECOND, SECOND / 5],
  [2 * SECOND, SECOND / 2],
  [5 * SECOND, SECOND],
  [10 * SECOND, 2 * SECOND],
  [15 * SECOND, 5 * SECOND],
  [30 * SECOND, 5 * SECOND],
  [MINUTE, 10 * SECOND],
  [2 * MINUTE, 30 * SECOND],
  [5 * MINUTE, MINUTE],
  [10 * MINUTE, 2 * MINUTE],
  [15 * MINUTE, 5 * MINUTE],
  [30 * MINUTE, 5 * MINUTE],
  [HOUR, 10 * MINUTE],
  [2 * HOUR, 30 * MINUTE],
  [3 * HOUR, HOUR],
  [6 * HOUR, HOUR],
  [12 * HOUR, 3 * HOUR],
  [DAY, 6 * HOUR],
  [2 * DAY, 12 * HOUR],
  [7 * DAY, DAY],
];

/** The least distance of two labels: `00:00:00` and the space around it. */
const LABEL_PX = 84;
/** From a mark to its label, and the least distance of a label from what stands beside it. */
const LABEL_LEFT = 5;
const LABEL_GAP = 3;
/** The space of the playhead's time around its text, both sides together. */
const HEAD_PADDING = 10;

const two = (n: number) => String(n).padStart(2, "0");

/** The time of day, `09:05` or `09:05:07`. */
export function timeText(at: number, seconds = false): string {
  const date = new Date(at);
  const minutes = `${two(date.getHours())}:${two(date.getMinutes())}`;
  return seconds ? `${minutes}:${two(date.getSeconds())}` : minutes;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** The name of a day, `Dec 24` or `12월 24일`, with the year when it is not the one of `now`. */
export function dayText(at: number, language: Language, now: number): string {
  const year = new Date(at).getFullYear() !== new Date(now).getFullYear();
  const key = `${language}${year}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(language, {
      ...(year ? { year: "numeric" } : {}),
      month: "short",
      day: "numeric",
    });
    formats.set(key, format);
  }
  return format.format(at);
}

/** Midnight of the day of `at`, or of the day `days` later. */
export function dayStart(at: number, days = 0): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}

/** A moment as the clock and the playhead show it: its time, with the day when it is not today. */
export function momentText(at: number, language: Language, now: number, seconds = false): string {
  const time = timeText(at, seconds);
  return dayStart(at) === dayStart(now) ? time : `${dayText(at, language, now)} ${time}`;
}

/**
 * The width of a text of 11 px in the code font, a letter of Hangul in the interface font. A letter has
 * 6.6 px, which some screens draw as 7.
 */
export function textWidth(text: string): number {
  let width = 0;
  for (const letter of text) width += letter > "\u1100" ? 10 : 7;
  return width;
}

const stepsOf = (perPx: number) =>
  STEPS[firstIndex(STEPS.length - 1, (i) => STEPS[i]![0] / perPx >= LABEL_PX)]!;

/** Whether a minute is so wide that the times have seconds. */
export const hasSeconds = ({ perPx }: Pick<Scale, "perPx">): boolean => stepsOf(perPx)[0] < MINUTE;

/** The marks from `scale.from` to the right edge, their labels and the playhead. */
export function axisOf(scale: Scale, { now, at = null, language }: AxisAt): Axis {
  const { width, perPx, from } = scale;
  const to = from + width * perPx;
  const [big, small] = stepsOf(perPx);
  const shown = at ?? now;
  const seconds = hasSeconds(scale);
  const label = momentText(shown, language, now, seconds);
  const x = xOf(scale, shown);
  const headHalf = (textWidth(label) + HEAD_PADDING) / 2;
  const head = { x, label, middle: Math.max(headHalf, Math.min(x, width - headHalf)) };
  const half = headHalf + LABEL_GAP;
  const marks: Mark[] = [];
  const labelled = new Set(timesOf(big, from, to));
  for (const time of timesOf(small, from, to)) {
    const x = xOf(scale, time);
    if (!labelled.has(time)) {
      marks.push({ at: time, x, big: false, label: null, day: false });
      continue;
    }
    const day = dayStart(time) === time;
    const text = day ? dayText(time, language, now) : timeText(time, seconds);
    const left = x + LABEL_LEFT;
    const right = left + textWidth(text);
    const free = right <= width && (right < head.middle - half || left > head.middle + half);
    marks.push({ at: time, x, big: true, label: free ? text : null, day });
  }
  return {
    marks,
    day: dayStart(from) === dayStart(now) ? null : dayText(from, language, now),
    head,
    ahead: Math.min(Math.max(xOf(scale, now), 0), width),
  };
}

/** The moments of a step on the person's clock, also on a day of 23 or 25 hours. */
function timesOf(step: number, from: number, to: number): number[] {
  const out: number[] = [];
  const put = (time: number) => {
    if (time >= from && time <= to) out.push(time);
  };
  if (step < HOUR) {
    // Time zones differ from the world's by whole quarters of an hour, not by whole hours.
    const zone = new Date(from).getTimezoneOffset() * MINUTE;
    for (let t = Math.ceil((from - zone) / step) * step + zone; t <= to; t += step) put(t);
    return out;
  }
  const days = Math.max(1, step / DAY);
  const start = new Date(from);
  for (let i = 0; ; i++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    if (day.getTime() > to) return out;
    // Weeks begin on Monday; of two days, the same ones are marked wherever the picture stands.
    const number = Math.round(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / DAY);
    if ((number + 3) % days !== 0) continue;
    for (let hour = 0; hour < 24; hour += step / HOUR) {
      const time = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour);
      // An hour the clock leaves out has no mark; half steps such as 2:30 do not occur here.
      if (hour === 0 || time.getHours() === hour) put(time.getTime());
      if (step >= DAY) break;
    }
  }
}
