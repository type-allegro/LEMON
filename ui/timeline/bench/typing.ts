// The text of a file in a field of the browser and back (docs/inside.md section 10). A field has one
// kind of line end, and a file may have another one or several: a line nobody touched keeps its own.
import { compareLines } from "../../model/diff.ts";

const ENDS = /\r\n?|\n/g;

/** The text as a field has it: every line ends with `\n`. */
export const inField = (text: string): string => text.replace(ENDS, "\n");

/** What most of them are, the first of two that are as many. */
function mostOf<T>(all: readonly T[]): T | undefined {
  const counts = new Map<T, number>();
  for (const one of all) counts.set(one, (counts.get(one) ?? 0) + 1);
  return [...counts].reduce<[T, number] | undefined>(
    (most, one) => (most && most[1] >= one[1] ? most : one),
    undefined,
  )?.[0];
}

/** What was typed, with the line ends of the file it was read from. A new line has the usual one. */
export function inFile(read: string, typed: string): string {
  const ends = read.match(ENDS) ?? [];
  const usual = mostOf(ends) ?? "\n";
  if (ends.every((end) => end === usual)) return typed.replaceAll("\n", usual);
  const own = new Map<number, string>();
  for (const { before, after } of compareLines(inField(read), typed)) {
    const end = before === null ? undefined : ends[before - 1];
    if (after !== null && end !== undefined) own.set(after, end);
  }
  const lines = typed.split("\n");
  const last = lines.length - 1;
  return lines.map((line, i) => (i === last ? line : line + (own.get(i + 1) ?? usual))).join("");
}

/** What the Tab key writes: a tab, or as many spaces as a level of this file has. */
export function indentOf(text: string): string {
  let tabs = 0;
  let before = 0;
  const steps: number[] = [];
  for (const [, start = ""] of text.matchAll(/^([\t ]*)[^\s]/gm)) {
    if (start.startsWith("\t")) tabs += 1;
    const step = Math.abs(start.length - before);
    // One space more is the star of a comment and no level.
    if (step > 1 && !start.includes("\t")) steps.push(step);
    before = start.length;
  }
  const step = mostOf(steps.toSorted((a, b) => a - b));
  return step === undefined || tabs > steps.length ? "\t" : " ".repeat(step);
}

/** The lines a field shows: after a last line end there is one more, for the caret can go there. */
export function countLines(text: string): number {
  let count = 1;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) count += 1;
  return count;
}

/** Where a line begins, counted from 1. Past the end it is the last one. */
export function startOf(text: string, line: number): number {
  let start = 0;
  for (let left = line; left > 1; left -= 1) {
    const end = text.indexOf("\n", start);
    if (end < 0) break;
    start = end + 1;
  }
  return start;
}
