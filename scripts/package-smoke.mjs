#!/usr/bin/env node
// Builds the package for this operating system, unpacks the archive into a fresh folder whose
// path has a space and non-ASCII characters, and drives the unpacked app with its own host:
//   start, create a project from a template, correct it, quit, start again, still there,
//   open it in the window, rename a node by hand, quit, start again, still renamed.
//   node scripts/package-smoke.mjs                  build the release package, then check it
//   node scripts/package-smoke.mjs --debug          use the debug host build
//   node scripts/package-smoke.mjs --archive <file> check an archive that exists, build nothing
//   node scripts/package-smoke.mjs --keep           leave the unpacked folder for inspection
// Writes out/package-smoke-<os>.json and ends with "PACKAGE-SMOKE: PASS" or "PACKAGE-SMOKE: FAIL".
//
// The VSIX of the VS Code extension is checked first (docs/extension.md sections 24.1 and 27):
//   L7  vsce package runs through scripts/package-extension.mjs: exit 0 and the VSIX path
//   L1  the VSIX holds the host, the webview bundle, icons, README, CHANGELOG, the six language files
//       and prices.json; every other target is refused here as built on its own system
//   L4  the manifest read from the VSIX: no proposed API, engines.vscode ^1.95.0
//   L2  installed into a temporary VS Code profile: the extension activates and the window opens
//   node scripts/package-smoke.mjs --only=vsix           these four only
//   node scripts/package-smoke.mjs --only=app            the alpha app only
//   node scripts/package-smoke.mjs --only=vsix --vsix <file>   check a VSIX that exists, pack nothing
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { release, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { openVsix } from "./check-listing.mjs";
import { directCargoDependencies, directNpmDependencies, localPaths } from "./notices.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const system = windows ? "windows" : process.platform;
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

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
// A window needs a display. On Linux without one, run again under xvfb-run.
if (
  process.platform === "linux" &&
  !process.env.LEMON_SMOKE_XVFB &&
  !process.env.LEMON_E2E_HEADED
) {
  if (onPath("xvfb-run")) {
    const again = spawnSync(
      "xvfb-run",
      ["-a", process.execPath, fileURLToPath(import.meta.url), ...args],
      { stdio: "inherit", env: { ...process.env, LEMON_SMOKE_XVFB: "1" } },
    );
    process.exit(again.status ?? 1);
  } else if (!process.env.DISPLAY) {
    console.error("PACKAGE-SMOKE: FAIL (no display; install xvfb-run or set DISPLAY)");
    process.exit(1);
  }
}

const steps = [];
const report = {
  result: "FAIL",
  os: system,
  osRelease: release(),
  arch: process.arch,
  node: process.version,
  startedAt: new Date().toISOString(),
  steps,
};
function step(name, detail) {
  steps.push({ name, ...detail });
  console.log("ok   " + name + (detail ? " " + JSON.stringify(detail) : ""));
}
class Failure extends Error {}
function check(condition, message) {
  if (!condition) throw new Failure(message);
}
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

function processTable() {
  if (windows) {
    const run = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        // Without this the names come in the console code page and other characters are lost.
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
          // The program file too: it names its folder also when the command line does not (a
          // program started by a bare name). The host names its own: lemon-host start gives
          // serve the full path of its program.
          "Get-CimInstance Win32_Process | ForEach-Object { $_.ProcessId.ToString() + ' ' + $_.ExecutablePath + ' ' + $_.CommandLine }",
      ],
      // The list of a busy machine is larger than the megabyte that spawnSync keeps by default.
      { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
    );
    if (run.error || run.status !== 0) {
      throw new Failure(
        "The process list could not be read: " +
          String(run.error?.message ?? run.stderr ?? "").slice(0, 200),
      );
    }
    return (run.stdout || "").split(/\r?\n/);
  }
  return (spawnSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" }).stdout || "").split("\n");
}
/** Windows quotes a path with a space in a command line and does not tell case apart. */
const sameText = (text) => (windows ? text.replaceAll('"', "").toLowerCase() : text);
/** Processes whose command line names the folder of this run. */
function leftovers(folder) {
  return processTable()
    .map((line) => line.trim())
    .filter((line) => sameText(line).includes(sameText(folder)))
    .map((line) => ({ pid: Number(line.split(" ", 1)[0]), line: line.slice(0, 200), full: line }));
}
async function waitFor(what, test, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Failure("Timed out waiting for " + what);
    await delay(100);
  }
}

// ---- the VSIX of the extension (docs/extension.md sections 24.1 and 27: L1, L2, L4, L7) ------------
const NATIVE = process.platform + "-" + (process.arch === "arm64" ? "arm64" : "x64");
const ALL_TARGETS = [
  "linux-x64",
  "linux-arm64",
  "win32-x64",
  "win32-arm64",
  "darwin-x64",
  "darwin-arm64",
];
const only = args.find((a) => a.startsWith("--only="))?.slice(7);
if (only !== undefined && !["vsix", "app"].includes(only)) {
  console.error("PACKAGE-SMOKE: FAIL (--only is vsix or app)");
  process.exit(2);
}

/** A folder for one run, inside this repository (out/ is ignored) and with a short path: the sockets of VS Code need it. */
function scratchFolder(prefix) {
  const base = join(root, "out", "t");
  mkdirSync(base, { recursive: true });
  return realpathSync(mkdtempSync(join(base, prefix)));
}

/** The VS Code program for the window: LEMON_VSCODE, else the installed one, else a download. */
function installedVSCode() {
  if (process.env.LEMON_VSCODE) return process.env.LEMON_VSCODE;
  const candidates = [];
  if (process.platform === "linux")
    candidates.push("/usr/share/code/code", "/opt/visual-studio-code/code");
  if (process.platform === "darwin")
    candidates.push("/Applications/Visual Studio Code.app/Contents/MacOS/Electron");
  if (windows && process.env.LOCALAPPDATA)
    candidates.push(join(process.env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "Code.exe"));
  return candidates.find((c) => existsSync(c));
}

/** The command line tool of the installed VS Code, as [program, shell]. */
function codeCli() {
  if (process.env.LEMON_VSCODE_CLI) return [process.env.LEMON_VSCODE_CLI, windows];
  if (windows && process.env.LOCALAPPDATA) {
    const cmd = join(process.env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "bin", "code.cmd");
    if (existsSync(cmd)) return [cmd, true];
  }
  return ["code", windows];
}

/** The page of the runner extension: what the window must show once the VSIX is installed. */
const RUNNER = String.raw`"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const cp = require("child_process");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, test, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error("Timed out waiting for " + what);
    await sleep(100);
  }
}
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
function processLines() {
  if (process.platform === "win32") {
    return cp
      .execFileSync("powershell", ["-NoProfile", "-Command",
        "Get-CimInstance Win32_Process | ForEach-Object { $_.ProcessId.ToString() + ' ' + $_.ExecutablePath + ' ' + $_.CommandLine }"],
        { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 })
      .split(/\r?\n/);
  }
  return cp.execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" }).split("\n");
}
exports.run = async () => {
  const out = {};
  const ext = vscode.extensions.getExtension(process.env.LEMON_SMOKE_ID);
  if (!ext) throw new Error(process.env.LEMON_SMOKE_ID + " is not installed in the profile");
  const inside = fs.realpathSync(ext.extensionPath).startsWith(fs.realpathSync(process.env.LEMON_SMOKE_EXTDIR));
  if (!inside) throw new Error("The extension does not come from the temporary extensions folder: " + ext.extensionPath);
  await ext.activate();
  if (!ext.isActive) throw new Error("The extension did not activate.");
  out.version = ext.packageJSON.version;
  await vscode.commands.executeCommand("lemon.openSessionWindow");
  out.window = await until("the LEMON window", () => {
    for (const group of vscode.window.tabGroups.all)
      for (const tab of group.tabs)
        if (tab.input instanceof vscode.TabInputWebview && /lemon\.session$/.test(tab.input.viewType))
          return { viewType: tab.input.viewType, label: tab.label };
    return null;
  });
  const name = process.platform === "win32" ? "lemon-host.exe" : "lemon-host";
  const copy = path.join(process.env.LEMON_SMOKE_ROOT, "bin", name);
  const bundled = path.join(ext.extensionPath, "bin", process.env.LEMON_SMOKE_TARGET, name);
  await until("the host copy in the root", () => fs.existsSync(copy));
  out.hostSameAsBundled = sha(copy) === sha(bundled);
  out.hostSha256 = sha(bundled);
  out.hostProcess = await until("a running host", () =>
    processLines().find((line) => line.includes(process.env.LEMON_SMOKE_ROOT) && /lemon/.test(line)),
  );
  out.hostProcess = out.hostProcess.trim().slice(0, 200);
  fs.writeFileSync(process.env.LEMON_SMOKE_OUT, JSON.stringify(out));
};
`;

/**
 * Checks of the VSIX: L7 (vsce package runs, exit 0, prints the path), L1 (what the VSIX holds),
 * L4 (the manifest), L2 (installed into a temporary profile, the extension activates, the window opens).
 * Returns true when every check passed.
 */
async function vsixPhase() {
  const results = { L1: null, L2: null, L4: null, L7: null };
  const fail = (id, message) => {
    results[id] = { ok: false, message };
    console.log("FAIL " + id + " " + message);
  };
  const pass = (id, detail) => {
    results[id] = { ok: true, ...detail };
    console.log("ok   " + id + " " + JSON.stringify(detail));
  };
  let vsix = option("--vsix");
  const manifest = JSON.parse(readFileSync(join(root, "extension", "package.json"), "utf8"));
  const begun = Date.now();
  let model = null;
  try {
    // L7: vsce package, run through the packaging script.
    if (vsix) {
      vsix = resolve(vsix);
      results.L7 = { ok: true, skipped: "--vsix names a file that exists, nothing was packed" };
      console.log("--   L7 not run: checking " + vsix);
    } else {
      const run = spawnSync(
        process.execPath,
        [join(root, "scripts", "package-extension.mjs"), "--target", NATIVE],
        {
          cwd: root,
          encoding: "utf8",
          maxBuffer: 1 << 28,
        },
      );
      const printed = /^VSIX (.+)$/m.exec(run.stdout ?? "")?.[1]?.trim();
      if (run.status !== 0) {
        fail(
          "L7",
          "package-extension.mjs exited " +
            run.status +
            ": " +
            String(run.stderr || run.stdout)
              .trim()
              .split("\n")
              .slice(-6)
              .join(" | "),
        );
      } else if (!printed || !existsSync(resolve(root, printed))) {
        fail(
          "L7",
          "package-extension.mjs did not print the path of a VSIX that exists: " + printed,
        );
      } else {
        vsix = resolve(root, printed);
        pass("L7", { exit: 0, vsix: printed, ms: Date.now() - begun });
      }
    }
    if (vsix) model = openVsix(vsix);
  } catch (error) {
    fail("L7", String(error?.message ?? error));
  }

  // L1: each target is buildable here or says on which system it is built; the VSIX holds the parts.
  try {
    if (!model) throw new Failure("There is no VSIX to read.");
    const exe = windows ? ".exe" : "";
    const files = [...model.files.keys()];
    const lower = new Set(files.map((n) => n.toLowerCase()));
    const missing = [];
    const hostEntry = "extension/bin/" + NATIVE + "/lemon-host" + exe;
    const want = [
      hostEntry,
      "extension/media/webview.js",
      "extension/media/webview.css",
      "extension/media/codicons/codicon.css",
      "extension/media/codicons/codicon.ttf",
      "extension/media/icon.png",
      "extension/media/prices.json",
      "extension/readme.md",
      "extension/changelog.md",
      "extension/package.json",
      "extension/out/src/extension.js",
      ...[
        "package.nls.json",
        "package.nls.ko.json",
        "l10n/bundle.l10n.json",
        "l10n/bundle.l10n.ko.json",
        "l10n/webview.l10n.json",
        "l10n/webview.l10n.ko.json",
      ].map((f) => "extension/" + f),
    ];
    for (const name of want) if (!lower.has(name.toLowerCase())) missing.push(name);
    check(missing.length === 0, "The VSIX does not hold: " + missing.join(", "));
    const others = files.filter(
      (n) => /^extension\/bin\//.test(n) && !n.startsWith("extension/bin/" + NATIVE + "/"),
    );
    check(others.length === 0, "The VSIX holds a host of another target: " + others.join(", "));
    const host = model.files.get(hostEntry);
    const built = join(root, "target", "release", "lemon-host" + exe);
    if (!option("--vsix"))
      check(
        sha256(built) === createHash("sha256").update(host.read()).digest("hex"),
        "The packed host is not the release host that was built.",
      );
    if (!windows)
      check(
        host.mode !== null && (host.mode & 0o111) !== 0,
        "The packed host is not executable (mode " + host.mode?.toString(8) + ").",
      );
    check(
      host.size > 1_000_000,
      "The packed host is too small to be a release build: " + host.size + " bytes.",
    );
    check(model.platform === NATIVE, "The VSIX is for " + model.platform + ", not " + NATIVE + ".");
    // Every other target: only its own system builds it, and the script says so.
    const elsewhere = {};
    for (const target of ALL_TARGETS.filter((t) => t !== NATIVE)) {
      const probe = spawnSync(
        process.execPath,
        [join(root, "scripts", "package-extension.mjs"), "--target", target],
        {
          cwd: root,
          encoding: "utf8",
        },
      );
      const said = String(probe.stderr).trim();
      check(
        probe.status === 1 && said.includes("must be built on that system"),
        "Target " +
          target +
          " is not refused as built elsewhere: exit " +
          probe.status +
          " " +
          said.slice(0, 160),
      );
      elsewhere[target] = "built on that system";
    }
    pass("L1", { target: NATIVE, host: host.size, files: files.length, elsewhere });
  } catch (error) {
    fail("L1", String(error?.message ?? error));
  }

  // L4: the manifest read from the VSIX.
  try {
    if (!model) throw new Failure("There is no VSIX to read.");
    const m = model.manifest;
    check(
      m.enabledApiProposals === undefined,
      "The manifest enables proposed API: " + JSON.stringify(m.enabledApiProposals),
    );
    check(
      m.engines?.vscode === "^1.95.0",
      "engines.vscode is " + JSON.stringify(m.engines?.vscode) + ", not ^1.95.0.",
    );
    check(
      m.version === manifest.version && m.name === manifest.name,
      "The VSIX manifest is not the manifest of extension/package.json.",
    );
    const proposed = [...model.files]
      .filter(([n]) => /\.(js|json)$/.test(n) && n.startsWith("extension/out/"))
      .filter(([, f]) => /enabledApiProposals|vscode\.proposed\./.test(f.read().toString("utf8")));
    check(proposed.length === 0, "Proposed API is used in " + proposed.map(([n]) => n).join(", "));
    pass("L4", { engines: m.engines.vscode, proposed: 0 });
  } catch (error) {
    fail("L4", String(error?.message ?? error));
  }

  // L2: install into a temporary profile, activate, open the window.
  let top = null;
  try {
    if (!model) throw new Failure("There is no VSIX to install.");
    const vsCode = installedVSCode();
    top = scratchFolder("v-");
    const home = join(top, "h");
    const dirs = {
      ud: join(top, "ud"),
      ex: join(top, "ex"),
      root: join(top, "root"),
      dev: join(top, "dev"),
      ws: join(top, "ws"),
    };
    for (const dir of [home, join(dirs.ud, "User"), dirs.ex, dirs.dev, dirs.ws])
      mkdirSync(dir, { recursive: true });
    mkdirSync(dirs.root, { recursive: true, mode: 0o700 });
    chmodSync(dirs.root, 0o700);
    // Nothing of the real home folder is read: every folder the tools look in is a temporary one.
    const sandbox = {
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: join(home, ".codex-test"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_CACHE_HOME: join(home, ".cache"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      LEMON_EXTERNAL_PROVIDERS: "off",
    };
    const gitEnv = {
      ...process.env,
      ...sandbox,
      GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const git = (...a) =>
      spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...a], {
        cwd: dirs.ws,
        env: gitEnv,
        encoding: "utf8",
      });
    writeFileSync(join(dirs.ws, "README.md"), "# Smoke workspace\n");
    git("init", "--quiet", "--initial-branch=main");
    git("add", "README.md");
    git("commit", "--quiet", "-m", "Initial commit");
    writeFileSync(
      join(dirs.ud, "User", "settings.json"),
      JSON.stringify(
        {
          "security.workspace.trust.enabled": false,
          "telemetry.telemetryLevel": "off",
          "update.mode": "none",
          "extensions.autoUpdate": false,
          "extensions.autoCheckUpdates": false,
          "workbench.startupEditor": "none",
          "workbench.secondarySideBar.defaultVisibility": "hidden",
          "chat.disableAIFeatures": true,
          "git.autoRepositoryDetection": false,
          "lemon.root": dirs.root,
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(dirs.dev, "package.json"),
      JSON.stringify({
        name: "lemon-smoke-runner",
        version: "0.0.0",
        publisher: "lemon-smoke",
        engines: { vscode: "^1.95.0" },
      }),
    );
    writeFileSync(join(dirs.dev, "run.js"), RUNNER);

    const [cli, shell] = codeCli();
    const quote = (s) => (shell ? '"' + s + '"' : s);
    const install = spawnSync(
      quote(cli),
      [
        "--user-data-dir",
        quote(dirs.ud),
        "--extensions-dir",
        quote(dirs.ex),
        "--install-extension",
        quote(vsix),
        "--force",
      ],
      {
        shell,
        encoding: "utf8",
        env: { ...process.env, ...sandbox, ELECTRON_RUN_AS_NODE: undefined },
        timeout: 120000,
      },
    );
    check(
      install.status === 0,
      "code --install-extension exited " +
        install.status +
        ": " +
        String(install.stderr || install.stdout)
          .trim()
          .slice(-300),
    );
    const listed = spawnSync(
      quote(cli),
      [
        "--user-data-dir",
        quote(dirs.ud),
        "--extensions-dir",
        quote(dirs.ex),
        "--list-extensions",
        "--show-versions",
      ],
      {
        shell,
        encoding: "utf8",
        env: { ...process.env, ...sandbox, ELECTRON_RUN_AS_NODE: undefined },
        timeout: 60000,
      },
    );
    const id = manifest.publisher + "." + manifest.name;
    check(
      String(listed.stdout).includes(id + "@" + manifest.version),
      "The profile does not list " +
        id +
        "@" +
        manifest.version +
        ": " +
        listed.stdout +
        listed.stderr,
    );

    const { runTests } = await import("@vscode/test-electron");
    const resultFile = join(top, "result.json");
    const saved = { ...process.env };
    // The extension host and everything it starts inherit this environment.
    Object.assign(process.env, sandbox);
    delete process.env.WAYLAND_DISPLAY;
    delete process.env.ELECTRON_RUN_AS_NODE;
    const watchdog = setTimeout(() => {
      console.error("The VS Code window took more than 4 minutes. Stopping what it started.");
      for (const { pid } of leftovers(top)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Gone already.
        }
      }
    }, 240000);
    let ran = null;
    // VS Code is chatty: keep its last lines and show them only when the window fails.
    const lines = [];
    let pending = "";
    const capture = new Writable({
      write(chunk, _encoding, done) {
        pending += chunk.toString("utf8");
        const parts = pending.split("\n");
        pending = parts.pop() ?? "";
        lines.push(...parts);
        if (lines.length > 200) lines.splice(0, lines.length - 200);
        done();
      },
    });
    try {
      await runTests({
        stdout: capture,
        stderr: capture,
        ...(vsCode ? { vscodeExecutablePath: vsCode } : {}),
        extensionDevelopmentPath: dirs.dev,
        extensionTestsPath: join(dirs.dev, "run.js"),
        launchArgs: [
          dirs.ws,
          "--user-data-dir=" + dirs.ud,
          "--extensions-dir=" + dirs.ex,
          "--disable-gpu",
          ...(process.platform === "linux" ? ["--ozone-platform=x11"] : []),
          "--disable-telemetry",
          "--skip-welcome",
        ],
        extensionTestsEnv: {
          LEMON_EXTERNAL_PROVIDERS: "off",
          LEMON_SMOKE_ID: id,
          LEMON_SMOKE_EXTDIR: dirs.ex,
          LEMON_SMOKE_ROOT: dirs.root,
          LEMON_SMOKE_TARGET: NATIVE,
          LEMON_SMOKE_OUT: resultFile,
        },
      });
      ran = JSON.parse(readFileSync(resultFile, "utf8"));
    } catch (error) {
      console.error(lines.slice(-60).join("\n"));
      throw error;
    } finally {
      clearTimeout(watchdog);
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
    check(
      ran.hostSameAsBundled === true,
      "The host copy in the root differs from the packed host.",
    );
    await delay(1000);
    const left = leftovers(top);
    for (const { pid } of left) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Gone already.
      }
    }
    if (left.length > 0) await delay(1500);
    const stuck = leftovers(top);
    check(
      stuck.length === 0,
      "Processes of the window are still running: " + stuck.map((p) => p.line).join(" | "),
    );
    pass("L2", {
      installed: id + "@" + ran.version,
      window: ran.window,
      hostSha256: ran.hostSha256,
      hostProcess: ran.hostProcess,
      endedBy:
        left.length > 0
          ? "stopped " + left.length + " leftover process(es)"
          : "VS Code quit by itself",
    });
  } catch (error) {
    fail("L2", String(error?.message ?? error));
  } finally {
    if (top) {
      for (const { pid } of leftovers(top)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Gone already.
        }
      }
      rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    }
  }
  const ok = Object.values(results).every((r) => r?.ok);
  for (const id of ["L1", "L2", "L4", "L7"])
    console.log(id + " " + (results[id]?.ok ? "PASS" : "FAIL"));
  mkdirSync(join(root, "out"), { recursive: true });
  writeFileSync(
    join(root, "out", "package-smoke-vsix-" + system + ".json"),
    JSON.stringify(
      { result: ok ? "PASS" : "FAIL", os: system, arch: process.arch, vsix: vsix ?? null, results },
      null,
      2,
    ) + "\n",
  );
  return ok;
}
let vsixOk = true;
if (only !== "app") vsixOk = await vsixPhase();
if (only === "vsix") {
  console.log(
    "PACKAGE-SMOKE: " + (vsixOk ? "PASS" : "FAIL") + " vsix " + system + " " + process.arch,
  );
  process.exit(vsixOk ? 0 : 1);
}

let box = null;
let running = null;
try {
  // ---- the archive --------------------------------------------------------------------------
  let archive = option("--archive");
  if (archive) {
    archive = resolve(archive);
  } else {
    const build = spawnSync(
      process.execPath,
      [join(root, "scripts", "package.mjs"), ...(flag("--debug") ? ["--debug"] : [])],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 1 << 28 },
    );
    const last = (build.stdout || "").trim().split(/\r?\n/).at(-1) ?? "";
    check(build.status === 0 && last.startsWith("PACKAGE: "), "The package was not built.");
    archive = resolve(root, last.split(" ")[1]);
  }
  check(existsSync(archive), "The archive does not exist: " + basename(archive));
  const digest = sha256(archive);
  const stated = readFileSync(archive + ".sha256", "utf8")
    .trim()
    .split(/\s+/)[0];
  check(stated === digest, "The .sha256 file does not match the archive.");
  step("archive", { file: basename(archive), sha256: digest });
  report.archive = basename(archive);
  report.sha256 = digest;

  // ---- a clean place with a space and non-ASCII characters in its path ----------------------
  const top = mkdtempSync(join(process.env.LEMON_TEST_TEMP || tmpdir(), "lemon-smoke-"));
  box = { top, dir: join(top, "LEMON 설치 é") };
  // The data folder is inside the profile folder the app sees, as on a real computer.
  box.home = join(box.dir, "home");
  box.data = join(box.home, "LEMON data");
  box.tmp = join(box.dir, "tmp");
  box.app = join(box.dir, "app");
  for (const folder of [box.home, box.tmp, box.app]) mkdirSync(folder, { recursive: true });
  const tar = windows
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";
  // The folder is the working directory, not an argument: tar.exe of Windows reads its arguments
  // in the console code page and cannot change to a folder with other characters in its name.
  const unpack = spawnSync(tar, [windows ? "-xf" : "-xzf", archive], {
    cwd: box.app,
    encoding: "utf8",
    windowsHide: true,
  });
  check(unpack.status === 0, "The archive could not be unpacked: " + (unpack.stderr || "").trim());
  const [name] = readdirSync(box.app);
  const stage = join(box.app, name);
  const manifest = JSON.parse(readFileSync(join(stage, "lemon-build.json"), "utf8"));
  for (const [file, expected] of Object.entries(manifest.sha256)) {
    check(
      sha256(join(stage, file)) === expected,
      "A packaged file differs from the manifest: " + file,
    );
  }
  const start = join(stage, manifest.start);
  check(existsSync(start), "The start program is missing: " + manifest.start);
  check(existsSync(join(stage, "INSTALL.md")), "INSTALL.md is missing from the package.");
  // THIRD-PARTY-NOTICES.txt names every direct dependency (the lists are read from the files now),
  // holds no path of this computer, and sits in the manifest with its SHA-256 (checked above).
  check(existsSync(join(stage, "THIRD-PARTY-NOTICES.txt")), "THIRD-PARTY-NOTICES.txt is missing.");
  check(
    "THIRD-PARTY-NOTICES.txt" in manifest.sha256,
    "THIRD-PARTY-NOTICES.txt is not listed in lemon-build.json.",
  );
  const notices = readFileSync(join(stage, "THIRD-PARTY-NOTICES.txt"), "utf8");
  const unnamed = [
    ...directNpmDependencies(root).map((dependency) => ["[npm] " + dependency + " ", dependency]),
    ...directCargoDependencies(root).map((crate) => ["[crate] " + crate + " ", crate]),
  ].filter(([heading]) => !notices.includes(heading));
  check(
    unnamed.length === 0,
    "THIRD-PARTY-NOTICES.txt does not name: " + unnamed.map(([, name]) => name).join(", "),
  );
  const leaks = localPaths(notices, root);
  check(leaks.length === 0, "THIRD-PARTY-NOTICES.txt holds a path of this computer.");
  check(!notices.includes("\r"), "THIRD-PARTY-NOTICES.txt has CR characters.");
  // Electron's own notices travel in the same folder.
  for (const file of ["LICENSE", "LICENSES.chromium.html"]) {
    check(existsSync(join(stage, file)), file + " of Electron is missing from the package.");
  }
  step("notices", { bytes: Buffer.byteLength(notices) });
  step("unpacked", {
    commit: manifest.commit,
    modified: manifest.modified,
    version: manifest.version,
    electron: manifest.electron,
    hostBuild: manifest.hostBuild,
    files: manifest.files,
    bytes: manifest.bytes,
  });
  Object.assign(report, {
    commit: manifest.commit,
    modified: manifest.modified,
    version: manifest.version,
  });

  // ---- the app ------------------------------------------------------------------------------
  const { _electron } = await import("playwright");
  const base = { ...process.env };
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "LEMON_OS_SANDBOX",
    "LEMON_HOST_BIN",
    "WAYLAND_DISPLAY",
  ]) {
    delete base[key];
  }
  const isolated = windows
    ? {
        USERPROFILE: box.home,
        APPDATA: join(box.home, "AppData", "Roaming"),
        LOCALAPPDATA: join(box.home, "AppData", "Local"),
        TEMP: box.tmp,
        TMP: box.tmp,
      }
    : {
        HOME: box.home,
        XDG_CONFIG_HOME: join(box.home, ".config"),
        XDG_CACHE_HOME: join(box.home, ".cache"),
        XDG_DATA_HOME: join(box.home, ".local", "share"),
        TMPDIR: box.tmp,
        ELECTRON_OZONE_PLATFORM_HINT: "x11",
      };
  if (windows)
    for (const key of ["APPDATA", "LOCALAPPDATA"]) mkdirSync(isolated[key], { recursive: true });
  const launch = async () => {
    const app = await _electron.launch({
      executablePath: start,
      // The package decides about the process sandbox itself (the Linux launcher probes it).
      chromiumSandbox: true,
      args: process.platform === "linux" ? ["--ozone-platform=x11"] : [],
      cwd: box.tmp,
      timeout: 60000,
      env: { ...base, ...isolated, LEMON_DATA_DIR: box.data },
    });
    const child = app.process();
    const page = await app.firstWindow({ timeout: 60000 });
    await page.waitForFunction(
      () => document.querySelector("footer.statusbar")?.textContent?.includes("Connected"),
      undefined,
      { timeout: 60000 },
    );
    return { app, child, page };
  };
  const call = async (page, method, params = {}) => {
    const reply = await page.evaluate(([m, p]) => window.lemon.call(m, p), [method, params]);
    check(reply && reply.ok, method + " was refused: " + JSON.stringify(reply?.error ?? reply));
    return reply.result;
  };
  const quit = async (run) => {
    const gone = new Promise((done) => run.child.once("exit", done));
    await run.app.close().catch(() => {});
    await Promise.race([gone, delay(20000)]);
    check(run.child.exitCode !== null || run.child.signalCode !== null, "The app did not quit.");
    await waitFor("the app's processes to end", () => leftovers(box.top).length === 0);
  };
  const summary = (state) => ({
    revision: state.blueprint.revision,
    originals: state.evaluation.originals,
    groups: state.evaluation.groups.length,
    collisions: state.evaluation.collisions,
    passed: state.evaluation.checks.filter((c) => c.passed).length,
    checks: state.evaluation.checks.length,
  });

  const begun = Date.now();
  running = await launch();
  const info = await running.page.evaluate(() => window.lemon.info);
  const hello = await call(running.page, "hello");
  check(hello.protocol === 1 && hello.remote === false, "hello is not from the local host.");
  check(info.version === manifest.version, "The app reports another version than the package.");
  const fromPackage = sameText(join(stage, "resources", "bin"));
  const hostsNow = leftovers(box.top).filter((p) => /lemon-host/i.test(p.full));
  check(
    hostsNow.some((p) => sameText(p.full).includes(fromPackage)),
    "The host does not run from the package: " +
      (hostsNow.map((p) => p.full.replace(/^\d+\s+/, "").slice(0, 160)).join(" || ") ||
        "no host process found"),
  );
  step("started", {
    ms: Date.now() - begun,
    osSandbox: info.osSandbox,
    platform: info.platform,
    hostOs: hello.os,
    hostVersion: hello.version,
  });
  report.osSandbox = info.osSandbox;

  check(
    (await call(running.page, "project.list")).projects.length === 0,
    "The data folder is not empty.",
  );
  const created = await call(running.page, "project.create", {
    template: "frame-lab",
    name: "Package smoke",
    goal: "",
  });
  const project = created.blueprint.id;
  const before = summary(created);
  const resolver = created.blueprint.nodes.find((n) => n.kind === "resolver");
  check(resolver, "The template has no resolver.");
  const { proposal } = await call(running.page, "project.propose", { project, focus: resolver.id });
  const impact = await call(running.page, "project.impact", { project, proposal });
  const untouched = summary(await call(running.page, "project.open", { project }));
  check(JSON.stringify(untouched) === JSON.stringify(before), "A preview changed the project.");
  await call(running.page, "project.edit", {
    project,
    base: created.blueprint.revision,
    change: "smoke-" + Date.now().toString(36),
    instruction: false,
    focus: resolver.id,
    edit: {
      op: "setValue",
      node: proposal.node,
      field: proposal.field,
      value: proposal.value,
      kind: "decision",
      reason: proposal.reason,
    },
  });
  const after = summary(await call(running.page, "project.open", { project }));
  check(before.passed < before.checks, "The template starts with every check passing.");
  check(after.passed === after.checks, "The correction did not make every check pass.");
  check(after.originals === before.originals, "The originals changed.");
  check(after.revision === before.revision + 1, "The edit is not exactly one revision.");
  step("corrected", {
    before,
    previewPassed: impact.after.checks.filter((c) => c.passed).length,
    after,
  });
  Object.assign(report, { before, after });

  await quit(running);
  running = null;
  step("quit", { leftovers: 0 });

  running = await launch();
  const listed = (await call(running.page, "project.list")).projects;
  check(
    listed.length === 1 && listed[0].id === project,
    "The project is not listed after a restart.",
  );
  check(listed[0].problem === null, "The project is reported as damaged after a restart.");
  const again = summary(await call(running.page, "project.open", { project }));
  check(JSON.stringify(again) === JSON.stringify(after), "The project differs after a restart.");
  const history = (await call(running.page, "project.history", { project, limit: 10 })).changes;
  check(history.length >= 1, "The history is empty after a restart.");
  step("restarted", { project: again, changes: history.length });

  // ---- a direct edit in the window, as a person makes it ------------------------------------
  const page = running.page;
  await page
    .getByRole("list", { name: "Projects" })
    .getByRole("button", { name: "Package smoke" })
    .click();
  await page.locator(".blueprint-canvas .react-flow__viewport").waitFor({ timeout: 20000 });
  const shown = await page.locator(".react-flow__node").count();
  check(shown === created.blueprint.nodes.length, "The window does not draw every node: " + shown);
  const wasTitle = resolver.title;
  const newTitle = "Smoke Resolver 2";
  await page
    .getByRole("group", { name: wasTitle + ", resolver" })
    .locator(".bc-heading strong")
    .click();
  const inspector = page.getByRole("tabpanel", { name: "Inspector" });
  await inspector.getByRole("heading", { name: wasTitle }).waitFor({ timeout: 10000 });
  const field = inspector.getByRole("textbox", { name: "Title" });
  await field.fill(newTitle);
  await field.press("Enter");
  await page.getByRole("group", { name: newTitle + ", resolver" }).waitFor({ timeout: 10000 });
  const edited = await waitFor("the rename to be stored", async () => {
    const state = await call(page, "project.open", { project });
    return state.blueprint.revision === after.revision + 1 ? state : null;
  });
  const renamed = edited.blueprint.nodes.find((n) => n.id === resolver.id);
  check(renamed && renamed.title === newTitle, "The rename is not in the stored project.");
  check(
    JSON.stringify({ ...summary(edited), revision: 0 }) ===
      JSON.stringify({ ...after, revision: 0 }),
    "A rename changed the results.",
  );
  step("edited in the window", {
    node: resolver.id,
    from: wasTitle,
    to: newTitle,
    revision: edited.blueprint.revision,
  });
  await quit(running);
  running = null;

  running = await launch();
  const kept = await call(running.page, "project.open", { project });
  check(
    kept.blueprint.revision === edited.blueprint.revision,
    "The revision differs after the second restart.",
  );
  check(
    kept.blueprint.nodes.find((n) => n.id === resolver.id)?.title === newTitle,
    "The rename did not survive a restart.",
  );
  const changes = (await call(running.page, "project.history", { project, limit: 10 })).changes;
  check(changes.length === history.length + 1, "The history did not grow by exactly one change.");
  step("restarted again", {
    revision: kept.blueprint.revision,
    title: newTitle,
    changes: changes.length,
  });
  await quit(running);
  running = null;

  const outside = readdirSync(box.dir).filter((entry) => !["home", "tmp", "app"].includes(entry));
  check(outside.length === 0, "Unexpected entries beside the app: " + outside.join(", "));
  step("clean", { leftovers: leftovers(box.top).length });
  report.result = "PASS";
} catch (error) {
  report.error = error instanceof Failure ? error.message : String(error?.stack ?? error);
  console.error("FAIL " + report.error);
} finally {
  if (running) {
    await running.app.close().catch(() => {});
    await delay(1500);
  }
  if (box) {
    for (const { pid } of leftovers(box.top)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    if (flag("--keep")) console.log("kept " + box.top);
    else rmSync(box.top, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}
report.endedAt = new Date().toISOString();
mkdirSync(join(root, "out"), { recursive: true });
const file = join(root, "out", "package-smoke-" + system + ".json");
writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
console.log(
  "PACKAGE-SMOKE: " +
    report.result +
    " " +
    (report.archive ?? "") +
    " " +
    (report.sha256 ?? "") +
    " commit " +
    (report.commit ?? "") +
    " " +
    system +
    " " +
    process.arch,
);
process.exit(report.result === "PASS" && vsixOk ? 0 : 1);
