import { describe, expect, it } from "vitest";
import { compareTexts } from "../../common/code/lines.ts";
import type { Shown } from "../../kit/around.ts";
import { placeIn, shortOf, widened } from "./code.ts";

const place = (start: number, ...lines: string[]) => ({ start, lines });
const version = (...places: { start: number; lines: string[] }[]) => ({ places, checks: null });
const side = (...places: { start: number; lines: string[] }[]) => ({
  ...version(...places),
  ...{ agent: "a", tools: [], says: null, assumed: [], attempts: 1, took: 0 },
});
/** `12+text`: the number before for a line that is gone, after for the others. */
const told = (lines: readonly Shown[]) =>
  lines.map((line) =>
    line ? `${line.sign === "-" ? line.before : line.after}${line.sign}${line.text}` : "…",
  );

describe("the lines round what differs", () => {
  it("have the numbers of the version, and of the project where one is gone", () => {
    const of = {
      base: version(place(10, "a", "b", "old", "c", "d")),
      sides: [side(place(12, "a", "b", "new", "more", "c", "d"))],
    };
    expect(told(shortOf(of, 0))).toEqual(["13 b", "12-old", "14+new", "15+more", "16 c"]);
  });

  it("have a gap between two places", () => {
    const of = {
      base: version(place(1, "a"), place(9, "z")),
      sides: [side(place(1, "b"), place(9, "y"))],
    };
    expect(told(shortOf(of, 0))).toEqual(["1-a", "1+b", "…", "9-z", "9+y"]);
  });

  it("are the lines as they are where the version changed nothing", () => {
    const of = { base: version(place(4, "a", "b")), sides: [side(place(4, "a", "b"))] };
    expect(told(shortOf(of, 0))).toEqual(["4 a", "5 b"]);
  });

  it("are those the project has where the version took them out, and the other way round", () => {
    const of = { base: version(place(4, "a")), sides: [side(), side(place(4, "a"))] };
    expect(told(shortOf(of, 0))).toEqual(["4-a"]);
    const made = { base: version(), sides: [side(place(1, "a"))] };
    expect(told(shortOf(made, 0))).toEqual(["1+a"]);
  });
});

describe("more of the file", () => {
  const before = ["1", "2", "3", "old", "5", "6", "7", "8"];
  const after = ["1", "2", "3", "new", "5", "6", "7", "8"];
  const whole = compareTexts(before.join("\n"), after.join("\n"));
  const of = { base: version(place(4, "old")), sides: [side(place(4, "new"))] };
  const short = shortOf(of, 0);

  it("comes above and below, as much as there is room for", () => {
    expect(told(widened(short, whole, 2))).toEqual(["4-old", "4+new"]);
    expect(told(widened(short, whole, 5))).toEqual(["3 3", "4-old", "4+new", "5 5"]);
    expect(told(widened(short, whole, 6))).toEqual([
      ...["2 2", "3 3", "4-old", "4+new", "5 5", "6 6"],
    ]);
  });

  it("ends with the file", () => {
    expect(widened(short, whole, 100)).toEqual(whole);
  });

  it("closes the gap between two places when they meet", () => {
    const two = shortOf(
      {
        base: version(place(1, "a"), place(7, "g")),
        sides: [side(place(1, "A"), place(7, "G"))],
      },
      0,
    );
    const file = compareTexts("a\nb\nc\nd\ne\nf\ng", "A\nb\nc\nd\ne\nf\nG");
    expect(told(widened(two, file, 8))).toEqual(["1-a", "1+A", "2 b", "…", "6 f", "7-g", "7+G"]);
    expect(widened(two, file, 9)).toEqual(file);
  });

  it("is not taken from a text that is not that of the version", () => {
    const other = compareTexts("x", "y");
    expect(placeIn(short, other)).toBeNull();
    expect(widened(short, other, 20)).toEqual(short);
    expect(placeIn(short, whole)).toEqual([3, 4]);
  });
});
