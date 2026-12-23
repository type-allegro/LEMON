import { describe, expect, it } from "vitest";
import { diffLines, diffStats, splitLines, unifiedText } from "./diff";

const ops = (before: string, after: string) =>
  diffLines(before, after).map(
    (l) => (l.op === "same" ? " " : l.op === "add" ? "+" : "-") + l.text,
  );

/**
 * The result and the shortest of five timings. Other test files run at the same time and take the
 * processor away at random, so one timing says little. The shortest one is what the code needs.
 */
function fastest<T>(run: () => T): [T, number] {
  let result = run();
  let best = Infinity;
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    result = run();
    best = Math.min(best, performance.now() - started);
  }
  return [result, best];
}

describe("splitLines", () => {
  it("has no lines for empty text and ignores one final line break", () => {
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a")).toEqual(["a"]);
    expect(splitLines("a\n")).toEqual(["a"]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
    expect(splitLines("a\r\nb\r\n")).toEqual(["a", "b"]);
  });
});

describe("diffLines", () => {
  it("marks nothing for identical text and for two empty texts", () => {
    expect(ops("a\nb\nc\n", "a\nb\nc\n")).toEqual([" a", " b", " c"]);
    expect(diffLines("", "")).toEqual([]);
    expect(diffStats(diffLines("x\ny", "x\ny"))).toEqual({ added: 0, removed: 0 });
  });

  it("marks every line of added and removed text", () => {
    expect(ops("", "a\nb")).toEqual(["+a", "+b"]);
    expect(ops("a\nb", "")).toEqual(["-a", "-b"]);
    expect(ops("a\nc", "a\nb\nc")).toEqual([" a", "+b", " c"]);
    expect(ops("a\nb\nc", "a\nc")).toEqual([" a", "-b", " c"]);
  });

  it("shows a changed line as the old line removed, then the new line added", () => {
    expect(ops("a\nold\nc", "a\nnew\nc")).toEqual([" a", "-old", "+new", " c"]);
    const stats = diffStats(diffLines("a\nold\nc", "a\nnew\nc"));
    expect(stats).toEqual({ added: 1, removed: 1 });
  });

  it("numbers lines on both sides", () => {
    const lines = diffLines("a\nb\nc", "a\nx\nc\nd");
    expect(lines.map((l) => [l.op, l.before, l.after])).toEqual([
      ["same", 1, 1],
      ["remove", 2, null],
      ["add", null, 2],
      ["same", 3, 3],
      ["add", null, 4],
    ]);
  });

  it("keeps lines in common that are not next to each other", () => {
    expect(ops("a\nb\nc\nd\ne", "a\nc\nx\ne")).toEqual([" a", "-b", " c", "-d", "+x", " e"]);
  });

  it("rebuilds both texts from the diff", () => {
    const before = "one\ntwo\nthree\nfour\nfive";
    const after = "zero\none\nthree\nfour\nsix\nfive";
    const lines = diffLines(before, after);
    expect(lines.filter((l) => l.op !== "add").map((l) => l.text)).toEqual(splitLines(before));
    expect(lines.filter((l) => l.op !== "remove").map((l) => l.text)).toEqual(splitLines(after));
  });

  it("writes the diff as text with a mark in front of every line", () => {
    expect(unifiedText(diffLines("a\nb", "a\nc"))).toBe("  a\n- b\n+ c");
  });

  it("diffs 2,000 lines within 200 ms, even when nothing is shared", () => {
    const before = Array.from({ length: 2000 }, (_, i) => "before " + i).join("\n");
    const after = Array.from({ length: 2000 }, (_, i) => "after " + i).join("\n");
    const [lines, elapsed] = fastest(() => diffLines(before, after));
    expect(diffStats(lines)).toEqual({ added: 2000, removed: 2000 });
    expect(elapsed).toBeLessThan(200);
  });

  it("diffs 2,000 lines with scattered changes within 200 ms", () => {
    const base = Array.from({ length: 2000 }, (_, i) => "line " + i);
    const changed = base.map((line, i) => (i % 7 === 3 ? line + " changed" : line));
    changed.splice(1000, 0, "inserted");
    const [lines, elapsed] = fastest(() => diffLines(base.join("\n"), changed.join("\n")));
    expect(lines.filter((l) => l.op !== "remove").map((l) => l.text)).toEqual(changed);
    expect(lines.filter((l) => l.op !== "add").map((l) => l.text)).toEqual(base);
    expect(elapsed).toBeLessThan(200);
  });
});
