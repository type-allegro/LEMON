// How the map changes and follows the work (docs/desktop.md 11.6).
import type { Block, Box, Heading, Layout, Line, Point, ReasonLine } from "./shape.ts";
import { clamp } from "./shape.ts";

/** How long a change takes. With reduced motion everything stands at once: `t` is 1. */
export const MOVE_MS = 240;
/** After the person moved the map it does not follow for this long. */
export const HANDS_OFF_MS = 30_000;
/** What stays free around a block the map followed. */
const MARGIN = 20;

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const between = (a: Box, b: Box, t: number): Box => ({
  x: mix(a.x, b.x, t),
  y: mix(a.y, b.y, t),
  width: mix(a.width, b.width, t),
  height: mix(a.height, b.height, t),
});

/** Pairs what is in both, and fades what comes in and what goes out at its place. */
function pair<T extends Box & { shown: number }>(
  before: readonly T[],
  after: readonly T[],
  key: (item: T) => string,
  t: number,
): T[] {
  const old = new Map(before.map((item) => [key(item), item]));
  const list = after.map((item) => {
    const from = old.get(key(item));
    old.delete(key(item));
    if (!from) return { ...item, shown: item.shown * t };
    return { ...item, ...between(from, item, t), shown: mix(from.shown, item.shown, t) };
  });
  // What goes lies under what stays.
  return [...[...old.values()].map((item) => ({ ...item, shown: item.shown * (1 - t) })), ...list];
}

/**
 * Every line of a map has at most this shape: across, up or down, across, up or down, across. With
 * both lines in it their corners move in straight ways and every piece stays level or upright.
 */
interface Bends {
  start: Point;
  /** The first upright piece, the height between the two, and the second upright piece. */
  a: number;
  y: number;
  b: number;
  end: Point;
}

function bends(points: readonly Point[]): Bends | null {
  const start = points[0]!;
  const end = points.at(-1)!;
  const upright = points.flatMap((p, i) => {
    const q = points[i + 1];
    return q && p.x === q.x && p.y !== q.y ? [{ x: p.x, y: q.y }] : [];
  });
  const [first, second] = upright;
  if (!first) return null;
  return { start, a: first.x, y: first.y, b: second?.x ?? first.x, end };
}

/** A straight line bends where the other one does, without leaving its height. */
const straight = (points: readonly Point[], other: Bends | null): Bends => {
  const start = points[0]!;
  const end = points.at(-1)!;
  const at = (x: number | undefined): number => clamp(x ?? end.x, start.x, end.x);
  return { start, a: at(other?.a), y: start.y, b: at(other?.b), end };
};

/** Without the points that lie on the way between their neighbours. */
function plain(points: readonly Point[]): Point[] {
  const list: Point[] = [];
  for (const p of points) {
    const q = list.at(-1);
    if (q && q.x === p.x && q.y === p.y) continue;
    const o = list.at(-2);
    if (o && q && ((o.x === q.x && q.x === p.x) || (o.y === q.y && q.y === p.y))) list.pop();
    list.push(p);
  }
  return list;
}

function bend(before: readonly Point[], after: readonly Point[], t: number): Point[] {
  const [p, q] = [bends(before), bends(after)];
  const [from, to] = [p ?? straight(before, q), q ?? straight(after, p)];
  const start = { x: mix(from.start.x, to.start.x, t), y: mix(from.start.y, to.start.y, t) };
  const end = { x: mix(from.end.x, to.end.x, t), y: mix(from.end.y, to.end.y, t) };
  const [a, y, b] = [mix(from.a, to.a, t), mix(from.y, to.y, t), mix(from.b, to.b, t)];
  return plain([start, { x: a, y: start.y }, { x: a, y }, { x: b, y }, { x: b, y: end.y }, end]);
}

const wayOf = (line: Line): string => (line.from ?? "") + ">" + (line.to ?? "");

/** How far the block at an end of a line is from where it stands in the line's own layout. */
type Shift = (id: string | null, end: Point) => Point;

/** A line that is only in one layout stays at its blocks while they move. */
function carried(line: Line, shift: Shift): Point[] {
  const { start, a, y, b, end } = bends(line.points) ?? straight(line.points, null);
  // The trunk stands still.
  const from = line.from === null ? { x: 0, y: 0 } : shift(line.from, start);
  const to = shift(line.to, end);
  const near = { x: start.x + from.x, y: start.y + from.y };
  const goal = { x: end.x + to.x, y: end.y + to.y };
  // The height between the two belongs to the end when the line has only one upright piece.
  const level = y === end.y ? goal.y : y + from.y;
  return plain([
    near,
    { x: a + from.x, y: near.y },
    { x: a + from.x, y: level },
    { x: b + (b === a ? from.x : to.x), y: level },
    { x: b + (b === a ? from.x : to.x), y: goal.y },
    goal,
  ]);
}

/**
 * How far a point at the edge of a box goes with it. The row of a block is in its middle, which does
 * not move when only the height changes; a line at the lower or upper edge goes with the edge.
 */
function along(box: Box, other: Box, { y }: Point): Point {
  const top = other.y - box.y;
  const bottom = other.y + other.height - box.y - box.height;
  const dy = y === box.y ? top : y === box.y + box.height ? bottom : (top + bottom) / 2;
  return { x: other.x - box.x, y: dy };
}

/**
 * The map between two layouts, `t` from 0 to 1 of `MOVE_MS`. What is in both moves there, what is
 * new appears where it stands, and what is gone fades at its place. The answer is a layout itself, so
 * a change that comes meanwhile starts from it. Two maps of different kinds have nothing in common.
 */
export function move(before: Layout, after: Layout, t: number): Layout {
  if (t >= 1) return after;
  // Quick at first, then slower: the same for everything, so that blocks and lines stay together.
  const e = 1 - (1 - clamp(t, 0, 1)) ** 3;
  const old: Layout =
    before.kind === after.kind
      ? before
      : { ...after, scale: before.scale, blocks: [], headings: [], reasons: [], lines: [] };

  const filled = new Map(old.blocks.map((block) => [block.id, block.share]));
  const blocks = pair<Block>(old.blocks, after.blocks, (block) => block.id, e).map((block) => ({
    ...block,
    share: mix(filled.get(block.id) ?? block.share, block.share, e),
  }));
  const places = (layout: Layout): Map<string | null, Box> => {
    const map = new Map<string | null, Box>(layout.blocks.map((block) => [block.id, block]));
    if (layout.goal) map.set(null, layout.goal);
    return map;
  };
  const [was, is] = [places(old), places(after)];
  const shift =
    (own: Map<string | null, Box>, others: Map<string | null, Box>, by: number): Shift =>
    (id, end) => {
      const [box, other] = [own.get(id), others.get(id)];
      if (!box || !other) return { x: 0, y: 0 };
      const { x, y } = along(box, other, end);
      return { x: x * by, y: y * by };
    };
  const lines: Line[] = [];
  const known = new Map(old.lines.map((line) => [wayOf(line), line]));
  const coming = after.lines.map((line): Line => {
    const from = known.get(wayOf(line));
    known.delete(wayOf(line));
    if (from)
      return {
        ...line,
        points: bend(from.points, line.points, e),
        shown: mix(from.shown, line.shown, e),
      };
    const points = carried(line, shift(is, was, 1 - e));
    return { ...line, points, shown: line.shown * e };
  });
  for (const line of known.values())
    lines.push({
      ...line,
      points: carried(line, shift(was, is, e)),
      shown: line.shown * (1 - e),
    });

  return {
    ...after,
    scale: mix(old.scale, after.scale, e),
    width: mix(old.width, after.width, e),
    height: mix(old.height, after.height, e),
    blocks,
    headings: pair<Heading>(old.headings, after.headings, (heading) => heading.feature, e),
    reasons: pair<ReasonLine>(old.reasons, after.reasons, (r) => r.place + " " + r.step, e),
    lines: [...lines, ...coming],
    trunk: after.trunk && {
      ...after.trunk,
      bottom: mix(old.trunk?.bottom ?? after.trunk.bottom, after.trunk.bottom, e),
    },
    goal: after.goal && { ...after.goal, ...between(old.goal ?? after.goal, after.goal, e) },
  };
}

/** Along one axis: `at` and `size` are the visible part, `from` and `length` the block. */
function into(at: number, size: number, from: number, length: number): number {
  if (from >= at && from + length <= at + size) return at;
  // A block larger than the visible part shows its beginning.
  if (length >= size) return from;
  const margin = Math.min(MARGIN, (size - length) / 2);
  return clamp(at, from + length + margin - size, from - margin);
}

/**
 * Where the visible part of the map (in its own pixels, so the window divided by the scale) has to
 * stand so that a block is in view: the same when it is, else moved as little as possible. The reason
 * above or below the block counts as a part of it.
 */
export function follow(map: Layout, seen: Box, block: string): Box {
  const parts: Box[] = [
    ...map.blocks.filter((b) => b.id === block),
    ...map.reasons.filter((reason) => reason.step === block),
  ];
  if (parts.length === 0) return seen;
  const left = Math.min(...parts.map((p) => p.x));
  const top = Math.min(...parts.map((p) => p.y));
  const width = Math.max(...parts.map((p) => p.x + p.width)) - left;
  const height = Math.max(...parts.map((p) => p.y + p.height)) - top;
  const x = into(seen.x, seen.width, left, width);
  const y = into(seen.y, seen.height, top, height);
  return x === seen.x && y === seen.y ? seen : { ...seen, x, y };
}
