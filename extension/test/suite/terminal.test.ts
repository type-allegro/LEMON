// The VS Code e2e suite of terminal commands (docs/extension.md sections 4.11 and 4.15: TC7).
// Runs in the real-host suite against the debug `lemon-host`: opens a VS Code terminal with shell
// integration, runs `node -e "process.exit(3)"`, and verifies the recorded event with exit code 3
// arrives through `journal.since` (the live state rendered by the session window timeline). TC9: what
// a command that still runs in a terminal wrote is the person's, not that of an agent's command that
// ended a moment before.
import { execFileSync } from "node:child_process";
import * as assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import type { JournalEvent } from "../../src/shared/journal";
import type { WorkspaceState } from "../../src/state";
import { freshRoot, resetWorkspace } from "./hostRoot";
import { recordHook } from "./latency.test";

export const suite = "real";

const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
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

async function waitForShellIntegration(
  terminal: vscode.Terminal,
  ms = 15_000,
): Promise<vscode.TerminalShellIntegration> {
  if (terminal.shellIntegration) return terminal.shellIntegration;
  return new Promise<vscode.TerminalShellIntegration>((resolve, reject) => {
    const timer = setTimeout(() => {
      sub.dispose();
      reject(new Error("Timed out waiting for terminal shell integration."));
    }, ms);
    const sub = vscode.window.onDidChangeTerminalShellIntegration((event) => {
      if (event.terminal !== terminal) return;
      clearTimeout(timer);
      sub.dispose();
      resolve(event.shellIntegration);
    });
  });
}

/**
 * The shell of a terminal whose shell integration reports a command's own exit code. Linux and
 * macOS: the default shell. Windows: the default is PowerShell, whose VS Code integration reports
 * `[int]!$?`, 0 or 1, so an exit code of 3 cannot reach the journal through it; the bash of Git
 * for Windows (the git the suite runs), into which VS Code injects its bash integration, reports
 * `$?` as it is.
 */
export function exitCodeShell(): { shellPath?: string } {
  if (process.platform !== "win32") return {};
  const core = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  // <git>/mingw64/libexec/git-core -> <git>/bin/bash.exe
  const bash = join(core, "..", "..", "..", "bin", "bash.exe");
  assert.ok(existsSync(bash), `the bash of Git for Windows at ${bash}`);
  return { shellPath: bash };
}

export const tests: [string, () => Promise<void>][] = [
  [
    'TC7: a terminal running `node -e "process.exit(3)"` with shell integration reaches journal.since with exit 3',
    async () => {
      const lemon = await api();
      const state = await folder();
      const terminal = vscode.window.createTerminal({
        name: "LEMON TC7",
        cwd: workspace,
        ...exitCodeShell(),
      });
      try {
        terminal.show(true);
        const integration = await waitForShellIntegration(terminal);
        const command = 'node -e "process.exit(3)"';

        let endedCode: number | undefined;
        let ended = false;
        const endSub = vscode.window.onDidEndTerminalShellExecution((event) => {
          if (
            event.terminal === terminal &&
            event.execution.commandLine.value.includes("process.exit(3)")
          ) {
            endedCode = event.exitCode;
            ended = true;
          }
        });
        try {
          integration.executeCommand(command);
          await until("the terminal command to finish", () => (ended ? true : undefined), 15_000);
          assert.equal(endedCode, 3, "VS Code shell integration reported exit code 3");
        } finally {
          endSub.dispose();
        }

        // Wait up to 3 s for the event to arrive via journal.since into the live workspace state.
        const event = await until(
          "the terminal command event with exit 3 in workspace state",
          () =>
            state.events.find(
              (e) =>
                e.actor === "person" &&
                e.kind === "command" &&
                e.detail.kind === "command" &&
                e.detail.exitCode === 3 &&
                e.detail.command.includes("process.exit(3)"),
            ),
          3_000,
        );
        assert.equal(event.actor, "person");
        assert.equal(event.kind, "command");
        assert.equal(event.detail.kind, "command");
        if (event.detail.kind === "command") {
          assert.equal(event.detail.exitCode, 3);
          assert.equal(event.detail.failed, true);
          assert.ok(
            typeof event.detail.durationMs === "number" && event.detail.durationMs >= 0,
            `durationMs=${String(event.detail.durationMs)}`,
          );
        }
        assert.ok(event.summary.includes("(exit 3)"), `summary=${event.summary}`);

        // Also check the full contract 2 event shape returned by `journal.since`.
        const client = lemon.service.client;
        assert.ok(client, "the host client is connected");
        const since = (await client.call("journal.since", {
          workspace: state.id ?? "",
          after: 0,
          limit: 1000,
        })) as { events: JournalEvent[] };
        const wire = since.events.find(
          (e) =>
            e.actor === "person" &&
            e.kind === "command" &&
            e.detail.kind === "command" &&
            e.detail.exitCode === 3 &&
            e.detail.command.includes("process.exit(3)"),
        );
        assert.ok(wire, "the event is returned by journal.since");
        assert.equal(wire.detail.kind, "command");
        if (wire.detail.kind === "command") {
          assert.equal(wire.detail.terminal, "LEMON TC7");
          assert.equal(wire.detail.declined, false);
        }
        assert.ok(wire.summaryCode, "summaryCode is present for l10n");
      } finally {
        terminal.dispose();
      }
    },
  ],
  [
    "TC9: what a command that still runs in a terminal wrote is told as the person's after its end, not as the agent's",
    async () => {
      const lemon = await api();
      await resetWorkspace();
      await freshRoot(lemon, "typed");
      const state = await folder();
      const file = join(workspace, "typed.txt");
      // No name of its own: VS Code calls it after the program that runs in it.
      const terminal = vscode.window.createTerminal({ cwd: workspace, ...exitCodeShell() });
      let ended = false;
      const endSub = vscode.window.onDidEndTerminalShellExecution((event) => {
        ended ||= event.terminal === terminal && event.execution.commandLine.value.includes("ped");
      });
      try {
        terminal.show(true);
        const integration = await waitForShellIntegration(terminal);
        const agent = "typed-agent-0001";
        await recordHook(agent, "UserPromptSubmit", { prompt: "Run the tests" });
        await recordHook(agent, "PostToolUse", {
          tool_name: "Bash",
          tool_input: { command: "npm test" },
          tool_response: { stdout: "", interrupted: false },
          duration_ms: 1,
        });
        // It writes at once and runs on, longer than the scan of the agent's command waits. The
        // words do not name the file.
        const write = "require('fs').writeFileSync('ty'+'ped.txt','one')";
        integration.executeCommand(`node -e "${write};setTimeout(()=>{},6000)"`);
        await until("the file", () => (existsSync(file) ? true : undefined));
        const edits = () =>
          state.events.filter((e) => e.kind === "edit" && e.files.includes("typed.txt"));
        while (!ended) {
          assert.deepEqual(
            edits().map((e) => e.actor),
            [],
            "nobody's while the command runs",
          );
          await sleep(100);
        }
        const [edit] = await until("the edit", () => (edits().length > 0 ? edits() : undefined));
        assert.equal(edit!.actor, "person");
        const command = state.events.find((e) => e.kind === "command" && e.actor === "person");
        assert.ok(command && edit!.detail.kind === "edit");
        assert.equal(edit!.detail.via, command.id);
        assert.equal(edits().length, 1);
      } finally {
        endSub.dispose();
        terminal.dispose();
        rmSync(file, { force: true });
      }
    },
  ],
];
