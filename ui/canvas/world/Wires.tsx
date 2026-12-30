// The lines of the plan (docs/canvas-timeline.md section 12). They are only seen: each block says
// itself what its step comes after where a reader needs it.
import { memo } from "react";
import { names } from "../../base/names.ts";
import type { Wire } from "./paths.ts";

/** The dot at the end of a line. */
const DOT = 3.2;

export interface WiresProps {
  wires: readonly Wire[];
  width: number;
  height: number;
}

export const Wires = memo(function Wires({ wires, width, height }: WiresProps) {
  return (
    <svg className="cv-wires" width={width} height={height} aria-hidden="true">
      {wires.map(({ id, d, end, look, agent }) => (
        <g key={id} className={names(`cv-wire-${look}`, agent && `kit-of-${agent}`)}>
          <path className="cv-wire" d={d} />
          {look === "doing" && <path className="cv-flow" d={d} />}
          <circle className="cv-dot" cx={end.x} cy={end.y} r={DOT} />
        </g>
      ))}
    </svg>
  );
});
