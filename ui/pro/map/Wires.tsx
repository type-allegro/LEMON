// The lines of the map (docs/desktop.md section 12.3): grey between folders that use each other,
// white for the calls the open request or the running task touches.
import { memo } from "react";
import type { CallLine, Point, Wire } from "./calc/types.ts";
import { same } from "./same.ts";
import { arrowOf, pathOf } from "./path.ts";

export const Grey = memo(function Grey({
  wires,
  isQuiet,
}: {
  wires: readonly Wire[];
  /** The reach of a file is shown, and these lines are not of it. */
  isQuiet: boolean;
}) {
  return (
    <svg className="map-lines map-grey" data-quiet={isQuiet || undefined}>
      <path d={wires.map(({ points }) => pathOf(points)).join("")} />
    </svg>
  );
}, same);

export interface Way {
  key: string;
  points: readonly Point[];
  tip: Point & { dir: 1 | -1 };
}

/** The line itself ends a little before the point of its arrow. */
const SHORT = 5;

export const Ways = memo(function Ways({ ways }: { ways: readonly Way[] }) {
  return (
    <svg className="map-lines map-white">
      {ways.map(({ key, points, tip }) => {
        const end = points.at(-1)!;
        const line = [...points.slice(0, -1), { x: end.x - SHORT * tip.dir, y: end.y }];
        return (
          <g key={key}>
            <path d={pathOf(line)} />
            <path className="map-tip" d={arrowOf(tip)} />
            <circle cx={points[0]!.x} cy={points[0]!.y} r={2.75} />
          </g>
        );
      })}
    </svg>
  );
}, same);

export function White({ lines }: { lines: readonly CallLine[] }) {
  return (
    <>
      <Ways
        ways={lines.flatMap(({ to, callers, tip }) =>
          callers.map(({ path, points }) => ({ key: `${path} ${to}`, points, tip })),
        )}
      />
      {lines.map(
        ({ to, label }) =>
          label && (
            <span
              key={to}
              className="map-call"
              style={{ left: label.x, top: label.y, width: label.w }}
            >
              {label.text}
            </span>
          ),
      )}
    </>
  );
}
