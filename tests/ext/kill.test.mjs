// Integration tests of no event lost when the host is killed (docs/extension.md section 25: N6).
// The real binary, synthetic data and the stand-in agent of section 7.9 only: every host runs with
// LEMON_EXTERNAL_PROVIDERS=off and HOME, CODEX_HOME and CLAUDE_CONFIG_DIR are temporary folders
// (support). A stand-in driven Claude Code session writes its transcript; `lemon-host serve` is
// killed with SIGKILL (taskkill /F on Windows) while 500 spool files are pending; after the restart
// every hook event is in the journal once and every transcript line written while the host was down
// has been read from the stored offset. The same code measures N6 in scripts/measure-ext.mjs.
import "../../scripts/measure-ext/prelude.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureHost } from "./support/index.mjs";
import { SPOOL_FILES, killHost } from "../../scripts/measure-ext/kill-host.mjs";

ensureHost();

function check(result) {
  const detail = JSON.stringify(result, null, 1);
  assert.equal(result.hookEvents.expected, SPOOL_FILES);
  assert.equal(result.hookEvents.lost, 0, `a hook event is lost: ${detail}`);
  assert.equal(result.hookEvents.duplicated, 0, `a hook event is stored twice: ${detail}`);
  assert.equal(result.hookEvents.found, SPOOL_FILES, detail);
  assert.equal(result.transcript.lost, 0, `a transcript line is lost: ${detail}`);
  assert.equal(result.transcript.duplicated, 0, `a transcript line is stored twice: ${detail}`);
  assert.equal(result.transcript.found, result.transcript.linesExpected, detail);
  assert.equal(result.spoolBad, 0, detail);
  assert.equal(result.transcript.readFromStoredOffset, true, detail);
  assert.ok(result.transcript.linesWrittenWhileHostDown > 0);
  assert.equal(result.pass, true, detail);
}

test("N6 the host is killed with 500 spool files pending: 500 hook events once each, the transcript read from the stored offset", async (t) => {
  const result = await killHost(t, { mode: "frozen" });
  check(result);
  // Linux and macOS stop the host first, so that all 500 files are pending at the kill.
  if (process.platform !== "win32") assert.equal(result.pendingAtKill, SPOOL_FILES);
  else assert.ok(result.pendingAtKill > 0);
});

test("N6 the host is killed while it ingests 500 spool files: nothing lost, nothing stored twice", async (t) => {
  const result = await killHost(t, { mode: "midway" });
  check(result);
  assert.ok(result.pendingAtKill > 0 && result.pendingAtKill < SPOOL_FILES, JSON.stringify(result));
});
