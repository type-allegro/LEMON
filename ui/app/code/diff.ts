/** One line of a line diff. `before` and `after` are 1-based line numbers, or null where the line does not exist. */
export interface DiffLine {
  op: "same" | "add" | "remove";
  text: string;
  before: number | null;
  after: number | null;
}

/** Above this many table cells the middle of the two texts is shown as removed, then added. */
export const diffCellLimit = 25_000_000;

/** Splits text into lines. Empty text has no lines, and one final line break does not add an empty line. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r\n|\r|\n/);
  if (/(\r\n|\r|\n)$/.test(text)) lines.pop();
  return lines;
}

/**
 * A line diff by longest common subsequence. Common lines at the start and the end are skipped
 * first, so identical or nearly identical files cost almost nothing. Inside a changed region the
 * removed lines come before the added ones. Pure, and it needs no dependency.
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const out: DiffLine[] = [];
  const same = (i: number, j: number) =>
    out.push({ op: "same", text: a[i]!, before: i + 1, after: j + 1 });
  for (let i = 0; i < start; i += 1) same(i, i);

  const n = endA - start;
  const m = endB - start;
  const removed = (i: number) => ({
    op: "remove" as const,
    text: a[i]!,
    before: i + 1,
    after: null,
  });
  const added = (j: number) => ({ op: "add" as const, text: b[j]!, before: null, after: j + 1 });
  if (n === 0 || m === 0 || (n + 1) * (m + 1) > diffCellLimit) {
    for (let i = start; i < endA; i += 1) out.push(removed(i));
    for (let j = start; j < endB; j += 1) out.push(added(j));
  } else {
    // lcs[i][j] is the length of the longest common subsequence of a[start+i..] and b[start+j..].
    const width = m + 1;
    const lcs = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        lcs[i * width + j] =
          a[start + i] === b[start + j]
            ? lcs[(i + 1) * width + j + 1]! + 1
            : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        same(start + i, start + j);
        i += 1;
        j += 1;
      } else if (j < m && (i === n || lcs[i * width + j + 1]! > lcs[(i + 1) * width + j]!)) {
        // Prefer removing first: only add when adding keeps strictly more lines in common.
        out.push(added(start + j));
        j += 1;
      } else {
        out.push(removed(start + i));
        i += 1;
      }
    }
  }
  for (let k = 0; k < a.length - endA; k += 1) same(endA + k, endB + k);
  return out;
}

/** How many lines a diff adds and removes. */
export function diffStats(lines: readonly DiffLine[]) {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.op === "add") added += 1;
    else if (line.op === "remove") removed += 1;
  }
  return { added, removed };
}

/** The diff as text: "+ ", "- " or two spaces in front of every line. */
export function unifiedText(lines: readonly DiffLine[]): string {
  const mark = { add: "+ ", remove: "- ", same: "  " } as const;
  return lines.map((line) => mark[line.op] + line.text).join("\n");
}
