// The keys of the timeline and of the list of events (docs/desktop.md section 15.4).
import type { KeyboardEvent } from "react";
import { presses } from "../../state/keys.ts";
import { go, goBy, playOrPause, zoom } from "./stage.ts";

const MINUTE = 60_000;
/** One press of + shows two thirds of the time, one of − half as much more. */
export const ZOOM_STEP = 1.5;

/** Moves the line of time or the picture. Whoever used the key before says so (`preventDefault`). */
export function timelineKeys(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.target instanceof Element && event.target.closest("button")) return;
  const { key, shiftKey, nativeEvent } = event;
  if (key === "ArrowLeft") shiftKey ? goBy(-MINUTE) : go("previous");
  else if (key === "ArrowRight") shiftKey ? goBy(MINUTE) : go("next");
  else if (key === "Home") go("first");
  else if (key === "End") go("now");
  else if (key === " ") playOrPause();
  else if (presses("+", nativeEvent)) zoom(1 / ZOOM_STEP);
  else if (presses("−", nativeEvent)) zoom(ZOOM_STEP);
  else return;
  event.preventDefault();
}
