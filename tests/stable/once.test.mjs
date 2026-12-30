// Runs once.e2e.mjs, the tests with the real window, on a screen of its own: under `xvfb-run`, so that no
// window comes to the person who works on this computer. Windows and macOS have no such screen: there
// they come up for the moments of their tests. The window is built before
// (`node scripts/verify.mjs` does it): `npx vite build` and `npx tsc -p desktop`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ensureHost } from "./support.mjs";
import { onScreen } from "./system.mjs";

ensureHost();

test("there is one window and one host, however they are called", async (t) => {
  for (const file of ["dist/app/desktop/main.js", "dist/ui/index.html"])
    assert.ok(
      existsSync(fileURLToPath(new URL(`../../${file}`, import.meta.url))),
      `Build ${file}`,
    );
  const tests = fileURLToPath(new URL("once.e2e.mjs", import.meta.url));
  // Without the variables by which a test runner knows that it is the child of another one.
  const { NODE_TEST_CONTEXT, WAYLAND_DISPLAY, ...env } = process.env;
  const run = onScreen(process.execPath, ["--test", "--test-reporter=tap", tests]);
  const child = spawn(...run, { env, stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  let out = "";
  child.stdout.on("data", (data) => (out += data));
  const code = await new Promise((done, failed) => {
    child.once("error", failed);
    child.once("close", done);
  });
  for (const [line] of out.matchAll(/^(?:not )?ok .*$/gm)) t.diagnostic(line);
  assert.equal(code, 0, out);
});
