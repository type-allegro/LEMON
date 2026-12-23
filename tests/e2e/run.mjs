#!/usr/bin/env node
// The single entry for the app tests. node scripts/verify.mjs runs it after the builds.
// On Linux it re-executes itself under xvfb-run -a when that exists and LEMON_E2E_HEADED is not
// set, forces the X11 backend, and decides the sandbox mode once with a user namespace probe.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
process.chdir(root);

function onPath(name) {
  return (process.env.PATH ?? "").split(delimiter).some((folder) => {
    try {
      accessSync(join(folder, name), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

if (
  process.platform === "linux" &&
  !process.env.LEMON_E2E_HEADED &&
  !process.env.LEMON_E2E_XVFB &&
  onPath("xvfb-run")
) {
  const again = spawnSync(
    "xvfb-run",
    ["-a", process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    { stdio: "inherit", env: { ...process.env, LEMON_E2E_XVFB: "1" } },
  );
  process.exit(again.status ?? 1);
}

const exe = process.platform === "win32" ? "lemon-host.exe" : "lemon-host";
const needed = [
  ["dist/desktop/main.cjs", "the Electron main program (npx tsc -p desktop)"],
  ["dist/desktop/preload.cjs", "the preload program (npx tsc -p desktop)"],
  ["dist/ui/index.html", "the renderer (npx vite build)"],
  [
    process.env.LEMON_TEST_HOST || join("target", "debug", exe),
    "the host (cargo build -p lemon-host)",
  ],
];
const missing = needed.filter(([path]) => !existsSync(resolve(root, path)));
if (missing.length) {
  for (const [path, what] of missing) console.error("e2e: missing " + path + ", " + what);
  console.error("e2e: FAIL (build first)");
  process.exit(1);
}
if (process.platform === "linux" && !process.env.DISPLAY) {
  console.error("e2e: FAIL (no display; install xvfb-run or set DISPLAY)");
  process.exit(1);
}

let sandbox = "on";
if (process.platform === "linux") {
  const probe = spawnSync("unshare", ["--user", "--map-root-user", "true"], { stdio: "ignore" });
  if (probe.status !== 0) sandbox = "off";
}
const mode =
  sandbox === "off"
    ? "OS sandbox OFF (user namespaces unavailable; app gets --no-sandbox and LEMON_OS_SANDBOX=off)"
    : "OS sandbox ON";
const display =
  process.platform === "linux"
    ? process.env.LEMON_E2E_XVFB
      ? "xvfb-run, X11"
      : "headed, X11"
    : process.platform;
console.log("e2e: " + mode + "; display: " + display);

const files = readdirSync(here)
  .filter((name) => name.endsWith(".e2e.mjs"))
  .sort()
  .map((name) => join("tests", "e2e", name));
if (!files.length) {
  console.error("e2e: FAIL (no tests/e2e/*.e2e.mjs)");
  process.exit(1);
}

// The processes of the two programs under test that exist before the run are not ours.
const helper = await import("./app.mjs");
const programs = [helper.electronPath, helper.hostBinary];
const running = () => programs.flatMap((program) => helper.runningProgram(program));
const before = new Set(running().map((p) => p.pid));

const run = spawnSync(
  process.execPath,
  ["--test", "--test-concurrency=1", "--test-timeout=120000", ...files],
  { stdio: "inherit", env: { ...process.env, LEMON_E2E_SANDBOX: sandbox } },
);
let code = run.status ?? 1;

// No Electron process and no host of this checkout may be left. Helpers need a moment to end.
let left = [];
for (let attempt = 0; attempt < 20; attempt++) {
  left = running().filter((p) => !before.has(p.pid));
  if (!left.length) break;
  await delay(500);
}
if (left.length) {
  for (const { pid, line } of left) {
    console.error("e2e: left behind " + pid + " " + line.slice(0, 160));
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone since the list was read.
    }
  }
  code = 1;
}
console.log("e2e: " + (code === 0 ? "PASS" : "FAIL") + "; " + mode);
process.exit(code);
