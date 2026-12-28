// Whether the name of a step fits in one line (docs/desktop.md 11.2). A block has a fixed size, so
// the width of the letters decides, and no block has to be drawn to find it out.

/** As `.lite-name` draws it. */
const SIZE = 14;
const FONT = `600 ${SIZE}px`;
const SPACING = -0.01;

let brush: CanvasRenderingContext2D | null | undefined;
const known = new Map<string, number>();
/** Names of plans that are gone are not kept for ever. */
const MOST = 2000;

function widthOf(text: string): number {
  const before = known.get(text);
  if (before !== undefined) return before;
  if (brush === undefined) {
    brush = document.createElement("canvas").getContext("2d");
    if (brush) {
      const family = getComputedStyle(document.documentElement).getPropertyValue("--font-text");
      brush.font = `${FONT} ${family || "sans-serif"}`;
      brush.letterSpacing = `${SIZE * SPACING}px`;
    }
  }
  const width = brush?.measureText(text).width ?? 0;
  if (known.size >= MOST) known.clear();
  known.set(text, width);
  return width;
}

/** The room of a name in a block, and at a distance from the check and the mark of a finished one. */
const ROOM = { plain: 153, check: 140, mark: 114 } as const;

export const isLong = (name: string, beside: keyof typeof ROOM): boolean =>
  widthOf(name) > ROOM[beside];
