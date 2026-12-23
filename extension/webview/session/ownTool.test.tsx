// @vitest-environment jsdom
// The session of a tool that sends its events (docs/extension.md sections 3.1, 6.3 and 6.4): the
// window names it by the label the tool gave itself, not as an unknown agent.
import { describe, expect, it } from "vitest";
import type { Session } from "../../src/shared/journal";
import type { SessionWindowState } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { agentOf, toolName } from "./presentation";
import { mountSession } from "./testHarness";

const BOT: Partial<Session> = {
  id: 41,
  actor: "other",
  tool: "budget-bot",
  title: "budget-bot nightly-1: npm test",
  state: "running",
  process: null,
  control: null,
};

function windowOf(over: Partial<Session>): SessionWindowState {
  const state = windowFixture();
  const session = { ...state.selected!.session, ...over };
  state.selected = { ...state.selected!, session, approvals: [], questions: [] };
  state.sessions = [{ host: "local", session, pending: 0, group: "running" }];
  return state;
}

describe("an external tool in the session window", () => {
  it("is named by its label in the header and in its row, in both languages", () => {
    const view = mountSession(windowOf(BOT));
    const said = () => ({
      header: view.container.querySelector(".session-live-header")!.textContent!,
      row: view.container.querySelector("[data-session-row] .session-row-meta")!.firstElementChild!
        .textContent,
    });
    expect(said().header).toContain("budget-bot · ");
    expect(said().header).not.toContain("Unknown agent");
    expect(said().row).toBe("budget-bot");
    view.language("ko");
    expect(said().header).not.toContain("알 수 없는 에이전트");
    expect(said().row).toBe("budget-bot");
  });

  it("keeps Unknown agent for a session of no tool", () => {
    const view = mountSession(windowOf({ ...BOT, tool: "mcp", title: "Unlinked MCP calls" }));
    expect(view.container.querySelector(".session-live-header")!.textContent).toContain(
      "Unknown agent",
    );
  });

  it("is decided by agentOf and toolName", () => {
    expect(agentOf(BOT as Session)).toBe("budget-bot");
    expect(toolName("budget-bot")).toBe("budget-bot");
    expect(toolName("claude-code")).toBe("Claude Code");
    expect(toolName("mcp")).toBe("Agent");
  });
});
