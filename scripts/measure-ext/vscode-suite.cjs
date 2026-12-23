// The tests path of the VS Code windows that scripts/measure-ext starts (it is not part of the
// extension). LEMON_MEASURE_TASK says what the window does:
//   latency      runs commands that write a file (the host finds it after the command), then E1 and
//                E2 of extension/test/suite/latency.test.ts, and writes their results
//   kill-worker  100 saves, until the window is killed (extension/test/suite/kill.test.ts)
//   kill-verify  reads the journal after the restart
// LEMON_MEASURE_SUITE is extension/out/test/suite.
"use strict";
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const { writeFileSync } = require("node:fs");

/**
 * Commands that each write a file of their own, in a session of the window. Only the scan of section
 * 4.8 finds such a file, 1.5 s after the command, and its row is painted then. E1 and E2 have no such
 * command, and the extension's own latency log leaves such rows out, because they carry the time of
 * the command and not of the find. So this takes the samples itself: from the command's time to the
 * moment the page said it had painted a state with the row.
 */
async function foundAfterCommands(suite) {
  const { recordHook } = require(join(suite, "latency.test.js"));
  const { lemonApi, waitFor } = require(join(suite, "window.test.js"));
  const commands = Number(process.env.LEMON_MEASURE_FOUND);
  const lemon = await lemonApi();
  const name = "Synthetic files found after a command";
  const agent = "window-found-fixture";
  lemon.window.open();
  await recordHook(agent, "UserPromptSubmit", { prompt: name });
  const row = await waitFor(name, () =>
    lemon.window.state.sessions.find((item) => item.session.title === name),
  );
  lemon.window.open({ selection: { host: row.host, session: row.session.id } });
  await waitFor("the session selected", () =>
    lemon.window.state.selected?.session.id === row.session.id ? true : undefined,
  );
  await lemon.window.painted();
  const samples = [];
  for (let i = 0; i < commands; i++) {
    const file = `found-${i}.txt`;
    const command = `node -e "require('fs').writeFileSync('${file}', 'line ${i}')"`;
    const ran = spawnSync(command, { cwd: process.env.LEMON_TEST_WORKSPACE, shell: true });
    assert.equal(ran.status, 0, String(ran.stderr));
    await recordHook(agent, "PostToolUse", {
      tool_name: "Bash",
      tool_input: { command },
      tool_response: { stdout: "", interrupted: false },
      duration_ms: 50,
    });
    const found = await waitFor(
      `${file} in the timeline`,
      () =>
        lemon.window.state.selected?.events.find(
          (e) => e.detail.kind === "edit" && e.detail.via !== undefined && e.detail.path === file,
        ),
      30_000,
    );
    await lemon.window.painted();
    const renderedAt = Date.now();
    samples.push({
      id: found.id,
      seq: found.seq,
      eventAt: found.at,
      renderedAt,
      latencyMs: renderedAt - found.at,
    });
  }
  return samples;
}

async function latency(suite) {
  const { tests } = require(join(suite, "latency.test.js"));
  const results = [];
  // First: a scan right after E2 would find the 50 files that E2 removes at its end too.
  const all = [["files found after a command", () => foundAfterCommands(suite)], ...tests];
  for (const [name, body] of all) {
    const started = Date.now();
    try {
      const samples = await body();
      results.push({ name, ok: true, ms: Date.now() - started, ...(samples ? { samples } : {}) });
      console.log(`  ok   ${name} (${Date.now() - started} ms)`);
    } catch (error) {
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
      results.push({ name, ok: false, ms: Date.now() - started, error: text });
      console.log(`  FAIL ${name}\n${text}`);
    }
  }
  if (process.env.LEMON_MEASURE_OUT) {
    writeFileSync(process.env.LEMON_MEASURE_OUT, JSON.stringify({ results }));
  }
  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0)
    throw new Error(`${failed.length} failed: ${failed.map((r) => r.name).join("; ")}`);
}

exports.run = async function run() {
  const suite = process.env.LEMON_MEASURE_SUITE;
  if (!suite) throw new Error("LEMON_MEASURE_SUITE is not set");
  switch (process.env.LEMON_MEASURE_TASK) {
    case "latency":
      return latency(suite);
    case "kill-worker":
      return require(join(suite, "kill.test.js")).killWorker();
    case "kill-verify":
      return require(join(suite, "kill.test.js")).killVerify();
    default:
      throw new Error(`Unknown LEMON_MEASURE_TASK ${process.env.LEMON_MEASURE_TASK}`);
  }
};
