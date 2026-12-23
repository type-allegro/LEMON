// The one way LEMON writes a time of day (docs/extension.md section 6.13), shared by the extension
// and the webviews so that every page reads the same: the hour as a plain number in the 12 or 24
// hour clock of the display language (`2:08 PM`, `오후 2:08`), the minutes in two digits, seconds
// only where a log or a marker needs them (`2:08:31 PM`), and the month and day before it when the
// moment was another day. Pure: no VS Code, no DOM. The time zone is the person's own.

export interface TimeOfDayOptions {
  /** Seconds too: a log line, a marker of the link, the moment a host last answered. */
  seconds?: boolean;
  /** The month and day before the time (`Dec 18, 2:08 PM`), for a moment of another day. */
  date?: boolean;
}

/** A moment (Unix milliseconds) as a time of day in `language` (`en`, `ko`). */
export function timeOfDay(at: number, language: string, options: TimeOfDayOptions = {}): string {
  return new Intl.DateTimeFormat(language, {
    ...(options.date ? { month: "short", day: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
    ...(options.seconds ? { second: "2-digit" } : {}),
  }).format(at);
}
