// The moments at which something happened: the marks of the three rows below the board, and where the
// keys of the line go. Pure.
import type { AppEvent } from "../../../shared/app.ts";
import type { Decision } from "../../../shared/journal.ts";
import type { Clips } from "../../scene/clips.ts";
import { MINUTE, type Course } from "./seen.ts";

/** When a save, a check or a decision was there: when it ended. Null while it goes on. */
export const timeOf = ({ until }: Pick<AppEvent, "until">): number | null => until;

/**
 * The marks in the order of time, one for each stretch of `size` ms: the last of it, or the last that
 * failed. The stretches do not depend on what is seen, so no mark comes and goes while it is moved.
 */
export function binned(events: readonly AppEvent[], size: number): AppEvent[] {
  const all = new Map<number, AppEvent>();
  for (const event of events) {
    const at = timeOf(event);
    if (at === null) continue;
    const bin = Math.floor(at / size);
    const known = all.get(bin);
    const isLater = !known || at >= timeOf(known)!;
    if (known && known.ok === false && event.ok !== false) continue;
    if (isLater || (known.ok !== false && event.ok === false)) all.set(bin, event);
  }
  return [...all.values()].sort((a, b) => timeOf(a)! - timeOf(b)!);
}

/** The decision an event tells of (`Decision.id`), null when the host does not say which. */
export function decisionOf(
  { id, at, actor }: Pick<AppEvent, "id" | "at" | "actor">,
  decisions: readonly Pick<Decision, "id" | "event" | "created" | "actor">[] | undefined,
): string | null {
  const own =
    decisions?.find(({ event }) => event === id) ??
    decisions?.find((one) => one.created === at && one.actor === actor);
  return own ? String(own.id) : null;
}

/** So near two moments are one. */
const SAME = 0.01 * MINUTE;

/** The begin and the end of each clip, and each save, check and decision, in the order of time. */
function momentsOf({ done, marks: { saved, checked, decided } }: Clips): number[] {
  const all = new Set<number>();
  for (const { from, to } of done) {
    all.add(from);
    if (to !== null) all.add(to);
  }
  for (const events of [saved, checked, decided])
    for (const event of events) {
      const at = timeOf(event);
      if (at !== null) all.add(at);
    }
  return [...all].sort((a, b) => a - b);
}

/** The moment before the shown one or behind it. There is always one: the start and now. */
export function besideOf(clips: Clips, times: Course & { line: number }, to: -1 | 1): number {
  const { start, now, line } = times;
  const all = momentsOf(clips);
  return to < 0
    ? (all.findLast((time) => time < line - SAME) ?? start)
    : (all.find((time) => time > line + SAME) ?? now);
}
