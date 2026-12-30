import { expect, it } from "vitest";
import {
  besideOf,
  boxesOf,
  boxOf,
  endOf,
  meet,
  placesOf,
  TALL,
  type Box,
  type Spot,
} from "./place.ts";

const ROOM: Box = { left: 194, top: 76, width: 1240, height: 600 };
/** A line of steps through the circles, and the texts at them. */
function laid(circles: readonly Spot[], width = 130, room = ROOM) {
  const line = circles.flatMap(([x, y], i): Spot[] =>
    i === 0
      ? [[x, y]]
      : [
          [x, circles[i - 1]![1]],
          [x, y],
        ],
  );
  line.push([circles.at(-1)![0] + 40, circles.at(-1)![1]]);
  const wishes = circles.map(([x, y]) => ({ x, y, width }));
  const taken = [...boxesOf(line), ...wishes.map(boxOf)];
  return { wishes, taken, places: placesOf(wishes, taken, room) };
}

it("puts a cause above the line at the left of its circle, and the first plan below its own", () => {
  const { places } = laid([
    [237, 585],
    [628, 273],
    [1065, 253],
  ]);
  expect(places).toEqual([
    { left: 253, top: 599, width: 130, height: TALL, before: false },
    { left: 482, top: 217, width: 130, height: TALL, before: true },
    { left: 919, top: 197, width: 130, height: TALL, before: true },
  ]);
});

it("keeps every text clear of the line, of the others and of the edges", () => {
  // Moves that follow each other closely, up and down.
  const circles = Array.from({ length: 14 }, (_, i): Spot => [
    ...([230 + i * 37 + (i % 3) * 21, 180 + ((i * 97) % 360)] as const),
  ]);
  const { taken, places } = laid(circles);
  const placed = places.filter((place) => place !== null);
  expect(placed.length).toBeGreaterThan(3);
  placed.forEach((place, i) => {
    expect(taken.some((box) => meet(place, box))).toBe(false);
    expect(placed.slice(i + 1).some((other) => meet(place, other))).toBe(false);
    expect(place.left >= ROOM.left && place.left + place.width <= ROOM.left + ROOM.width).toBe(
      true,
    );
    expect(place.top >= ROOM.top && place.top + TALL <= ROOM.top + ROOM.height).toBe(true);
  });
});

it("never puts a cause nearer to the circle of another one", () => {
  // Three turns within a minute, as at the start of a plan.
  const { wishes, places } = laid(
    [
      [165, 404],
      [177, 396],
      [180, 452],
      [427, 263],
    ],
    130,
    {
      ...{ left: 130, top: 76, width: 860, height: 470 },
    },
  );
  const far = ({ x, y }: { x: number; y: number }, { left, top, width, height }: Box) =>
    Math.hypot(Math.max(left - x, 0, x - left - width), Math.max(top - y, 0, y - top - height));
  places.slice(1).forEach((place, i) => {
    if (!place) return;
    const own = far(wishes[i + 1]!, place);
    expect(Math.min(...wishes.map((wish) => far(wish, place)))).toBe(own);
  });
  expect(places.every((place) => place !== null)).toBe(true);
});

it("leaves out a text that has no room", () => {
  const { places } = laid(
    [
      [100, 300],
      [140, 200],
    ],
    400,
    { left: 4, top: 80, width: 300, height: 400 },
  );
  expect(places).toEqual([null, null]);
});

it("keeps two texts beside each other apart", () => {
  // The texts of these two would touch each other.
  const { places } = laid(
    [
      [600, 400],
      [772, 380],
    ],
    155,
  );
  const [first, second] = places;
  expect(first && second).toBeTruthy();
  const isBeside = first!.top < second!.top + TALL && second!.top < first!.top + TALL;
  const between = Math.max(second!.left - first!.left - 155, first!.left - second!.left - 155);
  expect(!isBeside || between >= 12).toBe(true);
});

it("stands at the end of a line that breaks off, never on it", () => {
  const line: Spot[] = [
    [1071, 253],
    [1321, 253],
  ];
  const taken = boxesOf(line);
  expect(endOf({ x: 1000, y: 253, width: 180 }, [], [], ROOM)).toMatchObject({
    left: 1016,
    top: 230,
  });
  // No room behind it.
  const place = endOf({ x: 1321, y: 253, width: 180 }, taken, [], ROOM)!;
  expect(place.before).toBe(true);
  expect(taken.some((other) => meet(place, other))).toBe(false);
  expect(endOf({ x: 1321, y: 253, width: 2000 }, taken, [], ROOM)).toBeNull();
});

it("names a yellow span at its right, else at its left, else not at all", () => {
  const span = { left: 600, top: 200, width: 60, height: 400 };
  expect(besideOf(span, 100, 500, [], ROOM)).toMatchObject({ left: 672, before: false });
  const right = { left: 700, top: 480, width: 50, height: 50 };
  expect(besideOf(span, 100, 500, [right], ROOM)).toMatchObject({ left: 488, before: true });
  const left = { ...right, left: 500 };
  expect(besideOf(span, 100, 500, [right, left], ROOM)).toBeNull();
});
