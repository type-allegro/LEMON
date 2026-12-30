// How often a rule was used, in a few words (docs/desktop.md section 14.4).
import type { ApprovalRule } from "../../../shared/session.ts";
import { timeOfDay } from "../../../shared/time.ts";
import { currentLanguage, formatDate, t } from "../../l10n/index.ts";

/** When the day of a moment began here, or one of the days before it. */
export function dayOf(at: number, before = 0): number {
  const day = new Date(at);
  // By the calendar: a day in which the clock is changed has not 24 hours.
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - before).getTime();
}

function whenOf(at: number, now: number): string {
  if (at >= dayOf(now))
    return t("settings.rules.today", { time: timeOfDay(at, currentLanguage()) });
  if (at >= dayOf(now, 1)) return t("settings.rules.yesterday");
  const isOfThisYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  const date = formatDate(at, {
    ...{ month: "short", day: "numeric" },
    ...(!isOfThisYear && { year: "numeric" }),
  });
  return t("settings.rules.on", { date });
}

/** Null where the host does not say it. `now`: any moment of today. */
export function usedOf(
  { used, last }: Pick<ApprovalRule, "used" | "last">,
  now: number,
): string | null {
  if (used === undefined) return null;
  if (used === 0) return t("settings.rules.unused");
  if (last === undefined || last === null) return t("settings.rules.times", { count: used });
  return t("settings.rules.used", { count: used, when: whenOf(last, now) });
}
