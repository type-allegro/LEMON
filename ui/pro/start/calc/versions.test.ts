import { describe, expect, it } from "vitest";
import type { Comparison, Shown } from "../../../../shared/app.ts";
import { changedLine, differ, neighbours, placesOf } from "./versions.ts";

const ok = (text: string): Shown => ({ text, ok: true });

describe("whether the versions differ", () => {
  it("is so when one answers something else", () => {
    expect(differ([ok("a"), ok("b")])).toBe(true);
    expect(differ([ok("a"), ok("a")])).toBe(false);
    expect(differ([ok("a"), ok("a"), ok("b")])).toBe(true);
  });

  it("is so when one of them fails with the same words", () => {
    expect(differ([ok("a"), { text: "a", ok: false }])).toBe(true);
  });

  it("is not known of a version that was not run", () => {
    expect(differ([ok("a"), null])).toBe(false);
    expect(differ([null, null])).toBe(false);
    expect(differ([ok("a"), null, ok("b")])).toBe(true);
  });
});

describe("the line of the project as it was", () => {
  const side = (...lines: string[]) => ({ start: 1, lines });

  it("is the first one that no version has any more", () => {
    const base = side("function f(text) {", "  return new Date(text);", "}");
    expect(
      changedLine(base, [side("function f(text) {", "  return day(text);", "}"), side("}")]),
    ).toBe("new Date(text)");
  });

  it("is the first one when every line is still somewhere", () => {
    expect(changedLine(side("", "  a();", "b();"), [side("  a();"), side("b();")])).toBe("a();");
  });

  it("is nothing where nothing was", () => {
    expect(changedLine(side(), [side("a")])).toBeNull();
    expect(changedLine(undefined, [side("a")])).toBeNull();
  });
});

describe("the places of a file", () => {
  it("are as many as the version with the most has", () => {
    const place = (start: number) => ({ start, lines: ["x"] });
    const made = {
      base: { places: [place(1)], checks: null },
      sides: [{ places: [place(1), place(9)] }, { places: [place(2)] }],
    } as unknown as Comparison;
    expect(placesOf(made)).toEqual([
      { base: place(1), sides: [place(1), place(2)] },
      { base: undefined, sides: [place(9), undefined] },
    ]);
  });
});

describe("the files of a conflict", () => {
  const files = ["a", "b", "c"].map((path) => ({ path, taken: null }));

  it("have one before and one after, none at the ends", () => {
    expect(neighbours(files, "b")).toEqual({ place: 2, before: "a", after: "c" });
    expect(neighbours(files, "a")).toEqual({ place: 1, before: null, after: "b" });
    expect(neighbours(files, "c")).toEqual({ place: 3, before: "b", after: null });
  });
});
