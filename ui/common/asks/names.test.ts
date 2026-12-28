// Names of files and the sentences around them.
import { describe, expect, it } from "vitest";
import { setLanguage } from "../../l10n/index.ts";
import { codeInside, shortNames } from "./names.ts";

describe("the short name of a file", () => {
  it("is its own name, with folders only where two are the same", () => {
    expect(shortNames(["src/io/csv.mjs", "test/a/index.ts", "src/a/index.ts", "x.ts"])).toEqual([
      "csv.mjs",
      "test/a/index.ts",
      "src/a/index.ts",
      "x.ts",
    ]);
    expect(shortNames(["a/index.ts", "b/index.ts"])).toEqual(["a/index.ts", "b/index.ts"]);
    expect(shortNames(["same.ts", "same.ts"])).toEqual(["same.ts", "same.ts"]);
    expect(shortNames(["C:\\work\\a.ts"])).toEqual(["a.ts"]);
  });
});

describe("a sentence of the host", () => {
  const two = { code: "ask.changes.two", args: { path: "a.json", other: "b.json" }, text: "x" };

  it("has the names in it apart from its words", () => {
    expect(codeInside(two)).toEqual([
      { code: true, text: "a.json" },
      { code: false, text: " and " },
      { code: true, text: "b.json" },
    ]);
  });

  it("has them also in a sentence inside it, and with the right Korean particle", () => {
    const match = { code: "approval.match.command", args: { words: "npm install" }, text: "x" };
    const rule = { code: "ask.rule.risk", args: { match }, text: "x" };
    setLanguage("ko");
    try {
      expect(codeInside(rule)).toEqual([
        { code: true, text: "npm install" },
        { code: false, text: "로 시작하는 명령, 이 위험은 제외" },
      ]);
    } finally {
      setLanguage("en");
    }
  });

  it("is the host's own text when its code is not known here", () => {
    const newer = { code: "ask.newer", args: { path: "a" }, text: "Something a" };
    expect(codeInside(newer)).toEqual([{ code: false, text: "Something a" }]);
  });
});
