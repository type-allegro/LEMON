// Where the head of the large timeline stands (docs/design/canvas-timeline/SPEC.md 8.3 and chapters 12
// and 17). Pure: px from the upper left corner of the view, which begins below the title bar. The
// reference counts from the edge of the window, 44 px above it.

/** The scale of the board begins here below the usual cards. */
export const BOARD = 208;
/** Where the line of now begins when nothing is in its way, and else: this far above the scale. */
const LINE = 16;
const SHORT_LINE = 18;
/** The cards end so far from the right edge. */
const SIDE = 24;
export const ASKS = 12;
const BETWEEN = 8;
/** A card that takes the room right of now has this much at least. */
const LEAST = 380;
/** The height of a card to allow or to choose, by which the reference places the stems. */
export const CARD = 186;

export const PERCENT = { x: 24, y: 24 };
export const OVER = { x: 262, y: 18, height: 134 };
/** The small picture has this width at most, and is not drawn in less than the other. */
const OVER_WIDTH = { most: 466, least: 260 };
const BESIDE = 12;
/** Between the small picture and the cards, and between what stands at the left and the line of now. */
const APART = 40;
const CLEAR = 28;

/** Below these widths the window has less room (chapter 12). */
const NARROW = 1180;
const SMALL = 860;

/** What a card is, for its width: `large` has more to say, and more room while it is alone. */
export type Kind = "plain" | "plan" | "large";
/** What stands in the place of the cards: one that says what happened, or how the plan changed. */
export type Other = "panel" | "changed";

export interface Given {
  /** Of the view. */
  width: number;
  /** The place of now on the board, which can be outside of what is seen. */
  now: number;
  /** The cards of the requests that are shown. */
  cards: readonly Kind[];
  other: Other | null;
  /** The plan waits for its answer. */
  isProposed: boolean;
}

export interface Places {
  /** Where the first card begins, and how wide each is. Null with nothing there. */
  asks: { x: number; width: number } | null;
  /** The width of the small picture, null where it is not drawn. */
  over: number | null;
  end: { x: number; y: number };
  /** What stands at the left ends here at most: cards that come near to it would cover it. */
  left: number;
  /** The percentage and the end are small, for two cards leave them no room. */
  isTiny: boolean;
  /** Right of it the line of now begins at the top. */
  clear: number;
}

const clamp = (value: number, least: number, most: number): number =>
  Math.min(most, Math.max(least, value));

/** So wide are `count` cards of this width beside each other. */
export const widthOf = (card: number, count: number): number =>
  count * card + (count - 1) * BETWEEN;
/** Where the card at this place begins, from the left. */
export const startOf = (x: number, card: number, place: number): number =>
  x + place * (card + BETWEEN);

function cardOf({ width, now, cards, other }: Given): number | null {
  const isNarrow = width < NARROW;
  if (cards.length === 0) {
    if (other === null) return null;
    if (other === "panel") return 440;
    // It stands right of now, where that leaves it as much as another card has at least.
    return isNarrow ? 460 : clamp(width - SIDE - now - 24, LEAST, 540);
  }
  if (cards.length === 1 && cards[0] === "plan") return Math.min(520, width - 310);
  if (cards.length === 1 && cards[0] === "large") return clamp(width - SIDE - now - 30, LEAST, 440);
  return width < SMALL ? 272 : isNarrow ? 292 : 308;
}

export function placesOf(given: Given): Places {
  const { width, cards, isProposed } = given;
  const isNarrow = width < NARROW;
  const card = cardOf(given);
  const count = Math.max(1, cards.length);
  const x = card === null ? null : width - SIDE - widthOf(card, count);
  const room = Math.min(OVER_WIDTH.most, (x ?? width - SIDE) - OVER.x - APART);
  const over = room > OVER_WIDTH.least && !isProposed ? room : null;
  const isTiny = width < SMALL && cards.length > 1;
  return {
    asks: x === null || card === null ? null : { x, width: card },
    over,
    end: isTiny
      ? { x: 24, y: 96 }
      : isNarrow && x !== null
        ? { x: 24, y: 161 }
        : { x: OVER.x, y: 152 },
    left: (x ?? width - SIDE) - BESIDE,
    isTiny,
    clear: Math.max(isNarrow ? 380 : 510, over === null ? 0 : OVER.x + over + CLEAR),
  };
}

/** A card reaches as far as to the scale without covering its times, and below it is room for lines. */
const REACHES = 1;
const ROOM = 10;
/** So much height the board keeps: that of a low window with usual cards. */
const BOARD_LEAST = 196;

/**
 * Where the scale begins. Cards with more to say than those of the reference are higher, and the board
 * gives them the room, so that they cover none of its times. `height` is that of the view.
 */
export function boardOf(heights: readonly number[], height: number): number {
  const foot = ASKS + Math.max(0, ...heights);
  if (foot <= BOARD + REACHES) return BOARD;
  return Math.max(BOARD, Math.min(foot + ROOM, height - BOARD_LEAST));
}

/**
 * How far above the scale at `board` the line of now begins. `end`: where the text of the end ends.
 */
export const riseOf = (line: number, board: number, clear: number, end: number): number =>
  line < Math.max(clear, end + CLEAR) ? SHORT_LINE : board - LINE;
