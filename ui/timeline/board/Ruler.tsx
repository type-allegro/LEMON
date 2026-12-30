// The times over the board and the lines below them, which go on through the three rows below.
import { names } from "../../base/names.ts";
import { tick, type Scale } from "../scale.ts";
import { MINUTE } from "./seen.ts";
import { clock } from "./words.ts";

/** The words of a time stand clear of the line of the moment by so much, and of the right edge. */
const CLEAR = 54;
const EDGE = 14;

/** The times of the ruler: whole steps on the clock of the person. */
export function ticksOf({
  from,
  to,
  perMinute,
}: Pick<Scale, "from" | "to" | "perMinute">): number[] {
  const step = tick(perMinute) * MINUTE;
  const zone = new Date(from).getTimezoneOffset() * MINUTE;
  const all: number[] = [];
  for (let at = Math.ceil((from - zone) / step) * step + zone; at <= to; at += step) all.push(at);
  return all;
}

/** `line`: the place of the shown moment, null while it is not seen. */
export function Ruler({ scale, top, line }: { scale: Scale; top: number; line: number | null }) {
  const { x, width } = scale;
  return (
    <div className="tl-clock" style={{ left: x, top, width }} data-ruler="">
      {ticksOf(scale).map((at) => {
        const place = scale.at(at);
        return (
          <span
            key={at}
            className={names(
              line !== null && Math.abs(place - line) < CLEAR && "tl-clock-hidden",
              place > x + width - EDGE && "tl-clock-last",
            )}
            style={{ left: place - x }}
          >
            {clock(at)}
          </span>
        );
      })}
    </div>
  );
}

/**
 * What lies under the clips and under the marks: a line for each time, from `top` on, and the ground of
 * what is to come. That one is not opaque, so below the board it begins where the one of the board ends.
 */
export function Ground({ scale, top, ahead }: { scale: Scale; top: number; ahead: number | null }) {
  const end = scale.x + scale.width;
  const left = ahead === null ? end : Math.max(scale.x, scale.at(ahead));
  return (
    <>
      {ticksOf(scale).map((at) => (
        <i key={at} className="tl-tick" style={{ left: scale.at(at), top }} />
      ))}
      {left < end && (
        <div className="tl-ahead" style={{ left, top: Math.max(0, top), width: end - left }} />
      )}
    </>
  );
}
