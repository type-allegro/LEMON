// What the person chose on the canvas of Lite (docs/canvas-timeline.md section 12). It stands apart
// from the parts, so that the board, the panel and the card of a step speak of the same thing, and
// it survives a change of the mode. Another project begins with everything as it is at first.
import { create } from "zustand";
import { useView } from "../state/view.ts";

/**
 * A level of the zoom shows other things, not the same things larger (SPEC.md 7.4): the features,
 * the steps as marks, the blocks, the code. A plan of five features or more has 35 and 70 (7.5).
 */
export type Level = 25 | 35 | 60 | 70 | 100 | 200;

/** A view in the place of the board: two answers side by side, or applying (SPEC.md 7.7, 7.8). */
export interface Page {
  kind: "two" | "apply";
  request: string;
}

export interface Chosen {
  /** Null: the level the plan begins with, 100, or 70 for a plan of five features or more. */
  zoom: Level | null;
  /** Where the person moved the board to; null where it stands by itself. */
  place: { x: number; y: number } | null;
  /** The step whose card is open. */
  step: string | null;
  /** The step or the feature the next level is centred on. */
  focus: string | null;
  /** The panel is unfolded. */
  panel: boolean;
  /** The request that is shown wide. */
  wide: string | null;
  /** The request the pointer is on: the board marks the steps it holds. */
  hot: string | null;
  page: Page | null;
  /** The sheet of a narrow window is up. */
  sheet: boolean;
  /** The message bar is open. */
  bar: boolean;
  /** The conversation the person chose there; null for the one the canvas follows. */
  talk: string | null;
  /** Which blocks of a plan of five features or more stay clear. */
  filter: "all" | "moving" | "mine";
}

const FIRST: Chosen = {
  zoom: null,
  place: null,
  step: null,
  focus: null,
  panel: true,
  wide: null,
  hot: null,
  page: null,
  sheet: true,
  bar: false,
  talk: null,
  filter: "all",
};

export interface Canvas extends Chosen {
  set(change: Partial<Chosen>): void;
}

export const useCanvas = create<Canvas>((set) => ({ ...FIRST, set: (change) => set(change) }));

useView.subscribe((now, before) => {
  if (now.project !== before.project) useCanvas.setState(FIRST);
});
