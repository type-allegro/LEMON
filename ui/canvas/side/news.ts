// The last change of the plan while it is news: for five minutes, or until the person said that they
// saw it (SPEC.md chapter 5). That is kept in the window and not told to the host
// (docs/canvas-timeline.md section 12). The board and its percentage ask here too: with a change that
// was seen go the thick border of its new steps and the percentage it fell from.
import { create } from "zustand";
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { usePlan } from "../../state/data.ts";
import { useScene } from "../../scene/use.ts";
import type { PlanChange } from "../../../shared/plan.ts";
import type { PlanChanged } from "../../scene/types.ts";

const MINUTE = 60_000;
/** How long a change is news. */
export const NEWS_MS = 5 * MINUTE;

/** By the plan: the time of the newest change of it that was seen. */
const useSeen = create<Record<string, number>>(() => ({}));

/** The person has seen every change of the plan up to this moment. */
export const see = (plan: string, at: number): void => useSeen.setState({ [plan]: at });

/** Until when the person has seen the changes of the plan on screen. */
export function useSeenUntil(): number {
  const plan = usePlan((plan) => plan?.id ?? null);
  return useSeen((seen) => (plan === null ? -Infinity : (seen[plan] ?? -Infinity)));
}

/** The last change of the plan, null once it is news no more. */
export function useNews(): PlanChanged | null {
  const seen = useSeenUntil();
  return useScene("waits", (scene) => {
    const changed = scene?.changed;
    if (!changed || changed.at <= seen || scene.at - changed.at >= NEWS_MS) return null;
    return changed;
  });
}

// ---- what is said of it ----------------------------------------------------------------------

export type Move = "fell" | "rose" | "same";
export const moveOf = ({ before, after }: { before: number; after: number }): Move =>
  after < before ? "fell" : after > before ? "rose" : "same";

/**
 * Why the percentage is another one. Work that was added lowers it and work that was dropped raises it;
 * of any other mixture nobody can say it in one sentence.
 */
export function whyMoved({ added, dropped, percent }: PlanChanged): string | null {
  if (percent === null) return null;
  // One that was done already was expected at no time. Without it the done ones are others.
  if (dropped.some(({ was }) => was === null)) return null;
  const move = moveOf(percent);
  if (move === "fell" && added.some(({ kind }) => kind === "added")) return t("side.percent.more");
  if (move === "rose" && dropped.length > 0) return t("side.percent.less");
  return null;
}

/** What it does to the end of the plan, to the minute. Null when one of the two is not known. */
export function endMoved({ end }: Pick<PlanChanged, "end">): string | null {
  if (end.before === null || end.after === null) return null;
  const [before, after] = [clockTime(end.before), clockTime(end.after)];
  if (before === after) return t("side.end.same", { after });
  return t(end.after > end.before ? "side.end.later" : "side.end.earlier", { before, after });
}

/** A moment and the percentage then. */
export type Point = readonly [at: number, value: number];

/**
 * The percentage from the start of the plan to a change of it: up to the value before the change, and
 * the value after it. `changes` are the newest first; the oldest may not be there any more.
 */
export function lineOf(
  changes: readonly Pick<PlanChange, "at" | "before" | "after">[],
  at: number,
  percent: { before: number; after: number },
): Point[] {
  const earlier = changes.filter((change) => change.at < at).toReversed();
  const first = earlier[0];
  return [
    ...(first ? [[first.at, first.before] as const] : []),
    ...earlier.map((change) => [change.at, change.after] as const),
    [at, percent.before],
    [at + MINUTE, percent.after],
  ];
}
