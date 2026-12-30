import { describe, expect, it } from "vitest";
import { actionOf } from "./actions.ts";

describe("the actions of the page", () => {
  it("are taken with their parameters and nothing else", () => {
    for (const action of [
      { do: "minimize" },
      { do: "close" },
      { do: "close", stop: true },
      { do: "unsaved", files: 0 },
      { do: "unsaved", files: 3 },
      { do: "unsaved", files: 10_000 },
      { do: "stay" },
      { do: "settings", change: { zoom: 1.2 } },
      { do: "connect", agents: ["codex", "cursor"] },
      { do: "signIn", agent: "claude-code" },
      { do: "olderHost" },
      { do: "endHost" },
      { do: "writable", agent: "codex", path: "~/.codex/config.toml" },
      { do: "agentFile", agent: "cursor", path: "~/.cursor/mcp.json" },
      { do: "agentFileSave", agent: "cursor", path: "~/a", text: "", was: "0a".repeat(32) },
      { do: "edit", project: "p", path: "src/a.ts" },
      { do: "edit", project: "p", path: "a", tree: "../wt", line: 3 },
      { do: "copy", text: "" },
      { do: "pairOffer" },
      { do: "pairOffer", replace: "h-0123456789abcdef" },
      { do: "pairCancel" },
      { do: "pairJoin", address: "100.64.1.7:47110", code: "ABCD-EFGH" },
      { do: "pairRemove", ref: "h-0123456789abcdef" },
      { do: "remind", call: "claude-code/0a1b2c3d", at: 1_798_540_000_000 },
      { do: "remind", call: "claude-code/0a1b2c3d", at: null },
    ])
      expect(actionOf(action)).toEqual(action);
    expect(actionOf({ do: "folder", at: "/etc" })).toEqual({ do: "folder" });
    expect(actionOf({ do: "endHost", process: 1 })).toEqual({ do: "endHost" });
    expect(actionOf({ do: "close", stop: undefined })).toEqual({ do: "close" });
  });

  it("are refused with a name or a value that does not fit", () => {
    for (const action of [
      null,
      "close",
      [],
      {},
      { do: 7 },
      { do: "quit" },
      { do: "constructor" },
      { do: "close", stop: "yes" },
      { do: "unsaved" },
      { do: "unsaved", files: -1 },
      { do: "unsaved", files: 1.5 },
      { do: "unsaved", files: 10_001 },
      { do: "unsaved", files: "2" },
      { do: "unsaved", files: null },
      { do: "unsaved", files: Number.NaN },
      { do: "settings" },
      { do: "settings", change: { zoom: 9 } },
      { do: "connect", agents: [] },
      { do: "connect", agents: "codex" },
      { do: "disconnect", agents: ["vim"] },
      { do: "install", agent: "https://example.invalid" },
      { do: "writable", agent: "codex" },
      { do: "writable", agent: "vim", path: "~/.vimrc" },
      { do: "writable", agent: "codex", path: "a\0b" },
      { do: "agentFile", agent: ["codex"], path: "a" },
      { do: "agentFile", path: "~/.codex/config.toml" },
      { do: "agentFileSave", agent: "codex", path: "a", text: "x" },
      { do: "agentFileSave", agent: "codex", path: "a", text: 3, was: "0a".repeat(32) },
      { do: "agentFileSave", agent: "codex", path: "a", text: "x", was: "0A".repeat(32) },
      { do: "agentFileSave", agent: "codex", path: "", text: "x", was: "0a".repeat(32) },
      { do: "edit", path: "a" },
      { do: "edit", project: "p", path: "" },
      { do: "edit", project: "p", path: "a\0b" },
      { do: "edit", project: "p", path: "a", line: 0 },
      { do: "edit", project: "p", path: "a", line: 1.5 },
      { do: "edit", project: "p", path: "a", tree: 3 },
      { do: "copy", text: 5 },
      { do: "pairOffer", replace: "laptop" },
      { do: "pairJoin", address: "100.64.1.7:47110" },
      { do: "pairJoin", address: "100.64.1.7:47110", code: "" },
      { do: "pairJoin", address: "a\nb", code: "ABCD-EFGH" },
      { do: "pairJoin", address: "100.64.1.7:47110", code: "가나다라-마바사아" },
      { do: "remind", call: "claude-code/0a1b2c3d" },
      { do: "remind", call: "claude-code/0a1b2c3d", at: "14:00" },
      { do: "remind", call: "", at: 1_798_540_000_000 },
      { do: "pairRemove" },
      { do: "pairRemove", ref: "h-0123456789ABCDEF" },
      { do: "pairRemove", ref: "../hosts" },
    ])
      expect(actionOf(action), JSON.stringify(action)).toBeNull();
  });
});
