import { expect, it } from "vitest";
import { marksOf } from "./marks.ts";

const clock = (time: number) => new Date(time).toTimeString().slice(3, 5);

it("puts its marks on whole minutes of the clock", () => {
  const from = new Date(2026, 11, 29, 14, 3).getTime();
  const to = new Date(2026, 11, 29, 14, 20).getTime();
  expect(marksOf(from, to, 5).map(clock)).toEqual(["05", "10", "15", "20"]);
  const hours = marksOf(from, new Date(2026, 11, 29, 17, 0).getTime(), 60);
  expect(hours.map((time) => new Date(time).getHours())).toEqual([15, 16, 17]);
  expect(hours.map(clock)).toEqual(["00", "00", "00"]);
});
