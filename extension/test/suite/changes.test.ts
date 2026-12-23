// The VS Code suite of Changes, Impact and the sidebar CHANGES view (docs/extension.md sections
// 6.7, 12.9, 13.1–13.4, 13.9 CH9). Runs in the real-host suite against the debug `lemon-host`.
import * as assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { activeChangesPanels, activeChangesView, activeImpactPanels } from "../../src/changes";
import type { LemonApi } from "../../src/extension";
import type { CodeRun } from "../../src/shared/coderun";
import type { WorkspaceState } from "../../src/state";
import {
  SHOT_LANGUAGES,
  THEME_KEYS,
  capture,
  currentLook,
  restoreLook,
  setLanguage,
  setTheme,
  shotsWanted,
  type LemonView,
} from "./shots";
import { reportPlan, reportStep } from "./agentSteps";
import { ADD_AFTER, BUDGET_TEST_AFTER, limits, runStory } from "./expense";
import { freshRoot, resetWorkspace } from "./hostRoot";
import { record, writeWithHooks } from "./scenes";
import { nativeTrees, treesAsked, untilTreesServed, visibleTrees } from "./window.test";

export const suite = "real";

type Test = [string, () => Promise<void>];

const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const hostBinary = process.env.LEMON_TEST_HOST_BIN ?? "";
const standIn = process.env.LEMON_TEST_STANDIN ?? "";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  ms = 25_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(120);
  }
}

async function api(): Promise<LemonApi> {
  const ext = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode");
  assert.ok(ext, "the extension is installed in development mode");
  return ext.isActive ? ext.exports : await ext.activate();
}

async function folder(): Promise<WorkspaceState> {
  const lemon = await api();
  return until("the workspace to open in the journal", () =>
    lemon.service.stateList().find((s) => s.workspace),
  );
}

/**
 * Saves the screen in dark, light and hc, in English and Korean (./shots.ts): `views` are the
 * LEMON webviews it shows. `sidebar`: the shot is of the LEMON sidebar, whose trees serve their
 * root in the shot's language before it is taken (window.test.ts untilTreesServed).
 */
async function captureVariants(prefix: string, views: LemonView[], sidebar = false): Promise<void> {
  if (!shotsWanted()) return;
  const lemon = await api();
  const look = currentLook();
  await vscode.commands.executeCommand("notifications.clearAll");
  try {
    for (const lang of SHOT_LANGUAGES) {
      const asked = sidebar ? treesAsked(nativeTrees(lemon)) : {};
      await setLanguage(lemon, lang);
      if (sidebar) {
        // A tree serves its root again when it shows: the container opens after the switch.
        await vscode.commands.executeCommand("workbench.action.closeSidebar");
        await vscode.commands.executeCommand("workbench.view.extension.lemon");
        await untilTreesServed(visibleTrees(lemon), asked, lang);
      }
      for (const tag of THEME_KEYS) {
        await setTheme(tag);
        await capture(lemon, `${prefix}-${tag}-${lang}`, { views, language: lang });
      }
    }
  } finally {
    await restoreLook(look);
  }
}

const SESSION = "changes-suite-session-0001";

export const tests: Test[] = [
  [
    "CH9: Changes tab shows the session's files and diff, Open diff editor opens vscode.diff, and CHANGES sidebar lists them",
    async () => {
      assert.ok(hostBinary && existsSync(hostBinary), "the debug host exists");
      const lemon = await api();
      // This file's frames show only its sessions, files and counts: a host root of its own for
      // all its tests (./hostRoot.ts).
      if (shotsWanted()) {
        await resetWorkspace();
        await freshRoot(lemon, "changes");
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        // The session window opens by itself the first time the LEMON container shows (W1): it is
        // open before the frames, so that it does not come over the Changes tab of one.
        lemon.window.open();
        await until("the session window", () => (lemon.window.isReady ? true : undefined));
      }
      const state = await folder();
      const wsId = state.id ?? "";
      assert.ok(wsId, "workspace id");

      const budgetDir = join(workspace, "src", "budget");
      const commandsDir = join(workspace, "src", "commands");
      const testDir = join(workspace, "test");
      mkdirSync(budgetDir, { recursive: true });
      mkdirSync(commandsDir, { recursive: true });
      mkdirSync(testDir, { recursive: true });

      const limitsPath = join(budgetDir, "limits.ts");
      const addPath = join(commandsDir, "add.ts");
      const testPath = join(testDir, "budget.test.ts");

      await record(SESSION, "post", "SessionStart", {
        source: "startup",
        model: "claude-sonnet-5",
      });
      await record(SESSION, "post", "UserPromptSubmit", { prompt: "Add monthly budget limits" });
      // The agent says what it plans before it changes code, as report_step does: its edits then
      // have a step to name in the CodeLens, in a Changes row and under WHAT CHANGED IT (Impact).
      const sessionOfPlan = await until(
        "the session of the plan",
        () =>
          [...state.sessions.values()]
            .filter((sess) => sess.title === "Add monthly budget limits")
            .sort((a, b) => b.id - a.id)[0]?.id,
      );
      await reportPlan(
        lemon,
        workspace,
        wsId,
        sessionOfPlan,
        "Read how expenses are stored, add a limits module and check it when an expense is added.",
        [
          { text: "read how expenses are stored", status: "completed" },
          {
            text: "add a limits module",
            status: "in_progress",
          },
          { text: "check the limit when adding an expense", status: "pending" },
          { text: "cover the limit with a test", status: "pending" },
        ],
      );
      const say = (kind: string, text: string) =>
        reportStep(lemon, workspace, wsId, sessionOfPlan, kind, text);
      await say("next", "Add checkLimit in a new limits module.");
      await writeWithHooks(SESSION, limitsPath, limits());
      await reportPlan(
        lemon,
        workspace,
        wsId,
        sessionOfPlan,
        "Wire the limit into the add command.",
        [
          { text: "read how expenses are stored", status: "completed" },
          { text: "add a limits module", status: "completed" },
          { text: "check the limit when adding an expense", status: "in_progress" },
          { text: "cover the limit with a test", status: "pending" },
        ],
      );
      await say("next", "Call checkLimit when an expense is added.");
      await writeWithHooks(SESSION, addPath, ADD_AFTER);
      await reportPlan(lemon, workspace, wsId, sessionOfPlan, "Cover the new limit with a test.", [
        { text: "read how expenses are stored", status: "completed" },
        { text: "add a limits module", status: "completed" },
        { text: "check the limit when adding an expense", status: "completed" },
        { text: "cover the limit with a test", status: "in_progress" },
      ]);
      await say("next", "Test that a limit is checked.");
      await writeWithHooks(SESSION, testPath, BUDGET_TEST_AFTER);
      await record(SESSION, "post", "PostToolUse", {
        tool_name: "Bash",
        tool_input: { command: "npm test" },
        tool_response: {
          stdout: "ℹ tests 43\nℹ pass 43\nℹ fail 0",
          stderr: "",
          interrupted: false,
        },
        duration_ms: 1200,
      });
      await record(SESSION, "post", "Stop", {
        last_assistant_message: "Added monthly budget limits.",
      });

      const epId = await until("the changes suite episode", () => {
        const s = [...state.sessions.values()].find(
          (sess) => sess.title === "Add monthly budget limits" && sess.state === "idle",
        );
        return s?.episodes[s.episodes.length - 1];
      });

      // Open Changes tab on this episode.
      await vscode.commands.executeCommand("lemon.openChanges", {
        workspace: wsId,
        scope: { episode: epId },
      });
      const panels = activeChangesPanels();
      assert.ok(panels, "ChangesPanels is registered");
      await panels.receive({ type: "ready" });
      const loaded = await until("ChangesState with 3 files", () => {
        const s = panels.lastState();
        return s && s.files.length >= 3 && s.selected ? s : undefined;
      });
      assert.ok(loaded.files.some((f) => f.path === "src/budget/limits.ts"));
      assert.ok(loaded.files.some((f) => f.path === "src/commands/add.ts"));
      assert.ok(loaded.selected?.headText?.includes("checkLimit"), "diff text loaded");
      await captureVariants("changes-episode", ["changes"]);

      // Switch to session scope and verify grouping.
      const sessionId = loaded.files[0]?.edits[0]?.session;
      assert.ok(typeof sessionId === "number", "session id present");
      await panels.receive({
        type: "changes",
        host: "local",
        workspace: wsId,
        scope: { session: sessionId },
        file: "src/commands/add.ts",
      });
      const sessionLoaded = await until("session scope state", () => {
        const s = panels.lastState();
        return s && "session" in s.scope && s.selected?.path === "src/commands/add.ts"
          ? s
          : undefined;
      });
      assert.ok(sessionLoaded.groups.length >= 1, "grouped by episode");
      assert.ok(sessionLoaded.selected?.headText?.includes("addExpense"));
      await captureVariants("changes-session", ["changes"]);

      // Open diff editor opens vscode.diff.
      const headVersion = sessionLoaded.selected?.head;
      assert.ok(typeof headVersion === "number", "stored head version");
      await panels.receive({
        type: "showDiff",
        host: "local",
        workspace: wsId,
        version: headVersion,
      });
      const diffTab = await until("vscode.diff tab", () =>
        vscode.window.tabGroups.all
          .flatMap((g) => g.tabs)
          .find((t) => t.input instanceof vscode.TabInputTextDiff),
      );
      await vscode.window.tabGroups.close(diffTab);

      // Sidebar CHANGES view lists the episode's files with inline Diff and Revert context.
      const view = activeChangesView();
      assert.ok(view, "ChangesViewProvider is registered");
      await view.refresh();
      const items = await until("sidebar CHANGES items", () =>
        view.currentItems().length >= 3 ? view.currentItems() : undefined,
      );
      assert.ok(items.every((i) => i.contextValue === "lemon.changeFile"));
      assert.ok(items.some((i) => i.path === "src/budget/limits.ts"));
      await vscode.commands.executeCommand("workbench.view.extension.lemon");
      await sleep(300);
      await captureVariants("sidebar-changes", [], true);

      // Language switch updates title without reload.
      await vscode.workspace
        .getConfiguration("lemon")
        .update("language", "ko", vscode.ConfigurationTarget.Global);
      await until("Korean language active", () =>
        lemon.l10n.language === "ko" ? true : undefined,
      );
      await vscode.workspace
        .getConfiguration("lemon")
        .update("language", "en", vscode.ConfigurationTarget.Global);
      await until("English language restored", () =>
        lemon.l10n.language === "en" ? true : undefined,
      );
    },
  ],
  [
    "Impact tab calls flow.impact with folder = workspace folder and Run related tests opens LEMON tests terminal",
    async () => {
      const state = await folder();
      const wsId = state.id ?? "";
      assert.ok(wsId, "workspace id");

      await vscode.commands.executeCommand("lemon.showImpact", {
        workspace: wsId,
        paths: ["src/budget/limits.ts"],
        symbols: ["checkLimit"],
        level: "symbol",
      });
      const impact = activeImpactPanels();
      assert.ok(impact, "ImpactPanels is registered");
      await impact.receive({ type: "ready" });
      const loaded = await until("ImpactState loaded", () => {
        const s = impact.lastState();
        return s && s.impact.start.path === "src/budget/limits.ts" ? s : undefined;
      });
      assert.equal(loaded.impact.level, "symbol");
      assert.ok(
        loaded.impact.files.some((f) => f.path === "src/commands/add.ts"),
        JSON.stringify(loaded.impact.files),
      );
      assert.ok(
        loaded.impact.tests.some((t) => t.path === "test/budget.test.ts"),
        JSON.stringify(loaded.impact.tests),
      );
      await captureVariants("impact-symbol", ["impact"]);
      if (shotsWanted()) {
        // The three levels depict the same change and check, in this same session.
        for (const level of ["file", "module"] as const) {
          await impact.receive({
            type: "impact",
            host: "local",
            workspace: wsId,
            paths: ["src/budget/limits.ts"],
            level,
          });
          await until(`ImpactState at ${level} level`, () =>
            impact.lastState()?.impact.level === level ? true : undefined,
          );
          await captureVariants(`impact-${level}`, ["impact"]);
        }
      }

      // Run related tests opens the LEMON tests terminal and runs its commands one after the other;
      // the journal has each of them whole, though the shell only starts now (TC10).
      const commands = ["one", "two"].map((n) => `node -e "console.log('lemon-related-${n}')"`);
      await vscode.commands.executeCommand("lemon.runRelatedTests", { workspace: wsId, commands });
      const term = await until("LEMON tests terminal", () =>
        vscode.window.terminals.find((t) => t.name === "LEMON tests"),
      );
      try {
        const recorded = await until("the related tests' commands in the journal", () => {
          const events = state.events.filter(
            (e) => e.detail.kind === "command" && e.detail.terminal === "LEMON tests",
          );
          return events.length >= commands.length ? events : undefined;
        });
        const told = recorded.map((e) =>
          e.detail.kind === "command" ? [e.detail.command, e.detail.exitCode] : [],
        );
        assert.deepEqual(
          told,
          commands.map((command) => [command, 0]),
        );
      } finally {
        term.dispose();
      }
    },
  ],
  [
    "changes-run: the Changes tab of a verified Run of the two stand-in agents, in dark, light and hc, in English and Korean",
    async () => {
      if (!shotsWanted()) return;
      const lemon = await api();
      const state = await folder();
      const wsId = state.id ?? "";
      assert.ok(wsId, "workspace id");
      const client = lemon.service.client;
      assert.ok(client, "the extension is connected to the host");
      // The stand-in agents of section 7.9 each write one file in their worktree and end the turn.
      assert.ok(standIn && existsSync(standIn), "LEMON_TEST_STANDIN names the stand-in folder");
      // Each agent reports its plan through the lemon MCP server before it writes, as a real one
      // does, so that the row of its file in Changes names the step it was on.
      const claude = runStory("claude", {
        path: "src/budget/rollover.ts",
        text: [
          "/** What is left of a limit goes on to the next month; what is over does not. */",
          "export const rollover = (limit: number, spent: number) => limit + Math.max(0, limit - spent);",
          "",
        ].join("\n"),
        plan: "Add a rollover function, then check it.",
        items: ["add a rollover function", "check it with the budget tests"],
        done: "What is left of a limit goes on to the next month.",
      });
      const codex = runStory("codex", {
        path: "test/rollover.test.ts",
        text: [
          'import assert from "node:assert/strict";',
          'import test from "node:test";',
          'import { rollover } from "../src/budget/rollover";',
          "",
          'test("what is left goes on", () => assert.equal(rollover(1000, 400), 1600));',
          'test("what is over does not", () => assert.equal(rollover(1000, 1400), 1000));',
          "",
        ].join("\n"),
        plan: "Write the rollover test, then run it.",
        items: ["write a test for rollover", "run the test"],
        done: "Two tests cover the rollover.",
      });
      writeFileSync(join(standIn, "claude.json"), JSON.stringify(claude));
      writeFileSync(join(standIn, "codex.json"), JSON.stringify(codex));
      const run = await vscode.commands.executeCommand<CodeRun | null>("lemon.newRun", {
        workspace: wsId,
        task: "Track remaining budget across months.",
        agents: [{ tool: "claude-code" }, { tool: "codex" }],
        verify: "git diff --check HEAD",
      });
      assert.ok(run, "lemon.newRun started a Run");
      try {
        // Work, verify each worktree, merge and verify the merge: as RN19 of run.test.ts.
        await until(
          "the Run verified",
          async () => {
            const shown = (await client.call("coderun.show", { run: run.id })) as CodeRun;
            return shown.state === "verified" ? shown : undefined;
          },
          120_000,
        );
        await vscode.commands.executeCommand("lemon.openChanges", {
          workspace: wsId,
          scope: { run: run.id },
        });
        const panels = activeChangesPanels();
        assert.ok(panels, "ChangesPanels is registered");
        await panels.receive({ type: "ready" });
        const loaded = await until("the Run's merged result in the Changes tab", () => {
          const s = panels.lastState();
          return s &&
            "run" in s.scope &&
            s.scope.run === run.id &&
            s.run?.id === run.id &&
            s.files.length >= 2 &&
            s.selected
            ? s
            : undefined;
        });
        assert.deepEqual(loaded.files.map((f) => f.path).sort(), [
          "src/budget/rollover.ts",
          "test/rollover.test.ts",
        ]);
        assert.equal(loaded.summary.code, "changes.summary.run");
        await captureVariants("changes-run", ["changes"]);
      } finally {
        // Leave nothing running: rejecting the Run ends its agents and removes its worktrees.
        await client.call("coderun.reject", {
          run: run.id,
          command: `changes-run-reject-${run.id}`,
        });
        await until("the Run rejected", async () => {
          const shown = (await client.call("coderun.show", { run: run.id })) as CodeRun;
          return shown.state === "rejected" ? true : undefined;
        });
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    },
  ],
];
