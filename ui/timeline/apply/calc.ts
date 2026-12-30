// The measures of applying in the timeline (SPEC.md 8.10): the rows, the scale of the time, the clips of
// a feature and what is drawn in them. Pure: no React, no DOM.
import type { Tool } from "../../../shared/journal.ts";
import type { CallId } from "../../../shared/app.ts";
import { dayStart } from "../../pro/timeline/calc/index.ts";
import type { SceneClip } from "../../scene/clips.ts";
import { scale, tick, type Scale } from "../scale.ts";

const MINUTE = 60_000;

/** The height of a clip, and of its middle, where the line to main begins. */
export const CLIP = 64;
/** From the upper edge of the last row to that of the line of main. */
const TO_MAIN = 46;
/** Below the upper edge of the line of main: its points and their times. */
const MAIN = 98;
/** The bar of the request in one line, and what is free between it and the line of main. */
const BAR = 126;
const FREE = 8;
const FIRST = 78;

export interface Rows {
  /** The upper edge of each row, and of the line of main. */
  at: (row: number) => number;
  main: number;
  /** The height of the picture, without the bar of the request. */
  height: number;
}

/**
 * The rows are 98 to 118 px from each other, as the height of the view lets them. In a window below
 * 1180 px the bar has two lines, and they come nearer; so they do where the bar is higher (`bar`).
 */
export function rowsIn(height: number, count: number, isTight: boolean, bar = 0): Rows {
  const rest = FIRST + TO_MAIN + MAIN + FREE + Math.max(bar, BAR + (isTight ? 44 : 0));
  const apart = Math.max(isTight ? 92 : 98, Math.min(118, Math.floor((height - rest) / count)));
  const main = FIRST + count * apart + TO_MAIN;
  return { at: (row) => FIRST + row * apart, main, height: main + MAIN };
}

/** The shortest time the scale has: a quick plan does not fill it with one clip. */
const LEAST = 20 * MINUTE;
/** What is left free right of the last moment. */
const AFTER = 0.6 * MINUTE;
const RIGHT = 60;

/**
 * From the beginning of the plan to the moment its result was there. The result is at the right, behind
 * what went into the folder before it, so a short plan begins further on.
 */
export const scaleOf = (x: number, width: number, from: number, end: number): Scale =>
  scale(x, Math.max(1, width - x - RIGHT), Math.min(from, end - LEAST), end + AFTER);

const APART = 90;

/** The times on the scale, each a whole step from the beginning of the day. */
export function ticksOf({ from, to, perMinute }: Scale): number[] {
  const each = tick(perMinute, APART);
  // A plan of days has no step wide enough for its times.
  const step = each * Math.max(1, Math.ceil(APART / (each * perMinute))) * MINUTE;
  const day = dayStart(from);
  const ticks: number[] = [];
  for (let at = day + Math.ceil((from - day) / step) * step; at <= to; at += step) ticks.push(at);
  return ticks;
}

/** Work on a feature without a pause, whoever did it. */
export interface Stretch {
  from: number;
  to: number;
  /** In the order in which they came. */
  agents: Tool[];
  edits: { at: number; lines: number }[];
}
/** A shorter pause is none. */
const PAUSE = 0.7 * MINUTE;

export function stretchesOf(
  clips: readonly SceneClip[],
  agentOf: ReadonlyMap<CallId, Tool>,
  from: number,
  end: number,
): Stretch[] {
  const all: Stretch[] = [];
  const work = clips.filter(({ kind }) => kind === "work").sort((a, b) => a.from - b.from);
  for (const clip of work) {
    const [begin, to] = [Math.max(clip.from, from), Math.min(clip.to ?? end, end)];
    if (to < begin) continue;
    const agent = agentOf.get(clip.call);
    const edits = clip.parts.flatMap((part) => part.edits);
    const last = all.at(-1);
    if (last && begin <= last.to + PAUSE) {
      last.to = Math.max(last.to, to);
      last.edits.push(...edits);
      if (agent && !last.agents.includes(agent)) last.agents.push(agent);
    } else all.push({ from: begin, to, agents: agent ? [agent] : [], edits: [...edits] });
  }
  // Words alone have no length.
  return all.filter((one) => one.to > one.from || one.edits.length > 0);
}

/** From one bar of a wave to the next, and the height of the place it stands in. */
export const BEAT = 4;
export const WAVE = 40;
const REACH = 5;
/** A bar without an edit is a dot. */
const DOT = 0.1;

/** How many lines were changed about each bar: an edit is a moment, and is drawn with a rise and a fall. */
export function beatsOf({ from, to, edits }: Stretch, count: number): number[] {
  const beats = Array.from({ length: Math.max(0, count) }, () => 0);
  for (const { at, lines } of edits) {
    const middle = Math.round(((at - from) / Math.max(1, to - from)) * (count - 1));
    for (let i = Math.max(0, middle - REACH + 1); i < Math.min(count, middle + REACH); i++)
      beats[i]! += lines * (1 - Math.abs(i - middle) / REACH);
  }
  return beats;
}

/** The bars of a wave as a path; `most` is the highest number of lines of the picture. */
export function waveOf(beats: readonly number[], most: number): string {
  return beats
    .map((lines, i) => {
      const height = lines > 0 ? DOT + 2 + Math.sqrt(lines / most) * (WAVE - 5) : DOT;
      const [x, y] = [i * BEAT + 2.2, (WAVE - height) / 2];
      return `M${x.toFixed(1)} ${y.toFixed(1)}v${height.toFixed(1)}`;
    })
    .join("");
}

/** The places of the earlier changes on the line of main. They were before its time, so not to scale. */
export const earlierAt = ({ x, width }: Scale, index: number): number =>
  x + width * (0.09 + index * 0.18);
