import { describe, expect, it } from "vitest";
import { placeOf } from "./place.ts";

const frame = { width: 1440, height: 856, end: 1100 };
const block = { left: 400, top: 300, width: 170, height: 60 };

describe("the card of a step stands", () => {
  it("at the right of its block", () => {
    expect(placeOf(block, frame, 240)).toEqual({ left: 584, top: 296 });
  });
  it("at its left where the panel begins", () => {
    expect(placeOf({ ...block, left: 760 }, frame, 240).left).toBe(446);
  });
  it("above what floats at the lower edge", () => {
    expect(placeOf({ ...block, top: 780 }, frame, 240).top).toBe(546);
  });
  it("inside the frame, also when its block is not", () => {
    for (const left of [-900, 20, 700, 3000])
      for (const top of [-500, 400, 2000]) {
        const place = placeOf({ ...block, left, top }, { width: 740, height: 500, end: 740 }, 400);
        expect(place.left).toBeGreaterThanOrEqual(10);
        expect(place.left + 300).toBeLessThanOrEqual(730);
        expect(place.top).toBeGreaterThanOrEqual(10);
        expect(place.top + 400).toBeLessThanOrEqual(500);
      }
  });
});
