// The moves of the line of now (docs/design/canvas-timeline/SPEC.md 8.7): the buttons of the bar make
// them, and so do the keys of chapter 13 and the frame, whatever is on screen. They write the state of
// the timeline, and the board draws what it says.
import { useRecorded } from "../../pro/data/recorded.ts";
import { endOf, endsOf, isCheck, onceOf, type Timeline } from "../../pro/timeline/calc/index.ts";
import { currentMoment, isStill } from "../../pro/timeline/moment.ts";
import { currentPlan } from "../../state/data.ts";
import { useView } from "../../state/view.ts";
import { useTimeline } from "../state.ts";
import { useLocal } from "./local.ts";

const MINUTE = 60_000;

// ---- the events the line goes between ----------------------------------------------------------

/** What the plan tells of its steps: they began, ended, came and went, and an undo set them back. */
const STEPS: ReadonlySet<string> = new Set(
  ["start", "done", "reopen", "undo", "add", "split", "drop"].map((op) => `event.plan.${op}`),
);

/**
 * The moments the line stops at, the oldest first: a step began, ended, came, went or was set back, a
 * file was saved, a check ended, the person was asked or answered, and something was decided.
 */
export const stopsOf = onceOf(({ events, calls }: Pick<Timeline, "events" | "calls">): number[] => {
  const ends = endsOf(calls);
  const stops = events.flatMap((event): number[] => {
    const end = endOf(event, ends);
    switch (event.kind) {
      case "wait":
        return [event.at, end];
      case "edit":
        return event.ok === false || event.denied ? [] : [end];
      case "check":
        return isCheck(event) ? [end] : [];
      case "decision":
        return [event.at];
      case "plan":
        return STEPS.has(event.text.code) ? [event.at] : [];
      default:
        return [];
    }
  });
  return [...new Set(stops.filter(Number.isFinite))].sort((a, b) => a - b);
});

/** Where the line can go: from the plan, or the first event of a project without one, up to now. */
function room(): { start: number; now: number; stops: readonly number[] } {
  const { project } = useView.getState();
  const recorded = useRecorded.getState();
  // While the host is away this is the moment of its last news: nothing is known after it.
  const now = currentMoment();
  const events = recorded.project === project ? recorded.model.events : [];
  const start = Math.min(currentPlan()?.created ?? events[0]?.at ?? now, now);
  const stops = events.length === 0 ? [] : stopsOf(recorded.model);
  return { start, now, stops: stops.filter((at) => at > start && at <= now) };
}

// ---- what the board shows ----------------------------------------------------------------------

/**
 * The left edge of the board while it follows now: the line stays left of 54% of it, and what is
 * expected stands at its right (SPEC.md 8.2). `span` in minutes.
 */
export function followed(now: number, span: number, end: number | null, start: number): number {
  const wide = span * MINUTE;
  const far = Math.max(end ?? now, now) + 6 * MINUTE;
  const right = Math.max(Math.min(now + wide * 0.54, far), now + wide * 0.2);
  return Math.max(start, right - wide);
}

/** The left edge with which a moment is on the board: as it is, or with room at both sides. */
export function showing(at: number, from: number, span: number, start: number): number {
  const wide = span * MINUTE;
  if (at < from + MINUTE) return Math.max(start - 2 * MINUTE, at - wide * 0.3);
  if (at > from + wide - MINUTE) return at - wide * 0.7;
  return from;
}

// ---- the moves ---------------------------------------------------------------------------------

/** So near to now it is now. */
const NEAR_MS = 1200;

function seek(to: number, { start, now } = room()): void {
  const at = Math.max(start, to);
  if (at >= now - NEAR_MS) return toNow();
  const { span, from, set } = useTimeline.getState();
  const edge = from ?? followed(now, span, useLocal.getState().end, start);
  const next = showing(at, edge, span, start);
  // A board that follows now and has the moment in view goes on to follow it.
  set({ at, from: from === null && next === edge ? null : next });
}

/** To the beginning of the plan. */
export const toStart = (): void => seek(-Infinity);

/** To what happened before the moment on screen. */
export function before(): void {
  const all = room();
  const at = useTimeline.getState().at ?? all.now;
  seek(all.stops.findLast((stop) => stop < at) ?? all.start, all);
}

/** To what happened after it: after the last there is now. */
export function next(): void {
  const { at } = useTimeline.getState();
  if (at === null) return;
  const all = room();
  seek(all.stops.find((stop) => stop > at) ?? Infinity, all);
}

/** Back to now, which the board follows again. */
export const toNow = (): void =>
  useTimeline.getState().set({ at: null, playing: false, from: null });

/** To a moment that something on screen names, such as the end of a check. */
export const toMoment = (at: number): void => {
  useTimeline.getState().set({ playing: false });
  seek(at);
};

/** Lets the line run from the moment on screen to now, from the beginning when that is now. */
export function play(): void {
  if (useTimeline.getState().at === null) toStart();
  const { at, set } = useTimeline.getState();
  if (at !== null) set({ playing: true });
}
export const stop = (): void => useTimeline.getState().set({ playing: false });

// ---- the line that runs ------------------------------------------------------------------------

/** A second on screen is a minute of what happened. */
const SPEED = MINUTE / 1000;
/** What a window that was away for a moment catches up with at most. */
const LONGEST_MS = 250;

/** Which run goes on: one that was stopped and begun again within a frame is another one. */
let turn = 0;

function run(): void {
  const mine = ++turn;
  // With reduced motion the line goes by whole minutes.
  const least = isStill() ? 1000 : 0;
  let last = performance.now();
  const frame = (time: number) => {
    const { at, playing } = useTimeline.getState();
    if (!playing || at === null || mine !== turn) return;
    const gone = time - last;
    if (gone >= least) {
      last = time;
      seek(at + Math.min(Math.max(gone, 0), Math.max(LONGEST_MS, least)) * SPEED);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// Whoever lets it run, a button or a key, and whatever is on screen: it runs once.
useTimeline.subscribe((now, was) => {
  if (now.playing && !was.playing) run();
});
