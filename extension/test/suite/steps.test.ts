// The VS Code suite of interpretation steps (docs/extension.md section 9.5, check I16).
//
// I16 asks for the three provenances in the timeline and the plan in the context rail, in the real
// VS Code. The session window that draws them belongs to slice S2, so this suite checks what slice
// S6 owns where the window reads it: through the host the extension is connected to, a session of
// synthetic hook documents and a `report_step` call become steps of three provenances, the plan of
// the session, and the same steps again in `journal.session`. Synthetic data only: the documents
// are made here and no agent runs.
import * as assert from "node:assert/strict";
import { join } from "node:path";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";

type Test = [string, () => Promise<void>];

export const suite = "real";

const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";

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

const SESSION = "0195a3c0-9d11-7c00-8a00-00000000a906";

interface SessionShape {
  id: number;
  agentSession: string | null;
  plan: { text: string; status: string }[];
}

interface Page {
  steps: StepShape[];
  sessions: SessionShape[];
  last: number;
}

interface StepShape {
  id: number;
  session: number;
  kind: string;
  text: string;
  textCode: { code: string } | null;
  provenance: string;
  source: string;
  items: { text: string; status: string }[];
}

/** One hook document of Claude Code, as `lemon-host record` would spool it. */
function hookDocument(name: string, at: number, extra: Record<string, unknown> = {}) {
  return {
    v: 1,
    source: "claude-code",
    phase: name === "PreToolUse" ? "pre" : "post",
    at,
    cwd: workspace,
    pid: 0,
    payload: { session_id: SESSION, hook_event_name: name, cwd: workspace, ...extra },
    files: [],
  };
}

/** The spool document of a `report_step` call that found no host (section 10.4). */
function reportDocument(at: number, args: Record<string, unknown>) {
  return {
    v: 1,
    source: "mcp",
    phase: "post",
    at,
    cwd: workspace,
    pid: 0,
    payload: {
      tool: "report_step",
      arguments: args,
      client: { name: "claude-code", version: "1.0.0" },
      link: { cwd: workspace, ancestry: [], client: { name: "claude-code", version: "1.0.0" } },
    },
    files: [],
  };
}

export const tests: Test[] = [
  [
    "I16 steps of three provenances and the plan are served by the host the extension uses",
    async () => {
      const lemon = await api();
      const state = await until("the workspace to open in the journal", () =>
        lemon.service.stateList().find((s) => s.workspace),
      );
      const wsId = state.id as string;
      const call = async (method: string, params: Record<string, unknown>) =>
        lemon.service.client?.call(method, params, 30_000);
      const record = (source: string, payload: unknown) =>
        call("journal.record", { source, payload });
      const since = async (after: number) =>
        (await call("journal.since", { workspace: wsId, after, limit: 1000 })) as Page;
      // The suites before this one recorded sessions of their own in the same workspace: this
      // test reads what changed after it started, and only the steps of its own session.
      let start = 0;
      for (;;) {
        const page = await since(start);
        if (page.last <= start) break;
        start = page.last;
      }
      const base = Date.now() - 60_000;

      await record("claude-code", hookDocument("SessionStart", base, { source: "startup" }));
      await record(
        "claude-code",
        hookDocument("UserPromptSubmit", base + 1_000, { prompt: "Find where limits are read" }),
      );
      // The agent's own words: a plan and a progress update.
      await record(
        "mcp",
        reportDocument(base + 2_000, {
          kind: "plan",
          text: "Read the budget folder, then add the limit.",
          items: [
            { text: "Read the budget folder", status: "in_progress" },
            { text: "Add the limit", status: "pending" },
          ],
        }),
      );
      await record(
        "mcp",
        reportDocument(base + 3_000, {
          kind: "next",
          text: "Budget folder read",
          items: [{ text: "Read the budget folder", status: "completed" }],
        }),
      );
      // Facts LEMON observed: three reads and a failed command.
      for (const [i, file] of ["a.ts", "b.ts", "c.ts"].entries()) {
        await record(
          "claude-code",
          hookDocument("PostToolUse", base + 4_000 + i * 100, {
            tool_name: "Read",
            tool_input: { file_path: join(workspace, "src", "budget", file) },
            tool_response: {},
          }),
        );
      }
      await record(
        "claude-code",
        hookDocument("PostToolUseFailure", base + 5_000, {
          tool_name: "Bash",
          tool_input: { command: "npm test" },
          error: "Exit code 1\n2 of 43 tests failed",
        }),
      );

      // The facts and inferences of section 9.4 are those of the session the hook documents made.
      // The `report_step` documents name no session and no call, so they link to the only running
      // Claude Code session of the workspace, else to the day's `Unlinked MCP calls` session
      // (section 10.5, rules 4 and 5); the suites before this one leave sessions running. The
      // claims are read where they were linked.
      const own = await until("the session of the documents", async () =>
        (await since(start)).sessions.find((s) => s.agentSession === SESSION),
      );
      const reported = ["Read the budget folder, then add the limit.", "Budget folder read"];
      const steps = await until("steps of all three provenances", async () => {
        const page = (await since(start)).steps;
        const claims = page.filter((s) => s.source === "report_step" && reported.includes(s.text));
        const mine = page.filter((s) => s.session === own.id && s.source !== "report_step");
        const all = [...claims, ...mine];
        return claims.length === 2 && new Set(all.map((s) => s.provenance)).size === 3
          ? all
          : undefined;
      });
      const kind = (provenance: string) => steps.filter((s) => s.provenance === provenance);
      assert.deepEqual(
        kind("claim").map((s) => [s.kind, s.source]),
        [
          ["plan", "report_step"],
          ["next", "report_step"],
        ],
      );
      assert.equal(kind("inference")[0]?.source, "rule:investigating");
      assert.equal(kind("inference")[0]?.textCode?.code, "steps.investigating");
      assert.equal(kind("fact")[0]?.text, "npm test failed (exit 1)");

      // The plan of the context rail: the plan's items with the update applied, on the session the
      // claims belong to.
      const planned = kind("claim")[0]?.session;
      assert.equal(kind("claim")[1]?.session, planned);
      const session = (await since(start)).sessions.find((s) => s.id === planned);
      assert.deepEqual(
        session?.plan.map((i) => [i.text, i.status]),
        [
          ["Read the budget folder", "completed"],
          ["Add the limit", "pending"],
        ],
      );

      // The session window reads the same steps through journal.session.
      for (const id of new Set(steps.map((s) => s.session))) {
        const shown = (await call("journal.session", { workspace: wsId, id })) as {
          steps: StepShape[];
        };
        const served = new Set(shown.steps.map((s) => s.id));
        for (const step of steps.filter((s) => s.session === id)) {
          assert.ok(served.has(step.id), `journal.session ${id} serves step ${step.id}`);
        }
      }
      const ownShown = (await call("journal.session", { workspace: wsId, id: own.id })) as {
        steps: StepShape[];
      };
      assert.deepEqual(
        ownShown.steps.map((s) => s.id).sort((a, b) => a - b),
        steps
          .filter((s) => s.session === own.id)
          .map((s) => s.id)
          .sort((a, b) => a - b),
      );
    },
  ],
];
