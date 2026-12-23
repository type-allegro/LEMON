// @vitest-environment jsdom
// The small map of the window (docs/extension.md sections 6.4, 6.6 and 12.7): the tests' mark is that
// of the folder, also on the start page, where no session draws a ring or a path.
import { expect, it } from "vitest";
import type { SessionWindowState } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

/** The tests passed, and the box they import was edited since: what the overlays say then. */
function changedSince(view: "live" | "empty"): SessionWindowState {
  const state = structuredClone(windowFixture(view));
  const { overlays } = state.miniMap!;
  overlays.checks = [
    {
      node: "budget",
      state: "stale",
      text: { code: "flow.overlay.checksStale", args: { time: state.now }, text: "Checks stale" },
    },
  ];
  overlays.tests = [
    {
      node: "test",
      files: [{ path: "test/budget.test.ts", result: "stale" }],
      since: state.now,
    },
  ];
  return state;
}

const tests = () => document.querySelector('.session-context [data-node="test"]')!;

it.each(["live", "empty"] as const)("says that the tests did not run since (%s)", (view) => {
  mountSession(changedSince(view));
  expect(tests().querySelector(".codicon")!.className).toContain("codicon-circle-outline");
  expect(tests().getAttribute("aria-label")).toContain("Checks stale since");
});

it("draws no ring and no path without a session", () => {
  const state = changedSince("empty");
  state.miniMap!.overlays = {
    ...windowFixture("live").miniMap!.overlays,
    checks: state.miniMap!.overlays.checks,
  };
  mountSession(state);
  expect(document.querySelector(".session-context .lm-mini")).not.toBeNull();
  expect(
    document.querySelector(
      ".session-context .lm-mini :is(.lm-edge-path, .lm-mstep, .codicon-edit, .codicon-eye)",
    ),
  ).toBeNull();
});
