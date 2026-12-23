// Scenes of what the person decided about a session (docs/extension.md sections 6.4, 9.4 and 13): the
// rows of the timeline that no other scene has. In `session-declined` the person refused a request
// twice and stopped the session: its rows DECLINED and STOPPED, and the RISK row that counts the
// refusals. In `session-reverted` the person reverted a session and retired the assumption it had
// noted: the row of the revert and the row of the retired assumption, in the person's own session.
// Every record is the real host's, on a root of the scene's own (./scenes.ts `freshRoot`).
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import { activeRevertPanels } from "../../src/revert";
import type { SessionRow } from "../../src/shared/messages";
import { LIMITS_COMMAND, LIMITS_TASK, declinedStory } from "./expense";
import { resetWorkspace } from "./hostRoot";
import { recordNote } from "./revert.test";
import {
  folder,
  freshWindow,
  record,
  until,
  workspace,
  writeWithHooks,
  type Scene,
} from "./scenes";
import {
  endDriven,
  shownRequest,
  standInScenario,
  startDriven,
  untilProcess,
} from "./session.test";

/** src/budget/month.ts after "Let the month of the budget begin on pay day". */
const MONTH_FROM_PAY_DAY = [
  'import { monthKey } from "../core/date";',
  'import type { Expense } from "../core/expense";',
  "",
  "const PAY_DAY = 25;",
  "",
  "/** The expenses of one month, by its key (2026-12), from pay day on. */",
  "export function ofMonth(expenses: Expense[], key: string): Expense[] {",
  "  return expenses.filter(({ date }) => monthKey(date) === key && Number(date.slice(8)) >= PAY_DAY);",
  "}",
  "",
].join("\n");

let driven: SessionRow | undefined;

/** The person refuses the request of the selected session that waits now; returns its ID. */
async function decline(lemon: LemonApi, row: SessionRow, earlier: string[]): Promise<string> {
  const waiting = await shownRequest(lemon, row, LIMITS_COMMAND, earlier);
  await lemon.window.receive({
    type: "approve",
    host: row.host,
    approval: waiting,
    decision: "deny",
  });
  await until("the refusal", () =>
    lemon.window.state.selected?.approvals.find(
      (item) => item.id === waiting && item.state === "denied",
    ),
  );
  return waiting;
}

/** The person's own session (`Your edits`), which holds the episode of the revert. */
async function showPersonSession(lemon: LemonApi, episode: number): Promise<void> {
  const state = await folder(lemon);
  const session = await until(
    "the person's session",
    () => [...state.sessions.values()].find((item) => item.episodes.includes(episode))?.id,
  );
  lemon.window.open({ selection: { host: "local", session } });
  await until("the revert and the retired assumption in the window", () => {
    const events = lemon.window.state.selected?.events ?? [];
    return lemon.window.state.selected?.session.id === session &&
      events.some((event) => event.detail.kind === "revert") &&
      events.some((event) => event.detail.kind === "decision")
      ? true
      : undefined;
  });
}

export const choiceScenes = (): Scene[] => [
  {
    name: "session-declined",
    views: ["session"],
    show: async (lemon) => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await resetWorkspace();
      // Follow would open each file of the session beside the window.
      await vscode.workspace
        .getConfiguration()
        .update("lemon.follow.enabled", false, vscode.ConfigurationTarget.Global);
      await freshWindow(lemon);
      standInScenario("claude", declinedStory(600_000));
      driven = await startDriven(lemon, LIMITS_TASK);
      const row = driven;
      await untilProcess(lemon, row.session.id, "running");
      const first = await decline(lemon, row, []);
      await decline(lemon, row, [first]);
      await until("the session at work without the package", () =>
        lemon.window.state.selected?.session.plan?.filter((i) => i.status === "completed")
          .length === 2
          ? true
          : undefined,
      );
      await endDriven(lemon, row);
      await lemon.window.painted();
    },
    hide: async (lemon) => {
      await endDriven(lemon, driven);
      driven = undefined;
      await vscode.workspace
        .getConfiguration()
        .update("lemon.follow.enabled", undefined, vscode.ConfigurationTarget.Global);
      await resetWorkspace();
    },
  },
  {
    name: "session-reverted",
    views: ["session"],
    show: async (lemon) => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await resetWorkspace();
      const state = await folder(lemon);
      const month = join(workspace, "src", "budget", "month.ts");
      const heading = join(workspace, "src", "report", "heading.ts");

      const agent = "scenes-choices-month";
      const task = "Let the month of the budget begin on pay day";
      await record(agent, "post", "SessionStart", { source: "startup", model: "claude-sonnet-5" });
      await record(agent, "post", "UserPromptSubmit", { prompt: task });
      await writeWithHooks(agent, month, MONTH_FROM_PAY_DAY);
      await writeWithHooks(
        agent,
        heading,
        readFileSync(heading, "utf8").replace("${month} ==", "${month}, from the 25th =="),
      );
      await recordNote(
        agent,
        "Pay day",
        "The 25th of the month",
        "The request does not say which day it is.",
        ["src/budget/month.ts"],
      );
      await record(agent, "post", "Stop", {
        last_assistant_message: "A month of the budget begins on the 25th now.",
      });
      const session = await until(
        "the session to revert",
        () => state.sessionList().find((s) => s.agentSession === agent && s.state === "idle")?.id,
      );
      const assumption = await until("the assumption", () =>
        state.decisionList().find((d) => d.key === "Pay day" && d.status === "assumption"),
      );

      // Revert session… of the Changes tab, with the assumption it retires.
      await vscode.commands.executeCommand("lemon.revertSession", {
        workspace: state.id,
        session,
      });
      const reverts = activeRevertPanels();
      assert.ok(reverts, "the revert panels are registered");
      await reverts.receive({ type: "ready" });
      const shown = await until("the preview of the revert", () => {
        const now = reverts.lastState();
        return now?.preview.ok && now.preview.target.kind === "session" ? now : undefined;
      });
      await reverts.receive({
        type: "revertApply",
        host: "local",
        workspace: state.id ?? "",
        preview: shown.preview.id,
        digest: shown.preview.digest,
        retire: [assumption.id],
      });
      const episode = await until("the revert applied", () => {
        const now = reverts.lastState();
        return now?.stage === "applied" ? now.result?.episode : undefined;
      });
      await until("the assumption retired", () =>
        state.decisions.get(assumption.id)?.status === "retired" ? true : undefined,
      );
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await freshWindow(lemon);
      await showPersonSession(lemon, episode);
      await lemon.window.painted();
    },
    hide: async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await resetWorkspace();
    },
  },
];
