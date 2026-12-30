// Where the blocks of the plan stand at 100 % (docs/canvas-timeline.md section 12, and SPEC.md 7.1 of
// the reference). Pure: the same plan gives the same places. Everything is in the pixels of the plan,
// from its own upper left corner, which at first lies right below the title bar.
import type { StepLook } from "../../scene/types.ts";
import type { Letters } from "./letters.ts";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A step as far as its place hangs on it. */
export interface Standing {
  id: string;
  feature: string;
  name: string;
  after: readonly string[];
  look: StepLook;
  /** When an undo set it back: it stands as the done one it was, so that nothing moves because of it. */
  undone?: number | null;
  /** The height of what is shown below its second line. 0 for nothing. */
  shows: number;
  /** The same in a block beside others, where it is another one. */
  showsNarrow?: number;
}

/** A row of a feature: the steps side by side, those that were dropped behind the others. */
export type Row = readonly string[];

export interface Column extends Box {
  feature: string;
  rows: readonly Row[];
}

export interface Layout {
  /** The head of each feature: its name, its percentage and the bar. `h` ends where the lines begin. */
  columns: readonly Column[];
  /** By the ID of the step. */
  blocks: ReadonlyMap<string, Box>;
  /** How high the block of each step would be by itself, without those beside it. */
  own: ReadonlyMap<string, number>;
  /** What each step comes after, where a dropped step passed its place on. */
  before: ReadonlyMap<string, readonly string[]>;
  plan: Box;
  end: Box;
  /** The size of all of it with its edges. */
  width: number;
  height: number;
}

// ---- the measures of SPEC.md 7.1 -------------------------------------------------------------

/** The edge at the left and at the right, and between two features. */
export const EDGE = 36;
const BETWEEN = 28;
/** The edge at the top and at the bottom. */
const TOP_EDGE = 22;
/** The block of the plan and the one of the end. */
const ENDS = { w: 220, h: 58 };
/** Where the lines from the plan end, and how high the head of a feature is with its bar. */
const HEAD = { y: 130, h: 44 };
const FIRST_ROW = 188;
/** How far below the lowest step the end stands. */
const BELOW = 62;

/** The width of a feature whose steps stand one by one, and of one step in a wide feature. */
const ONE = 220;
const ALONE = 200;
/** Steps side by side whose names fit in two lines, and the room of each where they do not. */
const NARROW = { w: 111, gap: 10 };
const WIDE = { w: 144, gap: 12 };
/** Up to this width a step that is alone in its row fills its feature. */
const FILLS = 2 * NARROW.w + NARROW.gap;
/** A step that took the place of another one, the dropped one beside it, and how far they stand out. */
const REPLACED = { live: 150, dropped: 104, gap: 12, left: 26, right: 16 };

/** What the mark and the edges take of the width of a name. A dropped step has no mark. */
export const BESIDE_NAME = { live: 50, dropped: 26 };

const HEIGHT = { base: 58, small: 46, doing: 18, waiting: 30 };
const MORE_LINE = { base: 20, todo: 19 };

/** Between two rows: where the way divides, where it comes together, before what is to do, and else. */
const GAP = { divides: 28, dividesDropped: 34, joins: 32, toTodo: 32, todoToTodo: 28, plain: 24 };
/** Blocks of two features stand at least so far apart. */
const APART = 12;

export const right = ({ x, w }: Box): number => x + w;
export const bottom = ({ y, h }: Box): number => y + h;

/** The height of the lines of code in a block: a box for them, and its edges. */
export const heightOfLines = (count: number): number => (count === 0 ? 0 : 72 + 18 * count);

/** To do, and never begun: it has no second line. */
const isPlain = ({ look, undone = null }: Standing): boolean => look === "todo" && undone === null;

/** A block with others beside it: it has no room for a line of code. */
export const isNarrow = (width: number): boolean => width < ALONE;

export function heightOf(step: Standing, width: number, letters: Letters): number {
  const { look, name } = step;
  const shows = (isNarrow(width) ? step.showsNarrow : undefined) ?? step.shows;
  const beside = look === "dropped" ? BESIDE_NAME.dropped : BESIDE_NAME.live;
  const more = letters.lines(name, width - beside) - 1;
  if (isPlain(step)) return HEIGHT.small + more * MORE_LINE.todo;
  switch (look) {
    case "dropped":
      return HEIGHT.small + more * MORE_LINE.base;
    case "doing":
      return HEIGHT.base + more * MORE_LINE.base + Math.max(HEIGHT.doing, shows);
    case "waiting":
      return HEIGHT.base + more * MORE_LINE.base + HEIGHT.waiting + shows;
    default:
      return HEIGHT.base + more * MORE_LINE.base + shows;
  }
}

/**
 * The edges of a block, the mark before its lines, each mark of an agent with the space after it, and
 * that space alone.
 */
const LINE = { edges: 26, mark: 24, agent: 20, space: 6 };
/** The second line of a block that is not on a ground of its own reaches nearly to its edge. */
const REACHES = 11;

/** The label of a paired computer: its mark, the space before the name, and at most so much of the line. */
const WHERE = { mark: 12, space: 4, most: 0.4 };

/**
 * How much room the second line of a block has beside the marks of its agents. `name`: how wide the name
 * of the paired computer is that has its conversation, null for this one.
 */
export function roomOfLine(
  look: StepLook,
  width: number,
  agents: number,
  name: number | null = null,
): number {
  const line =
    width - LINE.edges - LINE.mark + (look === "waiting" || look === "todo" ? REACHES : 0);
  const marks = LINE.agent * agents;
  if (name === null) return line - marks;
  const label = isNarrow(width)
    ? WHERE.mark
    : Math.min(WHERE.mark + WHERE.space + name, WHERE.most * line);
  // The label stands behind the marks, with one more space before the words.
  return line - marks - label - LINE.space;
}

// ---- the rows ----------------------------------------------------------------------------------

/** What each step comes after. What came after a dropped step comes after what that one came after. */
function beforeOf(steps: readonly Standing[]): Map<string, string[]> {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const passed = (id: string, seen: ReadonlySet<string>): string[] => {
    const step = byId.get(id);
    if (!step || seen.has(id)) return [];
    if (step.look !== "dropped") return [id];
    return step.after.flatMap((one) => passed(one, new Set(seen).add(id)));
  };
  return new Map(
    steps.map(({ id, after }) => [
      id,
      [...new Set(after.flatMap((one) => passed(one, new Set([id]))))],
    ]),
  );
}

/**
 * The rows of each feature: a step stands one row below the lowest step of its feature that it comes
 * after, also where a step of another feature lies between the two.
 */
function rowsOf(
  steps: readonly Standing[],
  before: ReadonlyMap<string, readonly string[]>,
): Map<string, string[][]> {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const rows = new Map<string, number>();
  const lowest = new Map<string, number>();
  const rowOf = (id: string): number => {
    const known = rows.get(id);
    if (known !== undefined) return known;
    // The host lets no steps come after each other in a circle. If it did, one of them would be first.
    rows.set(id, 0);
    const { feature } = byId.get(id)!;
    const row = 1 + Math.max(-1, ...before.get(id)!.map((one) => lowestOf(one, feature)));
    rows.set(id, row);
    return row;
  };
  /** The lowest row of a feature among a step and all it comes after, -1 for none. */
  const lowestOf = (id: string, feature: string): number => {
    if (byId.get(id)!.feature === feature) return rowOf(id);
    const key = `${feature} ${id}`;
    const known = lowest.get(key);
    if (known !== undefined) return known;
    lowest.set(key, -1);
    const row = Math.max(-1, ...before.get(id)!.map((one) => lowestOf(one, feature)));
    lowest.set(key, row);
    return row;
  };
  const all = new Map<string, string[][]>();
  for (const { id, feature } of steps) {
    const own = all.get(feature) ?? [];
    all.set(feature, own);
    (own[rowOf(id)] ??= []).push(id);
  }
  const isDropped = (id: string) => byId.get(id)!.look === "dropped";
  for (const [feature, own] of all)
    all.set(
      feature,
      own
        .filter((row) => row !== undefined)
        .map((row) => [...row.filter((id) => !isDropped(id)), ...row.filter(isDropped)]),
    );
  return all;
}

// ---- the widths --------------------------------------------------------------------------------

/** The widths of the steps of a row, the space between them, and what the row asks of its feature. */
interface Spread {
  widths: number[];
  gap: number;
  /** The width of the row, and that of a feature that has it. */
  all: number;
  asks: number;
  /** A new step with a dropped one beside it. */
  replaces: boolean;
}

/** Each name gets the room it needs for two lines, and all share equally what is left. */
function shared(needs: readonly number[]): number[] {
  const total = needs.length * WIDE.w;
  const widths = new Map<number, number>();
  const open = new Set(needs.keys());
  // One that would be narrower than a narrow one is as wide as that, and the others share the rest.
  for (;;) {
    const taken = [...widths.values()].reduce((sum, width) => sum + width, 0);
    const wanted = [...open].reduce((sum, i) => sum + needs[i]! + BESIDE_NAME.live, 0);
    const rest = (total - taken - wanted) / open.size;
    const widthOf = (i: number) => needs[i]! + BESIDE_NAME.live + rest;
    const small = [...open].filter((i) => widthOf(i) < NARROW.w);
    if (small.length === 0 || small.length === open.size) {
      for (const i of open) widths.set(i, widthOf(i));
      break;
    }
    for (const i of small) {
      widths.set(i, NARROW.w);
      open.delete(i);
    }
  }
  const whole = needs.map((_, i) => Math.round(widths.get(i)!));
  whole[0]! += total - whole.reduce((sum, width) => sum + width, 0);
  return whole;
}

function spreadOf(row: readonly Standing[], letters: Letters): Spread {
  const of = (widths: number[], gap: number): Spread => {
    const all = widths.reduce((sum, width) => sum + width, 0) + gap * (widths.length - 1);
    return { widths, gap, all, asks: all, replaces: false };
  };
  const [first] = row;
  if (!first || row.length === 1) return { ...of([ONE], 0), asks: ONE };
  const live = row.filter(({ look }) => look !== "dropped");
  if (live.length < row.length) {
    const spread = of(
      row.map(({ look }) => (look === "dropped" ? REPLACED.dropped : REPLACED.live)),
      REPLACED.gap,
    );
    if (live.length === 0) return spread;
    return { ...spread, asks: spread.all - REPLACED.left - REPLACED.right, replaces: true };
  }
  const fits = live.every(({ name }) => letters.lines(name, NARROW.w - BESIDE_NAME.live) <= 2);
  return fits
    ? of(
        live.map(() => NARROW.w),
        NARROW.gap,
      )
    : of(shared(live.map(({ name }) => letters.need(name))), WIDE.gap);
}

// ---- the places --------------------------------------------------------------------------------

/** A row with the places of its steps in its feature, and as high as it is. */
interface Placed {
  steps: { step: Standing; x: number; w: number; h: number; own: number }[];
  /** The height of its steps that count, and of all. */
  h: number;
  whole: number;
  replaces: boolean;
  /** Its one step stands under the step that took the place of another one. */
  isUnder: boolean;
}

const liveOf = (steps: Placed["steps"]) => steps.filter(({ step }) => step.look !== "dropped");

/** The steps of a feature in the pixels of the feature, without their height above the ground. */
function placed(rows: readonly (readonly Standing[])[], letters: Letters) {
  const spreads = rows.map((row) => spreadOf(row, letters));
  const width = Math.max(ONE, ...spreads.map(({ asks }) => asks));
  /** The step that took the place of another one: those alone in the rows below stand under it. */
  let under: { x: number; w: number } | null = null;
  const all = rows.map((row, i): Placed => {
    const { gap, all: rowWidth, replaces, widths } = spreads[i]!;
    const isAlone = row.length === 1;
    if (!isAlone) under = null;
    const alone = under ?? {
      x: width <= FILLS ? 0 : Math.round((width - ALONE) / 2),
      w: width <= FILLS ? width : ALONE,
    };
    let x = isAlone
      ? alone.x
      : replaces && rowWidth > width
        ? -REPLACED.left
        : Math.round((width - rowWidth) / 2);
    const steps = row.map((step, at) => {
      const w = isAlone ? alone.w : widths[at]!;
      const own = heightOf(step, w, letters);
      const place = { step, x, w, h: own, own };
      x += w + gap;
      return place;
    });
    const isUnder = isAlone && under !== null;
    const live = liveOf(steps);
    if (replaces && live.length === 1) under = { x: live[0]!.x, w: live[0]!.w };
    // Steps side by side are as high as the highest. A dropped one stays as low as it is.
    const h = Math.max(0, ...(live.length > 0 ? live : steps).map((one) => one.h));
    for (const one of live) one.h = h;
    return { steps, h, whole: Math.max(h, ...steps.map((one) => one.h)), replaces, isUnder };
  });
  return { width, rows: all };
}

/** The space above a row. */
function gapOf(above: Placed, row: Placed): number {
  const isTodo = ({ steps }: Placed) => steps.every(({ step }) => isPlain(step));
  if (row.steps.length > 1 && above.steps.length === 1)
    return row.replaces ? GAP.dividesDropped : GAP.divides;
  if (row.steps.length === 1 && liveOf(above.steps).length > 1) return GAP.joins;
  if (isTodo(row)) return isTodo(above) ? GAP.todoToTodo : GAP.toTodo;
  return GAP.plain;
}

/** A step that stands no higher than one of another feature. */
interface Link {
  above: string;
  id: string;
}

type Feature = ReturnType<typeof placed>;

/** The height of each step above the ground, or null when these links cannot all be kept. */
function fall(features: readonly Feature[], links: readonly Link[]): Map<string, number> | null {
  const rows = features.reduce((sum, feature) => sum + feature.rows.length, 0);
  let tops = new Map<string, number>();
  // A link moves the rows below it, which can have links of their own: no more than all rows.
  for (let turn = 0; turn <= rows + 1; turn++) {
    const next = new Map<string, number>();
    for (const feature of features) {
      let y = FIRST_ROW;
      feature.rows.forEach((row, i) => {
        const above = feature.rows[i - 1];
        // Below a step that replaced another one its own steps go on, beside the dropped one.
        if (above) y += (row.isUnder ? above.h : above.whole) + gapOf(above, row);
        for (const { step } of row.steps)
          for (const link of links)
            if (link.id === step.id) y = Math.max(y, tops.get(link.above) ?? 0);
        for (const { step } of row.steps) next.set(step.id, y);
      });
    }
    if ([...next].every(([id, y]) => tops.get(id) === y)) return next;
    tops = next;
  }
  return null;
}

/** The links that can be kept, all of them in nearly every plan. */
function topsOf(features: readonly Feature[], links: readonly Link[]): Map<string, number> {
  const all = fall(features, links);
  if (all) return all;
  // Two features that wait for each other in turn, with steps side by side: a link that would push
  // its own steps down for ever is left out, in the order of the plan.
  let kept: Link[] = [];
  let tops = fall(features, kept)!;
  for (const link of links) {
    const more = fall(features, [...kept, link]);
    if (!more) continue;
    kept = [...kept, link];
    tops = more;
  }
  return tops;
}

/** How far a feature has to move to the right so that its blocks stand clear of those before it. */
function clearOf(own: readonly Box[], others: readonly Box[]): number {
  let most = 0;
  for (const a of others)
    for (const b of own)
      if (a.y < bottom(b) + APART && b.y < bottom(a) + APART)
        most = Math.max(most, right(a) + APART - b.x);
  return most;
}

export function layoutOf(
  features: readonly { id: string }[],
  steps: readonly Standing[],
  letters: Letters,
): Layout {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const before = beforeOf(steps);
  const rows = rowsOf(steps, before);
  const own = features.map(({ id }) => ({
    id,
    rows: rows.get(id) ?? [],
    ...{
      placed: placed(
        (rows.get(id) ?? []).map((row) => row.map((one) => byId.get(one)!)),
        letters,
      ),
    },
  }));
  const links = steps.flatMap(({ id, feature, look }) =>
    look === "dropped"
      ? []
      : before
          .get(id)!
          .filter((above) => byId.get(above)!.feature !== feature)
          .map((above) => ({ above, id })),
  );
  const tops = topsOf(
    own.map((feature) => feature.placed),
    links,
  );

  const blocks = new Map<string, Box>();
  const columns: Column[] = [];
  let x = EDGE;
  for (const { id, rows: names, placed: feature } of own) {
    const boxes = feature.rows.flatMap((row) =>
      row.steps.map(({ step, x: left, w, h }) => ({
        id: step.id,
        box: { x: x + left, y: tops.get(step.id)!, w, h },
      })),
    );
    const push = clearOf(
      boxes.map(({ box }) => box),
      [...blocks.values()],
    );
    for (const one of boxes) blocks.set(one.id, { ...one.box, x: one.box.x + push });
    columns.push({ feature: id, rows: names, x: x + push, y: HEAD.y, w: feature.width, h: HEAD.h });
    x += push + feature.width + BETWEEN;
  }

  const last = columns.at(-1);
  const end = last ? right(last) : EDGE + ENDS.w;
  const lowest = Math.max(HEAD.y + HEAD.h, ...[...blocks.values()].map(bottom));
  const middle = Math.round((EDGE + end - ENDS.w) / 2);
  const goal = { x: middle, y: lowest + BELOW, ...ENDS };
  return {
    ...{ columns, blocks, before },
    own: new Map(
      own.flatMap(({ placed: { rows: all } }) =>
        all.flatMap((row) => row.steps.map((one) => [one.step.id, one.own] as const)),
      ),
    ),
    plan: { x: middle, y: TOP_EDGE, ...ENDS },
    end: goal,
    width: Math.max(end + EDGE, ...[...blocks.values()].map((box) => right(box) + REPLACED.right)),
    height: bottom(goal) + TOP_EDGE,
  };
}
