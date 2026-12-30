import { describe, expect, it } from "vitest";
import type { Group, Piece } from "../board/pieces.ts";
import { MINUTE } from "../board/seen.ts";
import {
  between,
  columnsIn,
  LEAST,
  leftOf,
  partsOf,
  placedIn,
  PER_MINUTE,
  ticksIn,
  untilOf,
  type Course,
} from "./lay.ts";

const at = (minute: number) => minute * MINUTE;
const NOW = 60;

const piece = (id: string, from: number, to: number | null, more: Partial<Piece> = {}): Piece => ({
  ...{ id, look: "work", agent: "codex", step: id, name: id, named: true, file: null, parts: [] },
  ...{ from: at(from), to: to === null ? null : at(to), faint: false, number: null },
  ...{ held: false, isNew: false, minutes: null, alike: false, ...more },
});
const lanes = (...all: Piece[][]): Group["lanes"] =>
  all.map((pieces, i) => ({ id: `lane ${i}`, pieces }));
const parts = (...all: Piece[][]) =>
  Object.fromEntries(
    [...partsOf(lanes(...all), at(NOW))].map(([{ id }, { nth, of }]) => [id, `${nth + 1}/${of}`]),
  );

describe("the columns", () => {
  it("are those of the reference for four features", () => {
    const wide = columnsIn(424, 4);
    expect(wide).toEqual({ pitch: 88, wide: 68, width: 424 });
    expect([0, 1, 2, 3].map((i) => leftOf(wide, i))).toEqual([78, 166, 254, 342]);
    const slim = columnsIn(360, 4);
    expect(slim).toEqual({ pitch: 72, wide: 52, width: 360 });
    expect(leftOf(slim, 3) + slim.wide).toBe(346);
  });

  it("share the window whatever their number", () => {
    expect(columnsIn(424, 1).wide).toBe(332);
    expect(columnsIn(424, 0).width).toBe(424);
    expect(columnsIn(424, 5).width).toBe(424);
  });

  it("keep a least width, and are wider than the window then", () => {
    const { pitch, width } = columnsIn(360, 9);
    expect(pitch).toBe(LEAST);
    expect(width).toBe(72 + 9 * LEAST);
  });
});

describe("the parts of a column", () => {
  it("are halves only while two conversations worked at once", () => {
    const all = parts([piece("a", 0, 10), piece("b", 30, 40)], [piece("c", 2, 20)]);
    expect(all).toEqual({ a: "1/2", c: "2/2", b: "1/1" });
  });

  it("are as many as worked at once, and each conversation stays in its own", () => {
    expect(parts([piece("a", 0, 30)], [piece("b", 5, 30)], [piece("c", 6, 30)])).toEqual({
      ...{ a: "1/3", b: "2/3", c: "3/3" },
    });
    expect(
      parts([piece("a", 0, 10), piece("a2", 12, 30)], [piece("b", 5, 25), piece("b2", 26, 30)]),
    ).toEqual({ a: "1/2", b: "2/2", a2: "1/2", b2: "2/2" });
  });

  it("are used again when one is free", () => {
    const all = parts([piece("a", 0, 10)], [piece("b", 5, 30)], [piece("c", 15, 30)]);
    expect(all).toEqual({ a: "1/2", b: "2/2", c: "1/2" });
  });

  it("are not made by pieces that touch", () => {
    const all = parts([piece("a", 0, 10)], [piece("b", 10, 20)], [piece("c", 19.99, 30)]);
    expect(all).toEqual({ a: "1/1", b: "1/1", c: "1/1" });
  });

  it("last to now for what goes on", () => {
    expect(parts([piece("a", 0, null)], [piece("b", 59, null)])).toEqual({ a: "1/2", b: "2/2" });
  });
});

const course = (more: Partial<Course> = {}): Course => ({
  ...{ start: at(0), line: at(NOW), heard: at(NOW), isPast: false, ...more },
});
const COLUMN = { left: 78, wide: 68 };

describe("the pieces", () => {
  it("stand by their time, 12.65 px for a minute, with 2 px between two", () => {
    const { above, below } = placedIn(lanes([piece("a", 10, 20)]), COLUMN, course());
    expect(below).toEqual([]);
    expect(above).toMatchObject([{ left: 78, width: 68, isOpen: false, isPale: false }]);
    expect(above[0]!.top).toBeCloseTo(10 * PER_MINUTE);
    expect(above[0]!.height).toBeCloseTo(10 * PER_MINUTE - 2);
  });

  it("stand beside each other in the parts of the column", () => {
    const own = lanes([piece("a", 10, 20)], [piece("b", 10, 20)]);
    expect(placedIn(own, COLUMN, course()).above).toMatchObject([
      { left: 78, width: 32 },
      { left: 113, width: 32 },
    ]);
  });

  it("go on to the line, and what is expected begins below it", () => {
    const own = lanes([
      piece("a", 50, null),
      piece("rest", 61, 65, { look: "ahead" }),
      piece("short", 59.99, 60),
    ]);
    const { above, below } = placedIn(own, COLUMN, course());
    expect(above.map((one) => [one.piece.id, one.isOpen])).toEqual([
      ["a", true],
      ["short", false],
    ]);
    expect(above[1]!.height).toBe(3);
    expect(below).toMatchObject([{ isRest: false, isPale: false, top: PER_MINUTE }]);
  });

  it("begin with the time that is drawn", () => {
    const own = lanes([piece("before", 0, 10), piece("in", 10, 30)]);
    const { above } = placedIn(own, COLUMN, course({ start: at(20) }));
    expect(above).toHaveLength(1);
    expect(above[0]).toMatchObject({ top: 0, height: 10 * PER_MINUTE - 2 });
  });

  it("are cut by the line of an earlier moment, and pale when they began later", () => {
    const own = lanes([piece("a", 0, 10), piece("b", 10, 30), piece("c", 40, null)]);
    const { above, below } = placedIn(own, COLUMN, course({ line: at(20), isPast: true }));
    expect(above.map((one) => [one.piece.id, one.isOpen, one.isRest])).toEqual([
      ["a", false, false],
      ["b", true, false],
    ]);
    expect(below.map((one) => [one.piece.id, one.isPale, one.isRest])).toEqual([
      ["b", false, true],
      ["c", true, false],
    ]);
    expect(below[0]!.top).toBe(0);
    expect(below[1]!.top).toBeCloseTo(20 * PER_MINUTE);
    expect(below[1]!.height).toBeCloseTo(20 * PER_MINUTE - 2);
  });

  it("end where something was heard last while the host is away", () => {
    const own = lanes([piece("a", 50, null)]);
    const { above } = placedIn(own, COLUMN, course({ line: at(NOW + 3) }));
    expect(above[0]!.height).toBeCloseTo(10 * PER_MINUTE - 2);
  });

  it("say when a conversation ended where there is room for it", () => {
    const end = (minute: number) => piece("end", minute, minute, { look: "end" });
    const tag = (own: Piece[], wide = 68) =>
      placedIn(lanes(own), { left: 78, wide }, course()).above.at(-1)!.tag;
    expect(tag([piece("a", 10, 20), end(20)])).toBe("below");
    expect(tag([piece("a", 10, 59.8), end(59.8)])).toBe("above");
    expect(tag([piece("a", 57, 59.8), end(59.8)])).toBe(null);
    expect(tag([piece("a", 10, 20), end(20)], 32)).toBe(null);
  });
});

describe("the scale", () => {
  it("has a time every five minutes, and none nearer than 24 px to the line", () => {
    const minutes = (from: number, to: number, line: number) =>
      ticksIn(at(from), at(to), at(line)).map((time) => time / MINUTE);
    expect(minutes(0, 31, 31)).toEqual([0, 5, 10, 15, 20, 25]);
    expect(minutes(31, 47, 31)).toEqual([35, 40, 45]);
    expect(minutes(1, 28, 28)).toEqual([5, 10, 15, 20, 25]);
    expect(24 / PER_MINUTE).toBeLessThan(2);
    expect(minutes(0, 12, 12)).toEqual([0, 5, 10]);
    expect(minutes(0, 11.8, 11.8)).toEqual([0, 5]);
  });

  it("goes on behind the end of the plan, or a little below the line", () => {
    const now = course();
    expect(untilOf([], now, at(80))).toBe(at(82));
    expect(untilOf([], now, null)).toBe(at(66));
    const later = [{ id: "f", call: null, lanes: lanes([piece("a", 70, 90)]) }];
    expect(untilOf(later, now, at(80))).toBe(at(90));
    expect(untilOf(later, course({ line: at(20), isPast: true }), at(80))).toBe(at(62));
  });

  it("measures a time in px", () => expect(between(at(1), at(3))).toBeCloseTo(25.3));
});
