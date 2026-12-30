import { describe, expect, it } from "vitest";
import type { ApprovalRule } from "../../../shared/session.ts";
import { wordsOf } from "./words.ts";

const rule = (match: ApprovalRule["match"], change: Partial<ApprovalRule> = {}): ApprovalRule => ({
  id: "r",
  workspace: "one",
  agent: "*",
  toolName: "Bash",
  match,
  session: null,
  risk: [],
  created: 1,
  seq: 1,
  ...change,
});

describe("what a rule always allows", () => {
  it("is the beginning of a command", () => {
    expect(wordsOf(rule({ commandPrefix: ["npm", "test"] }))).toEqual({
      what: "npm test …",
      code: true,
      about: "command",
    });
  });

  it("is the edits of a folder, of all files, of files with a name, or of one file", () => {
    const edits = (pathGlob: string) => wordsOf(rule({ pathGlob }, { toolName: "Edit" }));
    expect(edits("test/**")).toEqual({ what: "test/", code: true, about: "edits in this folder" });
    expect(edits("src/a b/**").what).toBe("src/a b/");
    expect(edits("**")).toEqual({ what: "All files", code: false, about: "edits" });
    expect(edits("src/*.ts")).toEqual({
      what: "src/*.ts",
      code: true,
      about: "edits of these files",
    });
    expect(edits("src/*/**").what).toBe("src/*/**");
    // A rule by hand can name one file.
    expect(edits("src/io/csv.mjs")).toEqual({
      what: "src/io/csv.mjs",
      code: true,
      about: "edits of this file",
    });
  });

  it("knows the edits of Codex as edits, and another tool by its name", () => {
    expect(wordsOf(rule({ pathGlob: "**" }, { toolName: "apply_patch" })).about).toBe("edits");
    expect(wordsOf(rule({ pathGlob: "docs/**" }, { toolName: "Read" }))).toEqual({
      what: "docs/**",
      code: true,
      about: "Read for these files",
    });
  });

  it("is what LEMON allows by itself", () => {
    expect(wordsOf(rule({ readOnly: true }))).toEqual({
      what: "Read-only commands",
      code: false,
      about: "command",
    });
    expect(wordsOf(rule({ lemonNotes: true })).what).toBe("LEMON’s notes");
  });

  it("is a whole tool, and names the server it comes from", () => {
    expect(wordsOf(rule({ any: true }, { toolName: "WebFetch" }))).toEqual({
      what: "WebFetch",
      code: true,
      about: "every use",
    });
    expect(wordsOf(rule({ any: true }, { toolName: "mcp__github__create_issue" }))).toEqual({
      what: "create_issue",
      code: true,
      about: "tool of github",
    });
  });

  it("says for whom it is when it is not for all", () => {
    const one = { agent: "codex", session: 4 } as const;
    expect(wordsOf(rule({ readOnly: true }, one)).about).toBe(
      "command, Codex only, in one conversation",
    );
  });
});
