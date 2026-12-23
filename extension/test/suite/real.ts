// The real-host suite (docs/extension.md section 10): VS Code with the debug `lemon-host`, which
// tests/ext/vscode.mjs started with `serve`, and a synthetic Claude Code session fed through
// `lemon-host record` exactly as hooks would. Nothing here calls a model.
import { execFile, spawn } from "node:child_process";
import * as assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import { byCommand } from "../../src/format";
import { RULE_TEXT, SKILL_TEXT } from "../../src/connect/skills";
import { codexHooksFile, cursorHooksFile } from "../../src/paths";
import type { BlameRange, JournalEvent, Session } from "../../src/shared/journal";
import type { MapTabState } from "../../src/shared/messages";
import type { WorkspaceState } from "../../src/state";
import { reportPlan, reportStep } from "./agentSteps";
import { capture, captureLooks, shotsWanted, sizeWindow, type LemonView } from "./shots";

type Test = [string, () => Promise<void>];

const root = process.env.LEMON_TEST_ROOT ?? "";
const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const hostBinary = process.env.LEMON_TEST_HOST_BIN ?? "";
const file = join(workspace, "src", "io", "retry.ts");
const settingsFile = join(workspace, ".claude", "settings.local.json");
// The Claude Code folder of Connect (section 4.14): CLAUDE_CONFIG_DIR, which tests/ext/support
// points at the test home.
const claudeDir = process.env.CLAUDE_CONFIG_DIR?.trim() || undefined;
const claudeJson = claudeDir ? join(claudeDir, ".claude.json") : join(homedir(), ".claude.json");
const claudeSkill = join(claudeDir ?? join(homedir(), ".claude"), "skills", "lemon", "SKILL.md");

const SESSION = "real-session-0001";
const PROMPT = "The exchange rate test fails about 1 in 5 runs. Find the cause and fix it.";
const MESSAGE =
  "The rates mock answers after the 2 s client timeout. I now retry on timeout only, with backoff, three times.";

/**
 * retry.ts after the agent's edit. `agent` marks the lines the edit inserted; every other line is
 * one the file already had. No inserted line is blank, so the line diff has one answer.
 */
const AFTER: { text: string; agent: boolean }[] = [
  { text: 'import { RateClient } from "./rates";', agent: false },
  { text: 'import { sleep } from "./time";', agent: true },
  { text: "", agent: false },
  { text: "const defaults = { limit: 3, backoffMs: 150 };", agent: true },
  { text: "/** Asks for the rate, again when the provider answers late. */", agent: true },
  {
    text: "export async function rateWithRetry(client: RateClient, currency: string, options = defaults) {",
    agent: true,
  },
  { text: "  for (let attempt = 1; attempt <= options.limit; attempt++) {", agent: true },
  { text: "    const result = await client.rate(currency, { timeoutMs: 2000 });", agent: true },
  { text: "    if (result.ok) return result;", agent: true },
  { text: '    if (result.reason !== "timeout") throw result.error;', agent: true },
  { text: "    await sleep(options.backoffMs * attempt);", agent: true },
  { text: "  }", agent: true },
  { text: '  throw new Error("The rate timed out " + options.limit + " times");', agent: true },
  { text: "}", agent: false },
];
const AFTER_TEXT = AFTER.map((l) => l.text).join("\n") + "\n";
/** 1-based line numbers the edit inserted, as runs: [2,2] and [4,13]. */
const AGENT_RUNS: [number, number][] = [
  [2, 2],
  [4, 13],
];
/** The line a person then changes (1-based). */
const PERSON_LINE = 9;
const PERSON_TEXT = "    if (result.ok && result.status === 200) return result;";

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
    await sleep(100);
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

// --- the host, as hooks and git use it ------------------------------------------------------

function feedRaw(command: string, args: string[], payload: unknown, shell = false): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell,
      stdio: ["pipe", "ignore", "pipe"],
      env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
    });
    let error = "";
    child.stderr.on("data", (d: Buffer) => (error += d.toString()));
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`exit ${code}: ${error}`)),
    );
    child.stdin.on("error", () => undefined);
    child.stdin.end(JSON.stringify(payload));
  });
}

/** `lemon-host record` with a Claude Code hook payload on stdin. */
function record(
  phase: "pre" | "post",
  name: string,
  extra: Record<string, unknown> = {},
  session = SESSION,
): Promise<void> {
  return feedRaw(
    hostBinary,
    ["record", "--root", root, "--source", "claude-code", "--phase", phase],
    { session_id: session, hook_event_name: name, cwd: workspace, ...extra },
  );
}

// --- the user files of Codex and Cursor ------------------------------------------------------

/** The home folder of this machine's user, which no test may read, write or list. */
const REAL_HOME = userInfo().homedir;

function assertOutsideRealHome(path: string): void {
  const rel = relative(REAL_HOME, path);
  assert.ok(
    rel !== "" && (rel.startsWith("..") || isAbsolute(rel)),
    `${path} lies under the real home folder ${REAL_HOME}`,
  );
}

/**
 * Runs `body` with the home folder and CODEX_HOME of this window pointed at temporary folders (the
 * extension reads both when a command runs), and puts them back. Fails when a resolved hook file
 * lies under the real home folder.
 */
async function withHomes<T>(
  body: (folders: { home: string; codexHome: string }) => Promise<T>,
): Promise<T> {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lemon-homes-")));
  const home = join(tmp, "home");
  const codexHome = join(tmp, "codex-home");
  mkdirSync(home);
  const names = ["HOME", "USERPROFILE", "CODEX_HOME"] as const;
  const saved = names.map((n) => process.env[n]);
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.CODEX_HOME = codexHome;
  try {
    assertOutsideRealHome(tmp);
    assertOutsideRealHome(codexHooksFile());
    assertOutsideRealHome(cursorHooksFile());
    return await body({ home, codexHome });
  } finally {
    names.forEach((n, i) => {
      const value = saved[i];
      if (value === undefined) delete process.env[n];
      else process.env[n] = value;
    });
    // LEMON reads the files a Connect wrote once more on its own (how Codex stands to its hooks), and
    // VS Code's Node removes no folder on Windows in which a file is being read. Not rmSync: that read
    // is of this process, and ends only when it goes on.
    await rm(tmp, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
}

/** The information messages LEMON shows while `body` runs. */
async function notices<T>(body: () => Promise<T>): Promise<{ result: T; shown: string[] }> {
  const shown: string[] = [];
  const win = vscode.window as unknown as Record<string, unknown>;
  const original = win.showInformationMessage;
  win.showInformationMessage = (message: string) => {
    shown.push(message);
    return Promise.resolve(undefined);
  };
  try {
    return { result: await body(), shown };
  } finally {
    win.showInformationMessage = original;
  }
}

/**
 * A handler command, run exactly as written with `payload` on stdin, by the shell the agent runs
 * it with: `sh -c` on Linux and macOS, PowerShell on Windows (Codex's `commandWindows` and
 * Cursor's hooks, docs/extension.md sections 4.5 and 4.6).
 */
function runShell(command: string, payload: unknown): Promise<void> {
  if (process.platform === "win32") {
    return feedRaw(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
      payload,
    );
  }
  return feedRaw("sh", ["-c", command], payload);
}

type CodexFile = {
  hooks: Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]>;
};
type CursorFile = { version: number; hooks: Record<string, Record<string, unknown>[]> };

function git(...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-c", "user.name=Mina", "-c", "user.email=mina@example.invalid", ...args],
      {
        cwd: workspace,
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    );
  });
}

/** The workspace's events, or those of one session. */
async function events(state: WorkspaceState, session?: number): Promise<JournalEvent[]> {
  const lemon = await api();
  const journal = lemon.service.journal;
  assert.ok(journal, "the journal is connected");
  const out: JournalEvent[] = [];
  let after = 0;
  for (;;) {
    const page = await journal.call("journal.since", {
      workspace: state.id ?? "",
      after,
      limit: 1000,
    });
    out.push(...page.events);
    if (page.events.length === 0) break;
    after = page.last;
  }
  return session === undefined ? out : out.filter((e) => e.session === session);
}

async function blame(state: WorkspaceState, text: string): Promise<BlameRange[]> {
  const lemon = await api();
  const result = await lemon.service.journal?.call("journal.blame", {
    workspace: state.id ?? "",
    tree: "",
    path: "src/io/retry.ts",
    text,
  });
  assert.ok(result?.known, "the host knows the file");
  return result.ranges;
}

const shape = (ranges: BlameRange[]) =>
  ranges.map((r) => [r.start, r.end, r.actor] as [number, number, string]);

function agentSession(lemon: LemonApi, state: WorkspaceState): Session {
  void lemon;
  const found = state.sessionList().find((s) => s.agentSession === SESSION);
  assert.ok(found, "the Claude Code session exists");
  return found;
}

function personSession(state: WorkspaceState): Session | undefined {
  return state.sessionList().find((s) => s.actor === "person");
}

/** The newest episode of a session (section 22.2). */
function newestEpisode(state: WorkspaceState, session: Session) {
  const id = session.episodes[session.episodes.length - 1];
  const found = id === undefined ? undefined : state.episodes.get(id);
  assert.ok(found, `session ${session.id} has an episode`);
  return found;
}

/** The Sessions row of the session titled `title` (section 6.7: the title is the row's description). */
function agentRow(lemon: LemonApi, title: string) {
  return lemon.sessions.getChildren().find((i) => String(i.description ?? "").startsWith(title));
}

function groups(): { column: number | undefined; tabs: string[] }[] {
  return vscode.window.tabGroups.all.map((g) => ({
    column: g.viewColumn,
    tabs: g.tabs.map((t) => t.label),
  }));
}

/** Nothing of LEMON may leave an editor group empty next to the group of the user. */
function assertNoEmptyGroup(when: string): void {
  const all = vscode.window.tabGroups.all;
  const empty = all.filter((g) => g.tabs.length === 0);
  const detail = `${when}: ${JSON.stringify(groups())}`;
  console.log(`       editor groups ${detail}`);
  assert.ok(all.length <= 1 || empty.length === 0, `an editor group is empty ${detail}`);
}

/**
 * A screenshot of the window when LEMON_TEST_SHOTS names a folder (./shots.ts); `views` are the
 * LEMON webviews it shows. This suite runs in English.
 */
async function shot(name: string, views: LemonView[]): Promise<void> {
  if (!shotsWanted()) return;
  await capture(await api(), name, { views, language: "en" });
}

export const tests: Test[] = [
  [
    "activation is fast, the host that the test started answers, the root is private",
    async () => {
      assert.ok(hostBinary && existsSync(hostBinary), "the debug host exists");
      const lemon = await api();
      console.log(`       activation took ${lemon.activationMs} ms`);
      assert.ok(lemon.activationMs < 300, `activation took ${lemon.activationMs} ms`);
      await until("the host connection", () =>
        lemon.service.status === "connected" ? true : undefined,
      );
      const state = await folder();
      assert.equal(state.workspace?.root, workspace);
      // Windows has no mode bits: its folders follow the access list of the parent.
      if (process.platform !== "win32") assert.equal(statSync(root).mode & 0o777, 0o700);
      assertNoEmptyGroup("after activation");
      // The first run opens LEMON's window by itself: what it opens, it opens in the group of the user.
      await until("the window of the first run", () => (lemon.window.isReady ? true : undefined));
      assertNoEmptyGroup("after the window of the first run");
      if (shotsWanted()) await sizeWindow();
    },
  ],
  [
    "hostPath names a native binary: it is installed in <root>/bin for the hooks",
    async () => {
      const bin = join(root, "bin", process.platform === "win32" ? "lemon-host.exe" : "lemon-host");
      await until("the installed host program", () => (existsSync(bin) ? true : undefined));
      assert.equal(readFileSync(bin).length, readFileSync(hostBinary).length);
      assert.match(readFileSync(join(root, "bin", "version"), "utf8"), /^\d+\.\d+\.\d+/);
      if (process.platform !== "win32") {
        assert.ok((statSync(bin).mode & 0o111) !== 0, "it is executable");
      }
    },
  ],
  [
    "a recorded Claude Code session shows in Agents and the status bar model",
    async () => {
      const lemon = await api();
      const state = await folder();
      await record("post", "SessionStart", { source: "startup", model: "claude-sonnet-5-6" });
      await record("post", "UserPromptSubmit", { prompt: PROMPT });
      // The agent reports its plan before it reads and edits, as report_step does: the CodeLens of
      // its edit names the step it was on (step 2 below), and so do Changes and Impact.
      const planned = await until(
        "the session of the prompt",
        () => state.sessionList().find((s) => s.agentSession === SESSION)?.id,
      );
      await reportPlan(
        lemon,
        workspace,
        state.id ?? "",
        planned,
        "Find why the rate times out, then retry on timeout only, with backoff.",
        [
          { text: "find why the rate times out", status: "completed" },
          { text: "retry on timeout only, with backoff", status: "in_progress" },
          { text: "run the rates tests", status: "pending" },
        ],
      );
      await record("post", "PostToolUse", {
        tool_name: "Read",
        tool_input: { file_path: file },
        tool_response: { type: "text" },
      });
      await record("post", "PostToolUseFailure", {
        tool_name: "Bash",
        tool_input: { command: "npm test -- rates" },
        error: "Exit code 1\n✕ a known currency has a rate (2003 ms)\n  timed out after 2000 ms",
        duration_ms: 4100,
      });
      await reportStep(
        lemon,
        workspace,
        state.id ?? "",
        planned,
        "next",
        "Retry on timeout only, with backoff.",
      );
      const input = { file_path: file, old_string: "x", new_string: "y" };
      await record("pre", "PreToolUse", { tool_name: "Edit", tool_input: input });
      // The agent's edit lands on disk between the two hooks.
      writeFileSync(file, AFTER_TEXT);
      await record("post", "PostToolUse", {
        tool_name: "Edit",
        tool_input: input,
        tool_response: { filePath: file },
      });
      await record("post", "PostToolUse", {
        tool_name: "Bash",
        tool_input: { command: "npm test" },
        tool_response: { stdout: "43 tests passed", stderr: "", interrupted: false },
        duration_ms: 2100,
      });
      await record("post", "Stop", { last_assistant_message: MESSAGE });

      const row = await until("the session row", () => agentRow(lemon, PROMPT));
      assert.equal(row.contextValue, "lemon.session");
      await until("the stopped session", () =>
        agentSession(lemon, state).state === "idle" ? true : undefined,
      );
      // Its turn ended with the agent's final message: the row says `Done`, as the window does.
      await until("the done session row", () =>
        /^#\d+ · \S+ · Done$/.test(String(agentRow(lemon, PROMPT)?.label ?? "")) ? true : undefined,
      );
      const episode = agentSession(lemon, state);
      assert.equal(episode.title, PROMPT);
      assert.equal(episode.model, "claude-sonnet-5-6");
      assert.deepEqual(
        [
          episode.counts.prompts,
          episode.counts.edits,
          episode.counts.commands,
          episode.counts.failures,
        ],
        [1, 1, 2, 1],
      );
      assert.equal(episode.verification.state, "passed");
    },
  ],
  [
    "the words of the events: a passing check says so, a failing one has its exit code",
    async () => {
      const lemon = await api();
      const state = await folder();
      const all = await events(state, agentSession(lemon, state).id);
      assert.deepEqual(
        all.map((e) => e.kind),
        ["session", "prompt", "read", "command", "edit", "command", "message"],
      );
      const commands = all.filter((e) => e.kind === "command").map((e) => e.summary);
      assert.deepEqual(commands, ["Ran npm test -- rates (exit 1)", "Ran npm test (passed)"]);
      const edit = all.find((e) => e.kind === "edit");
      assert.equal(edit?.summary, "Edited src/io/retry.ts (+11 -4)");
      assert.deepEqual(edit?.files, ["src/io/retry.ts"]);
    },
  ],
  [
    "the edited file has CodeLenses on the lines the edit inserted, from the real journal.blame",
    async () => {
      const state = await folder();
      const doc = await vscode.workspace.openTextDocument(file);
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      assert.equal(doc.getText(), AFTER_TEXT, "VS Code shows what the agent wrote");
      const expected = AGENT_RUNS.map(([a, b]) => [a, b, "claude-code"]);
      assert.deepEqual(shape(await blame(state, doc.getText())), expected);
      assert.ok((await blame(state, doc.getText())).every((r) => r.exact));

      const lenses = await until("CodeLens", async () => {
        const found = await vscode.commands.executeCommand<vscode.CodeLens[]>(
          "vscode.executeCodeLensProvider",
          doc.uri,
        );
        // One block (section 6.9): the two runs of the edit are at most LENS_GAP lines apart, so
        // one lens group, the summary, Why?, Diff and Revert this edit, sits above the first.
        // The steps of the episode reach the editor with the blame: wait until the lens has them.
        const named = found.some((l) => /· step 2: /.test(l.command?.title ?? ""));
        return found.length === 4 && named ? found : undefined;
      });
      // The block starts at the first inserted line of its first run (0-based in the editor).
      const starts = [...new Set(lenses.map((l) => l.range.start.line))];
      assert.deepEqual(starts, [AGENT_RUNS[0]![0] - 1]);
      const titles = lenses.map((l) => l.command?.title ?? "");
      assert.equal(
        titles.filter((t) =>
          /^● Claude Code · #1 · .+ · ✓ checks passed · step 2: retry on timeout only, with backoff$/.test(
            t,
          ),
        ).length,
        1,
        JSON.stringify(titles),
      );
      assert.equal(titles.filter((t) => t === "Why?").length, 1);
      assert.equal(titles.filter((t) => t === "Diff").length, 1);
      assert.equal(titles.filter((t) => t === "Revert this edit").length, 1);
      assertNoEmptyGroup("with the edited file open");
    },
  ],
  [
    "the hover card of an agent line names the prompt and the agent's message",
    async () => {
      const uri = vscode.Uri.file(file);
      const hovers = await until("hover", async () => {
        const found = await vscode.commands.executeCommand<vscode.Hover[]>(
          "vscode.executeHoverProvider",
          uri,
          new vscode.Position(8, 6),
        );
        return found.length > 0 ? found : undefined;
      });
      const text = hovers
        .flatMap((h) => h.contents)
        .map((c) => (typeof c === "string" ? c : c.value))
        .join("\n")
        .replace(/\\/g, "");
      assert.match(text, /Why did this change\?/);
      assert.match(text, /You asked/);
      assert.ok(text.includes("The exchange rate test fails about 1 in 5 runs"), text);
      assert.match(text, /Agent said/);
      assert.ok(text.includes("The rates mock answers after the 2 s client timeout"), text);
      assert.match(text, /✓ checks passed/);
      assert.match(text, /Open episode/);
    },
  ],
  [
    "the session window receives the recorded events and opens a stored diff",
    async () => {
      const lemon = await api();
      const state = await folder();
      const episode = agentSession(lemon, state);
      // lemon.openEpisode opens the window on the session of the episode (section 6.11).
      await vscode.commands.executeCommand("lemon.openEpisode", newestEpisode(state, episode).id);
      const selected = await until("the session", () =>
        lemon.window.state.selected?.session.id === episode.id
          ? lemon.window.state.selected
          : undefined,
      );
      const hostEvents = await events(state, episode.id);
      assert.equal(hostEvents.length, 7);
      assert.deepEqual(
        selected.events.map((e) => e.seq),
        hostEvents.map((e) => e.seq),
      );
      assert.equal(selected.session.workspace, state.id);
      assert.equal(selected.session.title, PROMPT);
      assertNoEmptyGroup("after opening the session");
      assert.equal(vscode.window.tabGroups.all.length, 1, JSON.stringify(groups()));
      await sleep(1000);
      await shot("session-recorded.png", ["session"]);

      // Show diff from the panel and from a lens open in the group of the user as well.
      const edit = hostEvents.find((e) => e.detail.kind === "edit");
      assert.ok(edit && edit.detail.kind === "edit");
      await lemon.window.receive({
        type: "showDiff",
        host: "local",
        workspace: selected.session.workspace,
        version: edit.detail.version,
      });
      const diff = await until("the diff tab", () =>
        vscode.window.tabGroups.all
          .flatMap((g) => g.tabs)
          .find((t) => t.input instanceof vscode.TabInputTextDiff),
      );
      assertNoEmptyGroup("after Show diff");
      assert.equal(vscode.window.tabGroups.all.length, 1, JSON.stringify(groups()));
      await vscode.window.tabGroups.close(diff);
    },
  ],
  [
    "a decision a person records opens a person episode titled Your decisions",
    async () => {
      const lemon = await api();
      const state = await folder();
      await lemon.service.journal?.call("journal.decide", {
        workspace: state.id ?? "",
        change: "real-suite-decision-1",
        action: "create",
        key: "retry limit",
        value: "3",
        rationale: "The provider recovers within three tries.",
      });
      const person = await until("the person session", () => personSession(state));
      assert.equal(person.title, "Your decisions");
      assert.equal(person.counts.edits, 0);
      assert.equal(person.counts.prompts, 0);
      const decision = state.decisionList().find((d) => d.key === "retry limit");
      assert.equal(decision?.status, "decided");
      assert.equal(decision?.session, person.id);
    },
  ],
  [
    "a save of the file by a person turns that line's attribution into the person",
    async () => {
      const state = await folder();
      const doc = await vscode.workspace.openTextDocument(file);
      const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      const line = PERSON_LINE - 1;
      await editor.edit((edit) =>
        edit.replace(new vscode.Range(line, 0, line, doc.lineAt(line).text.length), PERSON_TEXT),
      );
      assert.ok(await doc.save());
      const expected = [
        [2, 2, "claude-code"],
        [4, PERSON_LINE - 1, "claude-code"],
        [PERSON_LINE, PERSON_LINE, "person"],
        [PERSON_LINE + 1, 13, "claude-code"],
      ];
      const ranges = await until("the person's line in the blame", async () => {
        const found = await blame(state, doc.getText());
        return found.some((r) => r.actor === "person") ? found : undefined;
      });
      assert.deepEqual(shape(ranges), expected);
      const person = personSession(state);
      assert.ok(person, "the person session exists");
      const mine = ranges.find((r) => r.actor === "person");
      assert.equal(mine?.session, personSession(state)?.id);
      // The decision session became the session of edits.
      await until("the person's edit in the session", () =>
        personSession(state)?.counts.edits === 1 ? true : undefined,
      );
      assert.equal(personSession(state)?.title, "Your edits");
      // The editor shows it too: a lens of the person on the changed line.
      const lenses = await until("the lens of the person", async () => {
        const found = await vscode.commands.executeCommand<vscode.CodeLens[]>(
          "vscode.executeCodeLensProvider",
          doc.uri,
        );
        return found.some((l) => /^● You · #/.test(l.command?.title ?? "")) ? found : undefined;
      });
      const mineLens = lenses.find((l) => /^● You · #/.test(l.command?.title ?? ""));
      assert.equal(mineLens?.range.start.line, PERSON_LINE - 1);
      // The agent's other lines keep their attribution: lines 2 and 4-8 are one block, and the
      // person's line between starts another for 10-13 (section 6.9). Visible lens rows start at
      // least four source lines apart, so the block at 10, one line under the person's lens, has
      // no row of its own; its hover still names the agent.
      const rows = lenses
        .filter((l) => /^● /.test(l.command?.title ?? ""))
        .map((l) => l.range.start.line)
        .sort((a, b) => a - b);
      assert.ok(
        rows.every((line, i) => i === 0 || line - rows[i - 1]! >= 4),
        `lens rows ${rows.join(", ")}`,
      );
      const agentLenses = lenses.filter((l) => /^● Claude Code · #/.test(l.command?.title ?? ""));
      assert.deepEqual(
        agentLenses.map((l) => l.range.start.line),
        [1],
      );
      const hovers = await until(
        "the hover of the agent's block under the person's line",
        async () => {
          const found = await vscode.commands.executeCommand<vscode.Hover[]>(
            "vscode.executeHoverProvider",
            doc.uri,
            new vscode.Position(PERSON_LINE, 2),
          );
          return found.length > 0 ? found : undefined;
        },
      );
      const text = hovers
        .flatMap((h) => h.contents)
        .map((c) => (typeof c === "string" ? c : c.value))
        .join("\n");
      assert.match(text, /Agent said/);
    },
  ],
  [
    "Connect Claude Code writes hooks that work: one of them, run as written, reaches the journal",
    async () => {
      const lemon = await api();
      const state = await folder();
      assertOutsideRealHome(claudeJson);
      assertOutsideRealHome(claudeSkill);
      assert.equal(existsSync(settingsFile), false);
      await vscode.commands.executeCommand("lemon.connectClaudeCode");
      // Section 4.14: the MCP server of this workspace in `.claude.json`, and the skill.
      const registration = Object.values(
        (
          JSON.parse(readFileSync(claudeJson, "utf8")) as {
            projects: Record<string, { mcpServers?: Record<string, { args?: string[] }> }>;
          }
        ).projects,
      ).map((project) => project.mcpServers?.lemon);
      assert.equal(registration.length, 1);
      assert.deepEqual(registration[0]?.args?.slice(0, 2), ["mcp", "--root"]);
      assert.equal(readFileSync(claudeSkill, "utf8"), SKILL_TEXT);
      const doc = JSON.parse(readFileSync(settingsFile, "utf8")) as {
        hooks: Record<
          string,
          { matcher?: string; hooks: { command: string; args?: string[]; async?: boolean }[] }[]
        >;
      };
      const exe = process.platform === "win32" ? ".exe" : "";
      const bin = `${root.replace(/\\/g, "/")}/bin/lemon-host${exe}`;
      const hook = doc.hooks.UserPromptSubmit?.[0]?.hooks[0];
      const command = hook?.command ?? "";
      const args = hook?.args ?? [];
      assert.equal(command, bin);
      assert.deepEqual(args.slice(0, 2), ["record", "--root"]);
      assert.ok(existsSync(bin), "the binary the hook names exists");
      for (const entries of Object.values(doc.hooks)) {
        for (const entry of entries) {
          for (const h of entry.hooks) {
            assert.equal(h.command, bin);
            assert.ok(Array.isArray(h.args), "every hook is in exec form");
          }
        }
      }
      // Exactly as written, in exec form (no shell) as Claude Code runs it, payload on stdin.
      const before = (await events(state)).length;
      await feedRaw(command, args, {
        session_id: "hook-run-0001",
        hook_event_name: "UserPromptSubmit",
        cwd: workspace,
        prompt: "Print the monthly totals with two decimals",
      });
      const reached = await until("the hook's event", async () => {
        const all = await events(state);
        return all.length > before
          ? all.find(
              (e) =>
                e.kind === "prompt" &&
                e.summary.includes("Print the monthly totals with two decimals"),
            )
          : undefined;
      });
      assert.equal(reached.actor, "claude-code");
      assert.equal(lemon.service.status, "connected");
    },
  ],
  [
    "Connect Codex and Connect Cursor write their files in temporary folders, a handler of each, run by its shell as written, reaches the journal, and Disconnect takes the files away",
    async () => {
      const state = await folder();
      await withHomes(async ({ home, codexHome }) => {
        // Where the files go: CODEX_HOME, else the home folder.
        const codexFile = join(codexHome, "hooks.json");
        const cursorFile = join(home, ".cursor", "hooks.json");
        assert.equal(codexHooksFile(), codexFile);
        assert.equal(cursorHooksFile(), cursorFile);
        assert.equal(existsSync(codexFile) || existsSync(cursorFile), false);
        const bin = `${root.replace(/\\/g, "/")}/bin/lemon-host${process.platform === "win32" ? ".exe" : ""}`;
        assert.ok(existsSync(bin), "the binary the hooks name exists");

        const first = await notices(async () => {
          await vscode.commands.executeCommand("lemon.connectCodex");
        });
        const codexText = readFileSync(codexFile, "utf8");
        const codex = JSON.parse(codexText) as CodexFile;
        assert.deepEqual(Object.keys(codex.hooks), [
          "SessionStart",
          "UserPromptSubmit",
          "PreToolUse",
          "PostToolUse",
          "Stop",
          "SessionEnd",
        ]);
        // Section 4.14: the MCP server in config.toml and the skill beside it.
        const codexToml = join(codexHome, "config.toml");
        const codexSkill = join(codexHome, "skills", "lemon", "SKILL.md");
        assert.match(readFileSync(codexToml, "utf8"), /^\[mcp_servers\.lemon\]$/m);
        assert.equal(readFileSync(codexSkill, "utf8"), SKILL_TEXT);
        // Contract 2 section 4.5: Codex PreToolUse has no matcher, so every tool asks.
        assert.equal(codex.hooks.PreToolUse?.[0]?.matcher, undefined);
        const prompt = codex.hooks.UserPromptSubmit?.[0]?.hooks[0];
        assert.equal(
          prompt?.command,
          `"${bin}" record --root "${root.replace(/\\/g, "/")}" --source codex --phase post`,
        );
        assert.equal(prompt?.async, true);
        assert.equal(prompt?.timeout, 10);
        assert.match(String(prompt?.commandWindows), /^& ".*lemon-host(\.exe)?" record --root /);
        assert.equal(codex.hooks.SessionEnd?.[0]?.hooks[0]?.async, undefined);
        assert.ok(
          first.shown.includes(
            "Codex runs new hooks after you trust them: start Codex and open /hooks.",
          ),
          JSON.stringify(first.shown),
        );
        // A second Connect changes nothing.
        await vscode.commands.executeCommand("lemon.connectCodex");
        assert.equal(readFileSync(codexFile, "utf8"), codexText);

        await vscode.commands.executeCommand("lemon.connectCursor");
        const cursorText = readFileSync(cursorFile, "utf8");
        const cursor = JSON.parse(cursorText) as CursorFile;
        assert.equal(cursor.version, 1);
        assert.equal(Object.keys(cursor.hooks).length, 9);
        const submit = cursor.hooks.beforeSubmitPrompt?.[0];
        assert.equal(submit?.timeout, 10);
        assert.equal(
          submit?.command,
          process.platform === "win32"
            ? `& "${bin}" record --root "${root.replace(/\\/g, "/")}" --source cursor --phase post`
            : `"${bin}" record --root "${root.replace(/\\/g, "/")}" --source cursor --phase post`,
        );
        // Section 4.14: the MCP server, its permission and the rule of the workspace.
        const cursorMcp = join(home, ".cursor", "mcp.json");
        const cursorConfig = join(home, ".cursor", "cli-config.json");
        const cursorRule = join(workspace, ".cursor", "rules", "lemon.mdc");
        assert.deepEqual(
          (JSON.parse(readFileSync(cursorMcp, "utf8")) as { mcpServers: Record<string, unknown> })
            .mcpServers.lemon,
          { command: bin, args: ["mcp", "--root", root.replace(/\\/g, "/")] },
        );
        assert.deepEqual(JSON.parse(readFileSync(cursorConfig, "utf8")), {
          permissions: { allow: ["Mcp(lemon:*)"] },
        });
        assert.equal(readFileSync(cursorRule, "utf8"), RULE_TEXT);
        await vscode.commands.executeCommand("lemon.connectCursor");
        assert.equal(readFileSync(cursorFile, "utf8"), cursorText);

        // One handler of each, as written, reaches the journal: through sh -c on Linux and macOS,
        // through PowerShell on Windows (Codex runs `commandWindows` there).
        {
          const before = (await events(state)).length;
          await runShell(
            String(process.platform === "win32" ? prompt?.commandWindows : prompt?.command),
            {
              session_id: "codex-hook-run-0001",
              hook_event_name: "UserPromptSubmit",
              cwd: workspace,
              prompt: "List the categories in the order they were added",
            },
          );
          await runShell(String(submit?.command), {
            conversation_id: "cursor-hook-run-0001",
            hook_event_name: "beforeSubmitPrompt",
            cursor_version: "2.0.0",
            workspace_roots: [workspace],
            prompt: "Rename the note column of the export to memo",
          });
          const found = await until("the events of both handlers", async () => {
            const all = await events(state);
            const codexEvent = all.find(
              (e) =>
                e.kind === "prompt" &&
                e.summary.includes("List the categories in the order they were added"),
            );
            const cursorEvent = all.find(
              (e) =>
                e.kind === "prompt" &&
                e.summary.includes("Rename the note column of the export to memo"),
            );
            return all.length >= before + 2 && codexEvent && cursorEvent
              ? { codexEvent, cursorEvent }
              : undefined;
          });
          assert.equal(found.codexEvent.actor, "codex");
          assert.equal(found.cursorEvent.actor, "cursor");
          await until("both agents in Agents", () => {
            const lemon = state.episodeList();
            return lemon.some((e) => e.actor === "codex") && lemon.some((e) => e.actor === "cursor")
              ? true
              : undefined;
          });
        }

        // Disconnect puts back what Connect found (section 4.14): it created every one of these
        // files, so none is left. Invalid JSON is refused untouched, and nothing else is written.
        await vscode.commands.executeCommand("lemon.disconnectCodex");
        for (const file of [codexFile, codexToml, codexSkill])
          assert.equal(existsSync(file), false);
        await vscode.commands.executeCommand("lemon.disconnectCursor");
        for (const file of [cursorFile, cursorMcp, cursorConfig, cursorRule])
          assert.equal(existsSync(file), false, file);
        mkdirSync(dirname(codexFile), { recursive: true });
        writeFileSync(codexFile, "{ not json");
        await vscode.commands.executeCommand("lemon.connectCodex");
        assert.equal(readFileSync(codexFile, "utf8"), "{ not json");
        assert.equal(existsSync(codexToml) || existsSync(codexSkill), false);
        mkdirSync(dirname(cursorFile), { recursive: true });
        writeFileSync(cursorFile, "[1, 2]");
        await vscode.commands.executeCommand("lemon.connectCursor");
        assert.equal(readFileSync(cursorFile, "utf8"), "[1, 2]");
        assert.equal(existsSync(cursorMcp) || existsSync(cursorRule), false);

        // Without CODEX_HOME the Codex file is in the home folder.
        delete process.env.CODEX_HOME;
        const fallback = join(home, ".codex", "hooks.json");
        assert.equal(codexHooksFile(), fallback);
        assertOutsideRealHome(fallback);
        await vscode.commands.executeCommand("lemon.connectCodex");
        assert.ok(existsSync(fallback));
      });
    },
  ],
  [
    "a commit of the agent's own `git commit` joins the agent's episode",
    async () => {
      const lemon = await api();
      const state = await folder();
      const episode = agentSession(lemon, state);
      await git("add", "src");
      await git("commit", "-m", "Retry the rate on timeout");
      const sha = await git("rev-parse", "HEAD");
      // Claude Code's hook tells the command once it is over; LEMON waits until HEAD has rested.
      await record("post", "PostToolUse", {
        tool_name: "Bash",
        tool_input: { command: 'git commit -am "Retry the rate on timeout"' },
        tool_response: { stdout: "[main 1234567] Retry the rate on timeout", interrupted: false },
      });
      const commit = await until(
        "the commit in the journal",
        async () =>
          (await events(state)).find(
            (e) => e.kind === "commit" && e.detail.kind === "commit" && e.detail.sha === sha,
          ),
        30_000,
      );
      assert.equal(commit.session, episode.id);
      assert.equal(commit.actor, "claude-code");
      assert.match(commit.summary, /^Committed [0-9a-f]{7}: Retry the rate on timeout$/);
      assert.ok(commit.files.includes("src/io/retry.ts"));
      assert.equal(
        state.episodeList().filter((e) => e.actor === "git").length,
        0,
        "no episode of the day's commits was opened",
      );
    },
  ],
  [
    "lemon.openMap opens the Project Map: its state has the flow graph, edited module and a decision with a path",
    async () => {
      const lemon = await api();
      const state = await folder();
      const id = state.id ?? "";
      const made = await lemon.service.journal?.call("journal.decide", {
        workspace: id,
        change: "real-suite-map-decision",
        action: "create",
        key: "retry backoff",
        value: "150 ms steps",
        paths: ["src/io/retry.ts"],
      });
      assert.ok(made, "the decision is recorded");
      await vscode.commands.executeCommand("lemon.openMap");
      await until("the map panel", () => (lemon.map.has(id) ? true : undefined));
      const mapState = await until("the map state", async () => {
        await lemon.map.receive(id, { type: "ready" });
        const last = lemon.map.lastMessage(id);
        if (last?.type !== "state") return undefined;
        const s = last.state as MapTabState;
        return s.graph.indexing === null && s.graph.nodes.length > 0 ? s : undefined;
      });
      assert.equal(mapState.workspace.name, "expense-cli");
      assert.equal(mapState.activity, "hour");
      const io = mapState.graph.nodes.find((n) => n.id === "m:src/io/");
      assert.ok(
        io,
        `the module of src/io/retry.ts: ${JSON.stringify(mapState.graph.nodes.map((n) => n.id))}`,
      );
      // A decision with a path in the module is counted on its overlay and returned on flow.node.
      const decOverlay = mapState.overlays.decisions.find((d) => d.node === "m:src/io/");
      assert.ok(decOverlay && decOverlay.decided >= 1, JSON.stringify(mapState.overlays.decisions));
      await lemon.map.receive(id, {
        type: "mapSelect",
        host: "local",
        workspace: id,
        node: "m:src/io/",
      });
      const selected = lemon.map.lastMessage(id);
      assert.equal(selected?.type, "state");
      if (selected?.type === "state") {
        const s = selected.state as MapTabState;
        assert.equal(s.selected, "m:src/io/");
        assert.ok(
          s.node?.why.decisions.some((d) => d.id === made.decision.id),
          JSON.stringify(s.node?.why.decisions),
        );
      }
      // The panel is reused, and changing the activity window updates the state.
      await vscode.commands.executeCommand("lemon.openMap");
      await lemon.map.receive(id, { type: "mapOptions", activity: "week" });
      const week = lemon.map.lastMessage(id);
      assert.equal(week?.type === "state" ? (week.state as MapTabState).activity : "", "week");
      assert.equal(
        vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.label === "Project Map")
          .length,
        1,
      );
      assertNoEmptyGroup("after opening the Project Map");
      assert.equal(vscode.window.tabGroups.all.length, 1, JSON.stringify(groups()));
      await sleep(1000);
      await shot("map.png", ["map"]);
      const tab = vscode.window.tabGroups.all
        .flatMap((g) => g.tabs)
        .find((t) => t.label === "Project Map");
      if (tab) await vscode.window.tabGroups.close(tab);
    },
  ],
  [
    "a command that generates a file: the host finds it after the command, and its CodeLens and Why card name the command",
    async () => {
      const lemon = await api();
      const state = await folder();
      const episode = agentSession(lemon, state);
      const rel = "src/generated/table.ts";
      const generated = join(workspace, "src", "generated", "table.ts");
      const command = "node scripts/generate-table.mjs --out src/generated/table.ts";
      const body = ["export const table = [", "  1,", "  2,", "  3,", "];", ""].join("\n");
      // The agent's command writes a file; no edit hook is run for it.
      mkdirSync(join(workspace, "src", "generated"), { recursive: true });
      writeFileSync(generated, body);
      await record("post", "PostToolUse", {
        tool_name: "Bash",
        tool_input: { command },
        tool_response: { stdout: "wrote src/generated/table.ts", stderr: "", interrupted: false },
      });
      // The host looks 1.5 s after the command event.
      const edit = await until(
        "the edit the host found",
        async () =>
          (await events(state, episode.id)).find(
            (e) => e.kind === "edit" && e.detail.kind === "edit" && e.detail.path === rel,
          ),
        30_000,
      );
      assert.equal(edit.actor, "claude-code");
      assert.ok(edit.detail.kind === "edit" && edit.detail.via !== undefined);
      const viaSeq = edit.detail.via;
      const via = (await events(state, episode.id)).find(
        (e) => e.detail.kind === "command" && e.id === viaSeq,
      );
      assert.ok(via && via.detail.kind === "command");
      assert.equal(via.detail.command, command);
      assert.equal(edit.summary, `Changed ${rel} (+5 \u22120) by ${command}`);

      const doc = await vscode.workspace.openTextDocument(generated);
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      const lenses = await until("the CodeLens of the generated file", async () => {
        const found = await vscode.commands.executeCommand<vscode.CodeLens[]>(
          "vscode.executeCodeLensProvider",
          doc.uri,
        );
        return found.length === 4 ? found : undefined;
      });
      const title =
        lenses.find((lens) => lens.command?.title.startsWith("●"))?.command?.title ?? "";
      assert.ok(
        title.startsWith(`● Claude Code · #${newestEpisode(state, episode).number} · `) &&
          title.endsWith(` · ${byCommand(command)}`),
        title,
      );
      assert.equal(byCommand(command), "by node scripts/generate-table.m…");
      assert.equal(lenses[0]?.range.start.line, 0);
      // The edit the agent made with its own tool has no such words.
      const retry = await vscode.workspace.openTextDocument(file);
      const others = await vscode.commands.executeCommand<vscode.CodeLens[]>(
        "vscode.executeCodeLensProvider",
        retry.uri,
      );
      assert.ok(others.length > 0);
      assert.ok(!others.some((l) => /· by /.test(l.command?.title ?? "")));

      const hovers = await until("the hover of a generated line", async () => {
        const found = await vscode.commands.executeCommand<vscode.Hover[]>(
          "vscode.executeHoverProvider",
          doc.uri,
          new vscode.Position(1, 3),
        );
        return found.length > 0 ? found : undefined;
      });
      const text = hovers
        .flatMap((h) => h.contents)
        .map((c) => (typeof c === "string" ? c : c.value))
        .join("\n");
      assert.ok(text.includes("Changed by"), text);
      assert.ok(
        text.includes("node scripts/generate-table.mjs --out src/generated/table.ts"),
        text,
      );
    },
  ],
  [
    "the window ends with one editor group, a connected host and nothing left empty",
    async () => {
      const lemon = await api();
      assert.equal(lemon.service.status, "connected");
      assertNoEmptyGroup("at the end");
      await vscode.commands.executeCommand("workbench.view.extension.lemon");
      const doc = await vscode.workspace.openTextDocument(file);
      const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      editor.selection = new vscode.Selection(8, 6, 8, 6);
      await sleep(800);
      await vscode.commands.executeCommand("editor.action.showHover");
      await sleep(2500);
      // The card is asked for again in each look: VS Code keeps an open one as it was.
      await captureLooks(lemon, "hover", async () => {
        await vscode.commands.executeCommand("editor.action.hideHover");
        await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
        await sleep(800);
        await vscode.commands.executeCommand("editor.action.showHover");
        await sleep(2500);
      });
      assert.equal(vscode.window.tabGroups.all.length, 1, JSON.stringify(groups()));
    },
  ],
];
