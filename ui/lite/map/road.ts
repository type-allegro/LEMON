// The way through a plan (docs/desktop.md 11.3 and 11.4): which column a stop stands in, which row it
// keeps, and how a line gets from one to the next without crossing a block. A stop is a step, or a
// feature seen from afar. Stops are numbers here, in the plan's order.
import { clamp } from "./shape.ts";
import type { Point, Row } from "./shape.ts";

export interface Way {
  /** One more than the largest column of the stops before it. */
  column: number[];
  columns: number;
  /** The stops directly before each. One that is reached through another as well is left out. */
  before: number[][];
  next: number[][];
}

/** A stop on a circle of unplaced ones: the first of it in the plan's order. */
function onCircle(after: readonly (readonly number[])[], placed: Uint8Array): number {
  let at = placed.indexOf(0);
  const seen = new Set<number>();
  while (!seen.has(at)) {
    seen.add(at);
    at = after[at]!.find((p) => !placed[p])!;
  }
  let first = at;
  for (let p = after[at]!.find((q) => !placed[q])!; p !== at;) {
    first = Math.min(first, p);
    p = after[p]!.find((q) => !placed[q])!;
  }
  return first;
}

/**
 * The columns. Steps cannot come before themselves (8.3), but features can through their steps: such
 * a circle opens at its first feature.
 */
export function way(links: readonly (readonly number[])[]): Way {
  const count = links.length;
  // In the plan's order, whatever order the agent named them in: a stop continues the first of them.
  const after = links.map((list, k) =>
    [...new Set(list)].filter((p) => p !== k).sort((a, b) => a - b),
  );
  const children: number[][] = after.map(() => []);
  after.forEach((list, k) => list.forEach((p) => children[p]!.push(k)));
  const open = after.map((list) => list.length);
  const placed = new Uint8Array(count);
  const queue: number[] = [];
  open.forEach((n, k) => n === 0 && queue.push(k));

  // Which stops come before each, directly or not, one bit for each.
  const words = Math.ceil(count / 32);
  const earlier = new Uint32Array(count * words);
  const column = new Array<number>(count).fill(0);
  const before: number[][] = after.map(() => []);
  let columns = 0;
  for (let head = 0, left = count; left > 0;) {
    if (head === queue.length) queue.push(onCircle(after, placed));
    const k = queue[head++]!;
    if (placed[k]) continue;
    const known = after[k]!.filter((p) => placed[p]);
    placed[k] = 1;
    left--;
    for (const p of known) {
      column[k] = Math.max(column[k]!, column[p]! + 1);
      for (let w = 0; w < words; w++) earlier[k * words + w]! |= earlier[p * words + w]!;
    }
    // A line says what comes directly before. A stop that already comes before another one of the
    // list has its line there; a second one would run past that block and say nothing new.
    before[k] = known.filter((p) => !(earlier[k * words + (p >> 5)]! & (1 << (p & 31))));
    for (const p of known) earlier[k * words + (p >> 5)]! |= 1 << (p & 31);
    columns = Math.max(columns, column[k]! + 1);
    for (const c of children[k]!) if (--open[c]! === 0) queue.push(c);
  }
  const next: number[][] = after.map(() => []);
  before.forEach((list, k) => list.forEach((p) => next[p]!.push(k)));
  return { column, columns, before, next };
}

/** Stops that follow each other on one row, and the part of the row their lines need. */
export interface Strand {
  stops: number[];
  /** The stops of the same group it begins at; none when it begins at the trunk or another group. */
  from: number[];
  /** It stands in the middle between the rows that meet at its first stop. */
  middle: boolean;
  /** In halves of a column: 2c is the column c, 2c + 1 the gap behind it. */
  start: number;
  end: number;
  /** The row its stops had in the layout before. */
  kept: Row | undefined;
  row: Row;
}

export interface Bed {
  strands: Strand[];
  /** For each row whether it branches off a stop (true), begins apart (false), or is empty (null). */
  rows: (boolean | null)[];
}

const NOWHERE: Row = { lo: -1, hi: -1 };
const same = (a: Row | undefined, b: Row | undefined): boolean =>
  a !== undefined && b !== undefined && a.lo === b.lo && a.hi === b.hi;

/**
 * The rows of one group, by section 11.3: a stop continues the row of the one before it, a second
 * branch goes below, and where branches meet that began apart the way goes on in the middle.
 * `kept` holds the rows of the layout before. They go first, so nothing changes its row while the
 * group exists (11.6).
 */
export function bed(
  { column, before, next }: Way,
  group: readonly number[],
  g: number,
  members: readonly number[],
  kept: (k: number) => Row | undefined,
  middles: boolean,
): Bed {
  const inside = (k: number): boolean => group[k] === g;
  const own = new Map(members.map((k) => [k, before[k]!.filter(inside)]));
  const after = new Map(members.map((k) => [k, next[k]!.filter(inside)]));
  const sequence = [...members].sort((a, b) => column[a]! - column[b]! || a - b);

  // The beginnings each stop comes from. Branches that share none of them began apart.
  const roots = new Map<number, ReadonlySet<number>>();
  for (const k of sequence) {
    const list = own.get(k)!;
    if (list.length === 0) roots.set(k, new Set([k]));
    else if (list.length === 1) roots.set(k, roots.get(list[0]!)!);
    else roots.set(k, new Set(list.flatMap((p) => [...roots.get(p)!])));
  }
  const apart = (list: readonly number[]): boolean => {
    const [first, ...rest] = list.map((p) => roots.get(p)!);
    return ![...first!].some((root) => rest.every((set) => set.has(root)));
  };

  const strands: Strand[] = [];
  const strandOf = new Map<number, Strand>();
  const heir = new Set<number>();
  const join = (strand: Strand, k: number): void => {
    const row = kept(k);
    if (!strand.middle && row?.lo === row?.hi) strand.kept ??= row;
    strand.stops.push(k);
    strandOf.set(k, strand);
  };
  const begin = (k: number, middle: boolean): void => {
    const strand = {
      ...{ stops: [], from: own.get(k)!, middle, start: 0, end: 0 },
      ...{ kept: undefined, row: NOWHERE },
    };
    strands.push(strand);
    join(strand, k);
  };
  /**
   * Branches met at it in the middle before, and still do: then a new branch does not take one of
   * the rows that lead there.
   */
  const stays = (k: number): boolean => {
    const row = kept(k);
    const list = own.get(k)!;
    if (!middles || row === undefined || row.lo === row.hi || list.length < 2) return false;
    return !list.some((p) => same(kept(p), row)) && apart(list);
  };
  for (const k of sequence) {
    const list = own.get(k)!;
    const row = kept(k);
    const alone = row !== undefined && row.lo === row.hi;
    // A stop that had a row of its own keeps it when another branch comes to meet it.
    const meets = list.length > 1 && list.every((p) => after.get(p)!.length === 1);
    if (stays(k) || (middles && !alone && meets && apart(list))) {
      begin(k, true);
      continue;
    }
    // The row of a stop belongs to the one that already stood behind it there. A new stop between
    // the two passes the row on.
    const continues = list.find((p) => {
      if (heir.has(p)) return false;
      const there = strandOf.get(p)!.kept ?? kept(p);
      if (same(there, row)) return true;
      if (alone && there !== undefined && there.lo === there.hi) return false;
      return !after
        .get(p)!
        .some((other) => other !== k && (same(kept(other), there) || stays(other)));
    });
    if (continues === undefined) begin(k, false);
    else {
      heir.add(continues);
      join(strandOf.get(continues)!, k);
    }
  }

  const columnsOf = (list: readonly number[]): number[] => list.map((p) => column[p]!);
  const measure = (strand: Strand): void => {
    const first = strand.stops[0]!;
    const last = strand.stops.at(-1)!;
    // Where rows meet each brings its own line, and the row begins with the block. A branch needs it
    // from the gap where it leaves; one that begins in another group from the column where the line
    // comes down; one from the trunk from the beginning.
    const met = strand.from.length > 1 && strand.from.every((p) => after.get(p)!.length === 1);
    if (strand.middle || met) strand.start = 2 * column[first]!;
    else if (strand.from.length > 0) strand.start = 2 * Math.min(...columnsOf(strand.from)) + 1;
    else if (before[first]!.length > 0) strand.start = 2 * Math.min(...columnsOf(before[first]!));
    // An end needs it as far as the goal, a branch that joins again as far as the gap where it does.
    if (next[last]!.length === 0) strand.end = Infinity;
    else if (after.get(last)!.length > 0)
      strand.end = 2 * Math.max(...columnsOf(after.get(last)!)) - 1;
    else strand.end = 2 * column[last]! + 1;
  };
  strands.forEach(measure);

  // New stops at the end of a kept row leave it when another stop already stands further on there.
  const settled = (strand: Strand): number =>
    strand.stops.findLastIndex((k) => same(kept(k), strand.kept));
  for (const strand of strands.filter((s) => s.kept)) {
    const known = settled(strand) + 1;
    const inTheWay = strands.some(
      (other) =>
        other !== strand &&
        same(other.kept, strand.kept) &&
        other.start <= strand.end &&
        strand.start <= 2 * column[other.stops[settled(other)]!]!,
    );
    if (known === strand.stops.length || !inTheWay) continue;
    const [first, ...rest] = strand.stops.splice(known);
    begin(first!, false);
    rest.forEach((k) => join(strandOf.get(first!)!, k));
    measure(strand);
    measure(strandOf.get(first!)!);
  }

  const taken: Strand[][] = [];
  const isFree = (row: number, strand: Strand): boolean =>
    (taken[row] ?? []).every((other) => other.end < strand.start || strand.end < other.start);
  const isClear = ({ lo, hi }: Row, strand: Strand): boolean => {
    for (let row = lo; row <= hi; row++) if (row < 0 || !isFree(row, strand)) return false;
    return true;
  };
  const put = (strand: Strand, lo: number, hi: number): void => {
    strand.row = { lo, hi };
    for (let row = lo; row <= hi; row++) (taken[row] ??= []).push(strand);
  };
  const below = (strand: Strand, from: number): void => {
    let row = from;
    while (!isFree(row, strand)) row++;
    put(strand, row, row);
  };

  /** The rows that meet at a strand in the middle, when all of them are free from there on. */
  const outer = (strand: Strand): Row | null => {
    const rows = strand.from.map((p) => strandOf.get(p)!.row);
    const lo = Math.min(...rows.map((r) => r.lo));
    const hi = Math.max(...rows.map((r) => r.hi));
    return isClear({ lo, hi }, strand) ? { lo, hi } : null;
  };

  // What had its row comes first, then what is new, in the order of the plan.
  for (const strand of strands)
    if (strand.kept && isFree(strand.kept.lo, strand)) put(strand, strand.kept.lo, strand.kept.lo);
  for (const strand of strands) {
    const row = strand.middle ? outer(strand) : null;
    if (row && same(row, kept(strand.stops[0]!))) put(strand, row.lo, row.hi);
  }
  const visited = new Set<Strand>();
  const visit = (strand: Strand, from: number): void => {
    visited.add(strand);
    if (strand.row === NOWHERE) {
      // Without room in the middle it goes on behind the first of the rows that meet, if it can.
      const first = strand.from.length ? strandOf.get(strand.from[0]!)!.row : NOWHERE;
      const row = strand.middle ? (outer(strand) ?? (isClear(first, strand) ? first : null)) : null;
      if (row) put(strand, row.lo, row.hi);
      else below(strand, strand.middle ? first.lo : from);
      strand.middle = strand.row.lo !== strand.row.hi;
    }
    // The last branch comes first below its row: so the others pass behind its beginning instead of
    // through its line. Branches of one stop keep the plan's order.
    for (const stop of [...strand.stops].reverse())
      for (const child of after.get(stop)!) {
        const branch = strandOf.get(child)!;
        if (branch.stops[0] !== child || visited.has(branch)) continue;
        const parents = branch.from.map((p) => strandOf.get(p)!);
        if (parents.every((parent) => visited.has(parent))) visit(branch, parents[0]!.row.hi + 1);
      }
  };
  let from = 0;
  const beginnings = strands.filter((strand) => strand.from.length === 0);
  for (const strand of beginnings.sort((a, b) => a.stops[0]! - b.stops[0]!)) {
    visit(strand, from);
    from = strand.row.hi + 1;
  }

  // The strand that comes first on a row says how it began.
  const rows: (boolean | null)[] = [];
  for (let row = 0; row < taken.length; row++) {
    const list = (taken[row] ?? []).filter((strand) => !strand.middle);
    const first = list.reduce<Strand | null>((a, b) => (a && a.start <= b.start ? a : b), null);
    rows.push(first && first.from.length > 0);
  }
  return { strands, rows };
}

/** A part of a column where no line may pass: a block, a heading or a reason. */
export interface Solid {
  top: number;
  bottom: number;
}

/** What the lines run over. */
export interface Ground {
  /** By column, from top to bottom. */
  solids: readonly (readonly Solid[])[];
  /** The left edge of a column, and the width of its blocks. */
  left: (column: number) => number;
  width: number;
  /** How far from a block a line turns. */
  turn: number;
  /** The upper end of the place for lines. */
  top: number;
}

/** A block as the beginning or the end of a line. */
export interface Stand {
  column: number;
  /** The height its lines leave and join at. */
  y: number;
  top: number;
  bottom: number;
}

/** Where a line leaves its row: at the middle of the block's lower or upper edge, or in a gap. */
export type Turn = "edge" | "behind" | "ahead";

/** The room a line keeps from what it passes, and wants where there is more. */
const CLEAR = 4;
const TIGHT = 8;
const WIDE = 20;

const crossed = (solids: readonly Solid[], top: number, bottom: number, but?: Stand): boolean =>
  solids.some(
    (s) =>
      s.top - CLEAR < bottom &&
      s.bottom + CLEAR > top &&
      !(but && s.top === but.top && s.bottom === but.bottom),
  );

/** The free height nearest to the end of the line, for a way past the blocks between. */
function passage(ground: Ground, from: Stand, to: Stand): number {
  const solids = ground.solids
    .slice(from.column + 1, to.column)
    .flat()
    .sort((a, b) => a.top - b.top);
  let best = NaN;
  let cost = Infinity;
  let low = ground.top;
  const offer = (top: number, bottom: number): void => {
    const room = bottom - top;
    if (room < 2 * TIGHT) return;
    const pad = Math.min(WIDE, room / 2);
    const y = clamp(to.y, top + pad, bottom - pad);
    const way = Math.abs(y - to.y) + Math.abs(y - from.y);
    if (way < cost) [best, cost] = [y, way];
  };
  for (const solid of solids) {
    offer(low, solid.top);
    low = Math.max(low, solid.bottom);
  }
  offer(low, Infinity);
  return best;
}

/**
 * The line from one block to another: straight on one row, else with the first of `turns` that meets
 * nothing. When none is free it leaves in the gap behind the block, passes between the blocks where
 * that is nearest, and joins in the gap ahead.
 */
export function road(ground: Ground, from: Stand, to: Stand, turns: readonly Turn[]): Point[] {
  const x1 = ground.left(from.column) + ground.width;
  const x2 = ground.left(to.column);
  const clear = (y: number): boolean => {
    for (let c = from.column + 1; c < to.column; c++)
      if (crossed(ground.solids[c]!, y, y)) return false;
    return true;
  };
  const start = { x: x1, y: from.y };
  const end = { x: x2, y: to.y };
  if (from.y === to.y && clear(to.y)) return [start, end];
  const upright = (x: number): Point[] => [start, { x, y: from.y }, { x, y: to.y }, end];
  for (const turn of from.y === to.y ? [] : turns) {
    if (turn === "edge") {
      const x = x1 - ground.width / 2;
      const y = to.y > from.y ? from.bottom : from.top;
      const [top, bottom] = [Math.min(y, to.y), Math.max(y, to.y)];
      if (!crossed(ground.solids[from.column]!, top, bottom, from) && clear(to.y))
        return [{ x, y }, { x, y: to.y }, end];
    } else if (clear(turn === "behind" ? to.y : from.y))
      return upright(turn === "behind" ? x1 + ground.turn : x2 - ground.turn);
  }
  const y = passage(ground, from, to);
  const [a, b] = [x1 + ground.turn, x2 - ground.turn];
  return [start, { x: a, y: from.y }, { x: a, y }, { x: b, y }, { x: b, y: to.y }, end];
}
