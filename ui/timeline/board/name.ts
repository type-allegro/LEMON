// How the name of a clip is put into it (docs/design/canvas-timeline/SPEC.md 8.2): the first of four
// shapes that has room, the mark of the agent beside it where that has room too.

/** The width of a text in px. */
export type Measure = (text: string) => number;

const FAMILY = 'Geist, "Pretendard Variable", Pretendard';
/** The name of what was done, of what is expected, and the words below it (board.css). */
export const FONTS = {
  done: `600 14px ${FAMILY}`,
  expected: `550 14px ${FAMILY}`,
  small: `500 14px ${FAMILY}`,
} as const;

const widths = new Map<string, number>();
/** Names of agents and people are without end. */
const MOST = 4000;
let pen: CanvasRenderingContext2D | null = null;

/** Measures with the letters of the page. A text is measured once. */
export const measureIn =
  (font: string): Measure =>
  (text) => {
    const key = `${font}|${text}`;
    const known = widths.get(key);
    if (known !== undefined) return known;
    pen ??= document.createElement("canvas").getContext("2d");
    if (!pen) return 0;
    pen.font = font;
    const { width } = pen.measureText(text);
    if (widths.size >= MOST) widths.clear();
    widths.set(key, width);
    return width;
  };

export interface Fitted {
  lines: readonly [string] | readonly [string, string];
  /** The mark of the agent stands before it. */
  mark: boolean;
  /** It ends with an ellipsis. */
  cut: boolean;
}

/** What stands beside the letters: the space at both sides, and with the mark in front of them. */
const PAD = 12;
const WITH_MARK = 31;
/** The letters stand closer than they were measured (`letter-spacing`). */
const CLOSER = 0.28;
/** A name that is cut has at least so much room. */
const LEAST_CUT = 58;

/** The two lines of a name whose longer one is the shortest. */
function halves(name: string, measure: Measure): [string, string, number] | null {
  const words = name.split(" ");
  let best: [string, string, number] | null = null;
  for (let i = 1; i < words.length; i++) {
    const [first, second] = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const width = Math.max(measure(first), measure(second));
    if (!best || width < best[2]) best = [first, second, width];
  }
  return best;
}

/** The shape of `name` in a clip of `width` px, null when nothing has room. `tall`: for two lines. */
export function fit(
  name: string,
  width: number,
  { mark, tall, measure }: { mark: boolean; tall: boolean; measure: Measure },
): Fitted | null {
  if (name === "") return null;
  const one = measure(name) - name.length * CLOSER;
  if (mark && one + WITH_MARK <= width) return { lines: [name], mark: true, cut: false };
  if (one + PAD <= width) return { lines: [name], mark: false, cut: false };
  const two = tall ? halves(name, measure) : null;
  if (two) {
    const [first, second, longest] = two;
    const needs = longest - first.length * CLOSER;
    if (mark && needs + WITH_MARK <= width)
      return { lines: [first, second], mark: true, cut: false };
    if (needs + PAD <= width) return { lines: [first, second], mark: false, cut: false };
  }
  return width > LEAST_CUT ? { lines: [name], mark: false, cut: true } : null;
}
