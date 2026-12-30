// When something was, as the parts of git say it.
import { timeOfDay } from "../../shared/time.ts";
import { currentLanguage } from "../l10n/index.ts";

/** `14:02`, and with its day when that is another one: `Dec 24, 14:02`. */
export function whenText(at: number): string {
  const date = new Date(at).toDateString() !== new Date().toDateString();
  return timeOfDay(at, currentLanguage(), { date });
}
