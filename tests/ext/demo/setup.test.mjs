// The extension in the profile of the demo is the VSIX's own, file by file, and the only LEMON there
// (setup.mjs).
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensureExtension, isSameBuild } from "./setup.mjs";

test("an installed build that differs in the host alone is another build", (t) => {
  const run = mkdtempSync(join(tmpdir(), "lemon-demo-test-"));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  const packed = join(run, "packed");
  const installed = join(run, "installed");
  mkdirSync(join(packed, "bin"), { recursive: true });
  mkdirSync(join(packed, "out", "src"), { recursive: true });
  writeFileSync(join(packed, "package.json"), "{}");
  writeFileSync(join(packed, "out", "src", "extension.js"), "same");
  writeFileSync(join(packed, "bin", "lemon-host"), "new");
  assert.equal(isSameBuild(packed, installed), false, "nothing is installed");

  cpSync(packed, installed, { recursive: true });
  // What VS Code writes itself.
  writeFileSync(join(installed, "package.json"), '{"__metadata":{}}');
  writeFileSync(join(installed, ".vsixmanifest"), "");
  assert.equal(isSameBuild(packed, installed), true);

  writeFileSync(join(installed, "bin", "lemon-host"), "old");
  assert.equal(isSameBuild(packed, installed), false);
});

test("LEMON under its former ID in the profile is named before anything is installed", (t) => {
  const run = mkdtempSync(join(tmpdir(), "lemon-demo-test-"));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  const cli = join(run, "code");
  const log = join(run, "log");
  writeFileSync(
    cli,
    `#!/bin/sh\necho "$@" >> '${log}'\necho ms-python.python@1.0.0\necho lemon-dev.lemon-vscode@0.1.0\n`,
    { mode: 0o755 },
  );
  const where = { userData: run, extensions: run, profile: "LEMON Demo", env: process.env };
  assert.throws(
    () => ensureExtension(cli, where, { version: "0.2.0", path: "/none.vsix" }, false),
    /has lemon-dev\.lemon-vscode@0\.1\.0 too, .* --uninstall-extension lemon-dev\.lemon-vscode/,
  );
  assert.doesNotMatch(readFileSync(log, "utf8"), /--install-extension/);
});
