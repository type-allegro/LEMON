// How much room the words of a block take (docs/canvas-timeline.md section 12). They are measured with
// the font they are drawn in, so that no block has to be drawn to find out how high it is.
import { useEffect, useState } from "react";

/** The font of the name of a step, and the space between its letters, as world.css draws it. */
const NAME = { font: '650 15px "Pretendard Variable", Pretendard', spacing: -0.3 };
/** The font of the second line. */
const LINE = { font: '500 13px "Pretendard Variable", Pretendard', spacing: 0 };

/** The width of some words in a font. */
export type Measure = (text: string, font: string) => number;

/** What the places of the blocks need to know of names. */
export interface Letters {
  /** How many lines a name takes in so much room. */
  lines(name: string, room: number): number;
  /** The least room in which a name takes two lines, or one when it has a single word. */
  need(name: string): number;
  /** The width of a second line. */
  line(text: string): number;
}

export function lettersOf(measure: Measure): Letters {
  const word = (text: string) => measure(text, NAME.font) + NAME.spacing * text.length;
  const wordsOf = (name: string) => name.split(/\s+/).filter(Boolean).map(word);
  const space = () => measure(" ", NAME.font);
  const total = (words: readonly number[], gap: number) =>
    words.reduce((sum, one) => sum + one, 0) + gap * Math.max(0, words.length - 1);
  return {
    lines(name, room) {
      const gap = space();
      let count = 1;
      let filled = 0;
      for (const width of wordsOf(name)) {
        if (filled > 0 && filled + gap + width > room) {
          count += 1;
          filled = 0;
        } else if (filled > 0) filled += gap;
        // A word that is longer than a line is broken.
        const more = Math.max(0, Math.ceil(width / room) - 1);
        count += more;
        filled += width - more * room;
      }
      return count;
    },
    need(name) {
      const [gap, words] = [space(), wordsOf(name)];
      return words.reduce(
        (least, _, i) =>
          Math.min(least, Math.max(total(words.slice(0, i), gap), total(words.slice(i), gap))),
        total(words, gap),
      );
    },
    line: (text) => measure(text, LINE.font),
  };
}

let brush: CanvasRenderingContext2D | null | undefined;
const known = new Map<string, number>();
/** Names of plans that are gone are not kept for ever. */
const MOST = 4000;

const inWindow: Measure = (text, font) => {
  const key = `${font} ${text}`;
  const before = known.get(key);
  if (before !== undefined) return before;
  brush ??= document.createElement("canvas").getContext("2d");
  if (!brush) return 0;
  brush.font = font;
  const { width } = brush.measureText(text);
  if (known.size >= MOST) known.clear();
  known.set(key, width);
  return width;
};

export const letters = lettersOf(inWindow);

const FONTS = [NAME.font, LINE.font];
const isThere = () => FONTS.every((font) => document.fonts.check(font));

/** Whether the letters can be measured: before their font is there every width would be another one. */
export function useLetters(): boolean {
  const [ready, setReady] = useState(isThere);
  useEffect(() => {
    if (ready) return;
    let isGone = false;
    // A font that cannot be read is drawn as another one, which is then the one to measure.
    void Promise.allSettled(FONTS.map((font) => document.fonts.load(font))).then(() => {
      if (isGone) return;
      known.clear();
      setReady(true);
    });
    return () => {
      isGone = true;
    };
  }, [ready]);
  return ready;
}
