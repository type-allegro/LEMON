import { describe, expect, it } from "vitest";
import { blockWidth, columnsOf, DROP, LINK, rounded, wireOf } from "./wires.ts";

describe("the lines from the features to main", () => {
  it("has round corners, and none where it runs straight on", () => {
    expect(
      rounded(
        [
          [0, 0],
          [0, 30],
          [40, 30],
        ],
        12,
      ),
    ).toMatch(/^M0 0/);
    const straight = wireOf({ x: 0, y: 0, width: 100, height: 200 }, 200, 50, 16);
    for (const [, x] of straight.matchAll(/(-?[\d.]+) -?[\d.]+/g)) expect(x).toBe("50");
  });

  it("begins at the middle of the card and ends above the block", () => {
    const wire = wireOf({ x: 0, y: 0, width: 248, height: 300 }, 300, 746, 16);
    expect(wire).toMatch(/^M124 300/);
    expect(wire).toContain(String(300 + DROP));
  });

  it("passes the cards of a lower row in the space between them", () => {
    const wire = wireOf({ x: 0, y: 0, width: 248, height: 200 }, 416, 746, 16);
    const across = [...wire.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => [
      Number(x),
      Number(y),
    ]);
    // Below its own row it stands in the gap right of the card, never under the next card.
    for (const [x, y] of across) if (y! > 230 && y! < 416) expect(x).toBeGreaterThanOrEqual(248);
  });
});

describe("the line of main", () => {
  it("has room for four blocks and their links", () => {
    expect(blockWidth(1040)).toBe(196);
    const narrow = blockWidth(780);
    expect(narrow).toBeLessThan(196);
    expect(4 * narrow + 3 * LINK).toBeLessThanOrEqual(780);
  });

  it("has four features beside each other, and more where they keep their width", () => {
    expect(columnsOf(4, 1040, 16)).toBe(4);
    expect(columnsOf(2, 1040, 16)).toBe(4);
    expect(columnsOf(5, 1040, 16)).toBe(5);
    expect(columnsOf(9, 1040, 16)).toBe(4);
  });
});
