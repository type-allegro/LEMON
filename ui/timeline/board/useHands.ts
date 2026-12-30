// What the pointer and the wheel do to the time, on the board and on the rows below it.
import { useEffect, useRef } from "react";
import { useTimeline } from "../state.ts";
import { watchHands } from "./hands.ts";
import { MINUTE, moved, seenOf, wheeled } from "./seen.ts";
import { showAt, useStand, type Known } from "./times.ts";

/** `scrolls`: the rows are higher than their place, so the wheel is theirs. */
export function useHands(box: HTMLElement | null, known: Known | null, scrolls = false): void {
  const last = useRef({ known, scrolls });
  last.current = { known, scrolls };
  useEffect(() => {
    if (!box) return;
    /** What is seen now: the state can be further than what was drawn. */
    const now = () => {
      const { known } = last.current;
      const { x, width } = useStand.getState();
      if (!known || x === null || width <= 0) return null;
      const { span, from, set } = useTimeline.getState();
      const seen = seenOf(known, span, from);
      return { known, seen, set, x, perMs: width / (span * MINUTE) };
    };
    let held: { from: number; perMs: number } | null = null;
    return watchHands(box, {
      hold: () => {
        const all = now();
        held = all && { from: all.seen.from, perMs: all.perMs };
        useStand.setState({ moves: true });
      },
      pan: (dx) => {
        const all = now();
        if (all && held) all.set({ from: moved(all.known, held.from, -dx / held.perMs) });
      },
      roll: (dx) => {
        const all = now();
        if (!all) return;
        useStand.setState({ moves: true });
        all.set({ from: moved(all.known, all.seen.from, dx / all.perMs) });
      },
      zoom: (turn, x) => {
        const all = now();
        if (!all) return;
        useStand.setState({ moves: true });
        const around = all.seen.from + (x - all.x) / all.perMs;
        all.set(wheeled(all.known, all.seen, around, turn));
      },
      // The board can move under the line: the places are those of the press.
      line: () => {
        const all = now();
        if (!all) return () => {};
        const { seen, x: left, perMs } = all;
        return (x) => {
          if (last.current.known) showAt(last.current.known, seen.from + (x - left) / perMs);
        };
      },
      rest: () => {
        held = null;
        useStand.setState({ moves: false });
      },
      scrolls: () => last.current.scrolls,
    });
  }, [box]);
}
