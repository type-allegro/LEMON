import { describe, expect, test } from "vitest";
import type { AgentState } from "../../../shared/bridge.ts";
import type { Tool } from "../../../shared/journal.ts";
import { canBegin } from "./canBegin.ts";

const agents = (said: Partial<Record<Tool, AgentState["connected"]>>): AgentState[] =>
  (["claude-code", "codex", "cursor"] as const).map((agent) => ({
    agent,
    version: "1.0.0",
    signedIn: "yes",
    folders: [],
    trust: "ok",
    connected: said[agent] ?? "no",
  }));

describe("a task can be begun", () => {
  test("while nobody has looked which agents there are", () => {
    expect(canBegin(null)).toBe(true);
  });

  test("with Claude Code or with Codex, also when a part of it is connected", () => {
    expect(canBegin(agents({ "claude-code": "yes" }))).toBe(true);
    expect(canBegin(agents({ codex: "part" }))).toBe(true);
  });

  test("not without a connected agent, nor with Cursor alone", () => {
    expect(canBegin(agents({}))).toBe(false);
    expect(canBegin(agents({ cursor: "yes" }))).toBe(false);
  });
});
