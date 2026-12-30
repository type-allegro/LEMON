// The lines between the features of a large plan (docs/canvas-timeline.md section 12, and SPEC.md 7.5
// of the reference). Pure: they follow from the places. A line leaves a feature below, runs across
// between two rows and comes into the next feature from above, so it runs through no block. One that
// passes a row goes down where the row has no block, or between two columns.
import type { Box } from "../world/layout.ts";
import { nearest, pathOf, type Point, type Wire } from "../world/paths.ts";
import { EDGE, leftOf, MEASURES, type BigLevel } from "./boxes.ts";
import type { Places, Tied } from "./places.ts";

/** How a line is drawn. */
export type Drawn = Pick<Wire, "look" | "agent">;

/** The features a line joins, and where it goes down past the rows between them. */
interface Tie {
  from: string;
  to: string;
  /** Null between two rows that follow each other. */
  passes: { x: number; isBetween: boolean } | null;
}

/** The ties of a plan, without those that follow from the others. */
function tiesOf(features: readonly Tied[], { at, columns }: Places, level: BigLevel): Tie[] {
  const { width } = MEASURES[level];
  const left = (column: number) => leftOf(level, column);
  const middle = (id: string) => left(at.get(id)!.column) + width / 2;
  const rowOf = (id: string) => at.get(id)!.row;
  const before = nearest(
    new Map(
      features.map(({ id, after }) => [
        id,
        [...new Set(after)].filter((one) => at.has(one) && rowOf(one) < rowOf(id)),
      ]),
    ),
  );
  const between = [
    left(0) - EDGE / 4,
    ...Array.from({ length: columns - 1 }, (_, i) => (left(i) + width + left(i + 1)) / 2),
    left(columns - 1) + width + EDGE / 4,
  ];

  const ties: Tie[] = [];
  /** Whether nothing else is in the way down the column of `end`, one of both. */
  const isFree = (end: string, from: string, to: string) => {
    const { column } = at.get(end)!;
    const stands = [...at].some(([id, one]) => {
      if (id === from || id === to || one.column !== column) return false;
      return one.row >= rowOf(from) && one.row <= rowOf(to);
    });
    const goes = ties.some((tie) => {
      if (tie.passes?.x !== middle(end) || tie.from === from || tie.to === to) return false;
      return rowOf(tie.from) < rowOf(to) && rowOf(tie.to) > rowOf(from);
    });
    return !stands && !goes;
  };
  for (const { id: to } of features)
    for (const from of before.get(to)!) {
      if (rowOf(to) - rowOf(from) === 1) {
        ties.push({ from, to, passes: null });
        continue;
      }
      const farOf = (x: number) => Math.abs(x - middle(from)) + Math.abs(x - middle(to));
      const passes = [
        ...[from, to]
          .filter((end) => isFree(end, from, to))
          .map((end) => ({ x: middle(end), isBetween: false })),
        ...between.map((x) => ({ x, isBetween: true })),
      ].reduce((best, one) => (farOf(one.x) < farOf(best.x) - 0.5 ? one : best));
      ties.push({ from, to, passes });
    }
  return ties;
}

/** Where each tie goes down past the rows: lines between two columns go down beside each other. */
function passesOf(ties: readonly Tie[], level: BigLevel): ReadonlyMap<Tie, number> {
  const { first, column, width } = MEASURES[level];
  /** What stays free at each side is as wide as the dot at the end of a line. */
  const room = Math.min(first, column) - width - 7;
  const sources = new Map<number, string[]>();
  for (const { from, passes } of ties) {
    if (!passes?.isBetween) continue;
    const own = sources.get(passes.x) ?? [];
    if (!own.includes(from)) sources.set(passes.x, [...own, from]);
  }
  return new Map(
    ties.flatMap((tie) => {
      if (tie.passes === null) return [];
      const { x, isBetween } = tie.passes;
      const own = isBetween ? sources.get(x)! : [];
      const apart = own.length > 1 ? Math.min(5, room / (own.length - 1)) : 0;
      return [
        [tie, own.length > 1 ? x + (own.indexOf(tie.from) - (own.length - 1) / 2) * apart : x],
      ];
    }),
  );
}

// ---- the ways across ------------------------------------------------------------------------

/** How far above a row its lines run across: alone, and the room there is for several. */
const TURN: Readonly<Record<BigLevel, { alone: number; low: number; high: number }>> = {
  70: { alone: 24, low: 7, high: 29 },
  35: { alone: 10, low: 5, high: 26 },
};
const APART = 7;

/** A way across above a row, from where it comes from above to where it goes on below. */
interface Way {
  row: number;
  /** Ways of one owner lie on each other where they meet. */
  owner: string;
  from: number;
  to: number;
}

/** The ways of one owner above one row. */
interface Bundle {
  owner: string;
  from: number[];
  to: number[];
  least: number;
  most: number;
}

const covers = ({ least, most }: Bundle, x: number) => x > least + 0.5 && x < most - 0.5;
/** How often two lines cross where the first one runs above the other. */
const crossings = (upper: Bundle, lower: Bundle) =>
  lower.from.filter((x) => covers(upper, x)).length +
  upper.to.filter((x) => covers(lower, x)).length;

function bundlesOf(ways: readonly Way[]): Bundle[] {
  const own = new Map<string, Bundle>();
  for (const { owner, from, to } of ways) {
    if (Math.abs(from - to) < 0.6) continue;
    const one = own.get(owner) ?? { owner, from: [], to: [], least: Infinity, most: -Infinity };
    one.from.push(from);
    one.to.push(to);
    [one.least, one.most] = [Math.min(one.least, from, to), Math.max(one.most, from, to)];
    own.set(owner, one);
  }
  return [...own.values()];
}

/** How far above the row each owner runs across: lines that would lie on each other run apart. */
function turnsOf(ways: readonly Way[], level: BigLevel): ReadonlyMap<string, number> {
  const { alone, low, high } = TURN[level];
  // From above to below, each one where it crosses the fewest of the others.
  const order: Bundle[] = [];
  for (const one of bundlesOf(ways)) {
    const costs = Array.from({ length: order.length + 1 }, (_, place) =>
      order.reduce(
        (sum, other, i) => sum + (i < place ? crossings(other, one) : crossings(one, other)),
        0,
      ),
    );
    order.splice(costs.indexOf(Math.min(...costs)), 0, one);
  }
  const depths: number[] = [];
  for (const one of order) {
    const above = depths.filter((_, i) => order[i]!.least < one.most && one.least < order[i]!.most);
    depths.push(Math.max(-1, ...above) + 1);
  }
  const deepest = Math.max(0, ...depths);
  const apart = Math.min(APART, (high - low) / Math.max(1, deepest));
  const first = Math.min(high, Math.max(alone, low + apart * deepest));
  return new Map(order.map(({ owner }, i) => [owner, first - depths[i]! * apart]));
}

// ---- the lines ------------------------------------------------------------------------------

/** Leaves out the points at which a way does not turn. */
const turning = (points: readonly Point[]): Point[] =>
  points.filter(({ x, y }, i) => {
    const [last, next] = [points[i - 1], points[i + 1]];
    if (!last || !next) return true;
    const isDown = Math.abs(last.x - x) < 0.01 && Math.abs(next.x - x) < 0.01;
    const isAcross = Math.abs(last.y - y) < 0.01 && Math.abs(next.y - y) < 0.01;
    return !isDown && !isAcross;
  });

export interface Route {
  from: string;
  to: string;
  points: readonly Point[];
}

/** The way of each line, by the corners it goes through. */
export function routesOf(
  features: readonly Tied[],
  places: Places,
  blocks: ReadonlyMap<string, Box>,
  level: BigLevel,
): Route[] {
  const { top, row: apart } = MEASURES[level];
  const rowOf = (id: string) => places.at.get(id)!.row;
  const middle = (id: string) => blocks.get(id)!.x + blocks.get(id)!.w / 2;
  const ties = tiesOf(features, places, level);
  const passes = passesOf(ties, level);
  /** What comes past a row belongs to nobody else: it does not lie on the line of another one. */
  const alone = ({ from, to }: Tie) => `${from} > ${to}`;

  const ways = ties.flatMap((tie): Way[] => {
    const [{ from, to }, pass] = [tie, passes.get(tie)];
    const [start, end] = [middle(from), middle(to)];
    if (pass === undefined) return [{ row: rowOf(to), owner: from, from: start, to: end }];
    return [
      { row: rowOf(from) + 1, owner: from, from: start, to: pass },
      { row: rowOf(to), owner: alone(tie), from: pass, to: end },
    ];
  });
  const turns = new Map(
    [...new Set(ways.map(({ row }) => row))].map((row) => [
      row,
      turnsOf(
        ways.filter((way) => way.row === row),
        level,
      ),
    ]),
  );
  const across = (row: number, owner: string) =>
    top + row * apart - (turns.get(row)?.get(owner) ?? TURN[level].alone);

  return ties.map((tie) => {
    const [{ from, to }, pass] = [tie, passes.get(tie)];
    const box = blocks.get(from)!;
    const [start, end] = [
      { x: middle(from), y: box.y + box.h },
      { x: middle(to), y: blocks.get(to)!.y },
    ];
    const by = (x: number, y: number): Point[] => [
      { x: start.x, y },
      { x, y },
    ];
    if (pass === undefined)
      return { from, to, points: turning([start, ...by(end.x, across(rowOf(to), from)), end]) };
    const [out, into] = [across(rowOf(from) + 1, from), across(rowOf(to), alone(tie))];
    const points = [start, ...by(pass, out), { x: pass, y: into }, { x: end.x, y: into }, end];
    return { from, to, points: turning(points) };
  });
}

/** The lines as they are drawn. `drawn` says how, by the feature a line leads to. */
export function linesOf(
  features: readonly Tied[],
  places: Places,
  blocks: ReadonlyMap<string, Box>,
  level: BigLevel,
  drawn: (id: string) => Drawn,
): Wire[] {
  return (
    routesOf(features, places, blocks, level)
      .map(({ from, to, points }) => ({
        ...{ id: `${from}-${to}`, d: pathOf(points), end: points.at(-1)! },
        ...drawn(to),
      }))
      // The one that waits for the person lies over the others.
      .sort((a, b) => Number(a.look === "held") - Number(b.look === "held"))
  );
}
