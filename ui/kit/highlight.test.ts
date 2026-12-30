import { describe, expect, it } from "vitest";
import { highlight } from "./highlight.ts";

/** The words that have a colour. */
const coloured = (line: string) =>
  highlight(line).flatMap(({ colour, text }) => (colour ? [[colour, text]] : []));

describe("the colours of a line", () => {
  it("are those of its words", () => {
    expect(coloured('const limit = parse("20", 10); // the limit')).toEqual([
      ["keyword", "const"],
      ["call", "parse"],
      ["string", '"20"'],
      ["number", "10"],
      ["comment", "// the limit"],
    ]);
  });

  it("keep a name in words that have none", () => {
    expect(coloured("if (total > budget.limit) return false;")).toEqual([
      ["keyword", "if"],
      ["keyword", "return"],
      ["keyword", "false"],
    ]);
  });

  it("do not look inside a string", () => {
    expect(coloured("log('// not a comment 1')")).toEqual([
      ["call", "log"],
      ["string", "'// not a comment 1'"],
    ]);
  });

  it("put the line back together", () => {
    const line = "  export async function add(a, b = `x${1}`) { // 2\t}";
    expect(
      highlight(line)
        .map(({ text }) => text)
        .join(""),
    ).toBe(line);
    expect(highlight("")).toEqual([]);
  });

  it("are left out of a line that is data", () => {
    const line = `const a = "${"x".repeat(3000)}";`;
    expect(highlight(line)).toEqual([{ colour: null, text: line }]);
  });
});
