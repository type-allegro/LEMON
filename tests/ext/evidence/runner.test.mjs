// The evidence runner in stand-in mode (docs/extension.md section 0): the claude scenario from the
// packed VSIX in a temporary VS Code, with the stand-in agents, LEMON_EXTERNAL_PROVIDERS=off and a
// temporary HOME. It must pass, write every file of the scenario under the out folder (here a
// folder of the worktree's test-results), take no blank frame, and leave no process behind.
// It needs out/lemon-vscode-<version>-<target>.vsix (node scripts/package-extension.mjs), an
// installed VS Code and, on Linux, xvfb-run.
//   node --test --test-concurrency=1 tests/ext/evidence/runner.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..", "..");
const runner = join(repo, "tests", "ext", "evidence.mjs");

/** Runs the runner and resolves its exit code and output. */
function evidence(args, env) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [runner, ...args], {
      cwd: repo,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (b) => (output += b));
    child.stderr.on("data", (b) => (output += b));
    child.on("close", (code) => resolvePromise({ code, output }));
  });
}

/** The spread of a picture's pixels: about 0 for a blank (one-colour) frame. */
function spread(png) {
  return Number(
    execFileSync("identify", ["-format", "%[fx:standard_deviation]", png], {
      encoding: "utf8",
    }).trim(),
  );
}

test(
  "the claude scenario passes in stand-in mode and writes its section 0 files",
  { timeout: 30 * 60_000 },
  async () => {
    const base = join(repo, "test-results", "evidence-runner-test");
    mkdirSync(base, { recursive: true });
    const out = mkdtempSync(join(base, "out-"));
    const env = { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" };
    delete env.LEMON_EVIDENCE_KEEP;
    const { code, output } = await evidence(["--scenario=claude", "--out", out], env);
    const tail = output.split("\n").slice(-40).join("\n");
    assert.equal(code, 0, `the runner exited ${code}:\n${tail}`);
    assert.match(output, /== claude: passed/);
    assert.doesNotMatch(output, /MISSING /, tail);
    const run = /^Evidence run (\S+)/m.exec(output)?.[1];
    assert.ok(run, "the runner names its run folder");
    // Every file the summary lists is under the out folder, and no frame is blank.
    const wrote = [...output.matchAll(/^ {3}wrote (\S+)$/gm)].map((m) => m[1]);
    for (const rel of [
      "B02/window-claude.png",
      "B02/latency.json",
      "B03/claude-driven.md",
      "B04/claude.md",
      "B08/claude.png",
      "B09/claude-code.md",
      "B17/usage.png",
      "B11/live.png",
      "B12/changes.png",
      "B12/claude.md",
      "B13/impact.png",
      "B16/risk.png",
      "B19/confidence.png",
      "B19/claude.md",
      "B20/terminal.png",
      "B21/commit-driven.md",
      "B21/commit-driven.png",
      "B22/fixes.png",
      "B24/claude.md",
    ]) {
      assert.ok(wrote.includes(rel), `the summary lists ${rel}`);
    }
    const frames = wrote.filter((rel) => rel.startsWith("B07/frames/"));
    assert.ok(frames.length >= 60, `B07 has ${frames.length} frames, not 60`);
    for (const rel of wrote) {
      const file = join(out, rel);
      assert.ok(existsSync(file) && statSync(file).size > 0, `${rel} is written`);
      if (rel.endsWith(".png")) assert.ok(spread(file) > 0.02, `${rel} is a blank frame`);
    }
    // Nothing of the run is left: no process, and (without LEMON_EVIDENCE_KEEP) no run folder.
    // pgrep without a shell: it never lists itself, and it exits 1 when nothing matches.
    let left = "";
    try {
      left = execFileSync("pgrep", ["-af", "--", run], { encoding: "utf8" }).trim();
    } catch (error) {
      if (error.status !== 1) throw error;
    }
    assert.equal(left, "", `processes of the run are left:\n${left}`);
    assert.ok(!existsSync(run), `the run folder ${run} is removed`);
    assert.ok(readdirSync(out).length > 0);
    rmSync(out, { recursive: true, force: true });
  },
);
