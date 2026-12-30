// The pill of the conversation ends before the panel begins, in every width, language and state. What
// it can do without goes first, and it is measured after each step.
import { useLayoutEffect, useState, type CSSProperties } from "react";
import { PANEL_ROOM } from "../measures.ts";

export interface Step {
  words: "long" | "short" | "none";
  /** It stands above the pill of the zoom, where a line has more room. */
  up?: boolean;
}

/** From the second one on the keys of its button are not shown. */
export const FOLLOW: readonly Step[] = [
  { words: "long" },
  { words: "long" },
  { words: "short" },
  { words: "none" },
  { words: "short", up: true },
  { words: "none", up: true },
];
/** The kinds of a filter have no shorter words: last, the way to the message bar is its balloon alone. */
export const FILTER: readonly Step[] = [
  { words: "long" },
  { words: "long" },
  { words: "long", up: true },
  { words: "none", up: true },
];

/** Where the pill of the zoom begins. */
export const EDGE = 36;
/** The next pill begins at least so far behind it. */
const BEHIND = 12;
/**
 * Where a pill beside that of the zoom begins: where the reference has it, and behind the zoom where
 * the words of that are longer in another language. `zoom` is the width of its pill.
 */
export const besideZoom = (designed: number, zoom: number): number =>
  Math.max(designed, EDGE + zoom + BEHIND);

export interface Fit extends Step {
  /** For the element of the pill. */
  pill: { ref: (box: HTMLElement | null) => void; style: CSSProperties; "data-tight"?: true };
}

/**
 * `width` is that of the board, `left` where the pill begins there. `what` is what it says and has: it
 * begins with all of it again when that changes.
 */
export function useFit(steps: readonly Step[], width: number, left: number, what: string): Fit {
  const [box, setBox] = useState<HTMLElement | null>(null);
  const [at, setAt] = useState(0);
  const asked = `${width} ${left} ${what}`;
  const [was, setWas] = useState(asked);
  if (was !== asked) {
    setWas(asked);
    setAt(0);
  }
  const step = steps[at] ?? { words: "none" };
  const begins = step.up ? EDGE : left;
  useLayoutEffect(() => {
    if (!box || width === 0 || at >= steps.length - 1) return;
    if (begins + box.offsetWidth > width - PANEL_ROOM) setAt(at + 1);
  }, [box, steps, width, at, begins, asked]);
  return {
    ...step,
    pill: {
      ref: setBox,
      style: { left: begins, ...(step.up && { bottom: 66 }) },
      ...(at > 0 && { "data-tight": true }),
    },
  };
}
