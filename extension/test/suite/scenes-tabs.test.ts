// Scenes of the LEMON editor tabs that the mockups of section 1.4 do not draw (docs/extension.md
// sections 12.8, 12.9, 13.1 to 13.4, 14.4, 14.7 and 18): the Changes tab with a failed check, a
// file changed outside the session and a file with no recorded source, an empty Changes tab, the
// Impact tab at file and module level, at Symbol level on what the session changed and with Symbol
// off, the Project Map that could not be loaded, the Run whose
// agent failed its check and retries, Map, Changes, Run, Impact and the Revert preview in a narrow
// editor, and the Project Map while the host reads the project for the first time (`map-reading`)
// and when the host failed to give it (`map-error`, and the same screen in Changes,
// `changes-error`). The data is the
// real host's (hook records through `lemon-host record`, stand-in agents of section 7.9), as in
// changes.test.ts and run.test.ts. Each scene is shot in dark, light and hc, in English and Korean.
import * as assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import { activeChangesPanels, activeImpactPanels } from "../../src/changes";
import type { LemonApi } from "../../src/extension";
import { activeRevertPanels } from "../../src/revert";
import { activeRunPanels } from "../../src/runs";
import type { CodeRun } from "../../src/shared/coderun";
import type { MapTabState, ToWebview } from "../../src/shared/messages";
import { reportPlan, reportStep, untilSteps } from "./agentSteps";
import { ADD_AFTER, BUDGET_TEST_AFTER, limits, planItems, report, runStory } from "./expense";
import {
  afterClick,
  folder,
  narrowTo,
  pageHas,
  plainWrite,
  record,
  shootScenes,
  standIn,
  until,
  wide,
  workspace,
  writeWithHooks,
  type Look,
  type Scene,
} from "./scenes";
import type { ShotLanguage } from "./shots";
import { auditWebviews, clickIn, postTo, type LemonView } from "./webviews";

export const suite = "scenes-tabs";

const WORK = "scenes-tabs-work-session-0001";
const QUIET = "scenes-tabs-quiet-session-0002";
const RETRY_LABEL = "Calculate next month's starting budget from the unused balance.";

interface Data {
  wsId: string;
  /** The session of the Changes scenes, by its journal ID. */
  work: number;
  quiet: number;
  retryRun: string;
}

let data: Data | undefined;

const d = (): Data => {
  assert.ok(data, "the data of the scenes was made");
  return data;
};

async function client(lemon: LemonApi) {
  const c = lemon.service.client;
  assert.ok(c, "the extension is connected to the host");
  return c;
}

/**
 * The session that edits three files (two attributed edits and a test), has a check fail on them,
 * and meets a file changed before it began by a plain writer (an hour back, as confidence.test.ts AT8 makes it).
 */
async function makeSessions(lemon: LemonApi): Promise<{ work: number; quiet: number }> {
  const state = await folder(lemon);
  const budget = join(workspace, "src", "budget");
  const commands = join(workspace, "src", "commands");
  const tests = join(workspace, "test");
  for (const dir of [budget, commands, tests]) mkdirSync(dir, { recursive: true });
  // Before the session: a README line from a plain writer, long before the turn.
  plainWrite(
    join(workspace, "README.md"),
    "# expense-cli\n\nTrack your expenses from the terminal.\n\nAmounts are stored in integer cents.\n",
    1,
  );

  await record(WORK, "post", "SessionStart", { source: "startup", model: "claude-sonnet-5" });
  await record(WORK, "post", "UserPromptSubmit", { prompt: "Add monthly budget limits" });
  // A command that writes nothing: the host scans the tree after it and finds the README line
  // that changed before the turn, which no session reported (confidence.test.ts AT8).
  await record(WORK, "post", "PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: "git status --short" },
    tool_response: { stdout: " M README.md", stderr: "", interrupted: false },
  });
  // The scan runs a moment after the command and stores the README version at the sequence after the
  // newest event: the session's next event waits until the README line has its unattributed range,
  // and another session records nothing before the README row, or the version falls into that
  // session's window.
  await until("the scan after the command", async () => {
    const { ranges } = (await (
      await client(lemon)
    ).call("journal.blame", {
      workspace: state.id,
      tree: "",
      path: "README.md",
      text: readFileSync(join(workspace, "README.md"), "utf8"),
    })) as { ranges: { unattributed?: boolean }[] };
    return ranges.some((range) => range.unattributed) ? true : undefined;
  });
  const working = await until(
    "the session of the plan",
    () => state.sessionList().find((item) => item.agentSession === WORK)?.id,
  );
  const plan = (done: number) =>
    reportPlan(
      lemon,
      workspace,
      state.id ?? "",
      working,
      "Add a limits module, check it when an expense is added, cover it with a test.",
      planItems(
        ["Add a limits module", "Check the limit on each expense", "Cover the limit with a test"],
        done,
      ),
    );
  // What the agent says before each edit is the instruction the edit shows (F7).
  const next = (text: string) =>
    reportStep(lemon, workspace, state.id ?? "", working, "next", text);
  await plan(0);
  await next("Add checkLimit in a new limits module.");
  await writeWithHooks(WORK, join(budget, "limits.ts"), limits(true));
  await plan(1);
  await next("Call checkLimit when an expense is added.");
  await writeWithHooks(WORK, join(commands, "add.ts"), ADD_AFTER);
  await plan(2);
  await next("Test that a limit is checked.");
  await writeWithHooks(WORK, join(tests, "budget.test.ts"), BUDGET_TEST_AFTER);
  await record(WORK, "post", "PostToolUseFailure", {
    tool_name: "Bash",
    tool_input: { command: "npm test" },
    error:
      "Exit code 1\n✖ a category over its limit says so (3 ms)\n  expected true, received false",
    duration_ms: 4100,
  });

  const early = (title: string) => () =>
    [...state.sessions.values()].find((item) => item.title === title)?.id;
  const first = await until("the work session", early("Add monthly budget limits"));
  await until("the README line seen outside any session", async () => {
    const list = (await (
      await client(lemon)
    ).call("changes.list", {
      workspace: state.id,
      scope: { session: first },
    })) as { files: { path: string }[] };
    return list.files.some((f) => f.path === "README.md") ? true : undefined;
  });

  // A second session that only reads: its Changes tab is empty.
  await record(QUIET, "post", "SessionStart", { source: "startup", model: "claude-sonnet-5" });
  await record(QUIET, "post", "UserPromptSubmit", { prompt: "Explain how expenses are stored" });
  await record(QUIET, "post", "PostToolUse", {
    tool_name: "Read",
    tool_input: { file_path: join(workspace, "README.md") },
    tool_response: { type: "text" },
  });
  const find = (title: string) => () => {
    const s = [...state.sessions.values()].find((item) => item.title === title);
    return s?.id;
  };
  const work = await until("the work session", find("Add monthly budget limits"));
  const quiet = await until("the quiet session", find("Explain how expenses are stored"));
  return { work, quiet };
}

/**
 * Shows the Changes tab on `scope` and waits for its state; `file` selects a row. `probe` says when
 * the state is the one asked for.
 */
async function showChanges(
  lemon: LemonApi,
  scope: { session: number } | { episode: number },
  file: string | undefined,
  probe: (
    state: NonNullable<
      ReturnType<NonNullable<ReturnType<typeof activeChangesPanels>>["lastState"]>
    >,
  ) => boolean,
): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("lemon.openChanges", {
    workspace: d().wsId,
    scope,
    ...(file ? { file } : {}),
  });
  const panels = activeChangesPanels();
  assert.ok(panels, "ChangesPanels is registered");
  await panels.receive({ type: "ready" });
  try {
    await until("the Changes state of the scene", () => {
      const s = panels.lastState();
      return s && probe(s) ? true : undefined;
    });
  } catch (error) {
    const s = panels.lastState();
    const rows = s?.files.map((f) => `${f.path}`).join(", ");
    throw new Error(
      `${(error as Error).message} The tab shows ${s?.files.length ?? 0} files (${rows}), selected ${s?.selected?.path}.`,
    );
  }
  void lemon;
}

const inSession = (id: number) => (s: { scope: object }) =>
  "session" in s.scope && (s.scope as { session: number }).session === id;

async function showImpact(level: "file" | "module", paths: string[]): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("lemon.showImpact", {
    workspace: d().wsId,
    paths,
    level,
    // As the Changes tab of the session opens it.
    scope: { session: d().work },
  });
  const impact = activeImpactPanels();
  assert.ok(impact, "ImpactPanels is registered");
  await impact.receive({ type: "ready" });
  await until(`the Impact state at ${level} level`, () => {
    const s = impact.lastState();
    return s && s.impact.level === level && s.impact.start.path === paths[0] ? true : undefined;
  });
}

/** `Symbol` of the Impact tab pressed as a person presses it. */
async function pressSymbol(lemon: LemonApi): Promise<void> {
  // The page comes a moment after the state: this waits for the button, and presses it.
  await pageHas(lemon, "impact", '.im-seg [role="radio"]:first-child:not(:disabled)');
  await until("the Impact state at Symbol level", () =>
    activeImpactPanels()?.lastState()?.impact.level === "symbol" ? true : undefined,
  );
  await afterClick();
}

/** The Revert tab on the preview of the whole work session: three files it created, to delete. */
async function showRevert(): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("lemon.revertSession", {
    workspace: d().wsId,
    session: d().work,
  });
  const panels = activeRevertPanels();
  assert.ok(panels, "RevertPanels is registered");
  await panels.receive({ type: "ready" });
  await until("the Revert preview of the work session", () => {
    const s = panels.lastState();
    return s && s.preview.target.kind === "session" && s.preview.files.length > 0
      ? true
      : undefined;
  });
}

async function showMap(lemon: LemonApi): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("lemon.openMap", { workspace: d().wsId });
  await until("the Project Map state", () => {
    const m = lemon.map.lastMessage(d().wsId);
    return m?.type === "state" ? true : undefined;
  });
}

/**
 * A revision above any the tab reaches during a shot: the webview keeps the state of the highest
 * revision (App.tsx), so a push of the extension while the shot is taken (a merge, the end of a
 * ring) does not replace the state the scene shows.
 */
const PINNED_REV = 1_000_000_000;

/**
 * Waits until the page of the tab shows what the extension sent. A message to a page that does not
 * listen yet is lost, and the state the page then asks for (`ready`) comes in its place.
 */
async function pageShown(lemon: LemonApi, view: LemonView): Promise<void> {
  await until(`the page of the ${view} tab`, async () => {
    const pages = await auditWebviews(lemon, [view], `${view}-page`);
    return pages.some((page) => page.view === view && !page.busy && page.texts > 0)
      ? true
      : undefined;
  });
}

/** The state the Project Map tab shows now, as the extension last sent it. */
function mapStateNow(lemon: LemonApi): MapTabState {
  const last = lemon.map.lastMessage(d().wsId);
  assert.ok(last?.type === "state", "the Project Map tab has a state");
  return last.state as MapTabState;
}

/**
 * The Project Map while the host reads the project for the first time: the graph the host sends
 * then (`indexing` set, no node yet), drawn by the tab as it is. The extension asks the host again
 * 400 ms later (mapPanel.ts), sooner than a shot, so the scene posts that graph to the tab itself.
 */
async function showMapReading(lemon: LemonApi): Promise<void> {
  await showMap(lemon);
  const state = mapStateNow(lemon);
  assert.ok(state.graph, "the Project Map has a graph");
  await pageShown(lemon, "map");
  const message: ToWebview = {
    type: "state",
    rev: PINNED_REV,
    state: {
      ...state,
      graph: {
        ...state.graph,
        nodes: [],
        edges: [],
        layers: {},
        clusters: [],
        entries: [],
        indexing: { done: 14, total: 35 },
      },
      selected: null,
      node: null,
    },
  };
  await postTo(lemon, "map", message);
  await delay(400);
}

/**
 * The Project Map when the host failed to give it: the message the extension sends when a build
 * of the tab throws (mapPanel.ts, `map.unavailable.loadFailed`), after the state it replaces is
 * pinned so that no later push takes its place.
 */
async function showMapError(lemon: LemonApi): Promise<void> {
  await showMap(lemon);
  await pageShown(lemon, "map");
  await postTo(lemon, "map", { type: "state", rev: PINNED_REV, state: mapStateNow(lemon) });
  const message: ToWebview = {
    type: "unavailable",
    reason: {
      code: "map.unavailable.loadFailed",
      args: {},
      text: "The LEMON host did not send the Project Map of this folder.",
    },
  };
  await postTo(lemon, "map", message);
  await errorShows(lemon, "map", "map.unavailable.loadFailed");
}

/** The page of the `view` tab shows the error `code` in place of its data. */
const errorShows = (lemon: LemonApi, view: LemonView, code: string) =>
  pageHas(lemon, view, `main.unavailable[data-unavailable="${code}"]`);

const NO_ANSWER = "changes.error.noAnswer";
/** What the panel sends with it, in the language of the look. */
const NO_ANSWER_TEXT: Record<ShotLanguage, string> = {
  en: "The host did not answer this request.",
  ko: "호스트가 이 요청에 응답하지 않았습니다.",
};
/** Lets the Changes tab read again; set while `changes-error` is on screen. */
let readChangesAgain: (() => void) | undefined;

/**
 * The Changes tab when the host does not answer its read (changesPanel.ts, `unavailable`): the same
 * screen as `map-error`, in another tab. Every `changes.list` fails until the scene is over, not one:
 * the tab reads again at each change of the journal, and one that got its answer showed the files.
 */
async function showChangesError(lemon: LemonApi, { language }: Look): Promise<void> {
  const host = lemon.service.client;
  assert.ok(host, "the extension is connected to the host");
  const call = host.call.bind(host);
  host.call = (method, ...rest) =>
    method === "changes.list"
      ? Promise.reject(new Error("changes.list: no answer (the scene changes-error)"))
      : call(method, ...rest);
  readChangesAgain = () => {
    delete (host as Partial<typeof host>).call;
  };
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("lemon.openChanges", {
    workspace: d().wsId,
    scope: { session: d().work },
  });
  await pageShown(lemon, "changes");
  assert.equal(lemon.l10n.t(NO_ANSWER), NO_ANSWER_TEXT[language], "the error in this language");
  await errorShows(lemon, "changes", NO_ANSWER);
}

/** The error stood until the frame was saved; then the tab may read again. */
async function hideChangesError(lemon: LemonApi): Promise<void> {
  try {
    await errorShows(lemon, "changes", NO_ANSWER);
  } finally {
    readChangesAgain?.();
    readChangesAgain = undefined;
    await closeTabs();
  }
}

/** Closes the tab: its webview keeps the pinned state, and the next scene opens a new one. */
async function closeTabs(): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
}

async function showRun(run: string): Promise<void> {
  const panels = activeRunPanels();
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("lemon.openRun", { run });
  assert.ok(panels ?? activeRunPanels(), "RunPanels is registered");
  const active = activeRunPanels()!;
  await until(`the tab of Run ${run} in front`, () => {
    const entry = active.active();
    return entry?.run === run && entry.panel.active && entry.panel.visible ? true : undefined;
  });
  await active.painted(run);
}

/** A Run whose first agent fails the verify command and is retried (section 14.4). */
async function makeRetryRun(lemon: LemonApi): Promise<string> {
  assert.ok(standIn && existsSync(standIn), "LEMON_TEST_STANDIN names the stand-in folder");
  const wsId = d().wsId;
  const hold = 600_000;
  // Claude Code writes a file, ends its turn, gets the failure back as a new turn and stays in it.
  const first = ["Carry the unused balance over", "Test a month under its limit"];
  const second = ["Return only what is left", "Run the test again"];
  const plan = "Carry the unused balance over, then test a month under its limit.";
  const again = "Return only what is left of the budget, then run the test again.";
  writeFileSync(
    join(standIn, "claude.json"),
    JSON.stringify([
      { expect: "user" },
      report("plan", plan, planItems(first, 0)),
      {
        write: {
          path: "src/budget/rollover.mjs",
          text: "export const rollover = (budget, spent) => budget;\n",
        },
      },
      report("plan", plan, planItems(first, 1)),
      {
        write: {
          path: "test/rollover-check.test.mjs",
          text: "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { rollover } from '../src/budget/rollover.mjs';\ntest('carries only the unused balance', () => assert.equal(rollover(100, 60), 40));\n",
        },
      },
      report("plan", plan, planItems(first, 2)),
      { result: "The unused balance goes on to the next month." },
      { expect: "user" },
      report("cause", "rollover returned the whole budget, not what was left of it."),
      report("plan", again, planItems(second, 0)),
      { sleep: hold },
    ]),
  );
  writeFileSync(
    join(standIn, "codex.json"),
    JSON.stringify(
      runStory(
        "codex",
        {
          path: "test/rollover.test.ts",
          text: 'import "../src/budget/rollover";\n',
          plan: "Write the test of the next month's budget, then run it.",
          items: ["Write the test of the next month", "Run the test"],
          done: "The next month is tested.",
        },
        hold,
      ),
    ),
  );
  const run = await vscode.commands.executeCommand<CodeRun | null>("lemon.newRun", {
    workspace: wsId,
    task: RETRY_LABEL,
    agents: [{ tool: "claude-code" }, { tool: "codex" }],
    verify: "node --test test/rollover-check.test.mjs",
  });
  assert.ok(run, "lemon.newRun started a Run");
  await until(
    "the first agent on its second attempt",
    async () => {
      const shown = (await (await client(lemon)).call("coderun.show", { run: run.id })) as CodeRun;
      return shown.agents.some((agent) => agent.attempt >= 2) ? true : undefined;
    },
    90_000,
  );
  // Both agents at the step the scenes show: the first on its second plan, the second at its check.
  const shown = (await (await client(lemon)).call("coderun.show", { run: run.id })) as CodeRun;
  for (const { session, tool } of shown.agents) {
    assert.ok(session, "the agent has a session");
    await untilSteps(lemon, wsId, session, `the step of ${tool}`, (steps) =>
      tool === "codex"
        ? steps.filter((step) => step.kind === "plan").length >= 2
        : steps.some((step) => step.text === again),
    );
  }
  return run.id;
}

const changesScene = (
  name: string,
  file: string | undefined,
  options: { quiet?: boolean; narrow?: boolean } = {},
): Scene => ({
  name,
  views: ["changes"],
  show: async (lemon) => {
    const id = options.quiet ? d().quiet : d().work;
    await showChanges(lemon, { session: id }, file, (s) => {
      if (!inSession(id)(s)) return false;
      if (options.quiet) return s.files.length === 0;
      return s.files.length >= 3 && (file === undefined || s.selected?.path === file);
    });
    if (options.narrow) await narrowTo(lemon, "changes");
  },
  hide: async () => {
    await wide();
  },
});

export const scenes: Scene[] = [
  changesScene("changes-check-failed", "src/commands/add.ts"),
  // The README row is both: no recorded source, and not from this session.
  changesScene("changes-not-from-session", "README.md"),
  changesScene("changes-empty", undefined, { quiet: true }),
  changesScene("changes-narrow", "src/commands/add.ts", { narrow: true }),
  {
    // Symbol pressed on a file of the session: the definitions it changed, together.
    name: "impact-changed-symbols",
    views: ["impact"],
    show: async (lemon) => {
      await showImpact("file", ["src/budget/limits.ts"]);
      await pressSymbol(lemon);
      const shown = activeImpactPanels()!.lastState()!.impact;
      assert.ok((shown.changedSymbols?.length ?? 0) > 1, "the session changed several symbols");
      assert.equal(shown.alsoStarts?.length, shown.changedSymbols!.length - 1);
    },
    hide: closeTabs,
  },
  {
    // One changed symbol, by its name.
    name: "impact-changed-symbol",
    views: ["impact"],
    show: async (lemon) => {
      await showImpact("file", ["src/commands/add.ts"]);
      await pressSymbol(lemon);
      assert.equal(activeImpactPanels()!.lastState()!.impact.start.symbol, "addExpense");
    },
    hide: closeTabs,
  },
  {
    // A file no recorded change touched: Symbol is off.
    name: "impact-symbol-off",
    views: ["impact"],
    show: async (lemon) => {
      await showImpact("file", ["src/report/heading.ts"]);
      assert.deepEqual(activeImpactPanels()!.lastState()!.impact.changedSymbols, []);
      await pageHas(lemon, "impact", '.im-seg [role="radio"]:first-child:disabled');
    },
    hide: closeTabs,
  },
  {
    // Impact in a narrow editor: the chain above the side rail, which goes under it.
    name: "impact-narrow",
    views: ["impact"],
    show: async (lemon) => {
      await showImpact("file", ["src/budget/limits.ts"]);
      await narrowTo(lemon, "impact");
    },
    hide: wide,
  },
  {
    // The Revert preview in a narrow editor: the rows above the selected file's diff.
    name: "revert-narrow",
    views: ["revert"],
    show: async (lemon) => {
      await showRevert();
      await narrowTo(lemon, "revert");
      // The second file: its few lines fit under the list, those of the new file go on below it.
      await clickIn(lemon, "revert", ".rv-files > li:nth-child(2) button");
      await afterClick();
    },
    hide: wide,
  },
  {
    name: "map-narrow",
    views: ["map"],
    show: async (lemon) => {
      await showMap(lemon);
      await narrowTo(lemon, "map");
    },
    hide: wide,
  },
  {
    name: "map-reading",
    views: ["map"],
    show: showMapReading,
    hide: closeTabs,
  },
  {
    name: "map-error",
    views: ["map"],
    show: showMapError,
    hide: closeTabs,
  },
  {
    name: "changes-error",
    views: ["changes"],
    show: showChangesError,
    hide: hideChangesError,
  },
  {
    name: "run-retrying",
    views: ["run"],
    show: async () => showRun(d().retryRun),
  },
  {
    name: "run-narrow",
    views: ["run"],
    show: async (lemon) => {
      await showRun(d().retryRun);
      await narrowTo(lemon, "run");
    },
    hide: wide,
  },
];

export const tests: [string, () => Promise<void>][] = [
  [
    "scenes of the tabs: Changes with a failed check, outside changes and no source, empty Changes, Impact file and module, a Run that retries, narrow tabs (Changes, Impact, Revert, Map, Run)",
    async () => {
      const lemon = await vscode.extensions
        .getExtension<LemonApi>("type-allegro.lemon-vscode")!
        .activate();
      let wsId = "";
      let retryRun = "";
      try {
        await shootScenes(scenes, async () => {
          wsId = (await folder(lemon)).id ?? "";
          assert.ok(wsId, "workspace id");
          const made = await makeSessions(lemon);
          data = { wsId, ...made, retryRun: "" };
          retryRun = await makeRetryRun(lemon);
          data.retryRun = retryRun;
        });
      } finally {
        if (retryRun) {
          // Leave nothing running: cancelling a running Run ends its agents and removes its worktrees.
          const c = await client(lemon);
          await c.call("coderun.cancel", {
            run: retryRun,
            command: `scenes-tabs-cancel-${retryRun}`,
          });
        }
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    },
  ],
];
