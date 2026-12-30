// Where the texts of the drift stand (SPEC.md 8.12): beside their circle, clear of the line, of the
// yellow spans and of each other. Pure: no React, no DOM.

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type Spot = readonly [x: number, y: number];

/** A text at a circle of the line, and how wide it is. */
export interface Wish {
  x: number;
  y: number;
  width: number;
}

export interface Placed extends Box {
  /** It stands left of its circle, so its words end there. */
  before: boolean;
}

/** Both lines of a text. */
export const TALL = 46;
/** A text keeps so far from the line. */
const CLEAR = 4;
/** From the middle of a circle to its edge, and to a text beside it. */
export const RADIUS = 7;
const ASIDE = 16;

/** Whether two boxes share a place. */
export const meet = (a: Box, b: Box): boolean =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

/** The boxes round the stretches of a line. */
export const boxesOf = (line: readonly Spot[]): Box[] =>
  line.slice(1).map(([x, y], i) => {
    const [before, above] = line[i]!;
    return {
      left: Math.min(x, before) - CLEAR,
      top: Math.min(y, above) - CLEAR,
      width: Math.abs(x - before) + 2 * CLEAR,
      height: Math.abs(y - above) + 2 * CLEAR,
    };
  });

/** The boxes round the circles. A text beside its own one keeps clear of it. */
export const boxOf = ({ x, y }: { x: number; y: number }): Box => ({
  ...{ left: x - RADIUS - 2, top: y - RADIUS - 2 },
  ...{ width: 2 * RADIUS + 4, height: 2 * RADIUS + 4 },
});

/** The places beside a circle, the best first: the side and the px from its middle to the top. */
const BESIDE = [
  ...[
    [-1, -56],
    [1, 16],
    [1, -58],
    [-1, 16],
    [1, 40],
    [-1, -84],
    [-1, -104],
    [1, 64],
    [1, -104],
  ],
  ...[
    [-1, 64],
    [1, -150],
    [-1, -150],
    [1, 112],
    [-1, 112],
  ],
] as const;
/** The first circle has no room at its left: above it a text begins with the circle (0). */
const FIRST = [
  [1, 14],
  [1, -58],
  [0, -70],
  [1, 62],
  [0, -118],
  [1, 110],
] as const;

/** The px from the middle of a circle to a box. */
const farFrom = ({ x, y }: { x: number; y: number }, { left, top, width, height }: Box): number =>
  Math.hypot(Math.max(left - x, 0, x - left - width), Math.max(top - y, 0, y - top - height));

/** Two texts beside each other keep so far apart, so that they are read as two. */
const APART = 12;

/** The first of the places at a circle that is free, and not nearer to one of the others. */
function placeAt(
  { x, y, width }: Wish,
  places: readonly (readonly [side: number, down: number])[],
  taken: readonly Box[],
  texts: readonly Box[],
  room: Box,
  others: readonly { x: number; y: number }[] = [],
): Placed | null {
  for (const [side, down] of places) {
    const before = side < 0;
    const left = before ? x - ASIDE - width : side === 0 ? x - RADIUS : x + ASIDE;
    const box = { left, top: y + down, width, height: TALL, before };
    const wide = { ...box, left: left - APART, width: width + 2 * APART };
    const isIn =
      left >= room.left &&
      left + width <= room.left + room.width &&
      box.top >= room.top &&
      box.top + TALL <= room.top + room.height;
    const own = farFrom({ x, y }, box);
    if (
      isIn &&
      !taken.some((other) => meet(box, other)) &&
      !texts.some((other) => meet(wide, other)) &&
      !others.some((other) => farFrom(other, box) < own)
    )
      return box;
  }
  return null;
}

/**
 * The place of each text in the order of the circles, null for one that finds none. `taken` are the
 * boxes no text may cover, `room` the one all of them stay in. The cause of a move stands only where
 * no other circle is nearer to it than its own, else it would be read as the cause of that one. The
 * text of the first plan names itself, so it takes what the others left.
 */
export function placesOf(
  wishes: readonly Wish[],
  taken: readonly Box[],
  room: Box,
): (Placed | null)[] {
  const placed: Box[] = [];
  const keep = (place: Placed | null): Placed | null => {
    if (place) placed.push(place);
    return place;
  };
  const [first, ...moves] = wishes;
  const places = moves.map((wish) => {
    const others = wishes.filter((other) => other !== wish);
    return keep(placeAt(wish, BESIDE, taken, placed, room, others));
  });
  return first ? [keep(placeAt(first, FIRST, taken, placed, room)), ...places] : [];
}

/** The place of the text at the end of a line that breaks off: behind it, else beside its end. */
export const endOf = (
  wish: Wish,
  taken: readonly Box[],
  texts: readonly Box[],
  room: Box,
): Placed | null => placeAt(wish, [[1, -TALL / 2], ...BESIDE], taken, texts, room);

/** The place of the text of a yellow span: right of it, else left of it. */
export function besideOf(
  span: Box,
  width: number,
  top: number,
  taken: readonly Box[],
  room: Box,
): Placed | null {
  const places = [
    { left: span.left + span.width + 12, before: false },
    { left: span.left - 12 - width, before: true },
  ];
  for (const { left, before } of places) {
    const box = { left, top, width, height: TALL, before };
    const isIn = left >= room.left && left + width <= room.left + room.width;
    if (isIn && !taken.some((other) => meet(box, other))) return box;
  }
  return null;
}
