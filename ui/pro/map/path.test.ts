import { expect, it } from "vitest";
import { arrowOf, pathOf } from "./path.ts";

it("rounds the corners of a line, a short part by half of it", () => {
  const points = [
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 20, y: 4 },
    { x: 50, y: 4 },
  ];
  expect(pathOf(points)).toBe("M0 0L15 0Q20 0 20 2L20 2Q20 4 25 4L50 4");
  expect(pathOf([])).toBe("");
});
it("points an arrow to either side", () => {
  expect(arrowOf({ x: 10, y: 10, dir: 1 })).toBe("M4 6.4L10 10L4 13.6Z");
  expect(arrowOf({ x: 10, y: 10, dir: -1 })).toBe("M16 6.4L10 10L16 13.6Z");
});
