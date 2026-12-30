// The times above or below a picture of time, each with a line down through it when it has one
// (SPEC.md 8.6 and 8.12).
import { clockTime } from "../../kit/index.ts";
import type { Scale } from "../scale.ts";
import { marksOf } from "./marks.ts";
import "./ruler.css";

/** From the top of the times to where their lines begin. */
const TIMES = 24;
/** Half of a time: nearer than this to the right edge it stands left of its line. */
const HALF = 14;

export function Ruler({
  scale,
  top,
  minutes,
  lines = 0,
}: {
  scale: Scale;
  top: number;
  /** Between two times. */
  minutes: number;
  /** How far the lines go down, 0 for none. */
  lines?: number;
}) {
  const { x, width, from, to, at } = scale;
  const marks = marksOf(from, to, minutes);
  return (
    <>
      {lines > 0 &&
        marks.map((time) => (
          <i
            key={time}
            className="tl-scale-ruler-line"
            style={{ left: at(time), top: top + TIMES, height: lines }}
          />
        ))}
      <div className="tl-scale-ruler" style={{ left: x, top, width }}>
        {marks.map((time) => (
          <span
            key={time}
            data-side={at(time) > x + width - HALF ? "end" : undefined}
            style={{ left: at(time) - x }}
          >
            {clockTime(time)}
          </span>
        ))}
      </div>
    </>
  );
}
