// Where the card of a step stands: beside its block, inside the frame (SPEC.md 7.3).
import { useLayoutEffect, useState, type RefObject } from "react";
import { useCanvas } from "../state.ts";
import { PANEL_OVER } from "../measures.ts";

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The measures of the reference. */
const CARD = 300;
const GAP = 14;
const EDGE = 10;
/** What floats at the lower edge of the board stays free. */
const FOOT = 70;

/**
 * At the right of the block where there is room before `end`, else at its left. `block` is measured
 * from the corner of the frame, and `height` is that of the card.
 */
export function placeOf(
  block: Box,
  frame: { width: number; height: number; end: number },
  height: number,
): { left: number; top: number } {
  const right = block.left + block.width + GAP;
  const lowest = Math.max(EDGE, frame.height - height - FOOT);
  // A block can lie outside the frame: its card stays in it.
  const last = Math.max(EDGE, frame.width - CARD - EDGE);
  const left = right + CARD < frame.end ? right : block.left - CARD - GAP;
  return {
    left: Math.round(Math.min(last, Math.max(EDGE, left))),
    top: Math.round(Math.min(lowest, Math.max(EDGE, block.top - 4))),
  };
}

export const blockOf = (step: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`.cv [data-step="${CSS.escape(step)}"]`);

/**
 * The place of the card of a step, null while its block is not on the board. It is looked up when the
 * board was moved, when a block changed its size or went to its place, and when the card is drawn.
 */
export function usePlace(step: string, card: RefObject<HTMLElement | null>) {
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const zoom = useCanvas((chosen) => chosen.zoom);
  const moved = useCanvas((chosen) => chosen.place);
  const panel = useCanvas((chosen) => chosen.panel);
  const wide = useCanvas((chosen) => chosen.wide);

  useLayoutEffect(() => {
    const frame = document.querySelector<HTMLElement>(".cv");
    if (!frame) return;
    const look = () => {
      const block = blockOf(step);
      if (!block) return setPlace(null);
      const outer = frame.getBoundingClientRect();
      const inner = block.getBoundingClientRect();
      // In a small window the panel lies over the board, and so does the card.
      const beside = outer.width >= PANEL_OVER && frame.querySelector(".cv-panel");
      const next = placeOf(
        {
          ...{ left: inner.left - outer.left, top: inner.top - outer.top },
          ...{ width: inner.width, height: inner.height },
        },
        {
          ...{ width: outer.width, height: outer.height },
          end: beside ? beside.getBoundingClientRect().left - outer.left - 6 : outer.width,
        },
        card.current?.offsetHeight ?? 0,
      );
      setPlace((now) => (now && now.left === next.left && now.top === next.top ? now : next));
    };
    look();
    const sizes = new ResizeObserver(look);
    sizes.observe(frame);
    const block = blockOf(step);
    if (block) sizes.observe(block);
    if (card.current) sizes.observe(card.current);
    // Blocks and the board go to a new place in a moment (SPEC.md chapter 6).
    frame.addEventListener("transitionend", look);
    return () => {
      sizes.disconnect();
      frame.removeEventListener("transitionend", look);
    };
  }, [step, card, zoom, moved, panel, wide, place === null]);
  return place;
}
