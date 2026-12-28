import { expect, it } from "vitest";
import { wire } from "./wire.ts";

const way = (...points: [number, number][]) => wire(points.map(([x, y]) => ({ x, y })));

it("a way turns with a radius of 8", () => {
  expect(way([40, 96], [40, 180], [60, 180])).toBe("M40 96L40 172Q40 180 48 180L60 180");
});
it("a short piece between two corners is shared by them", () => {
  expect(way([0, 0], [20, 0], [20, 10], [40, 10])).toBe(
    "M0 0L12 0Q20 0 20 5L20 5Q20 10 28 10L40 10",
  );
});
it("a straight way has no corner, and one without a length is no error", () => {
  expect(way([0, 5], [9, 5])).toBe("M0 5L9 5");
  expect(way([1, 1], [1, 1], [1, 1])).toBe("M1 1L1 1Q1 1 1 1L1 1");
});
