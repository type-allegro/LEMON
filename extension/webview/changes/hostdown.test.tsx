// @vitest-environment jsdom
// The Changes tab with this computer's LEMON host not answering (docs/extension.md sections 6.10
// and 13.1, G8-HOSTDOWN-1): what it loaded stays under the host notice, as not current, and every
// Revert is off until the host answers.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ChangeFile } from "../../src/shared/changes";
import type { ChangesState } from "../../src/shared/messages";
import { downReach, pageApi, tabStops, useCatalog } from "../hostNoticeTest";
import { ChangesPage } from "./ChangesPage";

afterEach(cleanup);

const NOW = Date.UTC(2026, 11, 18, 14, 15, 0);
const exact = {
  level: "exact" as const,
  percent: null,
  reason: { code: "changes.confidence.exactCapture", args: {}, text: "Captured at the tool call." },
};

function file(path: string): ChangeFile {
  return {
    tree: "",
    path,
    status: "modified",
    added: 5,
    removed: 1,
    base: 1,
    head: 2,
    edits: [
      {
        event: 101,
        at: NOW - 60_000,
        actor: "claude-code",
        tool: "claude-code",
        session: 10,
        episode: 14,
        number: 14,
        step: { id: 1, kind: "plan", text: "Step 2: add a limits module", provenance: "claim" },
        instruction: "Add monthly budget limits",
        via: null,
        confidence: exact,
        added: 5,
        removed: 1,
        version: 2,
        revertable: true,
      },
    ],
    verification: {
      then: "passed",
      now: "passed",
      text: { code: "changes.check.passed", args: {}, text: "Passed" },
    },
    confidence: exact,
    revertable: true,
  };
}

function state(): ChangesState {
  const files = [file("src/budget/limits.ts"), file("src/commands/add.ts")];
  return {
    now: NOW,
    host: "local",
    workspace: "ws-1",
    scope: { episode: 14 },
    scopes: [{ episode: 14 }, { session: 10 }],
    who: "everyone",
    checks: "any",
    summary: { code: "changes.summary.plain", args: {}, text: "Episode #14" },
    files,
    groups: [],
    selected: { ...files[0]!, baseText: "a\n", headText: "a\nb\n" },
    checked: files.map((f) => f.path),
    run: null,
  };
}

it("keeps the changes it loaded under the notice, with every Revert off", () => {
  useCatalog();
  const api = pageApi();
  const view = render(
    <ChangesPage
      state={{ ...state(), reach: downReach() }}
      api={api}
      language="en"
      subscribe={() => () => undefined}
    />,
  );
  const notice = screen.getByRole("status", { name: "The LEMON host is not running." });
  expect(within(notice).getByText(/may be out of date/)).toBeTruthy();
  // The files are still listed.
  expect(screen.getAllByText("src/commands/add.ts").length).toBeGreaterThan(0);
  const reverts = screen.getAllByRole("button", { name: /^Revert/ });
  expect(reverts.length).toBeGreaterThan(0);
  for (const button of reverts) expect(button).toHaveProperty("disabled", true);
  expect(tabStops(view.container)[0]?.textContent).toBe("Start LEMON host");
  fireEvent.click(within(notice).getByRole("button", { name: "Start LEMON host" }));
  expect(api.posted).toContainEqual({ type: "startHost" });
});

it("without a reach the tab is live and shows no notice", () => {
  useCatalog();
  render(
    <ChangesPage state={state()} api={pageApi()} language="en" subscribe={() => () => undefined} />,
  );
  expect(screen.queryByRole("status", { name: "The LEMON host is not running." })).toBeNull();
  expect(screen.getByRole("button", { name: /^Revert 2 files/ })).toHaveProperty("disabled", false);
});
