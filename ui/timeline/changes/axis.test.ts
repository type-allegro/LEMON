import { describe, expect, it } from "vitest";
import { axisOf, spansOf } from "./axis.ts";

const DAY = new Date(2026, 11, 26).getTime();
const at = (hour: number, minute = 0) => DAY + (hour * 60 + minute) * 60_000;
const written = (time: number) => {
  const date = new Date(time);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
};
const spans = (...times: number[]) =>
  spansOf(times).map(({ from, to }) => `${written(from)}-${written(to)}`);

/** The changes of the reference (demo/js/scenario.js) and the places it gives their bars. */
const STORY = [at(9, 46), at(10, 24), at(11, 15), at(14, 26), at(14, 27), at(14, 28), at(14, 30)];
const BARS = [267.5, 451.5, 698.4, 1144.4, 1156.2, 1163.7, 1174.2];

describe("the time across the changes", () => {
  it("has a stretch for all changes that stand near each other", () => {
    expect(spans(at(9, 46), at(10, 24), at(11, 15))).toEqual(["9:30-11:21"]);
    // An hour and a half without a change is still one stretch.
    expect(spans(at(9, 46), at(11, 16))).toEqual(["9:30-11:22"]);
  });

  it("breaks where nothing was changed for longer", () => {
    expect(spans(at(9, 46), at(11, 17))).toEqual(["9:30-10:06", "10:37-11:23"]);
    expect(spans(at(8), at(12), at(18))).toEqual(["7:30-8:20", "11:20-12:20", "17:20-18:06"]);
  });

  it("does not begin before the day", () => {
    expect(spans(at(0, 2))).toEqual(["0:00-0:08"]);
  });

  it("puts the bars of the story where the reference has them", () => {
    const axis = axisOf(STORY, 190, 1226);
    for (const [i, time] of STORY.entries())
      expect(Math.abs(axis.at(time) - BARS[i]!), written(time)).toBeLessThan(12);
    expect(axis.pauses).toHaveLength(1);
    expect(axis.ticks.map((tick) => written(tick.at))).toEqual([
      "10:00",
      "11:00",
      "14:00",
      "14:30",
    ]);
  });

  it("goes on from left to right and stays inside its width", () => {
    const times = [at(1), at(4), at(4, 5), at(9), at(13), at(20), at(23, 50)];
    for (const width of [500, 1226, 2300]) {
      const axis = axisOf(times, 190, width);
      const places = times.map((time) => axis.at(time));
      expect(places).toEqual(places.toSorted((a, b) => a - b));
      expect(places[0]).toBeGreaterThan(190);
      expect(places.at(-1)).toBeLessThanOrEqual(190 + width - 190);
      for (const { x, width: wide } of axis.pauses)
        for (const place of places) expect(place < x || place > x + wide).toBe(true);
    }
  });

  it("has nothing to draw without a change", () => {
    const axis = axisOf([], 190, 1226);
    expect([axis.stretches, axis.pauses, axis.ticks]).toEqual([[], [], []]);
  });
});
