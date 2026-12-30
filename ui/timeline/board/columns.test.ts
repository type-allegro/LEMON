import { describe, expect, it } from "vitest";
import {
  columnsIn,
  columnsOf,
  partOf,
  stepped,
  STRETCH,
  takeTurns,
  timeFor,
  type Column,
  type Turn,
} from "./columns.ts";
import { MINUTE } from "./seen.ts";

/** Times in tenths of a column. */
const at = (time: number) => (time * STRETCH) / 10;
const thing = (from: number, to: number | null) => ({ from: at(from), to: to && at(to) });
const all = columnsOf([thing(12, 13), thing(1, 4), thing(3, 25), thing(31, null)], (one) => one);

describe("the columns of the board", () => {
  it("have what began in their time, in order, without empty ones", () => {
    expect(all.map(({ key, items }) => `${key}: ${items.length}`)).toEqual([
      "0: 2",
      "1: 1",
      "3: 1",
    ]);
    expect(all.map(({ end }) => end)).toEqual([at(25), at(13), Infinity]);
  });

  it("are there as long as something of them is seen", () => {
    const keys = (from: number, to: number) =>
      columnsIn(all, at(from), at(to)).map(({ key }) => key);
    expect(keys(20, 29)).toEqual([0]);
    expect(keys(12, 29)).toEqual([0, 1]);
    expect(keys(26, 29)).toEqual([]);
    expect(keys(90, 99)).toEqual([3]);
  });

  it("are not told of a time that does not change them", () => {
    const told = [5, 12, 14, 80].map((time) => timeFor(all[1]!, at(time)));
    expect(told).toEqual([10, 12, 14, 20].map(at));
  });

  it("have their things in parts of the width", () => {
    expect([at(0), at(2.5), at(12)].map(partOf)).toEqual(["0%", "25%", "120%"]);
  });
});

describe("the turns of the columns", () => {
  const items = Array<null>(40).fill(null);
  const columnOf = (key: number): Column<null> => ({ key, from: 0, until: 0, end: 0, items });
  const columns = [0, 1, 2, 3].map(columnOf);
  const scales = (drawn: Map<number, Turn<null>>) =>
    [0, 1, 2, 3].map((key) => drawn.get(key)?.perMs ?? null);

  it("are all at once when there are few things", () => {
    const drawn = new Map<number, Turn<null>>();
    expect(takeTurns(columns, drawn, 1, 1000)).toBe(true);
    expect(takeTurns(columns, drawn, 2, 1000)).toBe(true);
    expect(scales(drawn)).toEqual([2, 2, 2, 2]);
  });

  it("go round when there are many, and end when the scale rests", () => {
    const drawn = new Map(columns.map((column) => [column.key, { column, perMs: 1 }]));
    expect(takeTurns(columns, drawn, 2, 80)).toBe(false);
    expect(scales(drawn)).toEqual([2, 2, 1, 1]);
    expect(takeTurns(columns, drawn, 3, 80)).toBe(false);
    expect(scales(drawn)).toEqual([2, 2, 3, 3]);
    expect(takeTurns(columns, drawn, 3, 80)).toBe(true);
    expect(scales(drawn)).toEqual([3, 3, 3, 3]);
  });

  it("come for a column with other things", () => {
    const drawn = new Map(columns.map((column) => [column.key, { column, perMs: 1 }]));
    const other = columnOf(2);
    expect(takeTurns([columns[0]!, columns[1]!, other, columns[3]!], drawn, 1, 80)).toBe(true);
    expect(drawn.get(2)!.column).toBe(other);
  });

  it("let what comes in wait as well", () => {
    const drawn = new Map<number, Turn<null>>();
    const turn = () => takeTurns(columns, drawn, 1, 80);
    expect([turn(), scales(drawn)]).toEqual([false, [1, 1, null, null]]);
    expect([turn(), scales(drawn)]).toEqual([true, [1, 1, 1, 1]]);
  });

  it("have no place for one that is not seen, and take a large one all the same", () => {
    const drawn = new Map([9, 0].map((key) => [key, { column: columnOf(key), perMs: 1 }]));
    drawn.set(0, { column: columns[0]!, perMs: 1 });
    expect(takeTurns(columns.slice(0, 1), drawn, 2, 10)).toBe(true);
    expect([...drawn.keys()]).toEqual([0]);
    expect(scales(drawn)).toEqual([2, null, null, null]);
  });
});

it("a stretch of time goes in doubles", () => {
  expect([0.9, 1.3, 1.5, 3, 20].map((minutes) => stepped(minutes * MINUTE) / MINUTE)).toEqual([
    ...[1, 1, 2, 4, 16],
  ]);
});
