// The lines on the sheets of the level Code (docs/desktop.md section 12.3): those that were changed
// today, read for the sheets on screen, and those an open request would change, from its diff.
import { create } from "zustand";
import type { AppRequest } from "../../../shared/app.ts";
import { changedLines } from "../../common/asks/diff.ts";
import type { DiffHunk, DiffLine } from "../../model/diff.ts";
import { SHEET } from "./calc/sizes.ts";
import type { Change } from "./calc/types.ts";

/** What is known of the lines of a file. `failed`: they could not be read. */
export type Lines = readonly DiffHunk[] | "failed";

/** The lines that were read, by what they were read for (`linesKey`). */
export const useLines = create<ReadonlyMap<string, Lines>>(() => new Map());

/** So many files stay read. Those of a day are fewer, and a file is read again when it is needed. */
const KEPT = 400;

export function putLines(key: string, lines: Lines): void {
  const all = new Map(useLines.getState());
  all.delete(key);
  all.set(key, lines);
  for (const old of all.keys()) {
    if (all.size <= KEPT) break;
    all.delete(old);
  }
  useLines.setState(all, true);
}

/** One file in the changes of one day of a project, up to an earlier time or to now. */
export const linesKey = (
  project: string,
  { since, until }: { since: number; until: number | null },
  path: string,
): string => JSON.stringify([project, since, until, path]);

/** As many empty lines as a change will take about, so that the sheets move little when it comes. */
export function blankLines({ added, removed }: Pick<Change, "added" | "removed">): DiffHunk[] {
  const count = Math.min(SHEET.lines, added + removed + 4);
  const lines = Array.from({ length: count }, (_, i): DiffLine => ({
    type: "ctx",
    line: i + 1,
    text: "",
  }));
  return [{ start: 1, end: count, lines }];
}

const PLACE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/gm;
/** What `changedLines` puts between two places of a file. */
const isGap = ({ sign, text }: { sign: string; text: string }) => sign === " " && text === "⋯";

/** The places of a diff by file, with the numbers its lines have afterwards; 0 where it has none. */
export function hunksOf(diff: string, files: readonly { path: string }[]): Map<string, DiffHunk[]> {
  const starts = [...diff.matchAll(PLACE)].map((match) => Number(match[1]));
  const out = new Map<string, DiffHunk[]>();
  let place = 0;
  for (const { path, lines } of changedLines(diff, files)) {
    const hunks: DiffHunk[] = [];
    let hunk: DiffHunk | null = null;
    for (const line of lines) {
      if (hunk && isGap(line)) {
        hunk = null;
        continue;
      }
      if (!hunk) {
        const start = starts[place++] ?? 0;
        hunk = { start, end: start - 1, lines: [] };
        hunks.push(hunk);
      }
      const isRemoved = line.sign === "-";
      hunk.lines.push({
        type: line.sign === "+" ? "add" : isRemoved ? "del" : "ctx",
        line: hunk.start === 0 ? 0 : hunk.end + 1,
        text: line.text,
      });
      if (!isRemoved) hunk.end++;
    }
    out.set(path, hunks);
  }
  return out;
}

/** The lines the open requests would change, by file. */
export function askedLines(requests: readonly AppRequest[]): Map<string, DiffHunk[]> {
  const out = new Map<string, DiffHunk[]>();
  for (const { state, detail } of requests) {
    if (state !== "open" || detail.kind !== "tool" || !detail.diff) continue;
    for (const [path, hunks] of hunksOf(detail.diff, detail.files)) {
      if (hunks.length > 0 && !out.has(path)) out.set(path, hunks);
    }
  }
  return out;
}
