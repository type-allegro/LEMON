// The text of a file in a field and back (docs/inside.md section 10): nobody's line ends change.
import { describe, expect, it } from "vitest";
import { countLines, indentOf, inField, inFile, startOf } from "./typing.ts";

describe("the line ends", () => {
  it("are those of the field while the text is typed", () => {
    expect(inField("a\r\nb\nc\rd")).toBe("a\nb\nc\nd");
  });

  it("go back as the file has them", () => {
    expect(inFile("a\nb\n", "a\nx\nb\n")).toBe("a\nx\nb\n");
    expect(inFile("a\r\nb\r\n", "a\nx\nb\n")).toBe("a\r\nx\r\nb\r\n");
    expect(inFile("a\rb\r", "a\nx\nb\n")).toBe("a\rx\rb\r");
  });

  it("stay with each line of a file that has several, and a new line has the usual one", () => {
    const read = "one\r\ntwo\nthree\r\nfour";
    expect(inFile(read, inField(read))).toBe(read);
    expect(inFile(read, "one\ntwo\nnew\nthree\nfour")).toBe("one\r\ntwo\nnew\r\nthree\r\nfour");
    expect(inFile(read, "two\nthree\nfour\n")).toBe("two\nthree\r\nfour\r\n");
  });

  it("are the usual ones in a file that had none", () => {
    expect(inFile("", "a\nb")).toBe("a\nb");
    expect(inFile("a", "a\nb")).toBe("a\nb");
  });

  it("neither add nor take the one at the end", () => {
    expect(inFile("a\r\nb", "a\nc")).toBe("a\r\nc");
    expect(inFile("a\r\n", "")).toBe("");
  });
});

describe("the indent", () => {
  it("is a tab where the file has tabs, and in a file without any", () => {
    expect(indentOf("if a {\n\tb\n\tif c {\n\t\td\n\t}\n}\n")).toBe("\t");
    expect(indentOf("a\nb\n")).toBe("\t");
    expect(indentOf("")).toBe("\t");
  });

  it("is as many spaces as one level has", () => {
    expect(indentOf("a {\n  b {\n    c\n  }\n}\n")).toBe("  ");
    expect(indentOf("def a():\n    if b:\n        c\n\n    d\n")).toBe("    ");
  });

  it("does not take the star of a comment for a level", () => {
    expect(indentOf("/**\n * a\n * b\n */\na {\n    b\n}\n")).toBe("    ");
  });

  it("follows most of the lines", () => {
    expect(indentOf("a:\n\tb\n\tc\n\td\n  e\n")).toBe("\t");
  });
});

describe("the lines", () => {
  it("are as many as the field shows", () => {
    expect(countLines("")).toBe(1);
    expect(countLines("a\nb")).toBe(2);
    expect(countLines("a\nb\n")).toBe(3);
  });

  it("begin where the caret goes", () => {
    expect(startOf("ab\ncd\nef", 1)).toBe(0);
    expect(startOf("ab\ncd\nef", 3)).toBe(6);
    expect(startOf("ab\ncd\nef", 9)).toBe(6);
  });
});
