import { expect, it } from "vitest";
import { countOf, linesOf, wordsAt } from "./stack.ts";

const at = (left: number, width: number) => ({ left, width });

it("keeps in one line what has room there", () => {
  expect(linesOf([at(0, 10), at(12, 10), at(24, 3)])).toEqual([0, 0, 0]);
  expect(linesOf([])).toEqual([]);
  expect(countOf([])).toBe(1);
});

it("puts below each other what would lie on something else", () => {
  const pieces = [at(0, 50), at(10, 50), at(20, 10), at(52, 10), at(62, 10)];
  const lines = linesOf(pieces);
  expect(lines).toEqual([0, 1, 2, 0, 1]);
  expect(countOf(lines)).toBe(3);
});

it("gives the lines in the order of the pieces, whatever their places are", () => {
  expect(linesOf([at(40, 10), at(0, 45)])).toEqual([1, 0]);
});

it("never lays one piece on another", () => {
  const pieces = Array.from({ length: 60 }, (_, i) => at((i * 37) % 200, 3 + ((i * 13) % 40)));
  const lines = linesOf(pieces);
  pieces.forEach((a, i) =>
    pieces.slice(i + 1).forEach((b, k) => {
      if (lines[i] !== lines[i + 1 + k]) return;
      expect(a.left + a.width < b.left || b.left + b.width < a.left).toBe(true);
    }),
  );
});

it("begins a text at its time and moves it to the left where it has too little room", () => {
  expect(wordsAt([550.5, 1067.4], 214, 1416)).toEqual(
    [
      { left: 550.5, width: 420, line: 0 },
      { left: 1067.4, width: 348.6, line: 0 },
    ].map((one) => ({ ...one, width: expect.closeTo(one.width, 5) as number })),
  );
  // The last one begins so near to the edge that it moves.
  expect(wordsAt([1400], 214, 1416)).toEqual([{ left: 1196, width: 220, line: 0 }]);
});

it("puts texts that were said at nearly the same time below each other", () => {
  const words = wordsAt([500, 510, 520, 530], 214, 1416);
  expect(words.at(-1)).toEqual({ left: 530, width: 420, line: 0 });
  expect(new Set(words.map(({ line }) => line)).size).toBeGreaterThan(1);
  words.forEach((a, i) =>
    words.slice(i + 1).forEach((b) => {
      if (a.line === b.line) expect(a.left + a.width).toBeLessThanOrEqual(b.left);
    }),
  );
});
