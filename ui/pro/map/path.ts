// How the points of a line become the path of an SVG: right angles with round corners.
import type { Point } from "./calc/types.ts";

const ROUND = 5;

export function pathOf(points: readonly Point[]): string {
  return points
    .map(({ x, y }, i) => {
      const [a, b] = [points[i - 1], points[i + 1]];
      if (!a) return `M${x} ${y}`;
      if (!b) return `L${x} ${y}`;
      /** From the corner towards a neighbour, at most half of the way. */
      const beside = (to: Point) => {
        const far = Math.min(ROUND, Math.hypot(to.x - x, to.y - y) / 2);
        return `${x + Math.sign(to.x - x) * far} ${y + Math.sign(to.y - y) * far}`;
      };
      return `L${beside(a)}Q${x} ${y} ${beside(b)}`;
    })
    .join("");
}

/** The arrow whose point is at `x`, `y`. */
export const arrowOf = ({ x, y, dir }: Point & { dir: 1 | -1 }): string =>
  `M${x - 6 * dir} ${y - 3.6}L${x} ${y}L${x - 6 * dir} ${y + 3.6}Z`;
