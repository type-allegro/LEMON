// What the Lite map is made of (docs/desktop.md chapter 11): the sizes of the contract and the types
// the layouts answer with. All numbers are pixels of the map at 100%, with 0,0 at its upper left
// corner below the title bar; the component draws them at `scale`.

/** A step's block (11.3): 180 wide, 40 high, 80 while in progress or waiting. */
export const WIDTH = 180;
export const SMALL = 40;
export const TALL = 80;
/** The first column, and the margin wanted at the right. */
export const EDGE = 60;
/** The least margin at the right: what the drafts keep beside the open request panel. */
export const LEAST_EDGE = 40;
export const TRUNK_X = 40;
/** The trunk begins at the bar of the header. */
export const TRUNK_TOP = 96;
/** The middle of the first line. */
export const FIRST_LINE = 180;
/** Lines turn this far from a block (11.3: the goal is joined 20 before it). */
export const TURN = 20;
/** The width the request panel takes off the map. */
export const PANEL = 360;
/** A map is drawn between these scales (11.3); what needs less is shown from afar. */
export const LEAST_SCALE = 0.75;
/** The place of the header above the map: title, percentage, bar, and why the value fell. */
export const HEADER: Box = { x: 40, y: 20, width: 480, height: 80 };

export interface Point {
  x: number;
  y: number;
}

/** `x` and `y` are the upper left corner. */
export interface Box extends Point {
  width: number;
  height: number;
}

/** The looks of section 11.2. */
export type Look = "todo" | "done" | "doing" | "waiting" | "dropped";

/** One block: a step, a feature seen from afar, or an instruction of a conversation without a plan. */
export interface Block extends Box {
  /** The ID of the step, the feature or the instruction. */
  id: string;
  look: Look;
  /** How far it is filled from the left, 0 to 1. */
  share: number;
  /** It came with the last change and carries a plus. */
  fresh: boolean;
  /** It waits, but the request on top is another one: a weaker yellow. */
  later: boolean;
  /** Drawn with its tasks (11.5). It lies above the lines that begin at it. */
  opened: boolean;
  /** The conversations that work or worked on it. */
  owners: readonly string[];
  /** 0 to 1: how much of it is seen while the map changes. 1 in a standing layout. */
  shown: number;
}

/** The name of a feature above its first block. A longer name ends with an ellipsis at `width`. */
export interface Heading extends Box {
  feature: string;
  /** 0 to 100. */
  percent: number;
  shown: number;
}

/** Why a step came (above its block) or went (below it). It ends with an ellipsis at `width`. */
export interface ReasonLine extends Box {
  step: string;
  place: "above" | "below";
  /** The agent's words. */
  text: string;
  shown: number;
}

/** A way between two blocks: straight pieces, corners rounded by 8 when drawn. */
export interface Line {
  /** Null for the trunk. */
  from: string | null;
  /** Null for the goal. */
  to: string | null;
  points: readonly Point[];
  /** The way was already gone: dark, and drawn after the grey ones. */
  gone: boolean;
  shown: number;
}

/** The upright line at the left that every beginning leaves from. */
export interface Trunk {
  x: number;
  top: number;
  bottom: number;
}

export interface Goal extends Box {
  done: boolean;
}

/**
 * The lines of a feature a step stands on, counted from the top: `lo` and `hi` are the same, or the
 * two outer lines a step stands in the middle of.
 */
export interface Row {
  lo: number;
  hi: number;
}
export type Rows = ReadonlyMap<string, Row>;

/** Every place of one map. */
export interface Layout {
  kind: "near" | "far" | "free";
  /** What it is drawn at, 0.75 to 1. */
  scale: number;
  /** The scale at which all of it is seen, 1 at most. Below 0.75 it does not fit. */
  fit: number;
  /** The right and the lower end of what is drawn, without a margin. */
  width: number;
  height: number;
  blocks: readonly Block[];
  headings: readonly Heading[];
  reasons: readonly ReasonLine[];
  lines: readonly Line[];
  trunk: Trunk | null;
  goal: Goal | null;
  /** For the `rows` of the next view of the same kind: a step keeps its row (11.6). */
  rows: Rows;
}

/** What a layout depends on beside the plan. */
export interface View {
  /** The place below the title bar, with the part the request panel covers. */
  width: number;
  height: number;
  /** The request panel is open. */
  panel: boolean;
  /** The steps that wait for the person (8.1). */
  waiting: readonly string[];
  /** The step of the request on top of the panel; null without one, and then all wait alike. */
  asking: string | null;
  /** The step drawn with its tasks; `height` is its measured height, null until it was drawn. */
  opened: { step: string; height: number | null } | null;
  /** The steps the last change brought and those it dropped, as long as they are marked (11.2). */
  came: readonly string[];
  went: readonly string[];
  /** The rows of the layout before, of the same kind. */
  rows?: Rows;
}

export const clamp = (value: number, least: number, most: number): number =>
  Math.min(most, Math.max(least, value));

/** The width the map has beside the request panel. */
export const free = (view: Pick<View, "width" | "panel">): number =>
  Math.max(1, view.width - (view.panel ? PANEL : 0));

/** In the plan's order; what has the same number keeps its place in the list. */
export const inOrder = <T extends { order: number }>(list: readonly T[]): T[] =>
  [...list].sort((a, b) => a.order - b.order);
