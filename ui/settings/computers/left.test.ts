import { expect, it } from "vitest";
import { leftText } from "./left.ts";

it.each([
  [600_000, "10:00"],
  [599_001, "10:00"],
  [599_000, "9:59"],
  [61_000, "1:01"],
  [60_000, "1:00"],
  [9_000, "0:09"],
  [1, "0:01"],
])("%i ms are %s", (ms, text) => expect(leftText(ms)).toBe(text));

it("stands at 0:00 when the time is over", () => {
  expect(leftText(0)).toBe("0:00");
  expect(leftText(-5_000)).toBe("0:00");
});
