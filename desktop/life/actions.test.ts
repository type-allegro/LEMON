import { describe, expect, it } from "vitest";
import { actionOf } from "./actions.ts";

describe("the actions of the page", () => {
  it("are taken with their parameters and nothing else", () => {
    for (const action of [
      { do: "minimize" },
      { do: "close" },
      { do: "close", stop: true },
      { do: "settings", change: { zoom: 1.2 } },
      { do: "connect", agents: ["codex", "cursor"] },
      { do: "signIn", agent: "claude-code" },
      { do: "edit", project: "p", path: "src/a.ts" },
      { do: "edit", project: "p", path: "a", tree: "../wt", line: 3 },
      { do: "copy", text: "" },
    ])
      expect(actionOf(action)).toEqual(action);
    expect(actionOf({ do: "folder", at: "/etc" })).toEqual({ do: "folder" });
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
      { do: "settings" },
      { do: "settings", change: { zoom: 9 } },
      { do: "connect", agents: [] },
      { do: "connect", agents: "codex" },
      { do: "disconnect", agents: ["vim"] },
      { do: "install", agent: "https://example.invalid" },
      { do: "edit", path: "a" },
      { do: "edit", project: "p", path: "" },
      { do: "edit", project: "p", path: "a\0b" },
      { do: "edit", project: "p", path: "a", line: 0 },
      { do: "edit", project: "p", path: "a", line: 1.5 },
      { do: "edit", project: "p", path: "a", tree: 3 },
      { do: "copy", text: 5 },
    ])
      expect(actionOf(action), JSON.stringify(action)).toBeNull();
  });
});
