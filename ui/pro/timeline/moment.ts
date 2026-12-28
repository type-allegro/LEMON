// The time the timeline counts as now. While the host is away nothing new is known, so it stays at
// the moment the host was there last, as everything else on the screen does (docs/desktop.md
// section 14.1).
import { useEffect, useState } from "react";
import { hostReady, useHostReady, useShell } from "../../state/shell.ts";

/** When the host went away, null while it is there. */
let stood: number | null = hostReady() ? null : Date.now();
useShell.subscribe((now, before) => {
  if (hostReady(now) !== hostReady(before)) stood = hostReady(now) ? null : Date.now();
});

export const currentMoment = (): number => stood ?? Date.now();

/** Whether the system asks for no movement. */
export const isStill = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

const SECOND = 1000;
/** A shorter wait than this is the next frame. */
const FRAME_MS = 1000 / 60;

/**
 * Draws the picture again when now has moved by half a pixel or its time reads otherwise. While
 * nobody is `atWork` it goes on by whole pixels and not more than once a second, so that a window that
 * is left open takes next to nothing (docs/desktop.md section 17), and with reduced motion too. The
 * picture reads the moment itself.
 */
export function useTicks(perPx: number, seconds: boolean, atWork: boolean): void {
  const ready = useHostReady();
  const [, tick] = useState(0);
  useEffect(() => {
    if (!ready) return;
    let timer = 0;
    let frame = 0;
    const plan = () => {
      const unit = seconds ? SECOND : 60 * SECOND;
      const step = atWork && !isStill() ? perPx / 2 : Math.max(perPx, SECOND);
      const wait = Math.min(step, unit - (Date.now() % unit));
      if (wait < FRAME_MS) frame = requestAnimationFrame(next);
      else timer = window.setTimeout(next, wait);
    };
    const next = () => {
      tick((count) => count + 1);
      plan();
    };
    plan();
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [ready, perPx, seconds, atWork]);
}
