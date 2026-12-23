// The checks of docs/extension.md section 10 that need a real VS Code.
import { execFile } from "node:child_process";
import * as assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, win32 } from "node:path";
import * as vscode from "vscode";
import { SKILL_TEXT } from "../../src/connect/skills";
import type { LemonApi } from "../../src/extension";

type Test = [string, () => Promise<void>];

const root = process.env.LEMON_TEST_ROOT ?? "";
const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const settingsFile = join(workspace, ".claude", "settings.local.json");
// Connect of section 4.14 also registers the MCP server in `.claude.json` and writes the skill, in
// the Claude Code folder: CLAUDE_CONFIG_DIR, which tests/ext/support points at the test home.
const claudeDir = process.env.CLAUDE_CONFIG_DIR?.trim() || undefined;
const claudeJson = claudeDir ? join(claudeDir, ".claude.json") : join(homedir(), ".claude.json");
const skillFile = join(claudeDir ?? join(homedir(), ".claude"), "skills", "lemon", "SKILL.md");

/** The sha256 of a file's bytes, or null when it does not exist. */
function sha256Of(path: string): string | null {
  return existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : null;
}

/** Fails when `path` lies under the real home folder of this machine (docs/extension.md 10). */
function assertOutsideRealHome(path: string): void {
  const rel = relative(userInfo().homedir, path);
  assert.ok(
    rel !== "" && (rel.startsWith("..") || isAbsolute(rel)),
    `${path} lies under the real home folder`,
  );
}

/** Whether two paths name the same place. VS Code writes the drive letter of a Windows path in lower case. */
function samePath(actual: unknown, expected: string): boolean {
  if (typeof actual !== "string") return false;
  if (process.platform !== "win32") return actual === expected;
  return win32.normalize(actual).toLowerCase() === win32.normalize(expected).toLowerCase();
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  ms = 15_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(100);
  }
}

interface Request {
  method: string;
  params: Record<string, unknown>;
}

function requests(): Request[] {
  const file = join(root, "requests.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Request);
}

function recorded(source: string): Request[] {
  return requests().filter((r) => r.method === "journal.record" && r.params.source === source);
}

async function api(): Promise<LemonApi> {
  const ext = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode");
  assert.ok(ext, "the extension is installed in development mode");
  return ext.isActive ? ext.exports : await ext.activate();
}

function git(...args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
      {
        cwd: workspace,
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}

async function replaceText(doc: vscode.TextDocument, text: string): Promise<void> {
  const editor = await vscode.window.showTextDocument(doc);
  await editor.edit((edit) => edit.replace(new vscode.Range(0, 0, doc.lineCount, 0), text));
}

export const tests: Test[] = [
  [
    "the extension activates fast and registers its commands",
    async () => {
      const lemon = await api();
      console.log(`       activation took ${lemon.activationMs} ms`);
      assert.ok(lemon.activationMs < 300, `activation took ${lemon.activationMs} ms`);
      const commands = await vscode.commands.getCommands(true);
      for (const id of [
        "lemon.connectClaudeCode",
        "lemon.disconnectClaudeCode",
        "lemon.openEpisode",
        "lemon.whyChanged",
        "lemon.showDiff",
        "lemon.confirmDecision",
        "lemon.replaceDecision",
        "lemon.retireDecision",
        "lemon.recordDecision",
        "lemon.refresh",
        "lemon.toggleRecording",
        "lemon.showLog",
      ]) {
        assert.ok(commands.includes(id), `${id} is registered`);
      }
    },
  ],
  [
    "the Decisions view exists",
    async () => {
      for (const view of ["lemon.decisions"]) {
        // View focus commands exist only for registered views.
        await vscode.commands.executeCommand(`${view}.focus`);
      }
    },
  ],
  [
    "the host started after exit code 5 and the first requests came through",
    async () => {
      await until("the fake host to be started by serve", () =>
        existsSync(join(root, "fake-serving")) ? true : undefined,
      );
      await until("journal.open", () => requests().find((r) => r.method === "journal.open"));
      const open = requests().find((r) => r.method === "journal.open");
      assert.ok(samePath(open?.params.root, workspace), `journal.open root ${open?.params.root}`);
      assert.ok(requests().some((r) => r.method === "hello"));
    },
  ],
  [
    "the Sessions view shows the active agent of the fixture",
    async () => {
      const lemon = await api();
      // Section 6.7: identity, time and state in the row label, the title in the description.
      const item = await until("the agent row", () =>
        lemon.sessions.getChildren().find((i) => i.description === "Fix flaky checkout test"),
      );
      assert.match(String(item.label), /^#\d+ · \S+ · Running$/);
      assert.equal(item.contextValue, "lemon.session");
      const decisions = lemon.decisions.getChildren();
      assert.deepEqual(
        decisions.map((g) => g.label),
        ["Needs you", "Current"],
      );
      const first = lemon.decisions.getChildren(decisions[0]);
      assert.equal(first[0]?.contextValue, "lemon.assumption");
      assert.equal(first[0]?.label, "retry limit: 3");
    },
  ],
  [
    "a file of the fixture gets a CodeLens with the expected label",
    async () => {
      const doc = await vscode.workspace.openTextDocument(join(workspace, "src", "retry.ts"));
      await vscode.window.showTextDocument(doc);
      const lenses = await until("CodeLens", async () => {
        const found = await vscode.commands.executeCommand<vscode.CodeLens[]>(
          "vscode.executeCodeLensProvider",
          doc.uri,
        );
        return found.length > 0 ? found : undefined;
      });
      const titles = lenses.map((l) => l.command?.title);
      assert.ok(
        titles.some((t) =>
          /^● Claude Code · #1 · \d+ min ago · ✓ checks passed( · step \d+: .+)?$/.test(t ?? ""),
        ),
        `lens titles: ${JSON.stringify(titles)}`,
      );
      assert.ok(titles.includes("Why?"));
      assert.ok(titles.includes("Diff"));
      assert.ok(titles.includes("Revert this edit"));
      assert.equal(lenses[0]?.range.start.line, 2);
      const blame = requests().find((r) => r.method === "journal.blame");
      assert.equal(blame?.params.path, "src/retry.ts");
      assert.equal(blame?.params.tree, "");
    },
  ],
  [
    "a hover on an attributed line shows the Why card",
    async () => {
      const uri = vscode.Uri.file(join(workspace, "src", "retry.ts"));
      const hovers = await until("hover", async () => {
        const found = await vscode.commands.executeCommand<vscode.Hover[]>(
          "vscode.executeHoverProvider",
          uri,
          new vscode.Position(4, 2),
        );
        return found.length > 0 ? found : undefined;
      });
      const text = hovers
        .flatMap((h) => h.contents)
        .map((c) => (typeof c === "string" ? c : c.value))
        .join("\n");
      assert.match(text, /Why did this change\?/);
      assert.match(text, /Find the cause and fix it/);
      assert.match(text, /retry limit: 3/);
    },
  ],
  [
    "Show diff opens a diff of two lemon-version documents",
    async () => {
      await vscode.commands.executeCommand("lemon.showDiff", {
        workspace: "ws-fixture-0001",
        event: 2,
        episode: 1,
        path: "src/retry.ts",
      });
      const tab = await until("diff tab", () =>
        vscode.window.tabGroups.all
          .flatMap((g) => g.tabs)
          .find((t) => t.input instanceof vscode.TabInputTextDiff),
      );
      const input = tab.input as vscode.TabInputTextDiff;
      assert.equal(input.original.scheme, "lemon-version");
      assert.equal(input.modified.scheme, "lemon-version");
      const before = await vscode.workspace.openTextDocument(input.original);
      const after = await vscode.workspace.openTextDocument(input.modified);
      assert.equal(before.getText(), "export const before = 1;\n");
      assert.equal(after.getText(), "export const after = 2;\n");
    },
  ],
  [
    "the session window acts on decision, file and diff messages",
    async () => {
      const lemon = await api();
      await vscode.commands.executeCommand("lemon.openEpisode", 1);
      await until("the panel", () => (lemon.window.isOpen ? true : undefined));
      const target = await until(
        "the session workspace",
        () => lemon.window.state.workspaces[0]?.workspace.id,
      );
      const context = { host: "local", workspace: target };

      const before = requests().length;
      await lemon.window.receive({ type: "decide", action: "confirm", id: 1, ...context });
      const decide = requests()
        .slice(before)
        .find((r) => r.method === "journal.decide");
      assert.equal(decide?.params.action, "confirm");
      assert.equal(decide?.params.id, 1);
      assert.match(String(decide?.params.change), /^[A-Za-z0-9_-]{1,80}$/);

      await lemon.window.receive({
        type: "openFile",
        path: "src/retry.ts",
        tree: "",
        line: 4,
        ...context,
      });
      const editor = vscode.window.activeTextEditor;
      assert.ok(samePath(editor?.document.uri.fsPath, join(workspace, "src", "retry.ts")));
      assert.equal(editor?.selection.active.line, 3);

      await lemon.window.receive({ type: "showDiff", version: 20, ...context });
      await until("diff tab", () =>
        vscode.window.tabGroups.all
          .flatMap((g) => g.tabs)
          .find((t) => t.input instanceof vscode.TabInputTextDiff),
      );
      await lemon.window.receive({ type: "openFile", path: "/etc/passwd", tree: "", ...context });
      assert.notEqual(vscode.window.activeTextEditor?.document.uri.fsPath, "/etc/passwd");
      await lemon.window.receive({ type: "bogus" });
    },
  ],
  [
    "saving a file sends journal.record with source vscode",
    async () => {
      const before = recorded("vscode").length;
      const doc = await vscode.workspace.openTextDocument(join(workspace, "src", "retry.ts"));
      await replaceText(doc, "export const saved = 1;\n");
      assert.ok(await doc.save());
      await until("journal.record", () => (recorded("vscode").length > before ? true : undefined));
      const last = recorded("vscode").at(-1);
      const saved = last?.params.payload as Record<string, unknown>;
      assert.ok(samePath(saved.root, workspace), `root ${saved.root}`);
      assert.deepEqual(
        { path: saved.path, text: saved.text },
        { path: "src/retry.ts", text: "export const saved = 1;\n" },
      );
    },
  ],
  [
    "saves under node_modules are not recorded",
    async () => {
      const file = join(workspace, "node_modules", "pkg", "index.js");
      const before = recorded("vscode").length;
      const doc = await vscode.workspace.openTextDocument(file);
      await replaceText(doc, "module.exports = 2;\n");
      await doc.save();
      await sleep(1500);
      assert.equal(recorded("vscode").length, before);
    },
  ],
  [
    "pausing recording stops saves, resuming records them again",
    async () => {
      const lemon = await api();
      const before = recorded("vscode").length;
      await vscode.commands.executeCommand("lemon.toggleRecording");
      assert.equal(lemon.service.paused, true);
      const doc = await vscode.workspace.openTextDocument(join(workspace, "README.md"));
      await replaceText(doc, "# Paused\n");
      await doc.save();
      await sleep(1500);
      assert.equal(recorded("vscode").length, before, "nothing recorded while paused");
      await vscode.commands.executeCommand("lemon.toggleRecording");
      assert.equal(lemon.service.paused, false);
      await replaceText(doc, "# Resumed\n");
      await doc.save();
      await until("record after resume", () =>
        recorded("vscode").length > before ? true : undefined,
      );
    },
  ],
  [
    "a commit is recorded with source git",
    async () => {
      writeFileSync(join(workspace, "committed.txt"), "one\n");
      await git("add", "committed.txt");
      await git("commit", "-m", "Add committed.txt");
      const request = await until("journal.record git", () => recorded("git").at(-1), 20_000);
      const payload = request.params.payload as Record<string, unknown>;
      assert.equal(payload.subject, "Add committed.txt");
      assert.match(String(payload.sha), /^[0-9a-f]{40}$/);
      assert.deepEqual(payload.files, ["committed.txt"]);
      assert.ok(samePath(payload.root, workspace), `root ${payload.root}`);
    },
  ],
  [
    "Connect Claude Code writes the hooks, the MCP registration and the skill, and a second run changes nothing",
    async () => {
      assertOutsideRealHome(claudeJson);
      assertOutsideRealHome(skillFile);
      assert.equal(existsSync(settingsFile), false);
      assert.equal(existsSync(claudeJson) || existsSync(skillFile), false);
      await vscode.commands.executeCommand("lemon.connectClaudeCode");
      const first = readFileSync(settingsFile, "utf8");
      const doc = JSON.parse(first) as {
        hooks: Record<
          string,
          {
            matcher?: string;
            hooks: { command: string; args?: string[]; async?: boolean; timeout: number }[];
          }[]
        >;
      };
      assert.deepEqual(Object.keys(doc.hooks), [
        "SessionStart",
        "UserPromptSubmit",
        "PreToolUse",
        "PostToolUse",
        "PostToolUseFailure",
        "Stop",
        "SessionEnd",
      ]);
      const bin = `${root.replace(/\\/g, "/")}/bin/lemon-host`;
      const pre = doc.hooks.PreToolUse?.[0];
      // Contract 2 section 4.5: PreToolUse covers every tool (the control answer of 4.13).
      assert.equal(pre?.matcher, "*");
      // Exec form: the binary and its argument vector, no shell (docs/extension.md 5.2).
      assert.equal(pre?.hooks[0]?.command, bin + (process.platform === "win32" ? ".exe" : ""));
      assert.deepEqual(pre?.hooks[0]?.args, [
        "record",
        "--root",
        root.replace(/\\/g, "/"),
        "--source",
        "claude-code",
        "--phase",
        "pre",
      ]);
      assert.equal(pre?.hooks[0]?.async, undefined);
      assert.equal(pre?.hooks[0]?.timeout, 10);
      const failure = doc.hooks.PostToolUseFailure?.[0];
      assert.equal(failure?.matcher, "*");
      assert.equal(failure?.hooks[0]?.async, true);
      assert.deepEqual(failure?.hooks[0]?.args?.slice(-2), ["--phase", "post"]);
      // Section 4.14: the MCP server of this workspace in `.claude.json`, and the skill.
      const registrationText = readFileSync(claudeJson, "utf8");
      const projects = (
        JSON.parse(registrationText) as {
          projects: Record<string, { mcpServers?: Record<string, unknown> }>;
        }
      ).projects;
      const keys = Object.keys(projects);
      assert.equal(keys.length, 1);
      assert.ok(samePath(keys[0], workspace), `project ${keys[0]}`);
      assert.deepEqual(projects[keys[0] ?? ""]?.mcpServers?.lemon, {
        type: "stdio",
        command: bin + (process.platform === "win32" ? ".exe" : ""),
        args: ["mcp", "--root", root.replace(/\\/g, "/")],
        env: {},
      });
      assert.equal(readFileSync(skillFile, "utf8"), SKILL_TEXT);
      await vscode.commands.executeCommand("lemon.connectClaudeCode");
      assert.equal(readFileSync(settingsFile, "utf8"), first);
      assert.equal(readFileSync(claudeJson, "utf8"), registrationText);
      assert.equal(readFileSync(skillFile, "utf8"), SKILL_TEXT);
    },
  ],
  [
    "Disconnect removes the hooks, the MCP registration and the skill and keeps other keys; invalid JSON is refused untouched",
    async () => {
      const doc = JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, unknown>;
      doc.permissions = { allow: ["Bash(ls)"] };
      writeFileSync(settingsFile, JSON.stringify(doc));
      await vscode.commands.executeCommand("lemon.disconnectClaudeCode");
      assert.deepEqual(JSON.parse(readFileSync(settingsFile, "utf8")), {
        permissions: { allow: ["Bash(ls)"] },
      });
      // Connect created both files, and nothing else changed them: Disconnect takes them away.
      assert.equal(existsSync(claudeJson), false);
      assert.equal(existsSync(skillFile), false);
      writeFileSync(settingsFile, "{ not json");
      await vscode.commands.executeCommand("lemon.connectClaudeCode");
      assert.equal(readFileSync(settingsFile, "utf8"), "{ not json");
      // A refused Connect writes no file at all.
      assert.equal(existsSync(claudeJson) || existsSync(skillFile), false);
      writeFileSync(settingsFile, "{}");
    },
  ],
  [
    "Connect then Disconnect of Claude Code puts every file back byte for byte: a file Connect created is removed, a file it changed has its bytes again",
    async () => {
      const files = [settingsFile, claudeJson, skillFile];
      // Absent stays absent: none of the three files exists before Connect.
      rmSync(settingsFile, { force: true });
      assert.deepEqual(files.map(sha256Of), [null, null, null]);
      await vscode.commands.executeCommand("lemon.connectClaudeCode");
      assert.ok(
        files.every((f) => existsSync(f)),
        "Connect wrote all three files",
      );
      await vscode.commands.executeCommand("lemon.disconnectClaudeCode");
      assert.deepEqual(files.map(sha256Of), [null, null, null]);
      // The person's own files, with CRLF line ends and a comment, come back with the same bytes.
      // (Disconnect also removed the folder of .claude.json that Connect created.)
      mkdirSync(dirname(claudeJson), { recursive: true });
      writeFileSync(
        settingsFile,
        '{\r\n  // mine\r\n  "permissions": { "allow": ["Bash(ls)"] }\r\n}\r\n',
      );
      writeFileSync(claudeJson, '{\r\n  "numStartups": 3\r\n}\r\n');
      const before = files.map(sha256Of);
      assert.equal(before[2], null);
      await vscode.commands.executeCommand("lemon.connectClaudeCode");
      const during = files.map(sha256Of);
      assert.ok(
        during.every((hash, i) => hash !== null && hash !== before[i]),
        "Connect changed both files and wrote the skill",
      );
      await vscode.commands.executeCommand("lemon.disconnectClaudeCode");
      assert.deepEqual(files.map(sha256Of), before);
      rmSync(claudeJson, { force: true });
      writeFileSync(settingsFile, "{}");
    },
  ],
  [
    "opening an episode reveals the one LEMON session window",
    async () => {
      const panelTabs = () =>
        vscode.window.tabGroups.all
          .flatMap((g) => g.tabs)
          .filter(
            (t) =>
              t.input instanceof vscode.TabInputWebview &&
              t.input.viewType.endsWith("lemon.session"),
          );
      await vscode.commands.executeCommand("lemon.openEpisode", 1);
      const tab = await until("session window", () => panelTabs()[0]);
      assert.equal(tab.label, "LEMON");
      await vscode.commands.executeCommand("lemon.openEpisode", 1);
      await sleep(300);
      assert.equal(panelTabs().length, 1);
    },
  ],
  [
    "the status bar and the host stay quiet: no request failed",
    async () => {
      const lemon = await api();
      assert.equal(lemon.service.status, "connected");
      assert.ok(
        requests().filter((r) => r.method === "journal.since").length >= 2,
        "polling goes on",
      );
    },
  ],
];
