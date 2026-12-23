// The VS Code suite of importing past sessions (docs/extension.md section 11.7, check C16): a
// synthetic Claude Code transcript in the test home, `lemon.importSession` run and its quick picks
// answered, and the session in the journal with its episodes.
//
// "The session in Recent" is the list of the session window (slice S2). Until that window lands this
// suite checks the session where the window reads it from: the extension's journal state.
import * as assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";

type Test = [string, () => Promise<void>];

export const suite = "real";

const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const home = process.env.HOME || process.env.USERPROFILE || "";
const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");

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

/** Claude Code's folder name for a working directory: every character outside [A-Za-z0-9] is `-`. */
const slug = (path: string) => path.replace(/[^A-Za-z0-9]/g, "-");

const SESSION = "c16-import-0001";

function transcript(): string {
  const at = (n: number) =>
    `2026-12-17T10:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}.000Z`;
  const file = join(workspace, "src", "imported.ts");
  const lines = [
    {
      type: "user",
      uuid: "u1",
      sessionId: SESSION,
      timestamp: at(0),
      cwd: workspace,
      message: { role: "user", content: "Add the imported helper" },
    },
    {
      type: "assistant",
      uuid: "a1",
      timestamp: at(2),
      message: {
        id: "msg_c16_1",
        model: "claude-sonnet-5-6",
        role: "assistant",
        content: [
          { type: "text", text: "I will write the helper." },
          {
            type: "tool_use",
            id: "toolu_c16_1",
            name: "Write",
            input: { file_path: file, content: "export const imported = 1;\n" },
          },
        ],
        usage: {
          input_tokens: 3,
          output_tokens: 20,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 10,
        },
      },
    },
    {
      type: "user",
      uuid: "u2",
      timestamp: at(3),
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_c16_1", content: "ok" }],
      },
    },
    {
      type: "user",
      uuid: "u3",
      timestamp: at(60),
      message: { role: "user", content: "Now document it" },
    },
    {
      type: "assistant",
      uuid: "a2",
      timestamp: at(62),
      message: {
        id: "msg_c16_2",
        model: "claude-sonnet-5-6",
        role: "assistant",
        content: [{ type: "text", text: "Documented." }],
        usage: {
          input_tokens: 2,
          output_tokens: 8,
          cache_read_input_tokens: 120,
          cache_creation_input_tokens: 0,
        },
      },
    },
  ];
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

export const tests: Test[] = [
  [
    "C16 lemon.importSession lists a past Claude Code session and imports it with its episodes",
    async () => {
      const lemon = await api();
      const state = await until("the workspace to open in the journal", () =>
        lemon.service.stateList().find((s) => s.workspace),
      );
      const wsId = state.id as string;
      const folder = join(claudeDir, "projects", slug(workspace));
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${SESSION}.jsonl`), transcript());

      // The list knows it, and it is not imported yet.
      const listed = (await lemon.service.client?.call("transcript.list", {
        workspace: wsId,
        tool: "claude-code",
      })) as { sessions: { session: string; imported: boolean; prompts: number; title: string }[] };
      const found = listed.sessions.find((s) => s.session === SESSION);
      assert.ok(found, "the synthetic transcript is listed");
      assert.equal(found.imported, false);
      assert.equal(found.prompts, 2);
      assert.equal(found.title, "Add the imported helper");

      // Run the command and answer its two quick picks (one workspace: no workspace pick).
      const running = vscode.commands.executeCommand("lemon.importSession");
      await sleep(1200);
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await sleep(1500);
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await running;

      // The host stores an import in slices (section 11.5): a read between two of them finds the
      // session with its first episode only.
      const session = await until("the imported session with one episode per prompt", () =>
        [
          ...(lemon.service
            .stateList()
            .find((s) => s.id === wsId)
            ?.sessions.values() ?? []),
        ].find(
          (s) => s.origin === "import" && s.agentSession === SESSION && s.episodes.length === 2,
        ),
      );
      assert.equal(session.control, "observed");
      const after = (await lemon.service.client?.call("transcript.list", {
        workspace: wsId,
        tool: "claude-code",
      })) as { sessions: { session: string; imported: boolean }[] };
      assert.equal(after.sessions.find((s) => s.session === SESSION)?.imported, true);
    },
  ],
];
