// The keys of the time (SPEC.md chapter 13): the arrows go to what happened before and after, and the
// space bar lets the line run and stops it. The frame offers them under the four tabs alone.
import { useEffect } from "react";
import { useCommand } from "../state/keys.ts";
import { before, next, play, stop } from "./bench/moves.ts";
import { useTimeline } from "./state.ts";

const BEFORE = { keys: "ArrowLeft", run: before };
const NEXT = { keys: "ArrowRight", run: next };
/** What the space bar presses itself, or takes as a letter. */
const TAKES =
  "button, a, input, textarea, select, summary, [role=button], [role=tab], [role=slider], [role=separator], [contenteditable]";
/** The dialogs and menus that are open have the keys (ui/state/keys.ts). */
const OVER = `[role="dialog"][data-state="open"], [role="menu"][data-state="open"]`;

export function useTimeKeys(on: boolean): void {
  // A part that has the arrows for itself, as the line of now and the scale of the zoom, takes them
  // before the window hears them.
  useCommand("time.before", on ? BEFORE : null);
  useCommand("time.next", on ? NEXT : null);
  useEffect(() => {
    if (!on) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== " " || event.defaultPrevented || event.repeat) return;
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest(TAKES)) return;
      if (document.querySelector(OVER)) return;
      event.preventDefault();
      if (useTimeline.getState().playing) stop();
      else play();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [on]);
}
