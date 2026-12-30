// Where the parts of the other levels stand (docs/canvas-timeline.md section 12, and SPEC.md 7.4 and
// 17 of the reference). Pure: the same plan gives the same places. As at 100 % everything is in the
// pixels of the plan, from its own upper left corner, which at first lies right below the title bar.
import type { StepLook } from "../../scene/types.ts";
import { bottom, right, type Box, type Column, type Layout } from "../world/layout.ts";
import { pathOf, type Point, type Wire, type WireLook } from "../world/paths.ts";

/** What stays free below the last part. */
const FOOT = 22;

// ---- 25 % ----------------------------------------------------------------------------------------

const CARD = { w: 146, h: 150, gap: 16 };
/** The cards stand a little above the middle of the board, and clear of the large percentage. */
const HIGHEST = 130;
const ABOVE_MIDDLE = 105;
const BAR = { w: 80, h: 14 };
/** Between a bar and the cards, and how far from the cards the lines run across. */
const TO_BAR = 38;
const ACROSS = 20;

export interface Far {
  /** The bar of the plan and the one of the end. */
  plan: Box;
  end: Box;
  /** The card of each feature, by its ID, in the order of the plan. */
  cards: ReadonlyMap<string, Box>;
  wires: readonly Wire[];
  width: number;
  height: number;
}

const wire = (id: string, points: readonly Point[], look: WireLook): Wire => ({
  ...{ id, d: pathOf(points), end: points.at(-1)!, look, agent: null },
});

/** `board` is the height of the board. The lines are solid where the plan was accepted and is done. */
export function farOf(
  features: readonly { id: string }[],
  board: number,
  { isAccepted, isDone }: { isAccepted: boolean; isDone: boolean },
): Far {
  const every = CARD.w + CARD.gap;
  const width = Math.max(BAR.w, every * features.length - CARD.gap);
  const middle = width / 2;
  const top = Math.max(HIGHEST, Math.round(board / 2 - ABOVE_MIDDLE));
  const low = top + CARD.h;
  const cards = new Map(
    features.map(({ id }, i) => [id, { x: i * every, y: top, w: CARD.w, h: CARD.h }] as const),
  );
  const left = middle - BAR.w / 2;
  const end = { x: left, y: low + TO_BAR, ...BAR };
  const wires = [...cards].flatMap(([id, { x }]) => {
    const own = x + CARD.w / 2;
    const way = (from: Point, at: number, to: Point) => [
      ...[from, { x: from.x, y: at }, { x: to.x, y: at }, to],
    ];
    const above = way({ x: middle, y: top - TO_BAR }, top - ACROSS, { x: own, y: top });
    const below = way({ x: own, y: low }, low + ACROSS, { x: middle, y: end.y });
    return [
      wire(`plan-${id}`, above, isAccepted ? "done" : "todo"),
      wire(`end-${id}`, below, isDone ? "done" : "todo"),
    ];
  });
  return {
    ...{ cards, wires, width, end },
    plan: { x: left, y: top - TO_BAR - BAR.h, ...BAR },
    height: bottom(end) + FOOT,
  };
}

// ---- 60 % ----------------------------------------------------------------------------------------

/** The width of a feature, and from one to the next. */
const LIST = { w: 140, every: 172 };
const HEAD = { y: 126, h: 40 };
/** The first step, from one to the next, and how high each is. */
const STEP = { y: 186, every: 43, h: 21 };
/** What the mark takes before the name, and what stays free behind the name. */
const MARK = 26;
const BEHIND = 12;
/** The line to the next step begins below the middle of the mark. */
const LINE = { x: 8, h: 18 };

export interface ListedStep {
  id: string;
  look: StepLook;
}

export interface ListedMark extends Point {
  id: string;
  /** How wide its name can be. */
  room: number;
  /** The line to the step below: dashed to one that has not begun. Null below the last one. */
  next: (Point & { h: number; look: "done" | "todo" }) | null;
}

export interface Mid {
  lists: readonly { feature: string; head: Box; steps: readonly ListedMark[] }[];
  width: number;
  height: number;
}

/** `steps`: those of each feature in the order of the plan. */
export function midOf(features: readonly { id: string; steps: readonly ListedStep[] }[]): Mid {
  /** A name goes on over the features beside it as far as they have no step in its row. */
  const roomAt = (at: number, row: number): number => {
    const next = features.findIndex(({ steps }, i) => i > at && steps.length > row);
    return ((next < 0 ? features.length : next) - at) * LIST.every - MARK - BEHIND;
  };
  const lists = features.map(({ id: feature, steps }, at) => {
    const x = at * LIST.every;
    return {
      ...{ feature, head: { x, y: HEAD.y, w: LIST.w, h: HEAD.h } },
      steps: steps.map(({ id }, row): ListedMark => {
        const y = STEP.y + row * STEP.every;
        const below = steps[row + 1];
        const look = below?.look === "todo" ? "todo" : "done";
        return {
          ...{ id, x, y, room: roomAt(at, row) },
          next: below ? { x: x + LINE.x, y: y + STEP.h, h: LINE.h, look } : null,
        };
      }),
    };
  });
  const rows = Math.max(0, ...features.map(({ steps }) => steps.length));
  const lowest = rows === 0 ? HEAD.y + HEAD.h : STEP.y + (rows - 1) * STEP.every + STEP.h;
  return {
    lists,
    width: Math.max(LIST.w, features.length * LIST.every - (LIST.every - LIST.w)),
    height: lowest + FOOT,
  };
}

// ---- 200 % ---------------------------------------------------------------------------------------

/** The width of every block, between two of a row, between two rows and between two features. */
export const DEEP = { w: 720, beside: 56, below: 60, features: 120 } as const;
/** The lines between the blocks have larger corners, and turn so far above the block they lead to. */
export const DEEP_WAYS = { corner: 16, turns: 24, isWhole: false } as const;

/** What stands in a block, as far as its height hangs on it. */
export interface Inside {
  /** The lines of the words below its name. */
  lead: number;
  /** The rows of its code, those of them that only say that lines are left out, and a last one. */
  code: { rows: number; gaps: number; hasMore: boolean } | null;
  tasks: number;
  results: number;
}

/** The heights of the parts of a block, as levels.css draws them. */
const PART = {
  edges: 44,
  head: 34,
  lead: { box: 15, line: 25 },
  code: { box: 30, line: 25, gap: 17 },
  tasks: { box: 14, line: 26 },
  results: { box: 68, line: 46 },
};
/** What the edges of a block and the mark before its words leave for them. */
export const DEEP_ROOM = DEEP.w - 2 * 24 - 36;

export function heightOf({ lead, code, tasks, results }: Inside): number {
  const of = ({ box, line }: { box: number; line: number }, count: number) =>
    count === 0 ? 0 : box + line * count;
  const rows = code ? code.rows - code.gaps + (code.hasMore ? 1 : 0) : 0;
  return (
    PART.edges +
    PART.head +
    of(PART.lead, lead) +
    of(PART.code, rows) +
    (code ? code.gaps * PART.code.gap : 0) +
    of(PART.tasks, tasks) +
    of(PART.results, results)
  );
}

/** How many lines some words take in so much room, which break only between words. */
export function linesIn(text: string, room: number, width: (text: string) => number): number {
  const space = width(" ");
  let [count, filled] = [1, 0];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const own = width(word);
    if (filled > 0 && filled + space + own > room) [count, filled] = [count + 1, 0];
    else if (filled > 0) filled += space;
    // A word that is longer than a line is broken.
    const more = Math.max(0, Math.ceil(own / room) - 1);
    count += more;
    filled += own - more * room;
  }
  return count;
}

/**
 * How far down each step stands. As at 100 % a step stands no higher than one of another feature that
 * it comes after. `kept` has only such links as the plan at 100 % keeps, so that they can be kept here
 * too: no row then waits for itself.
 */
function topsOf(
  columns: readonly Column[],
  kept: ReadonlyMap<string, readonly string[]>,
  heights: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const tops = new Map<string, number>();
  for (let moved = true; moved;) {
    moved = false;
    for (const { rows } of columns) {
      let y = 0;
      for (const row of rows) {
        const others = row.flatMap((id) => kept.get(id) ?? []);
        y = Math.max(y, ...others.map((id) => tops.get(id) ?? 0));
        moved ||= tops.get(row[0]!) !== y;
        for (const id of row) tops.set(id, y);
        y += Math.max(...row.map((id) => heights.get(id) ?? 0)) + DEEP.below;
      }
    }
  }
  return tops;
}

/**
 * The plan at 100 % with blocks as wide as they are at 200 % and as high as `heights` says: the same
 * rows in the same order. The block of the plan, the heads and the end are not drawn there.
 */
export function deepOf(plan: Layout, heights: ReadonlyMap<string, number>): Layout {
  const { columns: usual, blocks: places, before } = plan;
  const columnOf = new Map(usual.flatMap(({ rows }, i) => rows.flat().map((id) => [id, i])));
  const kept = new Map(
    [...places].map(([id, { y }]) => [
      id,
      (before.get(id) ?? []).filter(
        (one) => columnOf.get(one) !== columnOf.get(id) && places.get(one)!.y <= y,
      ),
    ]),
  );
  const tops = topsOf(usual, kept, heights);
  const every = DEEP.w + DEEP.beside;
  const blocks = new Map<string, Box>();
  let x = 0;
  const columns = usual.map((column): Column => {
    const most = Math.max(0, ...column.rows.map((row) => row.length));
    const w = Math.max(0, most * every - DEEP.beside);
    for (const row of column.rows)
      row.forEach((id, i) => {
        const left = x + ((most - row.length) * every) / 2 + i * every;
        blocks.set(id, { x: left, y: tops.get(id)!, w: DEEP.w, h: heights.get(id) ?? 0 });
      });
    const own = { ...column, x, y: 0, w, h: 0 };
    if (w > 0) x += w + DEEP.features;
    return own;
  });
  const all = [...blocks.values()];
  return {
    ...{ ...plan, columns, blocks },
    width: Math.max(0, ...all.map(right)),
    height: Math.max(0, ...all.map(bottom)),
  };
}
