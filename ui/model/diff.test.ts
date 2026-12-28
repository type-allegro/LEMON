import { describe, expect, it } from "vitest";
import { compareLines, diffHunks } from "./diff.ts";

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}`);
const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;
const changed = (before: readonly string[], after: readonly string[]) =>
  diffHunks(text(before), text(after)).map(({ start, end, lines }) => ({
    ...{ start, end },
    lines: lines.filter(({ type }) => type !== "ctx").map(({ type, line }) => `${type} ${line}`),
  }));

describe("the difference of two texts", () => {
  it("has two lines around each change, and one part for changes that touch", () => {
    const before = numbered(12);
    const after = before.toSpliced(2, 1, "new").toSpliced(9, 0, "more");
    expect(changed(before, after)).toEqual([
      { start: 1, end: 5, lines: ["del 3", "add 3"] },
      { start: 8, end: 12, lines: ["add 10"] },
    ]);
    const near = before.toSpliced(2, 1, "new").toSpliced(7, 1, "more");
    expect(changed(before, near)).toEqual([
      { start: 1, end: 10, lines: ["del 3", "add 3", "del 8", "add 8"] },
    ]);
  });

  it("shows two changes far apart in a very large file as two", () => {
    const before = numbered(50_000);
    const after = before.toSpliced(99, 1, "first").toSpliced(49_899, 0, "second");
    expect(changed(before, after)).toEqual([
      { start: 98, end: 102, lines: ["del 100", "add 100"] },
      { start: 49_898, end: 49_902, lines: ["add 49900"] },
    ]);
  });

  it("does so when most lines stand in the file many times", () => {
    const before = numbered(3000).flatMap((line) => ["{", line, "}"]);
    const after = before.toSpliced(1, 1, "first").toSpliced(-2, 1, "second");
    expect(changed(before, after).map(({ lines }) => lines)).toEqual([
      ["del 2", "add 2"],
      ["del 8999", "add 8999"],
    ]);
  });

  it("numbers every line on the side that has it", () => {
    expect(compareLines("a\nb\n", "a\r\nc")).toEqual([
      { type: "ctx", text: "a", before: 1, after: 1 },
      { type: "del", text: "b", before: 2, after: null },
      { type: "add", text: "c", before: null, after: 2 },
    ]);
    expect(compareLines("", "")).toEqual([]);
  });
});
