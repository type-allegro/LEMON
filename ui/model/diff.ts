// The difference between two texts of a file, line by line (docs/desktop.md section 12.7): all lines
// for the code of a change, and the changed ones with a few around them for the map. A part of a few
// hundred lines is compared exactly. A longer one is first cut at the lines that both texts have
// exactly once, so that two changes far apart in a very large file stay two.

export interface DiffLine {
  type: "ctx" | "add" | "del";
  line: number;
  text: string;
}

export interface DiffHunk {
  start: number;
  end: number;
  lines: DiffLine[];
}

/** A line of either text, with its number in each that has it. */
export interface Compared {
  type: DiffLine["type"];
  text: string;
  before: number | null;
  after: number | null;
}

const CONTEXT = 2;
/** So many pairs of lines are compared exactly. */
const EXACT = 400_000;

/** The lines of a text without their ends. */
export function linesOf(text: string): string[] {
  if (text === "") return [];
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Every line of both texts in the order in which they are read. */
export function compareLines(before: string, after: string): Compared[] {
  const [a, b] = [linesOf(before), linesOf(after)];
  const out: Compared[] = [];
  compare(a, b, { a: 0, aEnd: a.length, b: 0, bEnd: b.length }, out);
  return out;
}

/** A part of both texts: from `a` to `aEnd` of the lines before, from `b` to `bEnd` of those after. */
interface Part {
  a: number;
  aEnd: number;
  b: number;
  bEnd: number;
}

const same = (text: string, i: number, j: number): Compared => ({
  ...{ type: "ctx", text, before: i + 1, after: j + 1 },
});

function compare(a: readonly string[], b: readonly string[], part: Part, out: Compared[]): void {
  let { a: i, aEnd, b: j, bEnd } = part;
  while (i < aEnd && j < bEnd && a[i] === b[j]) out.push(same(a[i]!, i++, j++));
  while (aEnd > i && bEnd > j && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
  }
  const middle = { a: i, aEnd, b: j, bEnd };
  if ((aEnd - i) * (bEnd - j) <= EXACT) exactly(a, b, middle, out);
  else {
    const cuts = cutsOf(a, b, middle);
    if (cuts.length === 0) replaced(a, b, middle, out);
    else
      for (const [nextA, nextB] of [...cuts, [aEnd, bEnd] as const]) {
        compare(a, b, { a: i, aEnd: nextA, b: j, bEnd: nextB }, out);
        [i, j] = [nextA, nextB];
      }
  }
  for (let k = 0; aEnd + k < part.aEnd; k++) out.push(same(a[aEnd + k]!, aEnd + k, bEnd + k));
}

/** The lines both parts have exactly once, as many as stand in the same order in both. */
function cutsOf(
  a: readonly string[],
  b: readonly string[],
  { a: from, aEnd, b: to, bEnd }: Part,
): [number, number][] {
  const places = (lines: readonly string[], start: number, end: number) => {
    const found = new Map<string, number>();
    for (let i = start; i < end; i++) found.set(lines[i]!, found.has(lines[i]!) ? -1 : i);
    return found;
  };
  const later = places(b, to, bEnd);
  const pairs: { a: number; b: number; before: number }[] = [];
  for (const [text, i] of places(a, from, aEnd)) {
    const j = later.get(text) ?? -1;
    if (i >= 0 && j >= 0) pairs.push({ a: i, b: j, before: -1 });
  }
  pairs.sort((x, y) => x.a - y.a);
  // The longest row of them that goes up in both: `ends[n]` is the lowest end of a row of n + 1.
  const ends: number[] = [];
  pairs.forEach((pair, at) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]!]!.b < pair.b) low = middle + 1;
      else high = middle;
    }
    pair.before = ends[low - 1] ?? -1;
    ends[low] = at;
  });
  const cuts: [number, number][] = [];
  for (let at = ends.at(-1) ?? -1; at >= 0; at = pairs[at]!.before)
    cuts.push([pairs[at]!.a, pairs[at]!.b]);
  return cuts.reverse();
}

/** All lines of the first part went and all of the second came. */
function replaced(a: readonly string[], b: readonly string[], part: Part, out: Compared[]): void {
  for (let i = part.a; i < part.aEnd; i++)
    out.push({ type: "del", text: a[i]!, before: i + 1, after: null });
  for (let j = part.b; j < part.bEnd; j++)
    out.push({ type: "add", text: b[j]!, before: null, after: j + 1 });
}

/** As many lines as possible stay: the longest row of them that both parts have in the same order. */
function exactly(a: readonly string[], b: readonly string[], part: Part, out: Compared[]): void {
  const { a: from, b: to } = part;
  const [m, n] = [part.aEnd - from, part.bEnd - to];
  const cols = n + 1;
  /** How many lines can stay of what follows line `i` of the one and line `j` of the other. */
  const kept = new Uint32Array((m + 1) * cols);
  const at = (i: number, j: number) => kept[i * cols + j]!;
  for (let i = m - 1; i >= 0; i--)
    for (let j = n - 1; j >= 0; j--)
      kept[i * cols + j] =
        a[from + i] === b[to + j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  let [i, j] = [0, 0];
  while (i < m || j < n) {
    const [before, after] = [from + i, to + j];
    if (i < m && j < n && a[before] === b[after]) {
      out.push(same(a[before]!, before, after));
      i += 1;
      j += 1;
    } else if (i < m && (j >= n || at(i + 1, j) >= at(i, j + 1))) {
      out.push({ type: "del", text: a[before]!, before: before + 1, after: null });
      i += 1;
    } else {
      out.push({ type: "add", text: b[after]!, before: null, after: after + 1 });
      j += 1;
    }
  }
}

/** The changed lines from `before` to `after`, with 2 lines around each changed block. */
export function diffHunks(before: string, after: string): DiffHunk[] {
  const all = compareLines(before, after);
  const ranges: [number, number][] = [];
  all.forEach(({ type }, at) => {
    if (type === "ctx") return;
    const start = Math.max(0, at - CONTEXT);
    const end = Math.min(all.length - 1, at + CONTEXT);
    const last = ranges.at(-1);
    if (last && start <= last[1] + 1) last[1] = end;
    else ranges.push([start, end]);
  });
  return ranges.map(([from, to]) => {
    const lines = all
      .slice(from, to + 1)
      .map(({ type, text, before: was, after: is }): DiffLine => ({
        ...{ type, text, line: (type === "del" ? was : is)! },
      }));
    const start = lines[0]!.line;
    return { start, end: Math.max(start, lines.at(-1)!.line), lines };
  });
}
