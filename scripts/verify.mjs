#!/usr/bin/env node
// One command for every check.
//   node scripts/verify.mjs --fast   format, types, lint and unit tests
//   node scripts/verify.mjs          the above, then builds, integration, window and package checks
//   node scripts/verify.mjs --only=<group>
// The first line printed is the commit checked (HEAD), so a saved log names what it verified.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
console.log(head.status === 0 ? head.stdout.trim() : "HEAD unknown");
const fast = process.argv.includes("--fast");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
const env = { ...process.env };
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
const cargoBin = join(homedir(), ".cargo", "bin");
if (existsSync(cargoBin)) env[pathKey] = cargoBin + delimiter + (env[pathKey] ?? "");
// LEMON keeps its records in no folder that a link leads to, and the tests put theirs into the
// temporary folder. macOS names that one through its link /var, so the checks get the name behind it.
const temporary = process.platform === "win32" ? tmpdir() : realpathSync(tmpdir());
if (temporary !== tmpdir()) env.TMPDIR = temporary;

const tests = (files) => "node --test --test-concurrency=1 " + files;
/** Group or groups, command. A step of several groups runs once, under the first one selected. */
const quick = [
  ["format", "npx prettier --check ."],
  ["format", "cargo fmt --all -- --check"],
  ["format", "node scripts/check-names.mjs"],
  ["format", "node scripts/check-contract.mjs"],
  ["format", "node scripts/check-contract.mjs --self-test"],
  ["format", "node scripts/check-l10n.mjs"],
  ["format", "node scripts/check-l10n.mjs --self-test"],
  ["format", "node scripts/check-removed.mjs"],
  ["format", "node scripts/check-removed.mjs --self-test"],
  ["types", "npx tsc --noEmit"],
  ["types", "npx tsc --noEmit -p desktop"],
  ["types", "npx tsc --noEmit -p sdk"],
  ["types", "npx tsc --noEmit -p tests/ui"],
  ["lint", "cargo clippy --locked --all-targets -- -D warnings"],
  // The SDK carries a copy of the wire types: a change of one without the other fails here.
  ["lint", "node scripts/package-sdk.mjs --check"],
  // Every test program runs, also after one of them failed: one run names all that fails.
  ["unit", "cargo test --locked --no-fail-fast"],
  ["unit", "npx vitest run"],
];
const slow = [
  [["build", "integration", "e2e"], "cargo build --locked -p lemonade-host"],
  [["build", "ui", "e2e"], "npx vite build"],
  [["build", "e2e"], "npx tsc -p desktop"],
  ["integration", tests('"tests/*.test.mjs"')],
  ["integration", tests('"tests/ext/*.test.mjs"')],
  ["integration", tests('"tests/app/*.test.mjs"')],
  ["integration", tests('"tests/connect/*.test.mjs"')],
  // What only a real Windows shows. Elsewhere these say why they have nothing to run.
  ["integration", tests('"tests/win/*.test.mjs"')],
  ["integration", tests("sdk/test/real.test.mjs")],
  // The claims of the engine, tried from outside: kills, hostile input, failed writes, sample names.
  ["integration", tests('"tests/audit/*.audit.mjs"')],
  // The screens in Chromium, with made-up answers of the host.
  ["ui", tests('"tests/ui/**/*.test.mjs"')],
  ["e2e", "node tests/e2e/run.mjs"],
  ["e2e", tests('"tests/stable/*.test.mjs"')],
  // The tool that takes the pictures of the program beside its drafts.
  ["e2e", tests('"tests/gallery/*.test.mjs"')],
  ["package", "node scripts/package-smoke.mjs"],
  ["package", "node scripts/package-sdk.mjs"],
  // The packages as they are given out: built, installed, replaced and removed.
  ["package", "node scripts/package/check.mjs"],
];
const steps = [...quick, ...(fast ? [] : slow)]
  .map(([groups, command]) => {
    const list = [groups].flat();
    return [only ? list.find((group) => group === only) : list[0], command];
  })
  .filter(([group]) => group !== undefined);
if (steps.length === 0) {
  console.error("verify: no step of the group " + only);
  process.exit(1);
}

const results = [];
let blocked = false;
for (const [group, command] of steps) {
  if (blocked && group !== "build") {
    results.push([group, command, "skipped", 0]);
    continue;
  }
  const started = Date.now();
  console.log("\n== " + group + ": " + command);
  const code = spawnSync(command, { shell: true, stdio: "inherit", env }).status ?? 1;
  if (code !== 0 && group === "build") blocked = true;
  results.push([group, command, code, (Date.now() - started) / 1000]);
}
console.log("\nLEMON verify" + (fast ? " (fast)" : "") + (only ? " (" + only + ")" : ""));
for (const [group, command, code, seconds] of results) {
  console.log(
    String(code).padStart(7) +
      "  " +
      seconds.toFixed(1).padStart(6) +
      "s  " +
      group.padEnd(12) +
      command,
  );
}
const failed = results.filter((r) => r[2] !== 0);
console.log(failed.length ? "VERIFY: FAIL (" + failed.length + ")" : "VERIFY: PASS");
process.exit(failed.length ? 1 : 0);
