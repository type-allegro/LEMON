// The changed lines of a request, from the text of a diff (docs/desktop.md section 7.13).
import { describe, expect, it } from "vitest";
import { changedLines } from "./diff.ts";

const files = [{ path: "package.json", added: 1, removed: 0 }];

describe("the changed lines", () => {
  it("are read without a head, as an agent sends them for one file", () => {
    expect(changedLines('   "dependencies": {\n+    "date-fns": "^4.1.0"\n   }', files)).toEqual([
      {
        path: "package.json",
        added: 1,
        removed: 0,
        lines: [
          { sign: " ", text: '  "dependencies": {' },
          { sign: "+", text: '    "date-fns": "^4.1.0"' },
          { sign: " ", text: "  }" },
        ],
      },
    ]);
  });

  it("are read by file, with a mark between two places", () => {
    const text = [
      "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n one\n-two\n+2",
      "@@ -9 +9 @@\n-nine\n+9\n\\ No newline at end of file",
      "--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1 @@\n+first",
      "--- a/old.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-last\n",
    ].join("\n");
    const read = changedLines(text, []);
    expect(read.map(({ path, added, removed }) => [path, added, removed])).toEqual([
      ["src/a.ts", 2, 2],
      ["new.ts", 1, 0],
      ["old.ts", 0, 1],
    ]);
    expect(read[0]?.lines.map(({ sign, text }) => sign + text)).toEqual([
      " one",
      "-two",
      "+2",
      " ⋯",
      "-nine",
      "+9",
    ]);
  });

  it("take a line that looks like a head for what it is", () => {
    const text = "--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,2 @@\n--- a note\n+++ more\n same\n";
    expect(changedLines(text, [])).toEqual([
      {
        path: "q.sql",
        added: 1,
        removed: 1,
        lines: [
          { sign: "-", text: "-- a note" },
          { sign: "+", text: "++ more" },
          { sign: " ", text: "same" },
        ],
      },
    ]);
  });

  it("are none for no diff, and end where the text was cut", () => {
    expect(changedLines("", files)).toEqual([]);
    expect(changedLines("@@ -1,9 +1,9 @@\n one\n+tw", files)[0]?.lines).toHaveLength(2);
  });

  it("have no carriage return at their end", () => {
    expect(changedLines("+a\r\n+b\r", files)[0]?.lines.map((line) => line.text)).toEqual([
      "a",
      "b",
    ]);
  });
});
