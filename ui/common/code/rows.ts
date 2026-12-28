// The rows a changed file is drawn with (docs/desktop.md section 12.7): in one column or side by
// side, with up to three unchanged lines above and below a change and the rest folded.
import type { ReactNode } from "react";
import type { Mark } from "../../base/index.ts";
import { marksOf, type CodeLine } from "./lines.ts";

/** Unchanged lines shown above and below a change. */
export const AROUND = 3;

export interface MarkedLine {
  line: CodeLine;
  /** What of it changed, when it took the place of one like it. */
  mark: Mark | null;
}

/** Unchanged lines that are not shown. `id` stays while the lines after them change. */
export interface Hidden {
  id: number;
  lines: number;
}

export type CodeRow =
  /** Above each shown part of the file: where it stands, and what is folded above it. */
  | { kind: "place"; key: string; text: string; hidden: Hidden | null }
  /** What is folded below the last one. */
  | { kind: "rest"; key: string; hidden: Hidden }
  | ({ kind: "line"; key: string } & MarkedLine)
  | { kind: "pair"; key: string; before: MarkedLine | null; after: MarkedLine | null };

/** A row of a file in a view: also what stands in the place of its lines. */
export type LaidRow =
  | CodeRow
  /** The texts are not there yet: about as high as the lines will be. */
  | { kind: "wait"; key: string; lines: number }
  | { kind: "note"; key: string; text: ReactNode };

interface Range {
  from: number;
  /** Behind its last line. */
  to: number;
}

/** The parts of a file that are shown while nothing was opened. */
function shownOf(lines: readonly CodeLine[], around: number): Range[] {
  const ranges: Range[] = [];
  lines.forEach(({ sign }, i) => {
    if (sign === " ") return;
    const to = Math.min(lines.length, i + 1 + around);
    const last = ranges.at(-1);
    if (last && i - around <= last.to) last.to = to;
    else ranges.push({ from: Math.max(0, i - around), to });
  });
  return ranges;
}

/** `opened`: the `id` of each fold that was opened. */
export function rowsOf(
  lines: readonly CodeLine[],
  opened: ReadonlySet<number>,
  split: boolean,
): CodeRow[] {
  const idAt = (i: number) => lines[i]!.before!;
  const parts: Range[] = [];
  let end = 0;
  for (const range of shownOf(lines, AROUND)) {
    const isOpen = range.from === end || opened.has(idAt(end));
    const last = parts.at(-1);
    if (isOpen && last) last.to = range.to;
    else parts.push(isOpen ? { from: end, to: range.to } : range);
    end = range.to;
  }
  const last = parts.at(-1);
  // Nothing changed: there is no part to show and nothing to open.
  if (!last) return [];
  if (end < lines.length && opened.has(idAt(end))) last.to = end = lines.length;

  const marked = markedOf(lines);
  const rows: CodeRow[] = [];
  let shown = 0;
  for (const { from, to } of parts) {
    const hidden = from > shown ? { id: idAt(shown), lines: from - shown } : null;
    rows.push({ kind: "place", key: `@${from}`, text: placeOf(lines, from, to), hidden });
    if (split) pairs(marked, from, to, rows);
    else
      for (let i = from; i < to; i++)
        rows.push({ kind: "line", key: keyOf(lines[i]!), ...marked[i]! });
    shown = to;
  }
  if (end < lines.length)
    rows.push({ kind: "rest", key: "rest", hidden: { id: idAt(end), lines: lines.length - end } });
  return rows;
}

/** An old line that stays has both numbers and goes by the one before. */
const keyOf = ({ before, after }: CodeLine) => (before === null ? `+${after}` : `${before}`);

/**
 * Only the changed lines with one unchanged line around them, for a small box. An empty line at the
 * edge of a part says nothing there.
 */
export function briefOf(lines: readonly CodeLine[]): (CodeLine | null)[] {
  return shownOf(lines, 1).flatMap(({ from, to }, i) => {
    const part = lines.slice(from, to);
    const isBlank = (line: CodeLine | undefined) => line?.sign === " " && line.text.trim() === "";
    if (isBlank(part[0])) part.shift();
    if (isBlank(part.at(-1))) part.pop();
    return i > 0 ? [null, ...part] : part;
  });
}

/** Where a part stands, as git writes it. */
function placeOf(lines: readonly CodeLine[], from: number, to: number): string {
  const side = (which: "before" | "after") => {
    let [first, count] = [0, 0];
    for (let i = from; i < to; i++) {
      const number = lines[i]![which];
      if (number === null) continue;
      first ||= number;
      count += 1;
    }
    return `${first},${count}`;
  };
  return `@@ -${side("before")} +${side("after")} @@`;
}

/** One removed line that a new one follows was changed: each says what of it is other. */
function markedOf(lines: readonly CodeLine[]): MarkedLine[] {
  const marked = lines.map((line): MarkedLine => ({ line, mark: null }));
  lines.forEach(({ sign, text }, i) => {
    const next = lines[i + 1];
    if (sign !== "-" || next?.sign !== "+" || lines[i - 1]?.sign === "-") return;
    [marked[i]!.mark, marked[i + 1]!.mark] = marksOf(text, next.text);
  });
  return marked;
}

/** The lines removed at a place stand beside those that were added there. */
function pairs(marked: readonly MarkedLine[], from: number, to: number, rows: CodeRow[]): void {
  let i = from;
  while (i < to) {
    const one = marked[i]!;
    if (one.line.sign === " ") {
      rows.push({ kind: "pair", key: keyOf(one.line), before: one, after: one });
      i += 1;
      continue;
    }
    const [removed, added]: [MarkedLine[], MarkedLine[]] = [[], []];
    for (; i < to && marked[i]!.line.sign !== " "; i++)
      (marked[i]!.line.sign === "-" ? removed : added).push(marked[i]!);
    for (let k = 0; k < Math.max(removed.length, added.length); k++) {
      const [before = null, after = null] = [removed[k], added[k]];
      rows.push({ kind: "pair", key: keyOf((before ?? after)!.line), before, after });
    }
  }
}

const isChanged = (row: LaidRow | undefined): boolean =>
  row?.kind === "line"
    ? row.line.sign !== " "
    : row?.kind === "pair" && row.before?.line !== row.after?.line;

/** Where each change begins, by the index of its first row. */
export const changesIn = (rows: readonly LaidRow[]): number[] =>
  rows.flatMap((row, i) => (isChanged(row) && !isChanged(rows[i - 1]) ? [i] : []));

/** The number a row has in the file as it is now, null where only the file before had it. */
export function lineAt(row: LaidRow): number | null {
  if (row.kind === "line") return row.line.after;
  return row.kind === "pair" ? (row.after?.line.after ?? null) : null;
}

/** A tab goes to the next of these columns (`tab-size` in code.css). */
const TAB = 4;
/** Letters as wide as two others: Hangul, Chinese, Japanese, pictures. */
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60]/g;

/** How many columns a line takes at most: it says how far the lines can be scrolled aside. */
export function columnsOf(text: string): number {
  const tabs = text.split("\t").length - 1;
  return text.length + tabs * (TAB - 1) + (text.match(WIDE)?.length ?? 0);
}
