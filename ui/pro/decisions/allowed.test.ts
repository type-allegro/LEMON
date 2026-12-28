import { describe, expect, it } from "vitest";
import type { ApprovalRule } from "../../../shared/session.ts";
import { permissionsOf, type PermissionRow } from "./allowed.ts";

let made = 0;
const rule = (
  agent: ApprovalRule["agent"],
  toolName: string,
  match: ApprovalRule["match"],
  session: number | null = null,
): ApprovalRule => ({
  ...{ id: `r${++made}`, workspace: "p", agent, toolName, match, session },
  ...{ risk: [], created: made, seq: made },
});
const words = (...commandPrefix: string[]) => ({ commandPrefix });
const EVERY = { pathGlob: "**" };
const ANY = { any: true } as const;
const nameOf = (row: PermissionRow) => ("text" in row ? `${row.kind} ${row.text}` : row.kind);
/** Each row with who may do it: `c` Claude Code, `x` Codex. */
const table = (...rules: ApprovalRule[]) =>
  Object.fromEntries(
    permissionsOf(rules).map((row) => [
      nameOf(row),
      (row.allowed["claude-code"] ? "c" : "") + (row.allowed.codex ? "x" : ""),
    ]),
  );
const FIXED = { read: "", edit: "", commands: "", internet: "" };

describe("what each agent may do without asking (section 12.9)", () => {
  it("without a rule everything asks", () => {
    expect(table()).toEqual(FIXED);
  });

  it("a rule allows what it covers, for its agent or for both", () => {
    expect(
      table(
        rule("claude-code", "Bash", { readOnly: true }),
        rule("*", "Edit", EVERY),
        rule("codex", "command", words("npm", "test")),
      ),
    ).toEqual({ ...FIXED, read: "c", edit: "cx", "command npm test": "x" });
    expect(table(rule("*", "WebSearch", ANY))).toEqual({ ...FIXED, internet: "cx" });
    expect(table(rule("codex", "commandExecution", ANY))).toEqual({ ...FIXED, commands: "x" });
    expect(table(rule("codex", "applyPatch", EVERY))).toEqual({ ...FIXED, edit: "x" });
  });

  it("each command has one row, in the order of the rules", () => {
    const rows = permissionsOf([
      rule("codex", "command", words("npm", "run", "bench")),
      rule("*", "Bash", words("npm", "test")),
      rule("claude-code", "Bash", words("npm", "run", "bench")),
    ]);
    expect(rows.map(nameOf)).toEqual([
      ...["read", "edit", "command npm run bench", "command npm test", "commands", "internet"],
    ]);
  });

  it("a rule of fewer words covers those with more, and never the other way round", () => {
    expect(
      table(rule("codex", "command", words("npm")), rule("claude-code", "Bash", words("npm", "x"))),
    ).toEqual({ ...FIXED, "command npm": "x", "command npm x": "cx" });
    // `npm` is no part of `npmx`.
    expect(
      table(rule("codex", "command", words("npm")), rule("claude-code", "Bash", words("npmx"))),
    ).toEqual({ ...FIXED, "command npm": "x", "command npmx": "c" });
  });

  it("edits in one folder are not edits everywhere", () => {
    expect(
      table(
        rule("codex", "Edit", { pathGlob: "src/**" }),
        rule("claude-code", "Edit", { pathGlob: "src/io/**" }),
        rule("claude-code", "Write", { pathGlob: "*.md" }),
      ),
    ).toEqual({ ...FIXED, "files src/": "x", "files src/io/": "cx", "files *.md": "c" });
  });

  it("a rule of one conversation says nothing of the agent", () => {
    expect(
      table(rule("codex", "command", ANY, 4), rule("codex", "command", words("npm", "test"), 4)),
    ).toEqual(FIXED);
  });

  it("notes and other tools have rows of their own", () => {
    const rows = permissionsOf([
      rule("claude-code", "Bash", { lemonNotes: true }),
      rule("claude-code", "mcp__issues__create", ANY),
      rule("codex", "Glob", { pathGlob: "src/**" }),
    ]);
    expect(rows.map(nameOf)).toEqual([
      ...["read", "edit", "notes", "commands", "internet", "tool create", "tool src/**"],
    ]);
    expect(rows.find(({ kind }) => kind === "notes")!.allowed).toEqual({
      "claude-code": true,
      codex: false,
    });
  });

  it("each row has the rules that allow it, those that can be taken away", () => {
    const broad = rule("*", "Bash", words("npm"));
    const narrow = rule("codex", "command", words("npm", "test"));
    const rows = permissionsOf([broad, narrow]);
    const of = (name: string) => rows.find((row) => nameOf(row) === name)!.rules;
    expect(of("command npm")).toEqual([broad]);
    expect(of("command npm test")).toEqual([broad, narrow]);
    expect(of("internet")).toEqual([]);
  });
});
