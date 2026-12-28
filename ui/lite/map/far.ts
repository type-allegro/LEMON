// A plan from afar (docs/desktop.md 11.4): one block for each feature, on rows of the same height.
import type { Plan, PlanStep } from "../../../shared/plan.ts";
import { bed, road, way } from "./road.ts";
import type { Ground, Stand } from "./road.ts";
import {
  EDGE,
  FIRST_LINE,
  HEADER,
  LEAST_EDGE,
  LEAST_SCALE,
  TRUNK_TOP,
  TRUNK_X,
  clamp,
  free,
  inOrder,
} from "./shape.ts";
import type { Block, Layout, Line, Look, Row, View } from "./shape.ts";

const WIDTH = 160;
const HEIGHT = 44;
const GAP = 48;
const ROW = 88;
const GOAL = { width: 92, height: 60 };
const FOOT = 60;
/** From afar a line turns in the middle of the gap. */
const TURN = GAP / 2;

export type Depth = "near" | "far";

/** Back to the steps only from here, so that a map at the border does not change to and fro. */
export const NEAR_AGAIN = 0.8;

/**
 * Whether the map shows steps or features. `scale` is the `fit` of the near layout while the map
 * stands as a whole, or what the person zoomed to: below 75% the features (11.3), from 80% the steps,
 * and between the two whatever was there.
 */
export const depth = (scale: number, was: Depth | null): Depth =>
  scale < (was === "far" ? NEAR_AGAIN : LEAST_SCALE) ? "far" : "near";

/**
 * The features before each of those with a block: those it names, and those whose steps its own steps
 * wait for. One without a block is passed: what comes before it comes before what waited for it.
 */
function links(plan: Plan, place: ReadonlyMap<string, number>): number[][] {
  const home = new Map(plan.steps.map((step) => [step.id, step.feature]));
  const before = new Map(plan.features.map(({ id, after }) => [id, new Set(after)]));
  for (const step of plan.steps)
    if (step.state !== "dropped" || !place.has(step.feature))
      for (const id of step.after) {
        const feature = home.get(id);
        if (feature !== undefined) before.get(step.feature)?.add(feature);
      }
  return [...place.keys()].map((id) => {
    const found: number[] = [];
    const all = new Set(before.get(id));
    // What is added on the way is visited too.
    for (const other of all) {
      const g = place.get(other);
      if (g !== undefined) found.push(g);
      else for (const more of before.get(other) ?? []) all.add(more);
    }
    return found;
  });
}

/** The places of a plan's features. */
export function far(
  plan: Plan,
  view: Pick<View, "width" | "height" | "panel" | "waiting" | "asking" | "rows">,
): Layout {
  const counted = plan.steps.filter((step) => step.state !== "dropped");
  const homes = new Set(counted.map((step) => step.feature));
  const features = inOrder(plan.features).filter(({ id }) => homes.has(id));
  const place = new Map(features.map((feature, g) => [feature.id, g]));
  const steps: PlanStep[][] = features.map(() => []);
  for (const step of counted) steps[place.get(step.feature) ?? -1]?.push(step);
  const roads = way(links(plan, place));
  const all = features.map((_, g) => g);
  const kept = (g: number): Row | undefined => view.rows?.get(features[g]!.id);
  const { strands } = bed(
    roads,
    all.map(() => 0),
    0,
    all,
    kept,
    false,
  );
  const rowOf = new Map(strands.flatMap((s) => s.stops.map((g) => [g, s.row.lo] as const)));
  const used = [...new Set(rowOf.values())].sort((a, b) => a - b);
  // A row whose features are gone takes no place; the others keep their order.
  const line = (g: number): number => FIRST_LINE + used.indexOf(rowOf.get(g)!) * ROW;

  const last = FIRST_LINE + Math.max(0, used.length - 1) * ROW;
  const middle = (FIRST_LINE + last) / 2;
  const left = (column: number): number => EDGE + column * (WIDTH + GAP);
  const goal = {
    x: left(roads.columns),
    y: middle - GOAL.height / 2,
    ...GOAL,
    done: features.length > 0 && steps.flat().every((s) => s.state === "done"),
  };
  const bottom = Math.max(last + HEIGHT / 2, goal.y + goal.height);
  const fit = Math.min(
    1,
    Math.max(1, free(view) - LEAST_EDGE) / (goal.x + goal.width),
    Math.max(1, view.height - FOOT) / bottom,
  );

  const waiting = new Set(view.waiting);
  const look = (g: number): Look => {
    const list = steps[g]!;
    if (list.some((step) => step.state !== "done" && waiting.has(step.id))) return "waiting";
    if (list.every((step) => step.state === "done")) return "done";
    return list.some((step) => step.state !== "todo") ? "doing" : "todo";
  };
  const blocks = features.map((feature, g): Block => {
    const is = look(g);
    const working = steps[g]!.filter((step) => step.state === "doing" || waiting.has(step.id));
    return {
      id: feature.id,
      x: left(roads.column[g]!),
      y: line(g) - HEIGHT / 2,
      width: WIDTH,
      height: HEIGHT,
      look: is,
      share: clamp(feature.percent / 100, 0, 1),
      fresh: false,
      later:
        is === "waiting" &&
        view.asking !== null &&
        !steps[g]!.some((step) => step.id === view.asking),
      opened: false,
      owners: [...new Set(working.flatMap((step) => step.owners))],
      shown: 1,
    };
  });

  const stands = blocks.map((block, g): Stand => ({
    column: roads.column[g]!,
    y: line(g),
    top: block.y,
    bottom: block.y + HEIGHT,
  }));
  const ground: Ground = {
    solids: Array.from({ length: roads.columns }, (_, column) =>
      stands.filter((s) => s.column === column).sort((a, b) => a.top - b.top),
    ),
    left,
    width: WIDTH,
    turn: TURN,
    top: HEADER.y + HEADER.height,
  };
  const lines: Line[] = [];
  features.forEach((feature, g) => {
    const here = stands[g]!;
    const start = left(here.column);
    const gone = blocks[g]!.look !== "todo";
    if (roads.before[g]!.length === 0) {
      const points = [
        { x: TRUNK_X, y: TRUNK_TOP },
        { x: TRUNK_X, y: here.y },
        { x: start, y: here.y },
      ];
      lines.push({ from: null, to: feature.id, points, gone, shown: 1 });
    }
    for (const p of roads.before[g]!) {
      const turns =
        roads.before[g]!.length === 1
          ? (["behind", "ahead"] as const)
          : (["ahead", "behind"] as const);
      const points = road(ground, stands[p]!, here, turns);
      lines.push({ from: features[p]!.id, to: feature.id, points, gone, shown: 1 });
    }
    if (roads.next[g]!.length === 0) {
      const [from, to] = [
        { x: start + WIDTH, y: here.y },
        { x: goal.x, y: middle },
      ];
      const join = goal.x - TURN;
      const points =
        here.y === middle ? [from, to] : [from, { x: join, y: here.y }, { x: join, y: middle }, to];
      lines.push({ from: feature.id, to: null, points, gone: goal.done, shown: 1 });
    }
  });

  // Without a feature the map leads straight to its goal, as the near one does.
  if (features.length === 0) {
    const points = [
      { x: TRUNK_X, y: TRUNK_TOP },
      { x: TRUNK_X, y: middle },
      { x: goal.x, y: middle },
    ];
    lines.push({ from: null, to: null, points, gone: false, shown: 1 });
  }

  const roots = lines.filter((l) => l.from === null).map((l) => l.points.at(-1)!.y);
  return {
    kind: "far",
    scale: Math.max(LEAST_SCALE, fit),
    fit,
    width: goal.x + goal.width,
    height: bottom,
    blocks,
    headings: [],
    reasons: [],
    lines,
    trunk: { x: TRUNK_X, top: TRUNK_TOP, bottom: Math.max(TRUNK_TOP, ...roots) },
    goal,
    rows: new Map(features.map((f, g) => [f.id, { lo: rowOf.get(g)!, hi: rowOf.get(g)! }])),
  };
}
