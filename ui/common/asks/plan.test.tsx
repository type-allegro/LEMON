// @vitest-environment jsdom
// What the card of a plan says (docs/desktop.md section 7.5).
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppRequest, PlanDetail } from "../../../shared/app.ts";
import { Requests } from "./index.tsx";

const request = (detail: Partial<PlanDetail>): AppRequest => ({
  id: "r-1",
  kind: "plan",
  via: "approval",
  project: "p",
  call: null,
  session: 1,
  agent: "claude-code",
  subagent: null,
  step: null,
  title: { code: "ask.title.planOnly", args: {}, text: "A plan" },
  at: 1,
  where: "both",
  can: ["allow", "deny"],
  offers: [],
  detail: {
    ...{ kind: "plan", plan: null, text: null, steps: 0, size: 0 },
    ...{ agents: ["claude-code"], keeps: [] },
    ...detail,
  },
  state: "open",
  ended: null,
});
const says = (detail: Partial<PlanDetail>) =>
  render(<Requests requests={[request(detail)]} size="lite" />).container.textContent;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("steps are counted, a text stands as it is, and of a plan without both nothing is made up", () => {
  expect(says({ steps: 3 })).toContain("Size3 steps");
  cleanup();
  expect(says({ text: "# One\n\nTwo" })).toMatch(/One.*Two/);
  cleanup();
  const none = says({});
  expect(none).toContain("Claude Code sent no plan with this. Look for it in the conversation.");
  expect(none).not.toContain("Size");
});

test("without a text the last message stands under its own name, and never as the plan", () => {
  const both = says({ lastMessage: "I could not write `plan.md`.\n\nMay I start?" });
  expect(both).toMatch(
    /sent no plan with this\..*Last message of Claude CodeI could not write plan\.md\.May I start\?/,
  );
  expect(screen.getByRole("group", { name: "Last message of Claude Code" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Plan" })).toBeNull();
  cleanup();
  for (const lastMessage of [null, "", " \n"]) {
    expect(says({ lastMessage })).not.toContain("Last message");
    cleanup();
  }
  // A plan with its text needs none.
  expect(says({ text: "# One", lastMessage: "Done." })).not.toContain("Last message");
});
