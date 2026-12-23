#!/usr/bin/env node
// Runs the extension in a real VS Code (docs/extension.md section 27.1). Five suites, one after the
// other, each in a VS Code, a temporary folder and a time limit of its own:
//   stand-in  lemon.hostPath is tests/ext/fake-host.mjs, a stand-in for `lemon-host client` that
//             answers from tests/ext/fixtures and logs every request.
//   real      lemon.hostPath is the debug `lemon-host`; the test starts `lemon-host serve` and feeds a
//             synthetic Claude Code session through `lemon-host record` (tests/ext/real).
//   runs      the setup of real, for the Runs of two stand-in agents (RN19, RN20 and the run-* screens):
//             their time is the work of the agents and the 10 s without a message that ends it.
//   kill      the setup of real, for N5: its harness starts, kills and restarts windows of its own.
//   subfolder the setup of real, with the window on app/, one folder of the repository (section 12.5).
//   node tests/ext/vscode.mjs                    all five (on Linux: xvfb-run -a node tests/ext/vscode.mjs)
//   node tests/ext/vscode.mjs --suite=real       some of them, by name: --suite=real,kill
//   LEMON_EXT_SHOTS=<folder> node tests/ext/vscode.mjs --readme-shots
//                                                all of them and the scene suites, then the README screenshots of
//                                                extension/media/screenshots from the frames in <folder>
//                                                (tests/ext/support/shots.mjs; section 24.2)
//
// VS Code: LEMON_VSCODE, else the installed binary (on Windows %LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe,
// else the Code.exe beside the code.cmd found on PATH), else a build downloaded by @vscode/test-electron.
// Each suite writes everything into its own temporary folder: user data, extensions, a synthetic git
// workspace and the journal root. LEMON_EXT_SHOTS=<folder> saves screenshots of the suites there.
// LEMON_EXT_LOG=<file> appends every line VS Code printed to that file.
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";
import { runTests } from "@vscode/test-electron";
// Points HOME, USERPROFILE and CODEX_HOME at a temporary folder for both suites, so that the
// extension's first run never reads the real Codex or Cursor files (docs/extension.md section 10).
import "./support/index.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const extension = join(repo, "extension");

// No test of ours may call a model.
process.env.LEMON_EXTERNAL_PROVIDERS = "off";

// The suites that only save screens, six looks each: `looks` the session window as the mockups draw
// it (extension/test/suite/looks.test.ts), the scene suites (scenes-*.test.ts) the screens and states
// that no mockup draws. They need LEMON_EXT_SHOTS, which scripts/verify.mjs sets except on macOS:
// without it they do nothing, so a plain run starts only the plain suites. Each is its own VS Code
// run with its own watchdog.
const SCENE_SUITES = [
  "looks",
  "scenes-session",
  "scenes-tabs",
  "scenes-states",
  "scenes-narrow",
  "scenes-down",
  "scenes-remote",
];
// What a run without LEMON_EXT_SHOTS starts.
const PLAIN_SUITES = ["stand-in", "real", "runs", "kill", "subfolder"];
const SUITES = [...PLAIN_SUITES, ...SCENE_SUITES];
const wanted = process.argv
  .find((a) => a.startsWith("--suite="))
  ?.slice("--suite=".length)
  .split(",");
const unknown = wanted?.find((name) => !SUITES.includes(name));
if (unknown !== undefined) {
  console.error(`Unknown suite "${unknown}". Use one or more of: ${SUITES.join(", ")}.`);
  process.exit(2);
}
const selected = wanted
  ? SUITES.filter((name) => wanted.includes(name))
  : process.env.LEMON_EXT_SHOTS
    ? SUITES
    : PLAIN_SUITES;
const readmeShots = process.argv.includes("--readme-shots");
if (readmeShots && !process.env.LEMON_EXT_SHOTS) {
  console.error("--readme-shots needs LEMON_EXT_SHOTS=<folder> for the frames of the suites.");
  process.exit(2);
}

// A display is needed on Linux. Run under xvfb-run unless the caller already did.
if (
  process.platform === "linux" &&
  process.env.LEMON_EXT_XVFB !== "1" &&
  !process.env.XAUTHORITY?.includes("xvfb-run") &&
  spawnSync("xvfb-run", ["--help"], { stdio: "ignore" }).status === 0
) {
  const again = spawnSync(
    "xvfb-run",
    ["-a", "-s", "-screen 0 1600x1000x24", process.execPath, ...process.argv.slice(1)],
    {
      stdio: "inherit",
      env: { ...process.env, LEMON_EXT_XVFB: "1" },
    },
  );
  process.exit(again.status ?? 1);
}

/** The Code.exe beside the code.cmd that is on PATH (`<install>/bin/code.cmd`), or null. */
function codeBesideCommand() {
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  for (const dir of (process.env[key] ?? "").split(delimiter).filter(Boolean)) {
    if (!existsSync(join(dir, "code.cmd"))) continue;
    const exe = join(dir, "..", "Code.exe");
    if (existsSync(exe)) return resolve(exe);
  }
  return null;
}

function installedVSCode() {
  const candidates = [];
  if (process.env.LEMON_VSCODE) return process.env.LEMON_VSCODE;
  if (process.platform === "linux")
    candidates.push("/usr/share/code/code", "/opt/visual-studio-code/code");
  if (process.platform === "darwin") {
    candidates.push("/Applications/Visual Studio Code.app/Contents/MacOS/Electron");
  }
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    candidates.push(join(process.env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "Code.exe"));
  }
  const found = candidates.find((c) => existsSync(c));
  if (found || process.platform !== "win32") return found;
  return codeBesideCommand() ?? undefined;
}

/**
 * The processes whose command line mentions the temporary folder `tmp` by its unique name, as
 * `{ pid, command }`: the Code.exe processes of a window started with its user data folder,
 * `lemon-host` and the helpers they started. Never this process or its parent.
 */
function leftOverOf(tmp) {
  let found = [];
  if (process.platform === "win32") {
    // The needle travels in the environment: the helper's own command line must not contain it.
    const script =
      "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and " +
      "$_.CommandLine.IndexOf($env:LEMON_NEEDLE, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | " +
      "ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine -replace '[\\r\\n]+', ' ')\" }";
    const text =
      spawnSync(
        "powershell.exe",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
        {
          encoding: "utf8",
          windowsHide: true,
          env: { ...process.env, LEMON_NEEDLE: basename(tmp) },
        },
      ).stdout ?? "";
    found = text.split("\n").map((line) => {
      const tab = line.indexOf("\t");
      return { pid: Number(line.slice(0, tab)), command: line.slice(tab + 1).trim() };
    });
  } else {
    const text = spawnSync("ps", ["-A", "-o", "pid=", "-o", "args="], { encoding: "utf8" }).stdout;
    found = (text ?? "")
      .split("\n")
      .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
      .filter((match) => match && match[2].includes(tmp))
      .map((match) => ({ pid: Number(match[1]), command: match[2] }));
  }
  return found.filter(
    ({ pid }) => Number.isInteger(pid) && pid > 0 && pid !== process.pid && pid !== process.ppid,
  );
}

/**
 * A `lemon-host serve` (or `lemon serve`, the same program): a host serves until it is told to
 * stop, so one still serving a root of a finished suite was started there and never stopped.
 */
const SERVE = /(?:^|[\\/"\s])lemon(?:-host)?(?:\.exe)?"?\s+serve(?:\s|$)/i;

/** Stops the processes, and on Windows what they started. `force` kills at once. */
function stopProcesses(pids, force) {
  for (const pid of pids) {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      continue;
    }
    try {
      process.kill(pid, force ? "SIGKILL" : "SIGTERM");
    } catch {}
  }
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { stdio: "pipe", ...options });
}

// 1. Compile the extension and its in-VS Code suites, and always rebuild the webview bundle: a stale
// extension/media/webview.js once made every screenshot show an old or blank page.
const tsc = join(repo, "node_modules", "typescript", "bin", "tsc");
const build = spawnSync(process.execPath, [tsc, "-p", join(extension, "tsconfig.build.json")], {
  cwd: repo,
  stdio: "inherit",
});
if (build.status !== 0) {
  console.error("The extension did not compile.");
  process.exit(1);
}
{
  const vite = join(repo, "node_modules", "vite", "bin", "vite.js");
  const bundle = spawnSync(
    process.execPath,
    [vite, "build", "--config", join(extension, "webview", "vite.config.ts")],
    { cwd: repo, stdio: "inherit" },
  );
  if (bundle.status !== 0) {
    console.error("The webview bundle did not build.");
    process.exit(1);
  }
}

const SETTINGS = {
  "security.workspace.trust.enabled": false,
  "telemetry.telemetryLevel": "off",
  "update.mode": "none",
  "extensions.autoUpdate": false,
  "extensions.autoCheckUpdates": false,
  "workbench.startupEditor": "none",
  "workbench.tips.enabled": false,
  "editor.minimap.enabled": false,
  "git.autoRepositoryDetection": false,
};

/** The stand-in suite: a fake `lemon-host client` that asks for `serve` first (exit code 5). */
async function prepareStandIn({ tmp, root, gitEnv }) {
  const workspace = join(tmp, "ws", "shop-api");
  mkdirSync(workspace, { recursive: true });
  const git = (...args) =>
    run("git", ["-c", "user.name=Mina", "-c", "user.email=mina@example.invalid", ...args], {
      cwd: workspace,
      env: gitEnv,
    });
  mkdirSync(join(workspace, "src"), { recursive: true });
  mkdirSync(join(workspace, "node_modules", "pkg"), { recursive: true });
  writeFileSync(
    join(workspace, "src", "retry.ts"),
    [
      "// Retry helper of a synthetic project.",
      "",
      "export interface RetryOptions {",
      "  limit: number;",
      "  backoffMs: number;",
      "}",
      "",
      "export const defaults: RetryOptions = { limit: 3, backoffMs: 150 };",
      "",
      "export function sleep(ms: number): Promise<void> {",
      "  return new Promise((resolve) => setTimeout(resolve, ms));",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(join(workspace, "README.md"), "# Shop API\n");
  writeFileSync(join(workspace, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
  git("init", "--quiet", "--initial-branch=main");
  git("add", "src/retry.ts", "README.md");
  git("commit", "--quiet", "-m", "Initial commit");
  writeFileSync(join(root, "fake-needs-serve"), "1\n");
  return {
    workspace,
    settings: { "lemon.hostPath": join(here, "fake-host.mjs") },
    env: {},
    async stop() {},
  };
}

/**
 * The real suite, and every suite with its setup: the debug `lemon-host`, started here with `serve`,
 * and a synthetic git workspace.
 */
async function prepareReal({ tmp, root, gitEnv }) {
  // tests/host.mjs finds the debug host relative to the working folder.
  process.chdir(repo);
  const { ensureHost } = await import("./support/index.mjs");
  const { makeWorkspace } = await import("./real/workspace.mjs");
  const { serve } = await import("../host.mjs");
  const { standInAgents } = await import("./support/standin.mjs");
  const hostBinary = ensureHost();
  // Driven sessions in this suite use the stand-in agents of section 7.9: the host finds them
  // through LEMON_AGENT_BIN_DIR, and the tests write their scenarios under LEMON_TEST_STANDIN.
  const agents = standInAgents();
  const workspace = makeWorkspace(join(tmp, "ws"), gitEnv);
  // The fixture's commit: a scene that shows the project's files puts the workspace back to it
  // (extension/test/suite/hostRoot.ts `resetWorkspace`).
  const workspaceBase = run("git", ["rev-parse", "HEAD"], { cwd: workspace, env: gitEnv })
    .toString()
    .trim();
  // `lemon-host serve` refuses a journal root that others can enter.
  chmodSync(root, 0o700);
  let host;
  try {
    host = await serve(root, undefined, agents.env);
  } catch (error) {
    rmSync(agents.dir, { recursive: true, force: true });
    throw error;
  }
  console.log(`Host: ${hostBinary} (serving ${root})`);
  return {
    workspace,
    settings: {
      "lemon.hostPath": hostBinary,
      // VS Code opens its own Chat in the Secondary Side Bar on a new profile. That pane is not an
      // editor group and not LEMON's; keep it out of the window the suite looks at.
      "workbench.secondarySideBar.defaultVisibility": "hidden",
      "chat.disableAIFeatures": true,
    },
    env: {
      LEMON_TEST_HOST_BIN: hostBinary,
      LEMON_TEST_STANDIN: agents.dir,
      LEMON_TEST_WORKSPACE_BASE: workspaceBase,
      ...(process.env.LEMON_EXT_SHOTS
        ? { LEMON_TEST_SHOTS: resolve(process.env.LEMON_EXT_SHOTS) }
        : {}),
    },
    async stop() {
      await host.stop();
      rmSync(agents.dir, { recursive: true, force: true });
    },
  };
}

/**
 * The subfolder suite: the setup of real, with a package app/ that uses lib/ beside it, both
 * committed, and the window opened on app/.
 */
async function prepareSubfolder(run) {
  const setup = await prepareReal(run);
  const files = {
    "app/package.json": '{ "name": "shop-app", "private": true, "main": "src/main.ts" }\n',
    "app/src/main.ts": [
      'import { money } from "../../lib/format";',
      'import { total } from "./total";',
      "",
      "console.log(money(total([1, 2])));",
      "",
    ].join("\n"),
    "app/src/total.ts": [
      "export function total(prices: number[]): number {",
      "  return prices.reduce((sum, price) => sum + price, 0);",
      "}",
      "",
    ].join("\n"),
    "lib/format.ts": [
      "export function money(amount: number): string {",
      "  return String(amount);",
      "}",
      "",
    ].join("\n"),
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(setup.workspace, name)), { recursive: true });
    writeFileSync(join(setup.workspace, name), text);
  }
  const git = (...args) => execFileSync("git", args, { cwd: setup.workspace, env: run.gitEnv });
  git("add", "app", "lib");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Add app");
  return { ...setup, workspace: join(setup.workspace, "app") };
}

const PREPARE = {
  ...Object.fromEntries(SUITES.map((name) => [name, prepareReal])),
  "stand-in": prepareStandIn,
  subfolder: prepareSubfolder,
};

/** Run one suite in VS Code. Resolves with the exit code. */
async function execute(name) {
  const tmp = realpathSync(
    mkdtempSync(join(tmpdir(), `lemon-ext-${name === "stand-in" ? "stub" : "real"}-`)),
  );
  const userData = join(tmp, "ud");
  const extensions = join(tmp, "ex");
  const root = join(tmp, "root");
  for (const dir of [userData, extensions, join(userData, "User")]) {
    mkdirSync(dir, { recursive: true });
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  // VS Code makes folders of its own in the temporary folder (vscode-ah-*, vscode-git-*), and so
  // does the code of the suites. They go inside this run's folder and leave with it.
  const vscodeTmp = join(tmp, "tmp");
  mkdirSync(vscodeTmp, { recursive: true });
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };

  // VS Code is chatty. Show the lines of the suite live and the whole log only when the run fails.
  const logFile = process.env.LEMON_EXT_LOG ? resolve(process.env.LEMON_EXT_LOG) : null;
  if (logFile) appendFileSync(logFile, `\n== VS Code suite: ${name}\n`);
  const log = [];
  let pending = "";
  const SUITE_LINE = /^\s{2,}(ok|FAIL|\d+ passed)\b|^\s+activation took|^Exit code/;
  const capture = new Writable({
    write(chunk, _encoding, done) {
      pending += chunk.toString("utf8");
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (logFile) appendFileSync(logFile, line + "\n");
        log.push(line);
        if (log.length > 2000) log.shift();
        if (SUITE_LINE.test(line)) console.log(line);
      }
      done();
    },
  });
  // Whatever of ours is still running holds the temporary folder.
  const leftOver = () => leftOverOf(tmp);

  console.log(`\n== VS Code suite: ${name}`);
  let setup = null;
  let code = 1;
  let watchdog = null;
  try {
    setup = await PREPARE[name]({ tmp, root, gitEnv });
    writeFileSync(
      join(userData, "User", "settings.json"),
      JSON.stringify({ ...SETTINGS, "lemon.root": root, ...setup.settings }, null, 2),
    );
    // Screenshots wait for each rendered frame in three themes and two languages: allow 12 minutes.
    const minutes = process.env.LEMON_EXT_SHOTS ? 12 : 4;
    watchdog = setTimeout(() => {
      console.error(
        `The VS Code test took more than ${minutes} minutes. Stopping what it started.`,
      );
      stopProcesses(
        leftOver().map((p) => p.pid),
        true,
      );
    }, minutes * 60_000);
    const vscodeExecutablePath = installedVSCode();
    console.log(
      vscodeExecutablePath ? `VS Code: ${vscodeExecutablePath}` : "VS Code: downloading a build",
    );
    // On a Wayland desktop VS Code would open its window there, not on the Xvfb display: use X11.
    if (process.platform === "linux") delete process.env.WAYLAND_DISPLAY;
    await runTests({
      ...(vscodeExecutablePath ? { vscodeExecutablePath } : {}),
      stdout: capture,
      stderr: capture,
      extensionDevelopmentPath: extension,
      extensionTestsPath: join(extension, "out", "test", "suite", "index.js"),
      launchArgs: [
        setup.workspace,
        `--user-data-dir=${userData}`,
        `--extensions-dir=${extensions}`,
        "--disable-gpu",
        ...(process.platform === "linux" ? ["--ozone-platform=x11"] : []),
        "--disable-telemetry",
        "--skip-welcome",
      ],
      extensionTestsEnv: {
        TMPDIR: vscodeTmp,
        TEMP: vscodeTmp,
        TMP: vscodeTmp,
        LEMON_EXTERNAL_PROVIDERS: "off",
        LEMON_TEST_SUITE: name,
        LEMON_TEST_ROOT: root,
        LEMON_TEST_WORKSPACE: setup.workspace,
        ...setup.env,
      },
    });
    code = 0;
  } catch (error) {
    console.error(log.slice(-300).join("\n"));
    console.error(
      `VS Code test (${name}) failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    if (watchdog) clearTimeout(watchdog);
    await setup?.stop().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 500));
    const stragglers = leftOver();
    // The run's own host was stopped just above: a host still serving a root of this run was
    // started by the suite, or by LEMON in it, and outlived it. The run fails; it is stopped below.
    const hosts = stragglers.filter((p) => SERVE.test(p.command));
    if (hosts.length > 0) {
      console.error(
        `The ${name} suite left ${hosts.length} lemon-host serve process(es) running:\n  ` +
          hosts.map((p) => `${p.pid} ${p.command}`).join("\n  "),
      );
      code = 1;
    }
    if (stragglers.length > 0) {
      console.log(`Stopping ${stragglers.length} process(es) the ${name} suite left running.`);
      stopProcesses(
        stragglers.map((p) => p.pid),
        false,
      );
      await new Promise((r) => setTimeout(r, 1000));
      const stuck = leftOver();
      if (stuck.length > 0) {
        console.error(`Still running after the stop: ${stuck.map((p) => p.pid).join(", ")}`);
        code = 1;
      }
    }
    if (process.env.LEMON_KEEP_TMP) console.log(`Kept ${tmp}`);
    else rmSync(tmp, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
  return code;
}

/**
 * One line on the screenshots of this run: how many were saved with the audit of their webviews
 * (<shot>.audit.json, extension/test/suite/shots.ts) and how many findings those audits hold.
 */
function shotSummary(folder, since) {
  const audits = existsSync(folder)
    ? readdirSync(folder).filter(
        (f) => f.endsWith(".audit.json") && statSync(join(folder, f)).mtimeMs >= since,
      )
    : [];
  let findings = 0;
  for (const file of audits) {
    const record = JSON.parse(readFileSync(join(folder, file), "utf8"));
    for (const webview of record.webviews ?? []) findings += webview.findings?.length ?? 0;
  }
  console.log(
    `Shots: ${audits.length} saved and audited in ${folder}, ${findings} audit findings.`,
  );
}

const started = Date.now();
let failed = 0;
for (const name of selected) {
  if ((await execute(name)) !== 0) failed += 1;
}
if (process.env.LEMON_EXT_SHOTS) shotSummary(resolve(process.env.LEMON_EXT_SHOTS), started);
if (readmeShots) {
  const { curateReadmeShots } = await import("./support/shots.mjs");
  const result = curateReadmeShots(
    resolve(process.env.LEMON_EXT_SHOTS),
    join(extension, "media", "screenshots"),
  );
  for (const line of result.taken) console.log("README screenshot " + line);
  for (const line of result.missing) console.log("README screenshot NOT TAKEN: " + line);
  for (const line of result.refused) console.log("README screenshot REFUSED: " + line);
  if (result.refused.length > 0) failed += 1;
}
console.log(
  failed === 0
    ? `\nVS Code suites passed: ${selected.join(", ")}.`
    : `\n${failed} of ${selected.length} VS Code suites failed.`,
);
process.exit(failed === 0 ? 0 : 1);
