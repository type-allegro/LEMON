import { describe, expect, it } from "vitest";
import type { AppRequest } from "../../../shared/app.ts";
import { SHEET } from "./calc/sizes.ts";
import { askedLines, blankLines, hunksOf, linesKey, putLines, useLines } from "./lines.ts";

const DIFF = `--- a/package.json
+++ b/package.json
@@ -3,2 +3,3 @@
 {
+  "a": 1
 }
@@ -20,2 +21,1 @@
-old
 same
--- a/b.txt
+++ b/b.txt
@@ -1 +1 @@
-x
+y
`;
const said = (hunks: ReturnType<typeof hunksOf> extends Map<string, infer H> ? H : never) =>
  hunks.map(({ start, end, lines }) => [
    start,
    end,
    lines.map(({ type, line, text }) => `${type} ${line} ${text}`),
  ]);

describe("the lines a request would change", () => {
  it("have the numbers they get, place by place and file by file", () => {
    const files = hunksOf(DIFF, []);
    expect(said(files.get("package.json")!)).toEqual([
      [3, 5, ["ctx 3 {", 'add 4   "a": 1', "ctx 5 }"]],
      [21, 21, ["del 21 old", "ctx 21 same"]],
    ]);
    expect(said(files.get("b.txt")!)).toEqual([[1, 1, ["del 1 x", "add 1 y"]]]);
  });
  it("have no number in a diff that does not say where", () => {
    const files = hunksOf("+one\n+two\n", [{ path: "new.ts" }]);
    expect(said(files.get("new.ts")!)).toEqual([[0, 1, ["add 0 one", "add 0 two"]]]);
  });
  it("are those of the requests that are open", () => {
    const request = (state: string, detail: object) => ({ state, detail }) as AppRequest;
    const tool = { kind: "tool", diff: DIFF, files: [{ path: "package.json" }] };
    expect([...askedLines([request("open", tool)]).keys()]).toEqual(["package.json", "b.txt"]);
    expect(askedLines([request("answered", tool)]).size).toBe(0);
    expect(askedLines([request("open", { kind: "question" })]).size).toBe(0);
  });
});

describe("the lines of the sheets", () => {
  it("are about as many before they are read, and no more than a sheet shows", () => {
    expect(blankLines({ added: 3, removed: 1 })[0]!.lines).toHaveLength(8);
    expect(blankLines({ added: 900, removed: 1 })[0]!.lines).toHaveLength(SHEET.lines);
  });
  it("are kept for a file and a day, the ones read last", () => {
    const key = (path: string, until: number | null = null) =>
      linesKey("p", { since: 1, until }, path);
    expect(key("a")).not.toBe(key("a", 5));
    for (let i = 0; i < 405; i++) putLines(key(`${i}`), []);
    expect(useLines.getState().size).toBe(400);
    expect(useLines.getState().has(key("4"))).toBe(false);
    expect(useLines.getState().has(key("5"))).toBe(true);
  });
});
