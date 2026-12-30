// The lines of the plan at 100 %: from the plan to its features, between the steps and to the end
// (docs/canvas-timeline.md section 12, and SPEC.md 7.1 of the reference). Pure: they follow from the
// places of the blocks (layout.ts). A line stays clear of the blocks it does not lead to.
import type { Tool } from "../../../shared/journal.ts";
import type { SceneStep, StepLook } from "../../scene/types.ts";
import { bottom, right, type Box, type Column, type Layout } from "./layout.ts";

export interface Point {
  x: number;
  y: number;
}

/**
 * How a line is drawn, by the step it leads to: `done` for everything that has begun and does not go
 * on, `doing` with dots that flow, `off` for a dropped step, `held` for the steps of a request.
 */
export type WireLook = "done" | "todo" | "doing" | "off" | "held";

export interface Wire {
  id: string;
  d: string;
  /** Where its dot stands. */
  end: Point;
  look: WireLook;
  /** Whose colour it has while the step is being done. */
  agent: Tool | null;
}

/** A step as far as its lines hang on it. */
export interface Tied extends Pick<SceneStep, "place"> {
  id: string;
  feature: string;
  look: StepLook;
  /** Since when its conversation is at a usage limit: nothing flows to it then. */
  limit?: number | null;
  agents: readonly Tool[];
}

/** The radius of a corner. */
const CORNER = 12;
/** Where the lines from the plan divide, and how far above the end those to it come together. */
const DIVIDES = 106;
const JOINS = 24;
/** How far below a step the way to several divides, with a dropped one among them, and else. */
const BRANCH = { dropped: 18, plain: 14 };
/** How far below the upper edge of a step a line from the side comes in. */
const FROM_SIDE = 29;
/** A line passes a block at least so far away, and half of the space between two features. */
const CLEAR = 10;
const LANE = 14;

const LOOKS: Record<StepLook, WireLook> = {
  ...{ todo: "todo", doing: "doing", dropped: "off" },
  ...{ done: "done", waiting: "done", stopped: "done" },
};

const middleX = ({ x, w }: Box) => x + w / 2;
const middleY = ({ y, h }: Box) => y + h / 2;
const under = (box: Box): Point => ({ x: middleX(box), y: bottom(box) });
const above = (box: Box): Point => ({ x: middleX(box), y: box.y });

/** The way through these points with round corners. */
export function pathOf(points: readonly Point[], radius = CORNER): string {
  const way = points.filter((point, i) => {
    const last = points[i - 1];
    return !last || Math.hypot(point.x - last.x, point.y - last.y) > 0.01;
  });
  const said = ({ x, y }: Point) => `${Number(x.toFixed(2))} ${Number(y.toFixed(2))}`;
  let d = `M${said(way[0]!)}`;
  for (let i = 1; i < way.length - 1; i++) {
    const [a, b, c] = [way[i - 1]!, way[i]!, way[i + 1]!];
    const [before, after] = [a, c].map((point) => Math.hypot(point.x - b.x, point.y - b.y));
    const round = Math.min(radius, before! / 2, after! / 2);
    const towards = (point: Point, far: number): Point => ({
      x: b.x + ((point.x - b.x) / far) * round,
      y: b.y + ((point.y - b.y) / far) * round,
    });
    d += `L${said(towards(a, before!))}Q${said(b)} ${said(towards(c, after!))}`;
  }
  return way.length > 1 ? `${d}L${said(way.at(-1)!)}` : d;
}

const isStraight = (a: number, b: number) => Math.abs(a - b) < 0.6;

/** Down from one point to another, with the way across at `mid`. */
const elbow = (a: Point, b: Point, mid: number): Point[] =>
  isStraight(a.x, b.x) ? [a, b] : [a, { x: a.x, y: mid }, { x: b.x, y: mid }, b];

/** As `elbow`. Where blocks stand in the way it goes down beside them. */
function down(a: Point, b: Point, mid: number, others: readonly Box[]): Point[] {
  // On a straight way the last part is in the way of nothing: blocks stand no nearer than that.
  const until = isStraight(a.x, b.x) ? b.y : mid;
  const inWay = others.filter(
    (box) => box.x < a.x && a.x < right(box) && box.y < until && bottom(box) > a.y,
  );
  if (inWay.length === 0) return elbow(a, b, mid);
  const between = others.filter((box) => box.y < until && bottom(box) > a.y);
  const sides = [
    Math.min(...between.map(({ x }) => x)) - LANE,
    Math.max(...between.map(right)) + LANE,
  ];
  const farOf = (x: number) => Math.abs(x - a.x) + Math.abs(x - b.x);
  const lane = farOf(sides[0]!) <= farOf(sides[1]!) ? sides[0]! : sides[1]!;
  const [out, back] = [a.y + CLEAR, Math.min(mid, b.y - CLEAR)];
  return [a, { x: a.x, y: out }, { x: lane, y: out }, { x: lane, y: back }, { x: b.x, y: back }, b];
}

/** From a step to one of another feature: through the space between their columns. */
function across(
  [from, to]: readonly [Box, Box],
  [first, second]: readonly [number, number],
  { columns, blocks }: Pick<Layout, "columns" | "blocks">,
): Point[] {
  const goesRight = second > first;
  const own = (at: number) => columns[at]!.rows.flat().map((id) => blocks.get(id)!);
  const leaves = { x: goesRight ? right(from) : from.x, y: middleY(from) };
  const comes = {
    x: goesRight ? to.x : right(to),
    y: Math.abs(from.y - to.y) < 1 ? leaves.y : to.y + Math.min(FROM_SIDE, to.h / 2),
  };
  const [top, low] = [Math.min(leaves.y, comes.y) - CLEAR, Math.max(leaves.y, comes.y) + CLEAR];
  /** The middle of the space between a column and the one to its right, where the line passes. */
  const laneOf = (at: number) => {
    const near = (i: number) => own(i).filter((box) => box.y < low && bottom(box) > top);
    const left = Math.max(right(columns[at]!), ...near(at).map(right));
    return (left + Math.min(columns[at + 1]!.x, ...near(at + 1).map(({ x }) => x))) / 2;
  };
  const lanes = goesRight
    ? [laneOf(first), laneOf(second - 1)]
    : [laneOf(first - 1), laneOf(second)];

  // A step beside it stands between it and the space: then the line leaves below, or comes from above.
  const stands = (box: Box, at: number, isAfter: boolean) =>
    own(at).some(
      (one) =>
        one !== box &&
        one.y < bottom(box) &&
        bottom(one) > box.y &&
        (isAfter ? one.x > box.x : one.x < box.x),
    );
  const start: Point[] = stands(from, first, goesRight)
    ? [under(from), { x: middleX(from), y: bottom(from) + CLEAR }]
    : [leaves];
  const goal: Point[] = stands(to, second, !goesRight)
    ? [{ x: middleX(to), y: to.y - CLEAR }, above(to)]
    : [comes];

  const [out, into] = [start.at(-1)!.y, goal[0]!.y];
  const passed = columns.slice(Math.min(first, second) + 1, Math.max(first, second));
  const boxes = passed.flatMap(({ rows }) => rows.flat().map((id) => blocks.get(id)!));
  const isClear = (y: number) =>
    passed.every((column) => y >= bottom(column) - CLEAR || y < column.y) &&
    boxes.every((box) => y <= box.y - CLEAR || y >= bottom(box) + CLEAR);
  const ways = [
    ...[out, into],
    ...boxes.flatMap((box) => [box.y - CLEAR, bottom(box) + CLEAR]),
  ].filter(isClear);
  const farOf = (y: number) => Math.abs(y - out) + Math.abs(y - into);
  const cross = ways.reduce((best, y) => (farOf(y) < farOf(best) ? y : best), ways[0] ?? into);
  const way =
    passed.length === 0
      ? [
          { x: lanes[0]!, y: out },
          { x: lanes[0]!, y: into },
        ]
      : [
          { x: lanes[0]!, y: out },
          { x: lanes[0]!, y: cross },
          { x: lanes[1]!, y: cross },
          { x: lanes[1]!, y: into },
        ];
  return [...start, ...way, ...goal];
}

/** Leaves out the points at which a way does not turn. */
const turns = (points: readonly Point[]): Point[] =>
  points.filter((point, i) => {
    const [last, next] = [points[i - 1], points[i + 1]];
    if (!last || !next) return true;
    const isAcross = Math.abs(last.y - point.y) < 0.01 && Math.abs(next.y - point.y) < 0.01;
    const isDown = Math.abs(last.x - point.x) < 0.01 && Math.abs(next.x - point.x) < 0.01;
    return !isAcross && !isDown;
  });

/**
 * What each step comes after without what follows from the others: where one step comes after another
 * and both come before a third, the line from the first to the third says nothing new.
 */
export function nearest(
  before: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> {
  const all = new Map<string, ReadonlySet<string>>();
  const allOf = (id: string): ReadonlySet<string> => {
    const known = all.get(id);
    if (known) return known;
    const found = new Set<string>();
    all.set(id, found);
    for (const one of before.get(id) ?? []) {
      found.add(one);
      for (const far of allOf(one)) found.add(far);
    }
    return found;
  };
  return new Map(
    [...before].map(([id, own]) => [
      id,
      own.filter((one) => !own.some((other) => other !== one && allOf(other).has(one))),
    ]),
  );
}

/** How the lines run where the blocks have other measures than at 100 %. */
export interface Ways {
  /** The radius of a corner. */
  corner?: number;
  /** So far above a step each way to it turns; null as at 100 %, by what stands above and beside it. */
  turns?: number | null;
  /** With the lines from the plan and those to the end. */
  isWhole?: boolean;
}

/** `held`: the step of the request the pointer is on, and those that wait for it. */
export function wiresOf(
  layout: Layout,
  steps: readonly Tied[],
  { isDone, held }: { isDone: boolean; held: ReadonlySet<string> },
  { corner = CORNER, turns: turnsAt = null, isWhole = true }: Ways = {},
): Wire[] {
  const { blocks, columns, plan, end } = layout;
  const byId = new Map(steps.map((step) => [step.id, step]));
  const at = new Map(columns.map(({ feature }, i) => [feature, i]));
  const wires: Wire[] = [];
  const put = (id: string, points: readonly Point[], look: WireLook, agent: Tool | null = null) => {
    const way = turns(points);
    wires.push({ id, d: pathOf(way, corner), end: way.at(-1)!, look, agent });
  };
  const to = (id: string): [WireLook, Tool | null] => {
    const { look, limit, agents, place } = byId.get(id)!;
    if (limit != null) return ["done", null];
    // What is done at a paired computer that is away does not flow (section 15.2).
    if (look === "doing" && (place?.away ?? null) !== null) return ["done", null];
    return [LOOKS[look], look === "doing" ? (agents[0] ?? null) : null];
  };
  const ownOf = ({ rows }: Column, ...but: string[]) =>
    rows.flat().flatMap((id) => (but.includes(id) ? [] : [blocks.get(id)!]));

  for (const column of isWhole ? columns : []) {
    put(`plan-${column.feature}`, elbow(under(plan), above(column), DIVIDES), "done");
    for (const id of column.rows[0] ?? []) {
      const { x, y } = above(blocks.get(id)!);
      put(
        `head-${id}`,
        [
          { x, y: bottom(column) },
          { x, y },
        ],
        ...to(id),
      );
    }
  }

  const before = nearest(layout.before);
  /** Those that a step of their own feature comes after. */
  const goesOn = new Set(
    steps.flatMap(({ id, feature, look }) =>
      look === "dropped"
        ? []
        : (layout.before.get(id) ?? []).filter((one) => byId.get(one)?.feature === feature),
    ),
  );
  for (const { id, feature } of steps) {
    const box = blocks.get(id);
    const column = columns[at.get(feature) ?? -1];
    if (!box || !column) continue;
    const row = column.rows.findIndex((one) => one.includes(id));
    const beside = column.rows[row]!;
    const isBranch = beside.length > 1;
    const hasDropped = beside.some((one) => byId.get(one)!.look === "dropped");
    for (const one of before.get(id) ?? []) {
      const from = blocks.get(one);
      const step = byId.get(one);
      if (!from || !step) continue;
      const [usual, agent] = to(id);
      const isHeld = held.has(id) && held.has(one);
      const wire = [isHeld ? "held" : usual, isHeld ? null : agent] as const;
      if (step.feature !== feature) {
        const there = [at.get(step.feature)!, at.get(feature)!] as const;
        put(`${one}-${id}`, across([from, box], there, layout), ...wire);
        continue;
      }
      const isNext = column.rows[row - 1]?.includes(one) === true;
      const usualAt = !isNext
        ? box.y - LANE
        : isBranch
          ? bottom(from) + (hasDropped ? BRANCH.dropped : BRANCH.plain)
          : (bottom(from) + box.y) / 2;
      const mid = turnsAt === null ? usualAt : box.y - turnsAt;
      put(`${one}-${id}`, down(under(from), above(box), mid, ownOf(column, one, id)), ...wire);
    }
  }

  for (const column of isWhole ? columns : [])
    for (const id of column.rows.flat()) {
      if (byId.get(id)!.look === "dropped" || goesOn.has(id)) continue;
      const others = ownOf(column, id);
      const way = down(under(blocks.get(id)!), above(end), end.y - JOINS, others);
      put(`end-${id}`, way, isDone ? "done" : "todo");
    }
  // Those of a request lie over the others.
  return wires.sort((a, b) => Number(a.look === "held") - Number(b.look === "held"));
}
