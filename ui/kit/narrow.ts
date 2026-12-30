// Below 720 pixels the canvas and the timeline show one thing at a time
// (docs/design/canvas-timeline/SPEC.md chapter 12). The screens of docs/desktop.md turn at 760
// (ui/state/narrow.ts).
import { useSyncExternalStore } from "react";

/** The first width, in px, at which the window is not narrow. */
export const NARROW = 720;

const query = `(width < ${NARROW}px)`;

function watch(changed: () => void): () => void {
  const list = window.matchMedia(query);
  list.addEventListener("change", changed);
  return () => list.removeEventListener("change", changed);
}

export const useNarrowWindow = (): boolean =>
  useSyncExternalStore(watch, () => window.matchMedia(query).matches);
