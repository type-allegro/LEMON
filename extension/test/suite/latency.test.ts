// The VS Code suite of event to rendered row (docs/extension.md section 5.6: E1, E2).
import { spawn } from "node:child_process";
import * as assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import type { SessionRow } from "../../src/shared/messages";
import { SCRATCH, endDriven, removeScratch, standInScenario, startDriven } from "./session.test";
import { lemonApi, waitFor } from "./window.test";

export const suite = "real";

export function recordHook(session: string, event: string, detail: object): Promise<void> {
  const host = process.env.LEMON_TEST_HOST_BIN;
  const root = process.env.LEMON_TEST_ROOT;
  const cwd = process.env.LEMON_TEST_WORKSPACE;
  assert.ok(host && root && cwd);
  return new Promise((resolve, reject) => {
    const child = spawn(
      host,
      ["record", "--root", root, "--source", "claude-code", "--phase", "post"],
      {
        cwd,
        env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
      },
    );
    const errors: Buffer[] = [];
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    child.stdout.resume();
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(Buffer.concat(errors).toString())),
    );
    child.stdin.end(
      JSON.stringify({ session_id: session, hook_event_name: event, cwd, ...detail }),
    );
  });
}

export const tests: [string, () => Promise<void>][] = [
  [
    "E1 paints 50 hook events within two seconds each",
    async () => {
      const lemon = await lemonApi();
      const name = "Synthetic latency test";
      const agent = "window-latency-fixture";
      lemon.window.open();
      await recordHook(agent, "UserPromptSubmit", { prompt: name });
      const row = await waitFor(name, () =>
        lemon.window.state.sessions.find((item) => item.session.title === name),
      );
      lemon.window.open({ selection: { host: row.host, session: row.session.id } });
      const selected = await waitFor("the live Now projection", () => {
        const current = lemon.window.state.selected;
        return current?.session.id === row.session.id && current.session.now ? current : undefined;
      });
      assert.equal(selected.session.now?.why?.text.code, "now.prompt");
      assert.equal(selected.session.now?.why?.text.args.text, name);
      // The first frame of a session shows what came before the window was there: no sample.
      await lemon.window.painted();
      const before = Date.now();
      for (let i = 0; i < 50; i++) {
        await recordHook(agent, "PostToolUse", {
          tool_name: "Bash",
          tool_input: { command: `printf synthetic-latency-${i}` },
          tool_response: { stdout: `synthetic-latency-${i}`, interrupted: false },
          duration_ms: 1,
        });
        await delay(200);
      }
      const shown = await waitFor("50 command events in the timeline", () => {
        const events = lemon.window.state.selected?.events.filter(
          (event) => event.at >= before && event.detail.kind === "command",
        );
        return events?.length === 50 ? events : undefined;
      });
      const ids = new Set(shown.map((event) => event.id));
      const samples = await waitFor("latency samples for each painted event", () => {
        const result = lemon.service.latency.samples().filter((sample) => ids.has(sample.id));
        return result.length === 50 ? result : undefined;
      });
      assert.ok(samples.every((sample) => sample.source === "hook"));
      assert.ok(
        samples.every((sample) => sample.latencyMs <= 2000),
        JSON.stringify(samples),
      );
    },
  ],
  [
    "E2 paints 50 tool events of a driven stand-in session within two seconds each",
    async () => {
      const lemon = await lemonApi();
      const steps: unknown[] = [{ expect: "user" }, { result: "Ready." }, { expect: "user" }];
      for (let i = 0; i < 50; i++) {
        steps.push(
          { write: { path: `${SCRATCH}/e2-${i}.txt`, text: `line ${i}\n` } },
          { sleep: 200 },
        );
      }
      steps.push({ result: "Wrote 50 files." }, { expect: "user" });
      standInScenario("claude", steps);
      let row: SessionRow | undefined;
      try {
        lemon.window.open();
        const driven = await startDriven(lemon, "Synthetic driven latency test");
        row = driven;
        lemon.window.open({ selection: { host: driven.host, session: driven.session.id } });
        await waitFor("the session waits for a message", () => {
          const session = lemon.window.state.selected?.session;
          return session?.id === driven.session.id && session.state === "idle" ? true : undefined;
        });
        await lemon.window.painted();
        await lemon.window.receive({
          type: "send",
          host: driven.host,
          session: driven.session.id,
          text: "Write 50 files.",
        });
        const shown = await waitFor(
          "50 edit events of the driven session in the timeline",
          () => {
            const selected = lemon.window.state.selected;
            if (selected?.session.id !== driven.session.id) return undefined;
            const edits = selected.events.filter((event) => event.detail.kind === "edit");
            return edits.length === 50 ? edits : undefined;
          },
          30_000,
        );
        const ids = new Set(shown.map((event) => event.id));
        const samples = await waitFor("latency samples for each painted event", () => {
          const result = lemon.service.latency.samples().filter((sample) => ids.has(sample.id));
          return result.length === 50 ? result : undefined;
        });
        assert.ok(
          samples.every((sample) => sample.source === "driven"),
          JSON.stringify(samples.map((sample) => sample.source)),
        );
        assert.ok(
          samples.every((sample) => sample.latencyMs <= 2000),
          JSON.stringify(samples),
        );
        await vscode.commands.executeCommand("lemon.stopSession");
        await waitFor(
          "the driven session ended",
          () => (lemon.window.state.selected?.session.state === "ended" ? true : undefined),
          15_000,
        );
      } finally {
        await endDriven(lemon, row);
        removeScratch();
      }
    },
  ],
];
