// What the answers of the agents' commands mean (docs/desktop.md section 4.7).
import { describe, expect, it } from "vitest";
import { signedInBy, together, versionIn } from "./answers.ts";

const said = (out: string, code = 0) => ({ out, code });

describe("the version", () => {
  it.each([
    ["2.1.210 (Claude Code)\n", "2.1.210"],
    ["codex-cli 0.180.0\n", "0.180.0"],
    ["2026.12.04-a1b2c3d\n", "2026.12.04-a1b2c3d"],
    ["3.4.1\n0123456789abcdef\nx64\n", "3.4.1"],
    ["1.0.0-beta.2+7\n", "1.0.0-beta.2+7"],
    ["no number\n", ""],
  ])("of %j is %j", (out, version) => {
    expect(versionIn(said(out))).toBe(version);
  });

  it("is empty when the command failed or did not answer", () => {
    expect(versionIn(null)).toBe("");
    expect(versionIn(said("node: 24.1.0 is too old", 1))).toBe("");
  });
});

describe("the sign-in", () => {
  it.each([
    ["claude-code", '{\n  "loggedIn": true,\n  "authMethod": "claude.ai"\n}\n', 0, "yes"],
    ["claude-code", '{ "loggedIn": false }', 1, "no"],
    ["claude-code", 'a warning\n{ "loggedIn": true }\n', 0, "yes"],
    ["claude-code", '{ "loggedIn": "maybe" }', 0, "unknown"],
    ["claude-code", "Not logged in. Run claude auth login.\n", 1, "no"],
    ["claude-code", "error: unknown command 'auth'\n", 1, "unknown"],
    ["codex", "Logged in using ChatGPT\n", 0, "yes"],
    ["codex", "Logged in using an API key - sk-…\n", 0, "yes"],
    ["codex", "Not logged in\n", 1, "no"],
    ["codex", "Error loading configuration\n", 1, "unknown"],
    ["cursor", "\x1b[2K\x1b[1G\x1b[32m✓\x1b[39m Logged in as a@example.invalid\n", 0, "yes"],
    ["cursor", "\x1b[33mNot logged in\x1b[0m\n", 0, "no"],
    ["cursor", "", 0, "unknown"],
    ["cursor", "You were logged in on another computer\n", 1, "unknown"],
  ] as const)("of %s with %j and %i is %4$s", (tool, out, code, state) => {
    expect(signedInBy(tool, said(out, code))).toBe(state);
  });

  it("is unknown and never no when the command did not answer", () => {
    for (const tool of ["claude-code", "codex", "cursor"] as const)
      expect(signedInBy(tool, null)).toBe("unknown");
  });

  it("of several settings folders is yes when one is signed in", () => {
    expect(together(["no", "yes", "unknown"])).toBe("yes");
    expect(together(["no", "unknown"])).toBe("unknown");
    expect(together(["no", "no"])).toBe("no");
    expect(together([])).toBe("unknown");
  });
});
