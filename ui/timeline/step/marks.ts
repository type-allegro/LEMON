// The marks of a scale of time that stand on whole minutes of the clock. Pure: no React, no DOM.
import { MINUTE } from "../../scene/forecast.ts";

/** The marks between two times, so many minutes apart: at 5 minutes 14:05, 14:10, 14:15. */
export function marksOf(from: number, to: number, minutes: number): number[] {
  const every = minutes * MINUTE;
  // Time zones differ from the world's by whole quarters of an hour, not by whole hours.
  const zone = new Date(from).getTimezoneOffset() * MINUTE;
  const times: number[] = [];
  for (let time = Math.ceil((from - zone) / every) * every + zone; time <= to; time += every)
    times.push(time);
  return times;
}
