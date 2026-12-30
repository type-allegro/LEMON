import { describe, expect, it } from "vitest";
import { fit } from "./name.ts";

/** Every letter 10 px, so that the shapes can be counted. */
const measure = (text: string) => text.length * 10;
const put = (name: string, width: number, { mark = true, tall = true } = {}) =>
  fit(name, width, { mark, tall, measure });

describe("a name in a clip", () => {
  // "one two" is 70 px less 7 × 0.28 for the letters that stand closer: 68.04.
  it("takes the first of the four shapes that has room", () => {
    expect(put("one two", 100)).toEqual({ lines: ["one two"], mark: true, cut: false });
    expect(put("one two", 99)).toEqual({ lines: ["one two"], mark: false, cut: false });
    expect(put("one two", 79)).toEqual({ lines: ["one", "two"], mark: true, cut: false });
    expect(put("one two", 58)).toEqual({ lines: ["one", "two"], mark: false, cut: false });
    expect(put("one two", 41)).toBeNull();
  });

  it("is cut where not even two lines have room", () => {
    expect(put("something long", 60)).toEqual({
      ...{ lines: ["something long"], mark: false, cut: true },
    });
    expect(put("something long", 58)).toBeNull();
  });

  it("has one line in a low row, and no mark where there is none", () => {
    expect(put("one two", 79, { tall: false })?.cut).toBe(true);
    expect(put("one two", 200, { mark: false })?.mark).toBe(false);
  });

  it("parts the words so that the longer line is as short as it can be", () => {
    expect(put("a bb cccc", 60, { mark: false })?.lines).toEqual(["a bb", "cccc"]);
  });

  it("is nothing without a name", () => {
    expect(put("", 500)).toBeNull();
  });
});
