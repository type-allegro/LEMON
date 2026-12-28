// @vitest-environment jsdom
// Only what changed is drawn again (docs/desktop.md section 9.4).
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentState } from "../../../shared/bridge.ts";
import { useShell } from "../../state/shell.ts";
import { fakeBridge } from "../../state/testing.ts";
import { stateOf } from "./agent.ts";
import { AgentsPage } from "./index.tsx";

// Each agent asks once for its own words when it is drawn.
vi.mock("./agent.ts", async (original) => {
  const all = await original<typeof import("./agent.ts")>();
  return { ...all, stateOf: vi.fn(all.stateOf) };
});
const drawn = () => vi.mocked(stateOf).mock.calls.map(([one]) => one.agent);

const agents = (): AgentState[] =>
  (["claude-code", "codex", "cursor"] as const).map((agent) => ({
    agent,
    version: "1.0.0",
    signedIn: "yes",
    connected: "yes",
    folders: [
      {
        path: `~/.${agent}`,
        files: [
          { path: `~/.${agent}/a.json`, adds: ["hooks"], state: "connected", problem: null },
          { path: `~/.${agent}/b.json`, adds: ["server"], state: "connected", problem: null },
        ],
      },
    ],
    trust: "ok",
  }));

beforeEach(async () => {
  window.lemonade = fakeBridge();
  useShell.setState({ agents: agents() });
  render(<AgentsPage />);
  await act(async () => {});
  vi.mocked(stateOf).mockClear();
});
afterEach(cleanup);

it("draws nothing again when the agents are looked at and nothing is new", () => {
  act(() => useShell.setState({ agents: agents() }));
  expect(drawn()).toEqual([]);
});

it("draws only the agent of a file that changed", () => {
  const next = agents();
  const file = next[1]?.folders[0]?.files[1];
  if (file) file.problem = "It is read-only.";
  act(() => useShell.setState({ agents: next }));
  expect(drawn()).toEqual(["codex"]);
  expect(screen.getByText("It is read-only.")).toBeTruthy();
});
