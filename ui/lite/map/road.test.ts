// The order of the stops on the way (docs/desktop.md 11.3).
import { describe, expect, it } from "vitest";
import { bed, way } from "./road.ts";
import type { Row } from "./shape.ts";

describe("way", () => {
  it("counts the columns and leaves out what is reached through another stop", () => {
    const { column, columns, before, next } = way([[], [0], [1, 0], [2, 1, 0, 0]]);
    expect(column).toEqual([0, 1, 2, 3]);
    expect(columns).toBe(4);
    expect(before).toEqual([[], [0], [1], [2]]);
    expect(next).toEqual([[1], [2], [3], []]);
  });

  it("keeps both of two ways that do not go through each other", () => {
    expect(way([[], [0], [0], [2, 1]]).before).toEqual([[], [0], [0], [1, 2]]);
  });

  it("opens a circle at its first stop, and only there", () => {
    // 1, 2 and 3 are the circle; 0 waits for it and 4 stands before it.
    const { column, before } = way([[3], [3, 4], [1], [2], []]);
    expect(before).toEqual([[3], [4], [1], [2], []]);
    expect(column).toEqual([4, 1, 2, 3, 0]);
  });

  it("knows more than 32 stops apart", () => {
    const links = Array.from({ length: 70 }, (_, k) => (k ? [k - 1, 0, Math.floor(k / 2)] : []));
    expect(way(links).before.slice(1)).toEqual(links.slice(1).map((_, k) => [k]));
  });
});

describe("bed", () => {
  const rows = (links: number[][], kept: Record<number, Row> = {}): Row[] => {
    const all = links.map((_, k) => k);
    const { strands } = bed(
      way(links),
      all.map(() => 0),
      0,
      all,
      (k) => kept[k],
      true,
    );
    return all.map((k) => strands.find((s) => s.stops.includes(k))!.row);
  };
  const row = (n: number): Row => ({ lo: n, hi: n });

  it("puts the last branch directly below, so that lines do not cross", () => {
    // 0 > 1 > 2, with 3 behind 0 and 4 behind 1.
    expect(rows([[], [0], [1], [0], [1]])).toEqual([row(0), row(0), row(0), row(2), row(1)]);
  });

  it("gives a new stop no row that another one had", () => {
    // 2 comes between 0 and 1; 3 is a second branch.
    expect(rows([[], [2], [0], [2]], { 0: row(0), 1: row(1) })[1]).toEqual(row(1));
    // 2 and 3 go on in the middle of 0 and 1; the new 4 behind 0 does not end that.
    const kept = { 0: row(0), 1: row(1), 2: { lo: 0, hi: 1 }, 3: { lo: 0, hi: 1 } };
    expect(rows([[], [], [0, 1], [2], [0]], kept)).toEqual([
      ...[row(0), row(1), { lo: 0, hi: 1 }, { lo: 0, hi: 1 }],
      row(2),
    ]);
  });

  it("leaves a stop on its row when another branch comes to meet it", () => {
    expect(rows([[], [0, 2], []], { 0: row(0), 1: row(0) })).toEqual([row(0), row(0), row(1)]);
    expect(rows([[], [0, 2], []])[1]).toEqual({ lo: 0, hi: 1 });
  });

  it("goes on behind the first of the rows that meet when the middle is taken", () => {
    // 2 stands in the middle of 0 and 1. 3 goes to the end between it and 4, which it meets at 5.
    const middle = { lo: 0, hi: 1 };
    expect(rows([[], [], [0, 1], [], [], [2, 4]])).toEqual([
      ...[row(0), row(1), middle],
      ...[row(2), row(3), middle],
    ]);
  });
});
