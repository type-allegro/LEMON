// How wide a text is in the fonts of the timeline, for texts that have to find a place before they
// are drawn.
import { useSyncExternalStore } from "react";

/** The letters as the style sheets of both views draw them. */
export interface Letters {
  /** Weight and size, such as `600 17px`. */
  font: string;
  family: "text" | "code" | "count";
  /** `letter-spacing` in px. */
  spacing?: number;
}

const FAMILIES = {
  text: '"Geist", "Pretendard Variable", Pretendard, system-ui, sans-serif',
  code: '"JetBrains Mono", "Pretendard Variable", Pretendard, monospace',
  count: '"Geist Mono", "Pretendard Variable", Pretendard, monospace',
} as const;

let brush: CanvasRenderingContext2D | null | undefined;
const known = new Map<string, number>();
/** Names of plans that are gone are not kept for ever. */
const MOST = 2000;

export function widthOf(text: string, { font, family, spacing = 0 }: Letters): number {
  const key = `${font} ${family} ${text}`;
  const before = known.get(key);
  if (before !== undefined) return before;
  brush ??= document.createElement("canvas").getContext("2d");
  if (!brush) return 0;
  brush.font = `${font} ${FAMILIES[family]}`;
  brush.letterSpacing = `${spacing}px`;
  const width = Math.ceil(brush.measureText(text).width);
  if (known.size >= MOST) known.clear();
  known.set(key, width);
  return width;
}

/** Counts the fonts that came: a text that was measured before had the letters of another one. */
let loaded = 0;
function watch(changed: () => void): () => void {
  const look = () => {
    loaded += 1;
    known.clear();
    changed();
  };
  document.fonts.addEventListener("loadingdone", look);
  return () => document.fonts.removeEventListener("loadingdone", look);
}

/** Draws the component again when a font came. */
export const useFonts = (): number => useSyncExternalStore(watch, () => loaded);
