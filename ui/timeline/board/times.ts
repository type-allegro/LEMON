// The time of the board for all of its parts: what is seen, which moment is shown, and where the board
// stands on the screen. The board, the rows below it, the whole time in small and the bar of the zoom
// read it here, so they agree.
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { useNow } from "../../base/now.ts";
import { dayStart } from "../../pro/timeline/calc/index.ts";
import type { Clips } from "../../scene/clips.ts";
import { useClips, useScene } from "../../scene/use.ts";
import { useHostReady } from "../../state/shell.ts";
import { useTimeline } from "../state.ts";
import type { Needs } from "./laid.ts";
import { kept, momentAt, seenOf, type Course, type Seen } from "./seen.ts";

const SECOND = 1000;

/** What the host says of the time: it goes on by a second. */
export interface Known extends Course {
  /** Nothing is known after it: now, or when the host went away. */
  heard: number;
  isAway: boolean;
}

/** The same with what the person chose, which can be another one in every picture. */
export interface Times extends Known {
  /** The earlier moment that is looked at, null for now. */
  at: number | null;
  /** The moment of the line: `at` or now. */
  line: number;
  span: number;
  /** The left edge, null while the board follows now. */
  from: number | null;
  seen: Seen;
}

/**
 * When what the board draws began: when the plan was made. Without a plan it is the first thing that was
 * done on the day.
 */
export function startOf(
  plan: { created: number } | null,
  clips: Clips | null,
  now: number,
): number {
  if (plan) return Math.min(plan.created, now);
  const done = clips?.done ?? [];
  const day = dayStart(now);
  return (done.find(({ from }) => from >= day) ?? done.at(-1))?.from ?? now;
}

/**
 * Null until the host told of the project. A part reads it, the scene and the clips where it is not
 * drawn again while the board is moved: each reading compares all clips with those of the last time.
 */
export function useKnown(): Known | null {
  const scene = useScene(
    "events",
    (now) => now && { at: now.at, plan: now.plan, end: now.end?.at },
  );
  const clips = useClips();
  const isAway = !useHostReady();
  // What is shown stands still while the host is away. The clock does not.
  const clock = useNow((now) => (isAway ? Math.floor(now / SECOND) * SECOND : 0));
  if (!scene) return null;
  const heard = scene.at;
  return {
    start: startOf(scene.plan, clips, heard),
    ...{ now: Math.max(heard, clock), end: scene.end ?? null, heard, isAway },
  };
}

/** What is seen of it. */
export function useTimes(known: Known): Times {
  const span = useTimeline((chosen) => chosen.span);
  const from = useTimeline((chosen) => chosen.from);
  const at = useTimeline((chosen) => chosen.at);
  return { ...known, at, line: at ?? known.now, span, from, seen: seenOf(known, span, from) };
}

const NOW = { at: null, playing: false, from: null } as const;

/** Shows the project as it was at `time`, or now when that is where it is. */
export function showAt({ start, heard }: Known, time: number): void {
  const at = momentAt(start, heard, time);
  useTimeline.getState().set(at === null ? NOW : { at });
}

/**
 * An earlier moment, whoever chose it, is always seen: the board stands still for it, and moves when it
 * would be outside. Back at now the board follows again.
 */
export function useKept(known: Known | null): void {
  const last = useRef(known);
  last.current = known;
  const isKnown = known !== null;
  useEffect(() => {
    if (!isKnown) return;
    const keep = (at: number | null, before: number | null) => {
      if (at === before || !last.current) return;
      const { span, from, set } = useTimeline.getState();
      if (at === null) return from === null ? undefined : set({ from: null });
      const left = kept(last.current, seenOf(last.current, span, from), at);
      if (left !== from) set({ from: left });
    };
    // It can have been chosen before the board was there or the host told of the project.
    keep(useTimeline.getState().at, null);
    return useTimeline.subscribe((now, before) => keep(now.at, before.at));
  }, [isKnown]);
}

/**
 * Where the clips stand on the screen. The board measures it, the rows below stand under it. The
 * workbench can read how high the board would like to be.
 */
export interface Stand {
  /** The place of the left edge of what is seen, and its width. Null until the board was measured. */
  x: number | null;
  width: number;
  /** The time is being moved: what is drawn keeps its place on a ground that moves. */
  moves: boolean;
  /** The heights of `laid.ts` for the board without the rows below. Null until it was measured. */
  needs: Needs | null;
}

export const useStand = create<Stand>(() => ({ x: null, width: 0, moves: false, needs: null }));

/** The ground is laid anew when it was moved by so many widths. */
const FAR = 1.5;

/**
 * The time from which places are measured. While the time is moved it stays, so that a clip that is
 * seen whole is not drawn again: the ground under all of them moves.
 */
export function useOrigin(
  seen: Seen,
  perMs: number,
  width: number,
): { origin: number; shift: number } {
  const moves = useStand((stand) => stand.moves);
  const known = useRef({ origin: seen.from, from: seen.from, perMs });
  const { origin, from, perMs: before } = known.current;
  const isFar = Math.abs(seen.from - origin) * perMs > width * FAR;
  // It stays where it was let go: to draw everything anew then would be one long picture.
  const isElsewhere = !moves && seen.from !== from;
  const isNew = isElsewhere || before !== perMs || isFar;
  known.current = { origin: isNew ? seen.from : origin, from: seen.from, perMs };
  // In whole px, or the words would not be sharp.
  return {
    origin: known.current.origin,
    shift: Math.round((known.current.origin - seen.from) * perMs),
  };
}
