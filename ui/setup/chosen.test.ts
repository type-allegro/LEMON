import { describe, expect, it } from "vitest";
import type { AgentState } from "../../shared/bridge.ts";
import { chosenOf, filesThatChange } from "./chosen.ts";

const agent = (name: AgentState["agent"], change: Partial<AgentState> = {}): AgentState => ({
  agent: name,
  version: "1.0.0",
  signedIn: "yes",
  connected: "no",
  folders: [
    {
      path: `~/.${name}`,
      files: [{ path: `~/.${name}/hooks.json`, adds: ["hooks"], state: "absent", problem: null }],
    },
  ],
  trust: "ok",
  ...change,
});

describe("the agents that are connected", () => {
  const all = [
    agent("claude-code"),
    agent("codex", { signedIn: "no" }),
    agent("cursor", { version: null }),
  ];

  it("are at first those that are installed and signed in", () => {
    expect(chosenOf(all, {})).toEqual(["claude-code"]);
  });

  it("are those the person left on, and one that is signed in meanwhile", () => {
    expect(chosenOf(all, { "claude-code": false })).toEqual([]);
    const later = [agent("claude-code"), agent("codex")];
    expect(chosenOf(later, { "claude-code": false })).toEqual(["codex"]);
  });

  it("never have one that cannot be connected, whatever was chosen before", () => {
    expect(chosenOf(all, { codex: true, cursor: true })).toEqual(["claude-code"]);
  });
});

describe("the files that change", () => {
  it("are those of every settings folder", () => {
    const two = agent("codex");
    two.folders.push({ path: "~/.work", files: [{ ...two.folders[0]!.files[0]!, path: "~/w" }] });
    expect(filesThatChange(two).map(({ path }) => path)).toEqual(["~/.codex/hooks.json", "~/w"]);
  });

  it("have the two in a project that the first call of Cursor writes", () => {
    const files = filesThatChange(agent("cursor"));
    expect(files.map(({ path, inProject }) => [path, inProject])).toEqual([
      ["~/.cursor/hooks.json", false],
      [".cursor/rules/lemonade.mdc", true],
      [".git/info/exclude", true],
    ]);
  });

  it("have the rule of a project once when it is there already", () => {
    const one = agent("cursor");
    const rule = { adds: ["rule" as const], state: "connected" as const, problem: null };
    one.folders.push({ path: "~/a", files: [{ ...rule, path: "~/a/.cursor/rules/lemonade.mdc" }] });
    expect(filesThatChange(one).map(({ path }) => path)).toEqual([
      "~/.cursor/hooks.json",
      ".cursor/rules/lemonade.mdc",
      ".git/info/exclude",
    ]);
  });
});
