import { describe, expect, it } from "vitest";
import type { FileKinds } from "./coderun";
import { kindWord } from "./kind";

const word = (status: string, kinds: FileKinds) => kindWord({ status, ...kinds });

describe("G8-APPLYFIX-1 the word for the kind of a changed file", () => {
  it("says what became of the file, and nothing for one that stayed what it was", () => {
    expect(word("modified", { kind: "program", was: "file" })).toBe("program");
    expect(word("modified", { kind: "file", was: "program" })).toBe("noProgram");
    expect(word("modified", { kind: "link", was: "file" })).toBe("link");
    expect(word("modified", { kind: "program", was: "link" })).toBe("noLink");
    expect(word("modified", { kind: "program" })).toBeNull();
    expect(word("modified", { kind: "link" })).toBeNull();
  });

  it("names an added link, whose line is the path it leads to", () => {
    expect(word("added", { kind: "link" })).toBe("newLink");
    expect(word("added", { kind: "program" })).toBeNull();
  });

  it("says nothing of a deleted file, nor for an older host", () => {
    expect(word("deleted", { was: "program" })).toBeNull();
    expect(word("modified", {})).toBeNull();
  });
});
