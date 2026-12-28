import { describe, expect, it } from "vitest";
import { graphOf, projectOfSize, type Made } from "./graph.fixture.ts";
import { layoutNames, squareAt, squareUnder } from "./names.ts";
import type { FileMark, MapInput } from "./types.ts";

const ROOM = { w: 874, h: 551 };
const inputOf = (made: Made, more: Partial<MapInput> = {}): MapInput => ({
  graph: graphOf(made),
  project: "demo",
  room: ROOM,
  ...more,
});
const WAIT: FileMark = {
  work: { kind: "wait", who: ["codex"], since: 1, until: null },
  next: false,
  change: null,
  check: null,
  reach: null,
  later: null,
};
const shop: Made = {
  files: ["orders", "members", "payments", "admin", "catalog", "shared"].flatMap((area) =>
    Array.from({ length: 48 }, (_, i) => `src/${area}/part${i % 8}/file${i}.ts`),
  ),
};

describe("the level Names", () => {
  it("has a card per folder in the frame of the folder above, with a square per file", () => {
    const drawn = layoutNames(inputOf(shop));
    expect(drawn.form).toBe("squares");
    expect(drawn.frames.map(({ title, path }) => [title, path])).toContainEqual([
      "orders",
      "src/orders",
    ]);
    expect(drawn.cards).toHaveLength(48);
    expect(drawn.cards.every((card) => card.squares?.count === 6)).toBe(true);
    const frame = drawn.frames[0]!;
    const card = drawn.cards[0]!;
    // The places of the approved screen.
    expect([frame.x, frame.y, frame.w]).toEqual([16, 16, 276]);
    expect([card.x - frame.x, card.y - frame.y, card.w, card.h]).toEqual([10, 30, 125, 48]);
  });
  it("names a file somebody works on in its card, and colours its square", () => {
    const path = shop.files[10]!;
    const drawn = layoutNames(inputOf(shop, { marks: new Map([[path, WAIT]]) }));
    const card = drawn.cards[drawn.cardOf.get(path)!]!;
    expect(card.lines.map((line) => line.label)).toEqual(["file10.ts"]);
    expect(card.squares!.tints).toEqual([{ at: card.files.indexOf(path), tint: "wait", path }]);
    expect(card.h).toBeGreaterThan(48);
  });
  it("has the names of all files while the whole of a project fits", () => {
    const drawn = layoutNames(inputOf({ files: ["src/a.ts", "src/b.ts", "bin/c.ts"] }));
    expect(drawn.form).toBe("names");
    expect(drawn.cards.flatMap((card) => card.lines.map((line) => line.label)).sort()).toEqual([
      "a.ts",
      "b.ts",
      "c.ts",
    ]);
  });
  it("finds the file under a point of a card", () => {
    const drawn = layoutNames(inputOf(shop));
    const card = drawn.cards[3]!;
    const { x, y } = squareAt(card.squares!, 4);
    expect(squareUnder(card, x + 3, y + 3)).toBe(card.files[4]);
    expect(squareUnder(card, 2, 2)).toBeNull();
  });
  it("keeps its frames where they are when a file is added", () => {
    const before = layoutNames(inputOf(shop));
    const more = { files: [...shop.files, "src/shared/part7/z.ts"] };
    const after = layoutNames({ ...inputOf(more), across: before.across });
    const place = (drawn: typeof before) => drawn.cards.map(({ id, x, y }) => `${id} ${x} ${y}`);
    expect(place(after)).toEqual(place(before));
  });
  it("has what takes several columns first, and the others after it in the order of their names", () => {
    const files = [
      ...["ads", "books", "cards"].flatMap((area) =>
        Array.from({ length: 48 }, (_, i) => `${area}/part${i % 8}/file${i}.ts`),
      ),
      ...Array.from({ length: 9000 }, (_, i) => `zoo/part${i % 60}/file${i}.ts`),
    ];
    const { frames } = layoutNames(inputOf({ files }));
    const [first, ...others] = [...frames].sort((a, b) => a.y - b.y || a.x - b.x);
    expect([first!.path, first!.x, first!.y]).toEqual(["zoo", 16, 16]);
    expect(first!.w).toBeGreaterThan(2 * others[0]!.w);
    expect(others.map(({ path }) => path)).toEqual(["ads", "books", "cards"]);
  });
  it("has a card with a square per file for a closed cluster", () => {
    const made = projectOfSize(2000, 120);
    const drawn = layoutNames(inputOf(made));
    expect(drawn.cards.reduce((sum, card) => sum + card.sum.files, 0)).toBe(2000);
  });
});
