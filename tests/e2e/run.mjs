#!/usr/bin/env node
// The single entry for the tests of the window. node scripts/verify.mjs runs it after the builds.
// On Linux it re-executes itself under xvfb-run -a when that exists and LEMON_E2E_HEADED is not
// set, forces the X11 backend, and decides the sandbox mode once with a user namespace probe.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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

const helper = await import("./app.mjs");
const { end, processes } = await import("../win/processes.mjs");
const needed = process.env.LEMONADE_TEST_APP
  ? [[helper.program, "the packaged program (node scripts/package.mjs)"]]
  : [
      ["dist/app/desktop/main.js", "the main process (npx tsc -p desktop)"],
      ["dist/app/desktop/preload.cjs", "the preload script (npx tsc -p desktop)"],
      ["dist/ui/index.html", "the page (npx vite build)"],
      [helper.hostBinary, "the host (cargo build -p lemonade-host)"],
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
    ? "OS sandbox OFF (user namespaces unavailable; app gets --no-sandbox and LEMONADE_OS_SANDBOX=off)"
    : "OS sandbox ON";
const display =
  process.platform === "linux"
    ? process.env.LEMON_E2E_XVFB
      ? "xvfb-run, X11"
      : "headed, X11"
    : process.platform;
console.log("e2e: " + mode + "; display: " + display);

// An argument names the files to run by a part of their name.
const wanted = process.argv.slice(2);
const files = readdirSync(here)
  .filter((name) => name.endsWith(".e2e.mjs"))
  .filter((name) => !wanted.length || wanted.some((part) => name.includes(part)))
  .sort()
  .map((name) => join("tests", "e2e", name));
if (!files.length) {
  console.error("e2e: FAIL (no tests/e2e/*.e2e.mjs)");
  process.exit(1);
}

// The processes of the two programs under test that exist before the run are not ours.
const running = () => helper.programs.flatMap((program) => helper.runningProgram(program));
const before = new Set(running().map((p) => p.pid));
// The folder of every test of this run has it in its name.
const mark = "-" + randomUUID().slice(0, 4);

const run = spawnSync(
  process.execPath,
  ["--test", "--test-concurrency=1", "--test-timeout=120000", ...files],
  { stdio: "inherit", env: { ...process.env, LEMON_E2E_SANDBOX: sandbox, LEMON_E2E_RUN: mark } },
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
  // Another run of this checkout, or the person, can have started one of the same programs meanwhile:
  // only what names a folder of this run is ended, and a window whose helper does.
  const all = await processes();
  const names = ({ command }) => command.includes("lemon-e2e" + mark + "-");
  const isOurs = (one) =>
    names(one) || all.some((p) => names(p) && p.parent === one.pid && p.made >= one.made);
  for (const { pid, line } of left) {
    const one = all.find((p) => p.pid === pid);
    const ours = one !== undefined && isOurs(one);
    const what = ours ? "" : " (nothing says that it is of this run, so it is not ended)";
    console.error("e2e: left behind " + pid + " " + line.slice(0, 160) + what);
    if (ours) await end(one.process);
  }
  code = 1;
}
console.log("e2e: " + (code === 0 ? "PASS" : "FAIL") + "; " + mode);
process.exit(code);
