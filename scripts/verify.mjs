#!/usr/bin/env node
// One command for every check.
//   node scripts/verify.mjs --fast   format, types, lint and unit tests
//   node scripts/verify.mjs          the above, then builds, integration, app, package and measure checks
//   node scripts/verify.mjs --only=<group>
// The first line printed is the commit checked (HEAD), so a saved log names what it verified.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { screens, summary } from "./verify/screens.mjs";

const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
console.log(head.status === 0 ? head.stdout.trim() : "HEAD unknown");
const fast = process.argv.includes("--fast");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
const env = { ...process.env };
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
const cargoBin = join(homedir(), ".cargo", "bin");
if (existsSync(cargoBin)) env[pathKey] = cargoBin + delimiter + (env[pathKey] ?? "");
const has = (dir, pattern) => existsSync(dir) && readdirSync(dir).some((f) => pattern.test(f));
const desktop = has("desktop", /\.cts$/);
const extension = existsSync("extension/package.json");
const sdk = existsSync("sdk/tsconfig.json");
// The language files of the extension are build products (docs/extension.md section 6.13): every
// group that compiles, tests, runs or packs the extension builds them first.
const l10n = extension && existsSync("scripts/build-l10n.mjs");

// The e2e suites of the extension save and audit their screens only when LEMON_EXT_SHOTS names a
// folder; without it the scene suites do nothing. This run gives them one of its own (or takes the
// caller's), and a finding of an audit fails the step. macOS has no way to save the window.
const EXT_E2E = "node tests/ext/vscode.mjs";
const ownShots = join("out", "verify-shots");
const shots = process.platform === "darwin" ? undefined : resolve(env.LEMON_EXT_SHOTS || ownShots);

/**
 * Reads the audits the suites saved since `since`; returns whether screens were audited and none has a
 * finding. A screen without a page of LEMON is counted apart: nothing in it was audited.
 */
function screensHold(since) {
  if (!shots) {
    console.log("LEFT OUT: the scene suites and the audit of the screens (not possible on macOS).");
    return true;
  }
  const seen = screens(shots, since);
  for (const { file, finding } of seen.findings)
    console.log("AUDIT " + file + ": " + JSON.stringify(finding));
  console.log(summary(seen, shots));
  return seen.audited > 0 && seen.findings.length === 0;
}

const steps = [
  ["format", "npx prettier --check ."],
  ["format", "cargo fmt --all -- --check"],
  existsSync("scripts/check-names.mjs") && ["format", "node scripts/check-names.mjs"],
  existsSync("scripts/check-contract.mjs") && ["format", "node scripts/check-contract.mjs"],
  existsSync("scripts/check-contract.mjs") && [
    "format",
    "node scripts/check-contract.mjs --self-test",
  ],
  existsSync("scripts/check-l10n.mjs") && ["format", "node scripts/check-l10n.mjs"],
  existsSync("scripts/check-l10n.mjs") && ["format", "node scripts/check-l10n.mjs --self-test"],
  l10n && [
    ["types", "unit", "build", "integration", "e2e", "package"],
    "node scripts/build-l10n.mjs",
  ],
  ["types", "npx tsc --noEmit"],
  desktop && ["types", "npx tsc --noEmit -p desktop"],
  extension && ["types", "npx tsc --noEmit -p extension"],
  extension && ["types", "npx tsc --noEmit -p extension/webview"],
  sdk && ["types", "npx tsc --noEmit -p sdk"],
  ["lint", "cargo clippy --locked --all-targets -- -D warnings"],
  // The SDK carries a copy of the shared wire types (docs/extension.md section 22.2): a change of
  // one without the other fails here, before anything is built.
  sdk && existsSync("scripts/package-sdk.mjs") && ["lint", "node scripts/package-sdk.mjs --check"],
  ["unit", "cargo test --locked"],
  ["unit", "npx vitest run --passWithNoTests"],
  // The e2e suites run the debug lemon-host and the built alpha app, so --only=e2e builds them too.
  !fast && [["build", "e2e"], "cargo build --locked -p lemon-host"],
  !fast && existsSync("index.html") && [["build", "e2e"], "npx vite build"],
  !fast && desktop && [["build", "e2e"], "npx tsc -p desktop"],
  !fast && extension && ["build", "npx tsc -p extension/tsconfig.build.json"],
  // The e2e suites screenshot the webview pages, so --only=e2e builds the bundle too.
  !fast &&
    extension && [["build", "e2e"], "npx vite build --config extension/webview/vite.config.ts"],
  !fast &&
    has("tests", /\.test\.mjs$/) && [
      "integration",
      'node --test --test-concurrency=1 "tests/*.test.mjs"',
    ],
  // The tests of the evidence runner install the release VSIX of out/, so it is built first.
  !fast && extension && ["integration", "node scripts/package-extension.mjs"],
  !fast &&
    has("tests/ext", /\.test\.mjs$/) && [
      "integration",
      'node --test --test-concurrency=1 "tests/ext/*.test.mjs" "tests/ext/evidence/*.test.mjs" "tests/ext/demo/*.test.mjs"',
    ],
  // O8: the packed SDK imported from ESM and CommonJS and connected to a real host.
  !fast &&
    existsSync("sdk/test/real.test.mjs") && [
      "integration",
      "node --test --test-concurrency=1 sdk/test/real.test.mjs",
    ],
  !fast && existsSync("tests/e2e/run.mjs") && ["e2e", "node tests/e2e/run.mjs"],
  !fast && existsSync("tests/ext/vscode.mjs") && ["e2e", EXT_E2E],
  !fast && existsSync("scripts/package-smoke.mjs") && ["package", "node scripts/package-smoke.mjs"],
  // L5 and L6: the listing fields and the screenshots of section 24.2; L8: the SDK pack.
  !fast && existsSync("scripts/check-listing.mjs") && ["package", "node scripts/check-listing.mjs"],
  !fast &&
    sdk &&
    existsSync("scripts/package-sdk.mjs") && ["package", "node scripts/package-sdk.mjs"],
  // The VSIX carries the language files and the codicon font (section 24.1).
  !fast && extension && ["package", "npx vite build --config extension/webview/vite.config.ts"],
  !fast && extension && ["package", "node scripts/check-l10n.mjs --vsix"],
  // The numbers of docs/extension.md section 25 on a release build (section 26.3).
  !fast &&
    existsSync("scripts/measure-ext.mjs") && ["measure", "node scripts/measure-ext.mjs --check"],
]
  .filter(Boolean)
  // A step of several groups runs once, under the first of them that is selected.
  .map(([groups, command]) => {
    const list = Array.isArray(groups) ? groups : [groups];
    return [only ? list.find((g) => g === only) : list[0], command];
  })
  .filter(([group]) => group !== undefined);

const results = [];
let blocked = false;
for (const [group, command] of steps) {
  if (blocked && group !== "build") {
    results.push([group, command, "skipped", 0]);
    continue;
  }
  const started = Date.now();
  console.log("\n== " + group + ": " + command);
  const saves = command === EXT_E2E;
  if (saves && !env.LEMON_EXT_SHOTS) rmSync(ownShots, { recursive: true, force: true });
  const run = spawnSync(command, {
    shell: true,
    stdio: "inherit",
    env: saves && shots ? { ...env, LEMON_EXT_SHOTS: shots } : env,
  });
  let code = run.status ?? 1;
  if (saves && !screensHold(started)) code ||= 1;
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
