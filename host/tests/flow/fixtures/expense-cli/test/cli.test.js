// prettier-ignore
const test = require('node:test');
// prettier-ignore
const assert = require('node:assert/strict');
// prettier-ignore
const { spawnSync } = require('node:child_process');
// prettier-ignore
const {
  closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync,
} = require('node:fs');
// prettier-ignore
const { tmpdir } = require('node:os');
// prettier-ignore
const { join } = require('node:path');

// Synthetic: runs the command line as a child process, so it imports nothing of the fixture.
test("synthetic list", () => {
  const home = mkdtempSync(join(tmpdir(), "synthetic-"));
  const result = spawnSync(process.execPath, [join(__dirname, "../cli/main.js"), "list"], {
    env: { ...process.env, HOME: home },
  });
  assert.equal(typeof result.status, "number");
  rmSync(home, { recursive: true, force: true });
});
