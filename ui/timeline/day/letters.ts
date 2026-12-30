// The width of the name of a clip as day.css draws it: no clip has to be drawn to find it out.
import { useSyncExternalStore } from "react";

/** As `.tl-day-name` draws it. */
const SIZE = 14;
const FONT = `600 ${SIZE}px "Geist", "Pretendard Variable", Pretendard, system-ui, sans-serif`;
const SPACING = -0.02;

type WidthOf = (text: string) => number;

let brush: CanvasRenderingContext2D | null | undefined;

function measuring(): WidthOf {
  const known = new Map<string, number>();
  return (text) => {
    const before = known.get(text);
    if (before !== undefined) return before;
    brush ??= document.createElement("canvas").getContext("2d");
    if (brush) {
      brush.font = FONT;
      brush.letterSpacing = `${SIZE * SPACING}px`;
    }
    const width = brush?.measureText(text).width ?? 0;
    known.set(text, width);
    return width;
  };
}

let widthOf = measuring();

/** A font that came later draws the letters with another width: then all are measured again. */
function watch(changed: () => void): () => void {
  const again = () => {
    widthOf = measuring();
    changed();
  };
  document.fonts.addEventListener("loadingdone", again);
  return () => document.fonts.removeEventListener("loadingdone", again);
}

export const useWidthOf = (): WidthOf => useSyncExternalStore(watch, () => widthOf);
