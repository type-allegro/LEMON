// The sizes of the approved screens (docs/design/app/screens/pro.css and pro.js), in pixels at the
// zoom a level is drawn at in its own size. Every calculation of the map takes them from here.

/** Level Files: a box per folder. */
export const BOX = {
  /** The width of a column, and the wider ones a column takes for long names. */
  widths: [176, 216, 256],
  /** The heading with the line below it. */
  head: 27,
  row: 24,
  /** A row with a second line: somebody works on the file, or it waits. */
  tall: 42,
  border: 1,
  /** From the left side of a row to its name, and from the end of the row to its right side. */
  nameLeft: 24,
  nameRight: 9,
  /** Between a name and what stands at the right of it. */
  aside: 6,
  /** Between two boxes, one over the other: a grey line and the name on a white one fit in it. */
  gap: 44,
  /** Up to this many files a box shows them all. */
  files: 12,
} as const;

export const FRAME = {
  /** From the side of a frame to the boxes in it. */
  pad: 12,
  /** Over the first box of the first column, where the name of the frame stands; and of the others. */
  title: 28,
  top: 16,
  bottom: 16,
  titleLeft: 9,
} as const;

/** The space between two columns, where the lines turn. */
export const CHANNEL = {
  least: 44,
  /** The first grey line, clear of the side of a frame, and the distance from one to the next. */
  first: 17,
  step: 5,
  /** The least distance, for lines that come to a channel which keeps its width. */
  near: 2.5,
  /** What stays free for white lines at the right of the grey ones, before the next column. */
  hot: 22,
  /** It becomes wider by this at once, so that one more line seldom moves what is right of it. */
  grow: 20,
  /** At most this many grey lines side by side; more of them share their way. */
  lanes: 24,
} as const;

/** The map begins here; what stands apart begins this far below the rest. */
export const MAP = { left: 20, top: 20, below: 34 } as const;

/** The name of a function on a white line. */
export const LABEL = { h: 18, pad: 7, clear: 3 } as const;

/** Level Names: a card per folder. */
export const CARD = {
  /** A frame with two cards side by side. */
  frame: 276,
  gap: 8,
  left: 16,
  top: 16,
  right: 14,
  /** Inside a frame: over the cards, beside and below them, and between them. */
  title: 29,
  pad: 9,
  between: 6,
  /** A card without a named file is at least this high. */
  least: 48,
  /** Inside a card, with its border. */
  inX: 8,
  inTop: 5,
  inBottom: 7,
  name: 15,
  square: 6,
  pitch: 8,
  /** Over the squares, and over the line that says who works. */
  over: 3,
  state: 14,
  overState: 5,
} as const;

/** Level Code: a sheet per changed file. */
export const SHEET = {
  w: 408,
  head: 27,
  pad: 5,
  line: 19,
  border: 1,
  gapX: 24,
  gapY: 35,
  left: 16,
  top: 24,
  /** From the left side to the first character of a line: its number and its sign. */
  text: 47,
  /** Up to this many lines a sheet shows them all; then a row opens the rest. */
  lines: 28,
} as const;

/** The width of a character of the code font at 11.5, 11 and, for numbers, 11 px. */
export const CHAR = { name: 6.785, small: 6.49, number: 6.39 } as const;

// Korean, Japanese and Chinese characters come from another font and are about one em wide.
const WIDE = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/;
const wideCount = (text: string): number => {
  let count = 0;
  for (const char of text) if (WIDE.test(char)) count++;
  return count;
};

/** How wide `text` is in the code font, whose characters are `char` wide. */
export function textWidth(text: string, char: number = CHAR.name): number {
  // Only a name with such characters needs the slower look at each of them.
  if (/^[\x00-\x7f]*$/.test(text)) return text.length * char;
  return [...text].length * char + wideCount(text) * char * 0.8;
}

/**
 * `name` as it fits into `width`: cut in the middle, so that its beginning and its end with the
 * extension stay. The whole name belongs into the tooltip and the accessible name (section 15.3).
 */
export function shorten(name: string, width: number, char: number = CHAR.name): string {
  if (textWidth(name, char) <= width) return name;
  const chars = [...name];
  const dot = name.lastIndexOf(".");
  const end = dot > 0 && name.length - dot <= 6 ? [...name.slice(dot)].length : 0;
  for (let keep = Math.min(chars.length - 1, Math.floor(width / char)); keep > 1; keep--) {
    const tail = Math.min(keep - 1, Math.max(end, 0) + Math.floor((keep - end) / 3));
    const cut = `${chars.slice(0, keep - tail).join("")}…${tail > 0 ? chars.slice(-tail).join("") : ""}`;
    if (textWidth(cut, char) <= width) return cut;
  }
  return "…";
}
