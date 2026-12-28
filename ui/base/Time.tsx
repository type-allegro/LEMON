import { useLanguage } from "../l10n/react.ts";
import { duration, lasted, useNow } from "./now.ts";
import { names } from "./names.ts";
import "./Time.css";

export interface ElapsedProps {
  /** When it began, in milliseconds. */
  since: number;
  /** When it ended. Without it the time counts on. */
  until?: number | null;
  /** The earlier time at which it is looked at while it went on: the time counts up to it. */
  at?: number | null;
  /** The person is waited for. */
  waiting?: boolean;
}

/** How long something takes or took. */
export function Elapsed({ since, until = null, at = null, waiting = false }: ElapsedProps) {
  // What holds it may keep its last drawing, and the minutes have a word.
  useLanguage();
  const text = useNow((now) =>
    until === null
      ? duration(Math.max(0, (at ?? now) - since))
      : lasted(Math.max(0, until - since)),
  );
  return (
    <time
      className={names("ui-time", waiting && "ui-time-waiting")}
      dateTime={new Date(since).toISOString()}
    >
      {text}
    </time>
  );
}
