// Which conversation a screen says it follows (docs/canvas-timeline.md section 12).
import type { Call } from "../../shared/app.ts";

type Followed = Pick<Call, "origin" | "called" | "ended">;

/**
 * What stands in the place of a conversation when none is followed: the work of the project was
 * started in the app, which has no conversation of a terminal, or there is none at all.
 */
export const unfollowedOf = (calls: readonly Pick<Call, "origin">[]): "app" | "none" =>
  calls.some(({ origin }) => origin === "app") ? "app" : "none";

/**
 * Of the conversations of one project that were called and are there, the one called first: those
 * that called later joined its plan, and the name on screen does not change when one more does.
 * Once all have ended, the one that ended last. Work that was started in the app is no conversation
 * to follow. Null when nothing was called.
 */
export function followedOf<C extends Followed>(calls: readonly C[]): C | null {
  const called = calls.filter(({ origin }) => origin === "called");
  const there = called.filter(({ ended }) => ended === null);
  // The one with the lowest number: the earliest call, or the latest end.
  const lowest = (all: readonly C[], of: (call: C) => number) =>
    all.reduce<C | null>((best, one) => (best && of(best) <= of(one) ? best : one), null);
  return there.length > 0
    ? lowest(there, (call) => call.called)
    : lowest(called, (call) => -(call.ended?.at ?? 0));
}
