// The VS Code suite of tokens and cost (docs/extension.md section 17.4, check U9).
//
// U9 asks for "a stand-in Codex emitting token updates; the usage region updates within 2 s". The
// usage region belongs to the session window (slice S2) and the driven stream's token updates are
// stored by slice S3's wiring, so this suite checks what slice S7 owns where the window reads it:
// a Codex rollout with token usage lines becomes the session's `usage` through `transcript.import`,
// `usage.show` answers it, and a second import of the same file changes nothing.
import * as assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";

type Test = [string, () => Promise<void>];

export const suite = "real";

const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const home = process.env.HOME || process.env.USERPROFILE || "";
const codexHome = process.env.CODEX_HOME || join(home, ".codex");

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

const THREAD = "0195a3c0-9d11-7c00-8a00-00000000a901";

/** A Codex rollout of `workspace`: one turn with three token updates whose totals only grow. */
function rollout(): string {
  const at = (n: number) => `2026-12-17T11:00:${String(n).padStart(2, "0")}.000Z`;
  const count = (n: number, input: number, cached: number, output: number) => ({
    timestamp: at(n),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: {
          input_tokens: input,
          cached_input_tokens: cached,
          cache_write_input_tokens: 0,
          output_tokens: output,
          reasoning_output_tokens: 0,
          total_tokens: input + output,
        },
        last_token_usage: {
          input_tokens: input,
          cached_input_tokens: cached,
          cache_write_input_tokens: 0,
          output_tokens: output,
          reasoning_output_tokens: 0,
          total_tokens: input + output,
        },
        model_context_window: 258_400,
      },
    },
  });
  const lines = [
    {
      timestamp: at(0),
      type: "session_meta",
      payload: { id: THREAD, timestamp: at(0), cwd: workspace },
    },
    {
      timestamp: at(1),
      type: "turn_context",
      payload: { turn_id: "t1", cwd: workspace, model: "gpt-5-codex" },
    },
    {
      timestamp: at(2),
      type: "event_msg",
      payload: { type: "user_message", message: "Say hello", kind: "plain" },
    },
    count(3, 10_000, 4_000, 50),
    count(4, 21_000, 12_000, 120),
    count(5, 30_000, 20_000, 200),
  ];
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

export const tests: Test[] = [
  [
    "U9 a Codex rollout with token updates becomes the session's usage, once",
    async () => {
      const lemon = await api();
      const state = await until("the workspace to open in the journal", () =>
        lemon.service.stateList().find((s) => s.workspace),
      );
      const wsId = state.id as string;
      const folder = join(codexHome, "sessions", "2026", "12", "17");
      mkdirSync(folder, { recursive: true });
      const file = join(folder, `rollout-2026-12-17T11-00-00-${THREAD}.jsonl`);
      writeFileSync(file, rollout());

      const call = async (method: string, params: Record<string, unknown>) =>
        lemon.service.client?.call(method, params, 30_000);
      const imported = (await call("transcript.import", {
        workspace: wsId,
        path: file,
        change: "u9-import-1",
      })) as { session: number };
      const shown = (await call("usage.show", { workspace: wsId, session: imported.session })) as {
        usage: Record<string, unknown>;
      };
      // Input never includes the cached input: 30 000 − 20 000.
      assert.equal(shown.usage.input, 10_000);
      assert.equal(shown.usage.cacheRead, 20_000);
      assert.equal(shown.usage.output, 200);
      assert.equal(shown.usage.contextWindow, 258_400);
      assert.equal(shown.usage.reported, true);

      // The same file again, with another change ID, adds nothing.
      await call("transcript.import", { workspace: wsId, path: file, change: "u9-import-2" });
      const again = (await call("usage.show", { workspace: wsId, session: imported.session })) as {
        usage: Record<string, unknown>;
      };
      assert.deepEqual(again.usage.input, 10_000);
      assert.deepEqual(again.usage.output, 200);
    },
  ],
];
