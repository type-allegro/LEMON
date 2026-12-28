// A way of the map as the path of an SVG: straight pieces with round corners (docs/desktop.md 11.3).
import type { Point } from "./map/shape.ts";

const RADIUS = 8;

/** Where a corner begins or ends: `RADIUS` from it, or in the middle of a piece that is shorter. */
const beside = (corner: Point, to: Point): string => {
  const length = Math.hypot(to.x - corner.x, to.y - corner.y);
  const part = length === 0 ? 0 : Math.min(RADIUS, length / 2) / length;
  return `${corner.x + (to.x - corner.x) * part} ${corner.y + (to.y - corner.y) * part}`;
};

export const wire = (points: readonly Point[]): string =>
  points
    .map((point, i) => {
      const [before, after] = [points[i - 1], points[i + 1]];
      if (!before) return `M${point.x} ${point.y}`;
      if (!after) return `L${point.x} ${point.y}`;
      return `L${beside(point, before)}Q${point.x} ${point.y} ${beside(point, after)}`;
    })
    .join("");
