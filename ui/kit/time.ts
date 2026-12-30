// The words of time that both screens say (SPEC.md chapter 14).
import { timeOfDay } from "../../shared/time.ts";
import { currentLanguage, t } from "../l10n/index.ts";

/** A moment (Unix milliseconds) as a time of day, in 24 hours: `14:31`. */
export const clockTime = (at: number): string => timeOfDay(at, currentLanguage());

/** How long something has been going on: `3 min`, `3분째`. Full minutes. */
export const minutesPassed = (minutes: number): string =>
  t("kit.time.passed", { count: Math.floor(minutes) });

/** A number of minutes: `5 min`, `5분`. */
export const minutesCount = (minutes: number): string =>
  t("kit.time.minutes", { count: Math.round(minutes) });
