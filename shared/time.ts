// The one way LEMON writes a time of day (docs/desktop.md 15.1), shared by the main process and the
// window so that every page reads the same: 24 hours in both languages, the hour and the minutes in
// two digits (`14:08`), seconds only where a log or a marker needs them (`14:08:31`), and the month
// and day before it when the moment was another day. Pure: no DOM. The time zone is the person's own.

export interface TimeOfDayOptions {
  /** Seconds too: a log line, a marker of the link, the moment a host last answered. */
  seconds?: boolean;
  /** The month and day before the time (`Dec 18, 14:08`), for a moment of another day. */
  date?: boolean;
}

/** A moment (Unix milliseconds) as a time of day in `language` (`en`, `ko`). */
export function timeOfDay(at: number, language: string, options: TimeOfDayOptions = {}): string {
  return new Intl.DateTimeFormat(language, {
    ...(options.date ? { month: "short", day: "numeric" } : {}),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(options.seconds ? { second: "2-digit" } : {}),
  }).format(at);
}
