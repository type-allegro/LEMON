// The VS Code suite of Runs (docs/extension.md section 14.8: RN19 and RN20, and the run-*.png
// screens of section 1.4). A suite of its own (tests/ext/vscode.mjs, "runs") with the setup of the
// real one: the debug `lemon-host`, whose driven sessions are the stand-in agents of section 7.9
// (tests/ext/vscode.mjs writes their launchers; the scenarios go under LEMON_TEST_STANDIN).
// Synthetic files only.
import * as assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import { activeChangesPanels } from "../../src/changes";
import type { LemonApi } from "../../src/extension";
import { activeRevertPanels } from "../../src/revert";
import { activeRunPanels } from "../../src/runs";
import type { CodeRun } from "../../src/shared/coderun";
import type { WorkspaceState } from "../../src/state";
import { untilSteps } from "./agentSteps";
import { runStory, type RunPart, type StandInStep } from "./expense";
import { commitWorkspace, crashDuring, freshRoot, resetWorkspace } from "./hostRoot";
import { pressKey } from "./session.test";
import {
  SHOT_LANGUAGES,
  THEME_KEYS,
  assertScreenShots,
  capture,
  currentLook,
  hideToasts,
  restoreLook,
  setLanguage,
  setTheme,
  shotsFolder,
  shotsWanted,
  showToasts,
  sizeWindow,
  type Screen,
  type ShotLanguage,
} from "./shots";
import { clickIn } from "./webviews";

type Test = [string, () => Promise<void>];

export const suite = "runs";

/** The screens of docs/extension.md section 1.4 that this suite saves (window.test.ts SCREENS). */
const SCREENS: readonly Screen[] = [
  { name: "run-running" },
  { name: "run-conflict" },
  { name: "run-apply" },
];

const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const standIn = process.env.LEMON_TEST_STANDIN ?? "";
const lines = (...all: string[]) => all.join("\n") + "\n";
/** The two files of the Run RN19 applies. */
const CSV = lines(
  'import type { Expense } from "../core/expense";',
  'import { cents } from "../core/money";',
  "",
  "/** The expenses as lines of CSV, the header first. */",
  "export function toCsv(expenses: Expense[]): string[] {",
  '  const rows = expenses.map((e) => [e.date, cents(e.amount), e.category, e.note].join(","));',
  '  return ["date,amount,category,note", ...rows];',
  "}",
);
const YEARLY = lines(
  'import type { Expense } from "../core/expense";',
  'import { groupBy } from "./group";',
  'import { table } from "./table";',
  "",
  "/** The lines of the yearly report: a table of the categories for each year. */",
  "export function yearly(expenses: Expense[]): string[] {",
  "  const years = groupBy(expenses, (expense) => expense.date.slice(0, 4));",
  "  return [...years].flatMap(([year, list]) => [year, ...table(list)]);",
  "}",
);
/** The Run RN19 approved and applied, for `run-apply-*.png`. */
let appliedRun: string | undefined;
/** A Run of two stand-in agents commits, verifies each worktree, merges and verifies again. */
const RUN_MS = 120_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  ms = 20_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(200);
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

async function call<R>(method: string, params: Record<string, unknown>): Promise<R> {
  const lemon = await api();
  const client = lemon.service.client;
  assert.ok(client, "the extension is connected to the host");
  return (await client.call(method, params, 30_000)) as R;
}

/** Each stand-in does its part and ends its turn; with `hold`, it stays in it that long first. */
function scenarios(claude: RunPart, codex: RunPart, hold?: number): void {
  tell(runStory("claude", claude, hold), runStory("codex", codex, hold));
}

function tell(claude: StandInStep[], codex: StandInStep[]): void {
  assert.ok(standIn && existsSync(standIn), "LEMON_TEST_STANDIN names the stand-in folder");
  writeFileSync(join(standIn, "claude.json"), JSON.stringify(claude));
  writeFileSync(join(standIn, "codex.json"), JSON.stringify(codex));
}

/** The story of a part with more steps of the agent right after it wrote its file. */
function storyWith(tool: "claude" | "codex", part: RunPart, ...more: StandInStep[]): StandInStep[] {
  const story = runStory(tool, part);
  story.splice(story.findIndex((step) => "write" in step) + 1, 0, ...more);
  return story;
}

/** Saves the frames of `shot` in the three themes and both languages; the look stays the last one. */
async function inEveryLook(
  lemon: LemonApi,
  shot: (key: string, lang: ShotLanguage) => Promise<void>,
): Promise<void> {
  if (!shotsWanted()) return;
  const config = vscode.workspace.getConfiguration();
  for (const key of THEME_KEYS) {
    await setTheme(key);
    for (const lang of SHOT_LANGUAGES) {
      await config.update("lemon.language", lang, vscode.ConfigurationTarget.Global);
      await until(`the language ${lang}`, () => (lemon.l10n.language === lang ? true : undefined));
      await shot(key, lang);
    }
  }
}

/** A window as the frames want it: no notification, no sidebar, the size of the others. */
async function clearWindow(): Promise<void> {
  if (!shotsWanted()) return;
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("notifications.clearAll");
  await sizeWindow();
  await vscode.commands.executeCommand("workbench.action.closeSidebar");
}

/** Leaves nothing running: a rejected Run ends its agents and removes its worktrees. */
async function reject(run: string): Promise<void> {
  const { state } = await call<CodeRun>("coderun.show", { run });
  if (["approved", "rejected", "cancelled", "superseded"].includes(state)) return;
  await call(state === "running" ? "coderun.cancel" : "coderun.reject", {
    run,
    command: `end-${run}`,
  });
  await until(
    `Run ${run} ended`,
    async () => {
      const shown = await call<CodeRun>("coderun.show", { run });
      return ["rejected", "cancelled"].includes(shown.state) ? true : undefined;
    },
    RUN_MS,
  );
}

/** A file of the workspace as text, whatever line endings git's checkout gave it. */
const text = (path: string) => readFileSync(join(workspace, path), "utf8").replace(/\r\n/g, "\n");

/**
 * Saves the VS Code window once the tab of `run` is the one in front and acknowledged a frame
 * posted after that (section 5.5). The theme and language were set before, so that frame shows
 * them; a frame a hidden tab acknowledged, or one acknowledged before its tab came to the front,
 * does not count.
 */
async function screenshot(name: string, run: string, language: ShotLanguage): Promise<void> {
  assert.ok(shotsWanted());
  const panels = activeRunPanels();
  assert.ok(panels, "RunPanels is registered");
  await until(`the tab of Run ${run} in front`, () => {
    const entry = panels.active();
    return entry?.run === run && entry.panel.active && entry.panel.visible ? true : undefined;
  });
  await panels.painted(run);
  await capture(await api(), name, { views: ["run"], language });
}

/** Selects a file of a Run in the Changes tab in front, as its row does. */
async function selectInChanges(wsId: string, run: string, path: string) {
  const changes = activeChangesPanels()!;
  const file = changes.lastState()!.files.find((one) => one.path === path)!;
  await changes.receive({
    type: "changes",
    host: "local",
    workspace: wsId,
    scope: { run },
    file: file.tree ? `${file.tree}/${file.path}` : file.path,
  });
  return until(`${path} in Changes`, () => {
    const shown = changes.lastState()?.selected;
    return shown?.path === path ? shown : undefined;
  });
}

async function newRun(wsId: string, task: string): Promise<CodeRun> {
  const run = await vscode.commands.executeCommand<CodeRun | null>("lemon.newRun", {
    workspace: wsId,
    task,
    agents: [{ tool: "claude-code" }, { tool: "codex" }],
    verify: "git diff --check HEAD",
  });
  assert.ok(run, "lemon.newRun started a Run");
  return run;
}

/** The Run as its tab shows it, once `probe` accepts it; a failure says where the Run stood. */
async function tabState(run: string, what: string, probe: (r: CodeRun) => boolean, ms = RUN_MS) {
  const shown = () => activeRunPanels()?.stateOf(run);
  try {
    return await until(
      what,
      () => {
        const state = shown();
        return state && probe(state.run) ? state : undefined;
      },
      ms,
    );
  } catch (error) {
    const last = shown()?.run;
    const agents = last?.agents.map((agent) => `${agent.tool} ${agent.state}`).join(", ");
    const stood = last ? `${last.state} (${agents})` : "not in its tab";
    throw new Error(`${(error as Error).message} Run ${run} is ${stood}.`);
  }
}

/**
 * The Run in the session list (section 6.3), from the sessions its real agents have: one row, whose
 * agents' lines open their sessions and whose title opens the Run's tab again.
 */
async function inTheList(run: string, workspaceId: string): Promise<void> {
  const lemon = await api();
  const row = await until("the Run in the session list", () =>
    lemon.window.state.runs?.find((item) => item.run === run),
  );
  const { number, title, agents } = await call<CodeRun>("coderun.show", { run });
  assert.deepEqual(row, { host: "local", run, number, title });
  const listed = lemon.window.state.sessions.filter(({ session }) => session.run === run);
  assert.deepEqual(
    listed.map(({ session }) => session.id).sort((a, b) => a - b),
    agents.map((agent) => agent.session).sort((a, b) => a! - b!),
  );
  // Only a page of the screenshot run answers a click.
  if (!shotsWanted()) return;
  const look = currentLook();
  const codex = listed.find(({ session }) => session.tool === "codex")!.session;
  const chosen = (id: number) =>
    until(`session ${id} in the window`, () =>
      lemon.window.state.selected?.session.id === id ? true : undefined,
    );
  await sizeWindow();
  await vscode.commands.executeCommand("workbench.action.closeSidebar");
  await vscode.commands.executeCommand("lemon.openSessionWindow", {
    selection: { host: "local", session: codex.id },
  });
  await chosen(codex.id);
  await lemon.window.painted();
  // The first agent's line, then the second one's: Claude Code has started first.
  await clickIn(lemon, "session", ".session-run-agent");
  await chosen(agents.find((agent) => agent.tool === "claude-code")!.session!);
  for (const [theme, language] of [
    ["dark", "en"],
    ["light", "ko"],
  ] as const) {
    await setTheme(theme);
    await setLanguage(lemon, language);
    await lemon.window.painted();
    await capture(lemon, `session-run-${theme}-${language}`, { views: ["session"], language });
  }
  await clickIn(lemon, "session", ".session-run > .session-row");
  await until("the Run's tab in front", () => {
    const entry = activeRunPanels()?.active();
    return entry?.run === run && entry.panel.active ? true : undefined;
  });
  assert.equal(activeRunPanels()!.stateOf(run)?.run.workspace, workspaceId);
  await restoreLook(look);
}

export const tests: Test[] = [
  [
    "RN19 a New Run of two stand-in agents is approved: its files in the folder, the Run approved, the applied episode in Changes",
    async () => {
      // This file's frames show only its Runs, sessions and counts: a host root of its own for all
      // its tests (./hostRoot.ts).
      if (shotsWanted()) {
        await resetWorkspace();
        await freshRoot(await api(), "run");
      }
      const state = await folder();
      const wsId = state.workspace!.id;
      scenarios(
        {
          path: "src/report/csv.ts",
          text: CSV,
          plan: "Write the expenses as CSV, then check the columns against the ledger.",
          items: ["Write the expenses as CSV", "Check the columns against the ledger"],
          done: "Expenses can be written as CSV, one line for each.",
        },
        {
          path: "src/report/yearly.ts",
          text: YEARLY,
          plan: "Group the expenses by year, then check the sums against the monthly report.",
          items: ["Group the expenses by year", "Check the sums against the monthly report"],
          done: "The yearly report prints the categories of each year.",
        },
      );
      const run = await newRun(wsId, "Add a CSV export and a yearly report.");
      assert.equal(run.agents.length, 2);
      // lemon.newRun opens the Run tab.
      const verified = await tabState(
        run.id,
        "the Run verified in its tab",
        (r) => r.state === "verified",
      );
      assert.equal(verified.run.merge.state, "merged");
      assert.equal(verified.run.verification?.passed, true);
      assert.equal(verified.sessions.length, 2, "the tab shows both agents' sessions");
      assert.ok(
        verified.events.some((e) => e.text.code === "run.event.verifyPassed"),
        "the timeline says the merged tree passed",
      );
      assert.ok(
        !existsSync(join(workspace, "src/report/csv.ts")),
        "nothing written before approve",
      );

      const preview = await call<{ files: { path: string }[]; digest: string }>("coderun.preview", {
        run: run.id,
      });
      assert.deepEqual(
        preview.files.map((f) => f.path),
        ["src/report/csv.ts", "src/report/yearly.ts"].sort(),
      );
      const applied = await vscode.commands.executeCommand<{
        files: string[];
        episode: number;
        run: CodeRun;
      } | null>("lemon.approveRun", { run: run.id, digest: preview.digest });
      assert.ok(applied, "the Run was approved");
      appliedRun = run.id;
      assert.equal(text("src/report/csv.ts"), CSV);
      assert.equal(text("src/report/yearly.ts"), YEARLY);
      assert.equal((await call<CodeRun>("coderun.show", { run: run.id })).state, "approved");
      // Pressing it again sends the same command and returns the stored result.
      const again = await vscode.commands.executeCommand("lemon.approveRun", {
        run: run.id,
        digest: preview.digest,
      });
      assert.deepEqual(again, applied);
      await tabState(
        run.id,
        "the tab shows the Run applied",
        (r) => r.state === "approved",
        20_000,
      );
      // The Run ended its agents' sessions itself after the apply: no step says the person
      // stopped them (sections 7.1 and 9.4), and each session names the model it reported.
      const ended = await until(
        "both agents' sessions ended in the tab",
        () => {
          activeRunPanels()!.refresh(run.id);
          const shown = activeRunPanels()!.stateOf(run.id);
          return shown &&
            shown.sessions.length === 2 &&
            shown.sessions.every((s) => s.state === "ended")
            ? shown
            : undefined;
        },
        30_000,
      );
      for (const session of ended.sessions) {
        const texts = (ended.steps[session.id] ?? []).map((step) => step.text);
        assert.ok(!texts.includes("Stopped by you"), `session ${session.id}: ${texts.join(" | ")}`);
        assert.ok(
          session.model || session.process?.model,
          `session ${session.id} reports its model`,
        );
      }

      await vscode.commands.executeCommand("lemon.openChanges", {
        workspace: wsId,
        scope: { episode: applied.episode },
      });
      const changes = activeChangesPanels();
      assert.ok(changes, "ChangesPanels is registered");
      await changes.receive({ type: "ready" });
      const listed = await until("the applied episode in Changes", () => {
        const s = changes.lastState();
        return s && s.files.length >= 2 ? s : undefined;
      });
      assert.deepEqual(
        listed.files.map((f) => f.path).sort(),
        ["src/report/csv.ts", "src/report/yearly.ts"].sort(),
      );
    },
  ],
  [
    "RN20 the folder changed during the Run: Approve says what moved and writes nothing, Recheck rebuilds the Run",
    async () => {
      const state = await folder();
      const wsId = state.workspace!.id;
      scenarios(
        {
          path: "docs/usage.md",
          text: "# Usage\n\nexpenses add 12.50 food lunch\n",
          plan: "Write the usage page, then read it against the help.",
          items: ["Write the usage page", "Read it against the help"],
          done: "docs/usage.md says how to use each command.",
        },
        {
          path: "docs/reports.md",
          text: "# Reports\n\nexpenses report prints a table for each month.\n",
          plan: "Write the reports page, then read it against the reports.",
          items: ["Write the reports page", "Read it against the reports"],
          done: "docs/reports.md says what each report prints.",
        },
      );
      const run = await newRun(wsId, "Write a usage page and a reports page.");
      // The person writes a file while the agents work: the Run's base has the folder by then, which
      // the background pass captures after the start answered (section 14.3).
      await tabState(run.id, "an agent at work", (r) =>
        r.agents.some((agent) => agent.session !== null),
      );
      writeFileSync(join(workspace, "NOTES.md"), "Ask for a page on limits next.\n");
      await tabState(run.id, "the Run verified", (r) => r.state === "verified");
      const preview = await call<{ digest: string }>("coderun.preview", { run: run.id });
      const refused = await vscode.commands.executeCommand("lemon.approveRun", {
        run: run.id,
        digest: preview.digest,
      });
      assert.equal(refused, null, "approve is refused");
      assert.ok(!existsSync(join(workspace, "docs/usage.md")), "nothing was written");
      const stale = await tabState(
        run.id,
        "the tab says what moved",
        (r) => r.stale && r.stalePaths.includes("NOTES.md"),
        20_000,
      );
      assert.equal(stale.run.state, "verified");

      // Recheck: a successor from the folder as it is now, verified, and its tab opened.
      await activeRunPanels()!.receive(run.id, {
        type: "runAction",
        host: "local",
        run: run.id,
        action: "recheck",
      });
      const old = await until("the old Run superseded", async () => {
        const shown = await call<CodeRun>("coderun.show", { run: run.id });
        return shown.state === "superseded" && shown.successor ? shown : undefined;
      });
      const next = await tabState(
        old.successor!,
        "the successor verified",
        (r) => r.state === "verified",
      );
      assert.equal(next.run.number, run.number + 1);
      assert.equal(next.run.stale, false);
      // Leave nothing running: the successor is rejected, which removes its worktrees.
      await call("coderun.reject", { run: next.run.id, command: `rn20-reject-${next.run.id}` });
      await tabState(next.run.id, "the successor rejected", (r) => r.state === "rejected", 20_000);
    },
  ],
  [
    "RN19 in the Run tab alt+p pauses the Run and continues it, and alt+a opens Changes on it once it is verified",
    async () => {
      const wsId = (await folder()).workspace!.id;
      scenarios(
        {
          path: "docs/exports.md",
          text: "# Exports\n\nexpenses export writes one line for each expense.\n",
          plan: "Write the exports page, then read it against the help.",
          items: ["Write the exports page", "Read it against the help"],
          done: "docs/exports.md says what an export holds.",
        },
        {
          path: "docs/categories.md",
          text: "# Categories\n\nA category is any word: food, travel, home.\n",
          plan: "Write the categories page, then read it against the help.",
          items: ["Write the categories page", "Read it against the help"],
          done: "docs/categories.md says how to name a category.",
        },
        // The pause ends it, however long the key takes: no agent is done before.
        600_000,
      );
      const run = await newRun(wsId, "Write an exports page and a categories page.");
      const panels = activeRunPanels()!;
      const inFront = () =>
        until("the Run tab in front", () => {
          const entry = panels.active();
          return entry?.run === run.id && entry.panel.active ? true : undefined;
        });
      // As the person presses it; elsewhere no input goes to the desktop (./session.test.ts), and
      // the command runs with the argument of its keybinding.
      const press = async (key: string, command: string) => {
        await inFront();
        await panels.painted(run.id);
        if (process.platform === "linux") await pressKey(key);
        else await vscode.commands.executeCommand(command, { key: true });
      };
      await tabState(
        run.id,
        "both agents at work, each with its file written",
        (r) =>
          r.agents.every((agent) => agent.state === "running") &&
          existsSync(join(r.agents[0]!.worktree, "docs/exports.md")) &&
          existsSync(join(r.agents[1]!.worktree, "docs/categories.md")),
      );
      await inTheList(run.id, wsId);
      await press("alt+p", "lemon.pauseSession");
      await tabState(run.id, "the Run paused", (r) => r.state === "paused");
      await press("alt+p", "lemon.pauseSession");
      await tabState(run.id, "the Run verified", (r) => r.state === "verified");
      await press("alt+a", "lemon.approve");
      await until("Changes on the Run", () => {
        const shown = activeChangesPanels()?.lastState();
        return shown && "run" in shown.scope && shown.scope.run === run.id ? true : undefined;
      });
      assert.ok(!existsSync(join(workspace, "docs/exports.md")), "nothing written yet");
      await call("coderun.reject", { run: run.id, command: `keys-reject-${run.id}` });
      await tabState(run.id, "the Run rejected", (r) => r.state === "rejected", 20_000);
    },
  ],
  [
    "RN30 a Run without a verify command waits for the person until one is set, its conflict opens in the merge editor, and Changes has one row for each file of the merged result (RN33)",
    async () => {
      const lemon = await api();
      const wsId = (await folder()).workspace!.id;
      assert.ok(standIn && existsSync(standIn), "LEMON_TEST_STANDIN names the stand-in folder");
      const part = (text: string, done: string): RunPart => ({
        path: "README.md",
        text: `# expense-cli\n\n${text}\n`,
        plan: "Say in the README what it does, then check it against the help.",
        items: ["Say what it does", "Check it against the help"],
        done,
      });
      const stories = {
        claude: runStory("claude", part("Track expenses and set monthly limits.", "It says more.")),
        codex: runStory("codex", part("Add, import and report expenses.", "It names the reports.")),
      };
      // Each agent writes a page of its own as well, which no other one touches.
      stories.claude.splice(3, 0, { write: { path: "docs/limits.md", text: "# Limits\n" } });
      stories.codex.splice(3, 0, { write: { path: "docs/import.md", text: "# Import\n" } });
      for (const [tool, story] of Object.entries(stories))
        writeFileSync(join(standIn, `${tool}.json`), JSON.stringify(story));
      // As the person starts it in a project where LEMON finds no command: none is set.
      const run = await call<CodeRun>("coderun.start", {
        workspace: wsId,
        task: "Say in the README what the program does, and write a page for the limits and one for the import of bank files.",
        agents: [{ tool: "claude-code" }, { tool: "codex" }],
        verify: "",
        command: `rn30-${Date.now()}`,
      });
      const panels = activeRunPanels()!;
      const act = (message: object) =>
        panels.receive(run.id, { host: "local", run: run.id, ...message });
      const config = vscode.workspace.getConfiguration();
      const theme = config.inspect("workbench.colorTheme")?.globalValue;
      const language = config.inspect("lemon.language")?.globalValue;
      try {
        await vscode.commands.executeCommand("lemon.openRun", { run: run.id });
        const waiting = await tabState(
          run.id,
          "the Run waiting for a verify command",
          (r) => r.block === "needsVerify",
        );
        assert.equal(waiting.run.merge.state, "pending");
        assert.ok(waiting.run.agents.every((agent) => agent.state === "done"));
        // The list of the window, the sidebar and the status bar read the same field.
        await until("the session list to say so", () => {
          const rows = lemon.window.state.sessions.filter((row) => row.session.run === run.id);
          return rows.length === 2 && rows.every((row) => row.runWaits) ? true : undefined;
        });
        if (shotsWanted()) {
          await sizeWindow();
          await vscode.commands.executeCommand("workbench.action.closeSidebar");
        }
        await inEveryLook(lemon, (key, lang) =>
          screenshot(`run-verify-${key}-${lang}`, run.id, lang),
        );

        await act({ type: "runAction", action: "setVerify", verify: "git diff --check HEAD" });
        await tabState(run.id, "the conflict", (r) => r.block === "mergeConflict");
        await until("the session list to say it no more", () =>
          lemon.window.state.sessions.some((row) => row.runWaits) ? undefined : true,
        );
        await act({ type: "runResolve", path: "README.md", choice: "editor" });
        const merging = await until("the merge editor on README.md", () =>
          vscode.window.tabGroups.all
            .flatMap((group) => group.tabs)
            .find((tab) => tab.label.includes("Merging") && tab.label.includes("README.md")),
        );
        assert.equal(merging.input instanceof vscode.TabInputText, false, "not the file as text");
        await vscode.window.tabGroups.close(merging);
        await act({ type: "runResolve", path: "README.md", choice: { agent: "b" } });
        await tabState(run.id, "the Run verified", (r) => r.state === "verified");

        await vscode.commands.executeCommand("lemon.openChanges", {
          workspace: wsId,
          scope: { run: run.id },
        });
        const changes = activeChangesPanels()!;
        await changes.receive({ type: "ready" });
        const shown = await until("the merged result in Changes", () => {
          const s = changes.lastState();
          return s?.run?.id === run.id && s.run.state === "verified" && s.files.length > 0
            ? s
            : undefined;
        });
        assert.deepEqual(
          shown.files.map((file) => [file.path, file.run?.by]),
          [
            ["README.md", "b"],
            ["docs/import.md", "b"],
            ["docs/limits.md", "a"],
          ],
        );
        assert.deepEqual(
          shown.files[0]!.run!.parts.map((p) => [p.agent, p.taken]),
          [
            ["a", "none"],
            ["b", "whole"],
          ],
        );
        assert.equal(shown.checked.length, 3, "every file is checked");
        assert.ok(
          shown.files.every((file) => file.verification.text.code === "changes.check.passed"),
        );
        await inEveryLook(lemon, async (key, lang) => {
          await capture(lemon, `changes-run-merged-${key}-${lang}`, {
            views: ["changes"],
            language: lang,
          });
        });

        await call("coderun.reject", { run: run.id, command: `rn30-reject-${run.id}` });
        await until("Changes to say that the Run was rejected", () => {
          const s = changes.lastState();
          return s?.run?.state === "rejected" ? true : undefined;
        });
        await inEveryLook(lemon, async (key, lang) => {
          await capture(lemon, `changes-run-rejected-${key}-${lang}`, {
            views: ["changes"],
            language: lang,
          });
        });
      } finally {
        await config.update("lemon.language", language, vscode.ConfigurationTarget.Global);
        await config.update("workbench.colorTheme", theme, vscode.ConfigurationTarget.Global);
        const left = await call<CodeRun>("coderun.show", { run: run.id });
        if (left.state !== "rejected")
          await call("coderun.cancel", { run: run.id, command: `rn30-cancel-${run.id}` });
        await until("the Run ended", async () => {
          const { state } = await call<CodeRun>("coderun.show", { run: run.id });
          return ["rejected", "cancelled"].includes(state) ? true : undefined;
        });
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    },
  ],
  [
    "Screenshots: run-running, run-conflict and run-apply in dark, light and high contrast, in English and Korean",
    async () => {
      if (!shotsWanted()) return;
      assert.ok(appliedRun, "RN19 left an applied Run for run-apply");
      const lemon = await api();
      const wsId = (await folder()).workspace!.id;
      await mkdir(shotsFolder, { recursive: true });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("notifications.clearAll");
      await sizeWindow();
      await vscode.commands.executeCommand("workbench.action.closeSidebar");
      const config = vscode.workspace.getConfiguration();
      const theme = config.inspect("workbench.colorTheme")?.globalValue;
      const language = config.inspect("lemon.language")?.globalValue;
      const open: string[] = [];
      try {
        // run-running: each stand-in writes its file, then stays in its turn while the screens
        // are saved; the Run is cancelled at the end.
        const claudeFile = "src/core/tags.ts";
        const codexFile = "src/report/tags.ts";
        scenarios(
          {
            path: claudeFile,
            text: lines(
              "/** The tags of a note: every word that starts with #. */",
              "export const tagsOf = (note: string) => note.match(/#\\w+/g) ?? [];",
            ),
            plan: "Read the tags of a note, then check notes without one.",
            items: ["Read the tags of a note", "Check notes without a tag"],
            done: "tagsOf reads the tags of a note.",
          },
          {
            path: codexFile,
            text: lines(
              'import type { Expense } from "../core/expense";',
              'import { groupBy } from "./group";',
              "",
              "export const byTag = (expenses: Expense[]) =>",
              '  groupBy(expenses, (expense) => expense.note.match(/#\\w+/)?.[0] ?? "no tag");',
            ),
            plan: "Group the report by tag, then check the sums.",
            items: ["Group the report by tag", "Check the sums of each tag"],
            done: "The report groups the expenses by tag.",
          },
          600_000,
        );
        const running = await newRun(wsId, "Tag expenses in their note and report by tag.");
        open.push(running.id);
        // A stand-in reads its scenario once, at its start: both written files mean both read it,
        // so the conflict Run's scenarios below do not reach these agents.
        await tabState(
          running.id,
          "both agents working, each with its file written",
          (r) =>
            r.state === "running" &&
            r.agents.length === 2 &&
            r.agents.every((a) => a.state === "running") &&
            existsSync(join(r.agents[0]!.worktree, claudeFile)) &&
            existsSync(join(r.agents[1]!.worktree, codexFile)),
        );
        for (const { session } of (await call<CodeRun>("coderun.show", { run: running.id }))
          .agents) {
          assert.ok(session, "the agent has a session");
          await untilSteps(
            lemon,
            wsId,
            session,
            "each agent at its check",
            (steps) => steps.filter((step) => step.kind === "plan").length >= 2,
          );
        }

        // run-conflict: both stand-ins rewrite the same lines of README.md.
        scenarios(
          {
            path: "README.md",
            text: "# expense-cli\n\nTrack expenses, set monthly limits and convert currencies.\n",
            plan: "Say in the README what the commands do, then check it against the help.",
            items: ["Say what the commands do", "Check it against the help"],
            done: "The README names the commands.",
          },
          {
            path: "README.md",
            text: "# expense-cli\n\nAdd, import and report expenses, by month and by year.\n",
            plan: "Say in the README what the reports show, then check it against the reports.",
            items: ["Say what the reports show", "Check it against the reports"],
            done: "The README names the reports.",
          },
        );
        const conflict = await newRun(wsId, "Describe the commands and reports in the README.");
        open.push(conflict.id);
        await tabState(
          conflict.id,
          "the merge conflict",
          (r) => r.state === "blocked" && r.block === "mergeConflict",
        );

        const screens: [string, string][] = [
          ["run-running", running.id],
          ["run-conflict", conflict.id],
          ["run-apply", appliedRun],
        ];
        for (const key of THEME_KEYS) {
          await setTheme(key);
          for (const lang of SHOT_LANGUAGES) {
            await config.update("lemon.language", lang, vscode.ConfigurationTarget.Global);
            await until(`the language ${lang}`, () =>
              lemon.l10n.language === lang ? true : undefined,
            );
            // No tab of the look before: each look opens the three in this order.
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            for (const [screen, run] of screens) {
              await vscode.commands.executeCommand("lemon.openRun", { run });
              await screenshot(`${screen}-${key}-${lang}`, run, lang);
            }
          }
        }
        assert.equal(activeRunPanels()!.stateOf(running.id)?.run.state, "running");
      } finally {
        await config.update("lemon.language", language, vscode.ConfigurationTarget.Global);
        await config.update("workbench.colorTheme", theme, vscode.ConfigurationTarget.Global);
        // Leave nothing running: cancelling or rejecting a Run ends its agents and removes its
        // worktrees.
        for (const run of open) {
          const shown = await call<CodeRun>("coderun.show", { run });
          if (shown.state === "running") {
            await call("coderun.cancel", { run, command: `shots-cancel-${run}` });
          } else if (!["approved", "rejected", "cancelled", "superseded"].includes(shown.state)) {
            await call("coderun.reject", { run, command: `shots-reject-${run}` });
          }
        }
        for (const run of open) {
          await until(
            `Run ${run} ended`,
            async () => {
              const shown = await call<CodeRun>("coderun.show", { run });
              return ["rejected", "cancelled"].includes(shown.state) ? true : undefined;
            },
            RUN_MS,
          );
        }
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    },
  ],
  [
    "RN34 the host ends in the middle of an apply: the next one puts back what it can, and the Run names the files that hold its version and the file changed meanwhile",
    async () => {
      const lemon = await api();
      await clearWindow();
      await resetWorkspace();
      // It ends a host, and never the run's. With frames this file has a host of its own already.
      if (!shotsWanted()) await freshRoot(lemon, "run");
      const wsId = (await folder()).workspace!.id;
      const readme = "# expense-cli\n\nAmounts convert at the rate of their day: docs/rates.md.\n";
      const page = "# Rates\n\nOne table for each year, in src/rates.\n";
      const years = Array.from({ length: 11 }, (_, i) => `src/rates/${2016 + i}.csv`);
      const table = lines(
        "day,usd,eur,jpy",
        ...Array.from({ length: 12 * 28 }, (_, i) => {
          const day = `${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`;
          return `${day},1.${1000 + i},1.${2000 + i},0.00${300 + i}`;
        }),
      );
      const rates: RunPart = {
        path: years[0]!,
        text: table,
        plan: "Write a table of rates for each year, then check that no day is missing.",
        items: ["Write a table for each year", "Check that no day is missing"],
        done: "src/rates has the rates of eleven years.",
      };
      tell(
        storyWith(
          "claude",
          {
            path: "README.md",
            text: readme,
            plan: "Say in the README how amounts convert, then write a page on the rates.",
            items: ["Say how amounts convert", "Write a page on the rates"],
            done: "The README and docs/rates.md say where the rates are.",
          },
          { write: { path: "docs/rates.md", text: page } },
        ),
        storyWith(
          "codex",
          rates,
          ...years.slice(1).map((path) => ({ write: { path, text: table } })),
        ),
      );
      const run = await newRun(wsId, "Add the exchange rates since 2016 and say where they are.");
      const docs = join(workspace, "docs");
      const look = currentLook();
      try {
        await tabState(run.id, "the Run verified", (r) => r.state === "verified");
        const { digest } = await call<{ digest: string }>("coderun.preview", { run: run.id });
        const mine = "# expense-cli\n\nWhat I typed while LEMON applied the Run.\n";
        await crashDuring(
          lemon,
          ["coderun.approve", { run: run.id, digest, command: `rn34-${run.id}` }],
          () => existsSync(join(workspace, years[0]!)),
          () => {
            // The person saves a file LEMON has just written, and docs/ takes no change any more.
            writeFileSync(join(workspace, "README.md"), mine);
            chmodSync(docs, 0o555);
          },
        );
        const shown = await until("the next host done with the apply", async () => {
          const now = await call<CodeRun>("coderun.show", { run: run.id });
          return now.state === "applying" ? undefined : now;
        });
        assert.equal(shown.state, "verified", "the Run is not applied");
        // A folder of Windows has no right that keeps its files: everything else went back there.
        if (process.platform === "win32") {
          assert.equal(shown.notice?.code, "run.notice.applyStopped");
        } else {
          assert.equal(shown.notice?.code, "run.notice.applyStoppedHalfMixed");
          assert.deepEqual(shown.notice.args, {
            path: "README.md",
            files: "docs/rates.md",
            changed: "README.md",
          });
          assert.equal(text("docs/rates.md"), page);
        }
        assert.equal(text("README.md"), mine);
        assert.deepEqual(
          years.filter((path) => existsSync(join(workspace, path))),
          [],
          "every other file is as it was",
        );
        await clearWindow();
        await vscode.commands.executeCommand("lemon.openRun", { run: run.id });
        await tabState(run.id, "the notice in the tab", (r) => r.notice !== null, 20_000);
        await inEveryLook(lemon, (key, lang) =>
          screenshot(`run-apply-stopped-${key}-${lang}`, run.id, lang),
        );
      } finally {
        if (existsSync(docs)) chmodSync(docs, 0o755);
        await restoreLook(look);
        await reject(run.id);
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await resetWorkspace();
      }
    },
  ],
  [
    "RN35 a script that can now be run and a file that became a link are named in the Run tab, in Changes and in a conflict, and the script is reverted alone; a line both agents wrote is the change of both (RN33)",
    async () => {
      // Windows has neither the right to run nor, without a right of its own, a link.
      if (process.platform === "win32") return;
      const lemon = await api();
      await clearWindow();
      await resetWorkspace();
      const wsId = (await folder()).workspace!.id;
      const script = "scripts/month.sh";
      await mkdir(join(workspace, "scripts"), { recursive: true });
      await mkdir(join(workspace, "docs"), { recursive: true });
      writeFileSync(join(workspace, script), "#!/bin/sh\nexec tsx bin/cli.ts report --month\n");
      writeFileSync(join(workspace, "docs/usage.md"), "# Usage\n\nexpenses add 12.50 food\n");
      writeFileSync(join(workspace, "docs/help.md"), "# Usage\n\nexpenses add 12.50 food\n");
      const page = (month: string, year: string) =>
        `# Reports\n\nBy ${month}\n\nBy category\n\nBy ${year}\n`;
      writeFileSync(join(workspace, "docs/reports.md"), page("week", "week"));
      await commitWorkspace("Add a script and two pages");
      const usage: RunPart = {
        path: "docs/usage.md",
        text: "# Usage\n\nexpenses add 12.50 food\nscripts/month.sh prints this month.\n",
        plan: "Name the script in the usage page, then make it a program.",
        items: ["Name the script in the page", "Make it a program"],
        done: "scripts/month.sh runs on its own.",
      };
      const both: RunPart = {
        path: "docs/reports.md",
        text: page("month", "year"),
        plan: "Correct the reports page, then keep one copy of the usage page.",
        items: ["Correct the reports page", "Keep one copy of the usage page"],
        done: "docs/help.md leads to docs/usage.md.",
      };
      const look = currentLook();
      const open: string[] = [];
      try {
        tell(
          storyWith(
            "claude",
            usage,
            { write: { path: both.path, text: page("month", "week") } },
            { run: `chmod +x ${script}` },
          ),
          storyWith("codex", both, { run: "ln -sf usage.md docs/help.md" }),
        );
        const run = await newRun(wsId, "Make the month script a program and keep one usage page.");
        open.push(run.id);
        const verified = await tabState(run.id, "the Run verified", (r) => r.state === "verified");
        assert.deepEqual(
          verified.run.merge.changes.map((file) => [file.path, file.was, file.kind]),
          [
            ["docs/help.md", "file", "link"],
            ["docs/reports.md", undefined, "file"],
            ["docs/usage.md", undefined, "file"],
            [script, "file", "program"],
          ],
        );
        await inEveryLook(lemon, (key, lang) =>
          screenshot(`run-kinds-${key}-${lang}`, run.id, lang),
        );
        await vscode.commands.executeCommand("lemon.openChanges", {
          workspace: wsId,
          scope: { run: run.id },
        });
        const changes = activeChangesPanels()!;
        await changes.receive({ type: "ready" });
        await until("the files of the Run in Changes", () => {
          const s = changes.lastState();
          return s?.run?.id === run.id && s.files.length === 4 ? true : undefined;
        });
        const shown = await selectInChanges(wsId, run.id, both.path);
        // Claude Code's one line is one of Codex's two.
        assert.deepEqual(
          [shown.run?.by, ...shown.run!.parts.map((part) => [part.agent, part.taken])],
          [null, ["a", "merged"], ["b", "whole"]],
        );
        await inEveryLook(lemon, async (key, lang) => {
          await capture(lemon, `changes-run-kinds-${key}-${lang}`, {
            views: ["changes"],
            language: lang,
          });
        });

        // Applied, the right to run is reverted alone, from the script's row in Changes.
        const ready = await call<{ digest: string }>("coderun.preview", { run: run.id });
        await vscode.commands.executeCommand("lemon.approveRun", {
          run: run.id,
          digest: ready.digest,
        });
        const runs = () => (statSync(join(workspace, script)).mode & 0o111) !== 0;
        assert.ok(runs(), "the script can be run");
        await until("the applied files in Changes", () => {
          const s = changes.lastState();
          return s?.run?.state === "approved" && s.files.length === 4 ? true : undefined;
        });
        const { tree, revertable } = await selectInChanges(wsId, run.id, script);
        assert.equal(revertable, true);
        await changes.receive({
          type: "revertPreview",
          host: "local",
          workspace: wsId,
          target: { kind: "file", run: run.id, path: script, tree },
        });
        const reverts = activeRevertPanels()!;
        await reverts.receive({ type: "ready" });
        const preview = await until("the revert of the script", () => {
          const s = reverts.lastState();
          return s?.preview.ok && s.preview.files.length === 1 ? s.preview : undefined;
        });
        assert.equal(preview.files[0]!.action, "restore");
        await inEveryLook(lemon, async (key, lang) => {
          await capture(lemon, `revert-kinds-${key}-${lang}`, {
            views: ["revert"],
            language: lang,
          });
        });
        await reverts.receive({
          type: "revertApply",
          host: "local",
          workspace: wsId,
          preview: preview.id,
          digest: preview.digest,
          retire: [],
        });
        await until("the script reverted", () =>
          reverts.lastState()?.stage === "applied" ? true : undefined,
        );
        assert.ok(!runs(), "the script can no longer be run");
        assert.ok(existsSync(join(workspace, both.path)), "the other files stay");
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await clearWindow();

        // One agent makes the script a program, the other one a link to a program of its own.
        const linked: RunPart = {
          path: "scripts/report.sh",
          text: "#!/bin/sh\nexec tsx bin/cli.ts report\n",
          plan: "Write a script for every report, then let the old one lead to it.",
          items: ["Write a script for every report", "Let the old one lead to it"],
          done: "scripts/month.sh leads to scripts/report.sh.",
        };
        tell(
          storyWith("claude", usage, { run: `chmod +x ${script}` }),
          storyWith("codex", linked, { run: `ln -sf report.sh ${script}` }),
        );
        const other = await newRun(wsId, "Make the month script a program.");
        open.push(other.id);
        const conflict = await tabState(
          other.id,
          "the conflict of kinds",
          (r) => r.block === "mergeConflict",
        );
        assert.deepEqual(
          conflict.run.merge.conflicts.map((c) => [c.path, c.sides.map((side) => side.kind)]),
          [[script, ["program", "link"]]],
        );
        await inEveryLook(lemon, (key, lang) =>
          screenshot(`run-conflict-kinds-${key}-${lang}`, other.id, lang),
        );
      } finally {
        await restoreLook(look);
        for (const run of open) await reject(run);
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await resetWorkspace();
      }
    },
  ],
  [
    "RN35 two links that lead to different files say where each one leads, a plan that ended with open items says how many were marked, and an empty folder git ignores is named before a Run is applied over it",
    async () => {
      // Windows has no link without a right of its own.
      if (process.platform === "win32") return;
      const lemon = await api();
      await clearWindow();
      await resetWorkspace();
      const wsId = (await folder()).workspace!.id;
      const script = "scripts/month.sh";
      for (const dir of ["scripts", "docs"]) await mkdir(join(workspace, dir), { recursive: true });
      writeFileSync(join(workspace, script), "#!/bin/sh\nexec tsx bin/cli.ts report --month\n");
      writeFileSync(join(workspace, "docs/usage.md"), "# Usage\n\nexpenses add 12.50 food\n");
      writeFileSync(join(workspace, "docs/reports.md"), "# Reports\n\nBy month\n");
      // The folder a build leaves is ignored; a file of that name is not.
      appendFileSync(join(workspace, ".gitignore"), "build/\n");
      await commitWorkspace("Add a script, two pages and what git ignores");
      const usage: RunPart = {
        path: "docs/usage.md",
        text: "# Usage\n\nexpenses add 12.50 food\nscripts/month.sh prints this month.\n",
        plan: "Name the script in the usage page, then let it lead to the report script.",
        items: ["Name the script in the page", "Let it lead to the report script"],
        done: "scripts/month.sh leads to report.sh.",
      };
      const reports: RunPart = {
        path: "docs/reports.md",
        text: "# Reports\n\nBy month: scripts/month.sh\n",
        plan: "Name the script in the reports page, then let it lead to the shared one.",
        items: ["Name the script in the page", "Let it lead to the shared one"],
        done: "scripts/month.sh leads to the shared script.",
      };
      const look = currentLook();
      const open: string[] = [];
      const folderInTheWay = join(workspace, "build");
      try {
        const early = storyWith("claude", usage, { run: `ln -sf report.sh ${script}` });
        // Claude Code ends its turn without marking the second item.
        early.splice(-2, 1);
        tell(
          early,
          storyWith("codex", reports, { run: `ln -sf ../tools/reports/month.sh ${script}` }),
        );
        const links = await newRun(wsId, "Keep one script for the reports.");
        open.push(links.id);
        const conflict = await tabState(
          links.id,
          "the conflict of two links",
          (r) => r.block === "mergeConflict",
        );
        assert.deepEqual(
          conflict.run.merge.conflicts.map((c) => [
            c.path,
            c.sides.map((side) => [side.kind, side.target]),
          ]),
          [
            [
              script,
              [
                ["link", "report.sh"],
                ["link", "../tools/reports/month.sh"],
              ],
            ],
          ],
        );
        await inEveryLook(lemon, (key, lang) =>
          screenshot(`run-conflict-links-${key}-${lang}`, links.id, lang),
        );

        const program: RunPart = {
          path: "build",
          text: "#!/bin/sh\nexec tsc --project .\n",
          plan: "Write one script that builds the CLI, then make it a program.",
          items: ["Write the script", "Make it a program"],
          done: "./build builds the CLI.",
        };
        tell(
          storyWith("claude", program, { run: "chmod +x build" }),
          storyWith("codex", {
            path: "docs/usage.md",
            text: "# Usage\n\nexpenses add 12.50 food\n./build makes the command.\n",
            plan: "Say in the usage page how to build, then check it against the script.",
            items: ["Say how to build", "Check it against the script"],
            done: "The usage page says how to build.",
          }),
        );
        const run = await newRun(wsId, "Build the CLI with one script.");
        open.push(run.id);
        await tabState(run.id, "the Run verified", (r) => r.state === "verified");
        await mkdir(folderInTheWay);
        const { changed } = await call<{ changed?: string[] }>("coderun.preview", { run: run.id });
        assert.deepEqual(changed, ["build/"]);
        await vscode.commands.executeCommand("lemon.openChanges", {
          workspace: wsId,
          scope: { run: run.id },
        });
        const changes = activeChangesPanels()!;
        await changes.receive({ type: "ready" });
        await until("the files of the Run in Changes", () => {
          const s = changes.lastState();
          return s?.run?.id === run.id && s.files.length === 2 ? true : undefined;
        });
        if (shotsWanted()) await showToasts();
        await inEveryLook(lemon, async (key, lang) => {
          // As `Apply to main…` does: it says what is in the way and asks nothing.
          await vscode.commands.executeCommand("notifications.clearAll");
          assert.equal(
            await vscode.commands.executeCommand("lemon.approveRun", { run: run.id }),
            null,
          );
          await capture(lemon, `changes-run-folder-${key}-${lang}`, {
            views: ["changes"],
            language: lang,
          });
        });
        assert.equal((await call<CodeRun>("coderun.show", { run: run.id })).state, "verified");
      } finally {
        if (shotsWanted()) await hideToasts();
        rmSync(folderInTheWay, { recursive: true, force: true });
        await restoreLook(look);
        for (const run of open) await reject(run);
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await resetWorkspace();
      }
    },
  ],
  [
    "Screenshots after the run: each run-* screen of section 1.4 has shots of this run in dark, light and hc, in English and Korean, and no shot of this run has an audit finding",
    async () => {
      if (!shotsWanted()) return;
      // This suite's part of W15. looks.test.ts checks the screens of the session window, and the
      // last test of window.test.ts those the real suite saves.
      assertScreenShots(SCREENS);
    },
  ],
];
