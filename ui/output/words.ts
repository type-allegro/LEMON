// What stands above the output of a command, and the output as text (docs/inside.md section 10). Pure:
// no React, no DOM.
import type { Output } from "../../shared/app.ts";
import { clockTime } from "../kit/time.ts";
import { formatNumber, t } from "../l10n/index.ts";
import { sizeText } from "../settings/records/sizes.ts";

const SECOND = 1000;
const MINUTE = 60;

/** How long a command ran: `Ran 0.4 s`, `Ran 12 s`, `Ran 3 min 20 s`, `Ran 1 h 5 min`. */
export function tookText(ms: number): string {
  // What ran at all did not run for 0 s.
  const tenths = Math.max(1, Math.round(ms / 100)) / 10;
  if (tenths < 10)
    return t("out.took.seconds", { time: formatNumber(tenths, { maximumFractionDigits: 1 }) });
  const seconds = Math.round(ms / SECOND);
  if (seconds < MINUTE) return t("out.took.seconds", { time: seconds });
  const minutes = Math.floor(seconds / MINUTE);
  if (minutes < 60) return t("out.took.minutes", { minutes, seconds: seconds % MINUTE });
  return t("out.took.hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/* What a program says to its terminal and not to who reads it: colours and moves of the caret, titles
   and links of the window, and the other signs without a shape. */
const COMMANDS = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]/g;
const SIGNS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/** A line that was written anew, as that of a progress, is what it was last. */
const lastOf = (line: string): string => {
  let end = line.length;
  while (line[end - 1] === "\r") end -= 1;
  return line.slice(end === 0 ? 0 : line.lastIndexOf("\r", end - 1) + 1, end);
};

/** Of a command that ran when its paired computer was read last. */
export const ranAt = (away: number): string => t("farWork.running", { at: clockTime(away) });

/** The output as a terminal leaves it when its commands are done. */
export const plainOf = (text: string): string =>
  text.replace(COMMANDS, "").split("\n").map(lastOf).join("\n").replace(SIGNS, "").trimEnd();

/**
 * What is told above the output, in the order it is read. `runs`: its event has no end yet. `away`: when
 * its paired computer was read last, while that is away.
 */
export function lineOf(
  { text, before, exit, took }: Output,
  runs: boolean,
  away: number | null = null,
): string[] {
  // The record can have the result a moment before the event has its end.
  const goesOn = runs && exit === null;
  const line = [
    ...(goesOn ? [away === null ? t("out.running") : ranAt(away)] : []),
    ...(exit === null ? [] : [t("out.exit", { code: String(exit) })]),
    ...(goesOn || took === null ? [] : [tookText(took)]),
  ];
  if (text === null) return goesOn ? line : [...line, t("out.none")];
  if (before > 0) return [...line, t("out.before", { size: sizeText(before) })];
  return goesOn || plainOf(text) !== "" ? line : [...line, t("out.empty")];
}
