// Where everything of the Lite map stands, worked out from any plan (docs/desktop.md 11.2, 11.3, 11.5
// and 11.6). The rows and the goal follow from the steps alone; what a step is doing only adds the
// room its block needs. So a change of a state moves nothing but what has to make way for it.
import type { Plan, PlanStep } from "../../../shared/plan.ts";
import { bed, road, way } from "./road.ts";
import type { Bed, Ground, Solid, Stand } from "./road.ts";
import {
  EDGE,
  FIRST_LINE,
  HEADER,
  LEAST_EDGE,
  LEAST_SCALE,
  SMALL,
  TALL,
  TRUNK_TOP,
  TRUNK_X,
  TURN,
  WIDTH,
  clamp,
  free,
  inOrder,
} from "./shape.ts";
import type {
  Block,
  Box,
  Heading,
  Layout,
  Line,
  Look,
  Point,
  ReasonLine,
  Row,
  View,
} from "./shape.ts";

const GOAL = { width: 100, height: 60 };
/** The least and the most between two columns, and between the lines of two features. */
const GAP = { least: 40, most: 120 };
const SPACE = { least: 100, most: 140 };
/** A branch below the row it leaves, and rows that begin apart. */
const BRANCH = 100;
const APART = 80;
/** Heights are worked out in steps of the map's grid. */
const GRID = 20;
/** What stays free between a block and what stands above it. */
const ROOM = 16;
/** A line needs less, and so does the first heading below the header. */
const LINE_ROOM = 4;
const HEADER_ROOM = 8;
/** A heading or a reason: from its upper edge to its block, and its own height. */
const HEADING = 24;
const REASON = 22;
const TEXT = 18;
/** Below the last line: the margin, and the least of it once blocks had to make room. */
const FOOT = 60;
const LEAST_FOOT = 20;
/** What a dropped step takes below the last line: its distance, half its block and its reason. */
const DROPPED = BRANCH + SMALL / 2 + HEADING;
/** An opened block: its width, and its height without tasks, for each, and for how many at once. */
const OPENED = { width: 264, height: 104, task: 24, tasks: 8 };
/** Where a line to another feature turns when it cannot leave at an edge. */
const CROSS_TURN = 12;
/** A heading ends so far before the next block (11.2). */
const HEADING_END = 12;
/** The longest heading; the header above the map is as wide. */
const LONGEST = HEADER.width;

/** Something in one column of a row that takes room: a block with what belongs to it, or a line. */
interface Cell {
  column: number;
  row: Row;
  /** From the row upwards and downwards. */
  up: number;
  down: number;
  line: boolean;
}

/** A step with a block. */
interface Placed {
  step: PlanStep;
  column: number;
  row: Row;
  look: Look;
  height: number;
  opened: boolean;
  /** The reason is shown. */
  reason: "above" | "below" | null;
}

/** One feature: its rows with the distance to the row above, and what stands in them. */
interface Part {
  feature: Plan["features"][number];
  /** By row; 0 for the first one and for a row nothing stands in any more. */
  distance: number[];
  /** The rows of the steps that count; those of dropped steps follow. */
  living: number;
  placed: Placed[];
  cells: Cell[];
  first: Placed;
  /** Its name stands above its first block. A feature that is one step of the same name has none. */
  named: boolean;
  middle: Row | null;
}

const up = (n: number): number => Math.ceil(n / GRID) * GRID;
const down = (n: number): number => Math.floor(n / GRID) * GRID;
const sum = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);
const between = (distance: readonly number[], { lo, hi }: Row): number =>
  sum(distance.slice(lo + 1, hi + 1));

/** The steps before each, past the dropped ones: what came before those comes before it (8.3). */
function links(plan: Plan, steps: readonly PlanStep[]): (step: PlanStep) => number[] {
  const at = new Map(steps.map((step, k) => [step.id, k]));
  const dropped = new Map(
    plan.steps.filter((step) => step.state === "dropped").map((step) => [step.id, step]),
  );
  return (step) => {
    const list: number[] = [];
    const ids = [...step.after];
    const seen = new Set(ids);
    for (let i = 0; i < ids.length; i++) {
      const k = at.get(ids[i]!);
      if (k !== undefined) list.push(k);
      else
        for (const id of dropped.get(ids[i]!)?.after ?? [])
          if (!seen.has(id)) {
            seen.add(id);
            ids.push(id);
          }
    }
    return list;
  };
}

/** The rows of one feature by its height: the first one is 0. */
function settle(part: Part, columns: number): number[] {
  const { distance, cells } = part;
  const starting: Cell[][] = distance.map(() => []);
  const ending: Cell[][] = distance.map(() => []);
  for (const cell of cells) {
    starting[cell.row.lo]!.push(cell);
    ending[cell.row.hi]!.push(cell);
  }
  const low = new Array<number>(columns).fill(-Infinity);
  const at: number[] = [];
  distance.forEach((space, row) => {
    const least = row === 0 ? 0 : at[row - 1]! + space;
    let need = least;
    for (const cell of starting[row]!) {
      const room = low[cell.column]! + (cell.line ? LINE_ROOM : ROOM) + cell.up;
      need = Math.max(need, room - between(distance, cell.row) / 2);
    }
    at.push(least + up(need - least));
    for (const cell of ending[row]!) {
      if (cell.line) continue;
      const y = (at[cell.row.lo]! + at[row]!) / 2;
      low[cell.column] = Math.max(low[cell.column]!, y + cell.down);
    }
  });
  return at;
}

/**
 * The free height divided evenly between the features, in steps of the grid; what is left goes to
 * the first ones. That is how the drafts divide it: 140, 120 and 120.
 */
function spaces(count: number, height: number): number[] {
  const units = clamp(
    Math.floor(height / GRID),
    (count * SPACE.least) / GRID,
    (count * SPACE.most) / GRID,
  );
  return Array.from(
    { length: count },
    (_, i) => (Math.floor(units / count) + (i < units % count ? 1 : 0)) * GRID,
  );
}

/** The places of a plan's steps. A plan that does not fit at 75% has a `fit` below that (11.4). */
export function layout(plan: Plan, view: View): Layout {
  const waiting = new Set(view.waiting);
  const came = new Set(view.came);
  const went = new Set(view.went);

  const features = inOrder(plan.features);
  const place = new Map(features.map((feature, g) => [feature.id, g]));
  const byFeature: PlanStep[][] = features.map(() => []);
  for (const step of inOrder(plan.steps)) byFeature[place.get(step.feature) ?? -1]?.push(step);
  const steps = byFeature.flat().filter((step) => step.state !== "dropped");
  const group = steps.map((step) => place.get(step.feature)!);
  const before = links(plan, steps);
  const roads = way(steps.map(before));
  const kept = (k: number): Row | undefined => view.rows?.get(steps[k]!.id);

  const look = (step: PlanStep): Look =>
    step.state !== "done" && waiting.has(step.id) ? "waiting" : step.state;
  const put = (step: PlanStep, column: number, row: Row): Placed => {
    const is = look(step);
    const height = is === "doing" || is === "waiting" ? TALL : SMALL;
    const opened = view.opened?.step === step.id;
    const above = came.has(step.id) && step.reason !== null ? "above" : null;
    return {
      step,
      column,
      row,
      look: is,
      height: opened
        ? (view.opened?.height ??
          OPENED.height + OPENED.task * Math.min(OPENED.tasks, step.tasks.length))
        : height,
      opened,
      reason: is === "dropped" ? (step.reason ? "below" : null) : above,
    };
  };
  /** The part of a block above its row: an opened one keeps its upper edge and grows downwards. */
  const rise = (p: Placed): number =>
    (p.look === "doing" || p.look === "waiting" ? TALL : SMALL) / 2;

  // A dropped step keeps the column it had until the next change, also behind the last of the others:
  // so the goal waits with it, and the lines to the goal pass it.
  const dropped = byFeature.map((list) =>
    list
      .filter((step) => step.state === "dropped" && went.has(step.id))
      .map((step) => ({
        step,
        column: Math.max(-1, ...before(step).map((k) => roads.column[k]!)) + 1,
      })),
  );
  const columns = Math.max(roads.columns, ...dropped.flat().map(({ column }) => column + 1));
  const rows = new Map<string, Row>();
  const parts: Part[] = [];
  features.forEach((feature, g) => {
    const members = steps.flatMap((_, k) => (group[k] === g ? [k] : []));
    const { strands, rows: branches }: Bed = bed(roads, group, g, members, kept, true);
    const distance = branches.map((branch) => (branch === null ? 0 : branch ? BRANCH : APART));
    const top = branches.findIndex((branch) => branch !== null);
    if (top >= 0) distance[top] = 0;
    const placed: Placed[] = [];
    const cells: Cell[] = [];
    let middle: Row | null = null;
    for (const strand of strands) {
      const own = new Set(strand.stops.map((k) => roads.column[k]!));
      for (const k of strand.stops) {
        placed.push(put(steps[k]!, roads.column[k]!, strand.row));
        rows.set(steps[k]!.id, strand.row);
      }
      const last = Math.min(columns - 1, Math.floor(strand.end / 2));
      for (let column = Math.ceil(strand.start / 2); column <= last; column++)
        if (!own.has(column)) cells.push({ column, row: strand.row, up: 0, down: 0, line: true });
      if (strand.middle && strand.row.lo === top) middle ??= strand.row;
    }

    // Dropped steps stand below the last line of their feature, without lines.
    const living = distance.length;
    for (const { step, column } of dropped[g]!) {
      let row = living;
      while (placed.some((p) => p.row.lo === row && p.column === column)) row++;
      distance[row] ??= row === 0 ? 0 : BRANCH;
      placed.push(put(step, column, { lo: row, hi: row }));
    }
    if (placed.length === 0) return;
    // In the plan's order, whatever row they stand on: the keyboard and screen readers go by it.
    placed.sort((a, b) => a.step.order - b.step.order);

    const first = placed.reduce((a, b) =>
      b.row.hi < a.row.hi || (b.row.hi === a.row.hi && b.column < a.column) ? b : a,
    );
    const named = placed.length > 1 || first.step.name !== feature.name;
    for (const p of placed) {
      const above = (p.reason === "above" ? REASON : 0) + (named && p === first ? HEADING : 0);
      const below = p.reason === "below" ? REASON : 0;
      cells.push({
        column: p.column,
        row: p.row,
        up: rise(p) + above,
        down: p.height - rise(p) + below,
        line: false,
      });
    }
    parts.push({ feature, distance, living, placed, cells, first, named, middle });
  });

  // The scale. Both ways it is the least the plan needs; states count only when they make it higher
  // than the margin below allows.
  const inner = parts.map((part) => sum(part.distance.slice(0, part.living)));
  const least = FIRST_LINE + sum(inner) + SPACE.least * Math.max(0, parts.length - 1);
  const wide = EDGE + columns * (WIDTH + GAP.least) + GOAL.width;
  const width = free(view);
  const planned = Math.min(
    1,
    (width - LEAST_EDGE) / wide,
    Math.max(1, view.height - FOOT) / (least + TALL / 2),
  );

  // The heights: first the lines as the plan has them, then the room the blocks need.
  const height = view.height / Math.max(LEAST_SCALE, planned);
  const divided = spaces(parts.length - 1, height - FIRST_LINE - sum(inner) - DROPPED - FOOT);
  const low = new Array<number>(columns).fill(HEADER.y + HEADER.height + HEADER_ROOM - ROOM);
  const lines: number[][] = [];
  let base = FIRST_LINE;
  let last = -Infinity;
  parts.forEach((part, i) => {
    const at = settle(part, columns);
    // Rows that meet in the middle make way to both sides, so that the way behind them stays.
    const spread = part.middle
      ? (at[part.middle.hi]! - between(part.distance, part.middle)) / 2
      : 0;
    const y = (cell: Cell): number => (at[cell.row.lo]! + at[cell.row.hi]!) / 2;
    const wanted = base - spread;
    let need = Math.max(wanted, last + SPACE.least);
    for (const cell of part.cells)
      need = Math.max(need, low[cell.column]! + (cell.line ? LINE_ROOM : ROOM) + cell.up - y(cell));
    const top = wanted + up(need - wanted);
    for (const cell of part.cells)
      if (!cell.line) low[cell.column] = Math.max(low[cell.column]!, top + y(cell) + cell.down);
    lines.push(at.map((offset) => top + offset));
    last = top + at[Math.max(0, part.living - 1)]!;
    base += inner[i]! + (divided[i] ?? 0);
  });
  // The middle between the first and the last line, as the plan has them.
  const end = base;
  const middle = down((FIRST_LINE + (parts.length ? end : FIRST_LINE)) / 2);
  const bottom = Math.max(middle + GOAL.height / 2, ...low);
  const fit = Math.min(planned, Math.max(1, view.height - LEAST_FOOT) / bottom);
  const scale = Math.max(LEAST_SCALE, fit);

  // The gap: what the blocks, the goal and the margins leave (11.3).
  const rest = width / scale - 2 * EDGE - GOAL.width - columns * WIDTH;
  const gap = Math.floor(clamp(rest / Math.max(1, columns), GAP.least, GAP.most));
  const left = (column: number): number => EDGE + column * (WIDTH + gap);

  const blocks: Block[] = [];
  const headings: Heading[] = [];
  const reasons: ReasonLine[] = [];
  const solids: Solid[][] = Array.from({ length: columns }, () => []);
  const stands = new Map<string, Stand>();
  parts.forEach((part, i) => {
    for (const p of part.placed) {
      const { step, column } = p;
      const x = left(column);
      const y = (lines[i]![p.row.lo]! + lines[i]![p.row.hi]!) / 2;
      const top = y - rise(p);
      stands.set(step.id, { column, y, top, bottom: top + p.height });
      solids[column]!.push({ top, bottom: top + p.height });
      const block: Block = {
        id: step.id,
        x,
        y: top,
        width: p.opened ? Math.min(OPENED.width, WIDTH + gap - TURN - LINE_ROOM) : WIDTH,
        height: p.height,
        look: p.look,
        share: p.look === "done" ? 1 : rise(p) === TALL / 2 ? clamp(step.part, 0, 1) : 0,
        fresh: came.has(step.id),
        later: p.look === "waiting" && view.asking !== null && view.asking !== step.id,
        opened: p.opened,
        owners: step.owners,
        shown: 1,
      };
      blocks.push(block);
      if (p.reason && step.reason) {
        const at = p.reason === "above" ? top - REASON : top + p.height + REASON - TEXT;
        solids[column]!.push({ top: at, bottom: at + TEXT });
        reasons.push({
          step: step.id,
          place: p.reason,
          text: step.reason.text,
          x,
          y: at,
          width: WIDTH,
          height: TEXT,
          shown: 1,
        });
      }
      if (part.named && p === part.first) {
        const at = top - (p.reason === "above" ? REASON : 0) - HEADING;
        solids[column]!.push({ top: at, bottom: at + TEXT });
        headings.push({
          feature: part.feature.id,
          percent: part.feature.percent,
          x,
          y: at,
          width: WIDTH,
          height: TEXT,
          shown: 1,
        });
      }
    }
  });
  for (const list of solids) list.sort((a, b) => a.top - b.top);

  const done = steps.length > 0 && steps.every((step) => step.state === "done");
  const goal = {
    x: left(columns),
    y: middle - GOAL.height / 2,
    ...GOAL,
    done,
  };
  const ground: Ground = {
    solids,
    left,
    width: WIDTH,
    turn: TURN,
    top: HEADER.y + HEADER.height,
  };
  const ways: Line[] = [];
  const draw = (from: string | null, to: string | null, points: Point[], gone: boolean): void => {
    ways.push({ from, to, points, gone, shown: 1 });
  };
  steps.forEach((step, k) => {
    const here = stands.get(step.id)!;
    const gone = look(step) !== "todo";
    if (roads.before[k]!.length === 0)
      draw(
        null,
        step.id,
        [
          { x: TRUNK_X, y: TRUNK_TOP },
          { x: TRUNK_X, y: here.y },
          { x: left(here.column), y: here.y },
        ],
        gone,
      );
    for (const p of roads.before[k]!) {
      const from = steps[p]!;
      const there = stands.get(from.id)!;
      // To another feature a line leaves at the lower or upper edge (11.3). Inside a feature a branch
      // turns behind the block it leaves, and one that joins again turns ahead of the one it meets.
      const branches = roads.before[k]!.every((q) => group[q] !== group[k] || q === p);
      const turns =
        group[p] !== group[k]
          ? (["edge", "behind", "ahead"] as const)
          : branches
            ? (["behind", "ahead"] as const)
            : (["ahead", "behind"] as const);
      // Between features it has an upright line of its own beside the branches of the gap: on theirs it
      // would seem to come from another step.
      const turn = group[p] === group[k] ? TURN : CROSS_TURN;
      draw(from.id, step.id, road({ ...ground, turn }, there, here, turns), gone);
    }
    if (roads.next[k]!.length === 0) {
      const start = { x: left(here.column) + WIDTH, y: here.y };
      const end = { x: goal.x, y: middle };
      const join = goal.x - TURN;
      const points =
        here.y === middle
          ? [start, end]
          : [start, { x: join, y: here.y }, { x: join, y: middle }, end];
      draw(step.id, null, points, done);
    }
  });
  // A plan without any step leads straight to its goal.
  if (parts.length === 0)
    draw(
      null,
      null,
      [
        { x: TRUNK_X, y: TRUNK_TOP },
        { x: TRUNK_X, y: middle },
        { x: goal.x, y: middle },
      ],
      false,
    );

  const pieces = piecesOf(ways);
  narrow(blocks, pieces);
  const boxes = [...blocks, ...reasons, goal];
  for (const heading of headings) heading.width = room(heading, boxes, pieces);
  const roots = ways.filter((line) => line.from === null).map((line) => line.points.at(-1)!.y);
  return {
    kind: "near",
    scale,
    fit,
    width: goal.x + goal.width,
    height: bottom,
    blocks,
    headings,
    reasons,
    lines: ways,
    trunk: { x: TRUNK_X, top: TRUNK_TOP, bottom: Math.max(TRUNK_TOP, ...roots) },
    goal,
    rows,
  };
}

/** A straight piece of a line, from its left or upper end. */
interface Piece {
  line: Line;
  a: Point;
  b: Point;
}

const piecesOf = (lines: readonly Line[]): Piece[] =>
  lines.flatMap((line) =>
    line.points.slice(1).map((q, i) => {
      const p = line.points[i]!;
      return p.x + p.y <= q.x + q.y ? { line, a: p, b: q } : { line, a: q, b: p };
    }),
  );

/** An opened block is wider than its column. It ends before a line of others behind it. */
function narrow(blocks: readonly Block[], pieces: readonly Piece[]): void {
  const block = blocks.find((b) => b.opened);
  if (!block) return;
  for (const { line, a, b } of pieces) {
    if (line.from === block.id || line.to === block.id || a.x < block.x + WIDTH) continue;
    if (b.y > block.y - LINE_ROOM && a.y < block.y + block.height + LINE_ROOM)
      block.width = Math.min(block.width, Math.max(WIDTH, a.x - LINE_ROOM - block.x));
  }
}

/** How wide a heading can be: its block's width at least, then as far as nothing is in the way. */
function room(heading: Heading, boxes: readonly Box[], pieces: readonly Piece[]): number {
  const [top, bottom] = [heading.y - LINE_ROOM, heading.y + heading.height + LINE_ROOM];
  const first = heading.x + WIDTH;
  let right = heading.x + LONGEST;
  for (const box of boxes)
    if (
      box.x > heading.x &&
      box.x - HEADING_END < right &&
      box.y < bottom &&
      box.y + box.height > top
    )
      right = box.x - HEADING_END;
  for (const { a, b } of pieces)
    if (b.x > first && a.x - TURN / 2 < right && a.y < bottom && b.y > top)
      right = Math.max(first, a.x - TURN / 2);
  return right - heading.x;
}
