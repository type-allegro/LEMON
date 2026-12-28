// One clock for every time that counts. A component is drawn again only when its own text changes.
import { useSyncExternalStore } from "react";
import { t } from "../l10n/index.ts";

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(() => listeners.forEach((one) => one()), 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}

/** Reads something from the time that passes, such as `(now) => elapsed(now - since)`. */
export const useNow = <T extends string | number | boolean>(read: (now: number) => T): T =>
  useSyncExternalStore(subscribe, () => read(Date.now()));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long something takes that goes on, as the screens say it: `now`, `4 min`, `1 h 5 min`, `2 days`. */
export function duration(ms: number): string {
  if (ms < MINUTE) return t("parts.time.now");
  if (ms < HOUR) return t("parts.time.minutes", { count: Math.floor(ms / MINUTE) });
  if (ms < DAY)
    return t("parts.time.hours", {
      hours: Math.floor(ms / HOUR),
      minutes: Math.floor((ms % HOUR) / MINUTE),
    });
  return t("parts.time.days", { count: Math.floor(ms / DAY) });
}

/** How long something took that is over. */
export const lasted = (ms: number): string => (ms < MINUTE ? t("parts.time.less") : duration(ms));
