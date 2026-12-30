// What stands below the sentence of an agent at its usage limit (docs/inside.md section 10): by the time
// it is free again, and by the notification the person asked for.
import type { Call, Limit } from "../../shared/app.ts";
import type { Reminder } from "../../shared/bridge.ts";
import type { Language } from "../../shared/l10n.ts";
import { momentText } from "../pro/timeline/calc/axis.ts";

/** The main process sets no notification further ahead (desktop/life/reminders.ts). */
export const AHEAD_MS = 8 * 24 * 60 * 60_000;

/**
 * `unknown`: nobody can say when the limit ends. `ahead`: a notification can be set. `told`: it is set.
 * `far`: the end is too far ahead for one. `over`: the limit has ended, and the conversation rests on.
 */
export type Until = "unknown" | "ahead" | "told" | "far" | "over";

export function untilOf(
  { id, limit }: { id: Call["id"]; limit: Pick<Limit, "until"> },
  reminders: readonly Reminder[],
  now: number,
): Until {
  const { until } = limit;
  if (until === null) return "unknown";
  if (until <= now) return "over";
  if (reminders.some(({ call, at }) => call === id && at === until)) return "told";
  return until - now > AHEAD_MS ? "far" : "ahead";
}

/** The end of the limit as the sentences say it: `14:00`, and with its day when that is not today. */
export const timeOfEnd = (until: number, language: Language, now: number): string =>
  momentText(until, language, now);
