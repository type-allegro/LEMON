import { describe, expect, it } from "vitest";
import { linesFor } from "./bring.ts";

describe("the lines a box shows at once", () => {
  /** The heights of a row whose box has sixteen lines. */
  const [box, row] = [336, 418];

  it("are sixteen where the place has room for them", () => {
    expect(linesFor(900, row, box)).toBe(16);
    expect(linesFor(row + 16, row, box)).toBe(16);
  });

  it("are as many as fit into a lower place, and five at least", () => {
    expect(linesFor(300, row, box)).toBe(9);
    expect(linesFor(row, row, box)).toBe(15);
    expect(linesFor(120, row, box)).toBe(5);
  });
});
