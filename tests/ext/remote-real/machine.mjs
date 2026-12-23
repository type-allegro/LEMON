// What both machines of tests/ext/remote-real.mjs need: a VS Code of its own with the packed
// extension, a synthetic repository, the stand-in agents of docs/extension.md section 7.9, and the
// processes of one run folder. Plain Node without dependencies: the desktop gets a copy of it.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export const windows = process.platform === "win32";
export const target = process.platform + "-" + (process.arch === "arm64" ? "arm64" : "x64");
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const hashOf = (file) => (existsSync(file) ? sha256(readFileSync(file)) : "absent");

// --------------------------------------------------------------------------------- VS Code

/** The installed VS Code: LEMON_VSCODE, else the usual places. */
export function installedVSCode() {
  if (process.env.LEMON_VSCODE) return process.env.LEMON_VSCODE;
  const candidates = windows
    ? [
        join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "Code.exe"),
        join(process.env.ProgramFiles ?? "", "Microsoft VS Code", "Code.exe"),
      ]
    : ["/usr/share/code/code", "/opt/visual-studio-code/code"];
  return candidates.find((candidate) => existsSync(candidate));
}

/** Installs the VSIX into this run's own extensions folder. Returns the extension's folder. */
export function installExtension({ vscode, vsix, userData, extensions, env, id }) {
  const args = [
    "--extensions-dir",
    extensions,
    "--user-data-dir",
    userData,
    "--install-extension",
    vsix,
    "--force",
  ];
  if (windows) {
    // A .cmd file needs a shell; every argument is quoted, as VS Code's folder has spaces.
    const cli = join(dirname(vscode), "bin", "code.cmd");
    const line = [cli, ...args].map((part) => '"' + part + '"').join(" ");
    execFileSync(line, { env, stdio: "pipe", shell: true, windowsHide: true });
  } else {
    execFileSync(process.env.LEMON_VSCODE_CLI ?? "code", args, { env, stdio: "pipe" });
  }
  const installed = readdirSync(extensions).find((name) => name.startsWith(id + "-"));
  if (!installed) throw new Error("The VSIX did not install.");
  return join(extensions, installed);
}

/**
 * Installs the driver (driver/, plain files) beside LEMON, the way VS Code keeps an unpacked VSIX:
 * its folder and its entry in extensions.json.
 */
export function installDriver({ driver, extensions }) {
  const { publisher, name, version } = JSON.parse(
    readFileSync(join(driver, "package.json"), "utf8"),
  );
  const folder = publisher + "." + name + "-" + version;
  cpSync(driver, join(extensions, folder), { recursive: true });
  const list = join(extensions, "extensions.json");
  const entries = JSON.parse(readFileSync(list, "utf8"));
  const path = pathToFileURL(join(extensions, folder)).pathname;
  entries.push({
    identifier: { id: publisher + "." + name },
    version,
    location: { $mid: 1, path: decodeURIComponent(path), scheme: "file" },
    relativeLocation: folder,
    metadata: { installedTimestamp: Date.now(), source: "vsix" },
  });
  writeFileSync(list, JSON.stringify(entries));
}

/** The settings of the run's own user data: English, custom dialogs (the driver reads them), no news. */
export function writeSettings(userData, root) {
  mkdirSync(join(userData, "User"), { recursive: true });
  writeFileSync(
    join(userData, "User", "settings.json"),
    JSON.stringify(
      {
        "security.workspace.trust.enabled": false,
        "telemetry.telemetryLevel": "off",
        "update.mode": "none",
        "extensions.autoUpdate": false,
        "extensions.autoCheckUpdates": false,
        "workbench.startupEditor": "none",
        "workbench.tips.enabled": false,
        "workbench.secondarySideBar.defaultVisibility": "hidden",
        "workbench.colorTheme": "Dark 2026",
        "window.autoDetectColorScheme": false,
        "window.autoDetectHighContrast": false,
        "window.restoreWindows": "none",
        "window.dialogStyle": "custom",
        "chat.disableAIFeatures": true,
        "editor.minimap.enabled": false,
        "git.autoRepositoryDetection": false,
        "lemon.root": root,
        "lemon.language": "en",
      },
      null,
      2,
    ),
  );
}

/** Starts VS Code on the workspace; the installed driver closes the window when it is done. */
export function startWindow({ vscode, workspace, userData, extensions, env, log }) {
  const child = spawn(
    vscode,
    [
      workspace,
      "--user-data-dir=" + userData,
      "--extensions-dir=" + extensions,
      "--no-sandbox",
      "--disable-gpu-sandbox",
      "--disable-gpu",
      ...(process.platform === "linux" ? ["--ozone-platform=x11"] : []),
      "--disable-updates",
      "--disable-telemetry",
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-workspace-trust",
      // The window may lie behind the person's own windows: it paints there all the same.
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      // The driver reads and presses what the window shows over the DevTools protocol, on a port
      // Chromium picks on 127.0.0.1 and writes to <user-data>/DevToolsActivePort.
      "--remote-debugging-port=0",
    ],
    { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: false },
  );
  child.stdout.on("data", (chunk) => log(chunk.toString("utf8")));
  child.stderr.on("data", (chunk) => log(chunk.toString("utf8")));
  const ended = new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", (code) => done(code));
  });
  return { child, ended };
}

// ----------------------------------------------------------------------------- environment

/** Variables of the session that ran this command (Claude Code, Codex, Orca, a VS Code terminal). */
const SESSION_VARIABLES =
  /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CLAUDE_EFFORT|CODEX_SANDBOX.*|CODEX_THREAD_ID|ORCA_.*|VSCODE_.*|ELECTRON_RUN_AS_NODE)$/i;

/**
 * The environment of VS Code and of everything it starts. Stand-ins: a temporary home, the
 * stand-ins on LEMON_AGENT_BIN_DIR, no model. Real agents: the person's own environment, with
 * the model named, so that no session of this run starts on a more expensive one.
 */
export function environment({ standIns, home, bin, plan, model }) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (SESSION_VARIABLES.test(key) || /^LEMON_/i.test(key)) delete env[key];
  }
  delete env.WAYLAND_DISPLAY;
  env.LEMON_REMOTE_REAL_PLAN = plan;
  if (!standIns) {
    if (model) env.ANTHROPIC_MODEL = model;
    return env;
  }
  for (const key of Object.keys(env)) {
    if (/^(CLAUDE|CODEX|CURSOR|ANTHROPIC|OPENAI|XDG_)/i.test(key)) delete env[key];
  }
  // Windows keeps the name of PATH as Path, and a plain object knows only that spelling.
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  env[pathKey] = bin + delimiter + (env[pathKey] ?? "");
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    LEMON_EXTERNAL_PROVIDERS: "off",
    LEMON_AGENT_BIN_DIR: bin,
  };
}

/** The temporary home of a stand-in run. */
export function makeHome(home) {
  for (const folder of [".claude", ".codex", ".cursor", ".config", ".local/share"]) {
    mkdirSync(join(home, ...folder.split("/")), { recursive: true });
  }
  writeFileSync(
    join(home, ".gitconfig"),
    "[user]\n\tname = Evidence Person\n\temail = person@example.invalid\n[init]\n\tdefaultBranch = main\n",
  );
}

/** The stand-in launchers of section 7.9: claude and codex, played by lemon-host stand-in-agent. */
export function writeStandIns({ bin, scenarios, host, log }) {
  mkdirSync(bin, { recursive: true });
  mkdirSync(scenarios, { recursive: true });
  for (const [name, tool] of [
    ["claude", "claude-code"],
    ["codex", "codex"],
  ]) {
    const script = join(scenarios, name + ".json");
    writeFileSync(script, "[]");
    const version = name + " stand-in of section 7.9";
    if (windows) {
      writeFileSync(
        join(bin, name + ".cmd"),
        [
          "@echo off",
          'if "%~1"=="--version" goto version',
          'set "LEMON_STANDIN_SCRIPT=' + script + '"',
          'set "LEMON_STANDIN_LOG=' + log + '"',
          '"' + host + '" stand-in-agent --tool ' + tool + " %*",
          "exit /b %errorlevel%",
          ":version",
          "echo " + version,
          "",
        ].join("\r\n"),
      );
      continue;
    }
    const quote = (text) => "'" + text.replaceAll("'", "'\\''") + "'";
    const launcher = join(bin, name);
    writeFileSync(
      launcher,
      [
        "#!/bin/sh",
        '[ "$1" = "--version" ] && { echo ' + quote(version) + "; exit 0; }",
        "LEMON_STANDIN_SCRIPT=" +
          quote(script) +
          " LEMON_STANDIN_LOG=" +
          quote(log) +
          " exec " +
          quote(host) +
          " stand-in-agent --tool " +
          tool +
          ' "$@"',
        "",
      ].join("\n"),
    );
    chmodSync(launcher, 0o755);
  }
}

/** The first line a program prints for --version, or "not installed". Prints nothing else. */
export function versionOf(program, env) {
  const run = spawnSync(
    windows ? '"' + program + '" --version' : program,
    windows ? [] : ["--version"],
    {
      env,
      encoding: "utf8",
      timeout: 30_000,
      shell: windows,
      windowsHide: true,
    },
  );
  const line = (run.stdout ?? "").trim().split(/\r?\n/)[0];
  return run.status === 0 && line ? line : "not installed";
}

// ------------------------------------------------------------------------------ workspaces

/** The desktop's repository: a small expense tracker whose tests pass. */
const EXPENSES = {
  ".gitattributes": "* -text\n",
  "package.json":
    JSON.stringify(
      {
        name: "expense-tracker",
        version: "1.0.0",
        private: true,
        scripts: { test: "node --test" },
      },
      null,
      2,
    ) + "\n",
  "README.md": "# expense-tracker\n\nKeeps a list of expenses and reports their total.\n",
  "src/ledger.js":
    '"use strict";\n\n/** The total of a list of expenses, in whole cents. */\nfunction total(entries) {\n  return entries.reduce((sum, entry) => sum + entry.cents, 0);\n}\n\nmodule.exports = { total };\n',
  "src/report.js":
    '"use strict";\nconst { total } = require("./ledger.js");\n\n/** One line per expense, then the total. */\nfunction report(entries) {\n  const lines = entries.map((entry) => entry.name + ": " + entry.cents);\n  return [...lines, "total: " + total(entries)].join("\\n");\n}\n\nmodule.exports = { report };\n',
  // The command the agents ask to run: what it leaves behind shows whether it ran.
  "tools/mark.js":
    '"use strict";\nconst { mkdirSync, writeFileSync } = require("node:fs");\n\nconst name = process.argv[2] ?? "";\nif (!/^[a-z-]+$/.test(name)) process.exit(2);\nmkdirSync("marks", { recursive: true });\nwriteFileSync("marks/" + name + ".txt", "This command ran: " + name + "\\n");\nconsole.log("marked " + name);\n',
  "test/ledger.test.js":
    '"use strict";\nconst assert = require("node:assert/strict");\nconst test = require("node:test");\nconst { report } = require("../src/report.js");\nconst { total } = require("../src/ledger.js");\n\nconst entries = [\n  { name: "coffee", cents: 350 },\n  { name: "bread", cents: 420 },\n];\n\ntest("the total adds every expense", () => assert.equal(total(entries), 770));\ntest("the report ends with the total", () => assert.match(report(entries), /total: 770$/));\n',
};

/** The laptop's own folder: something else, so that no frame mixes up the two computers. */
const NOTES = {
  "README.md": "# travel-notes\n\nNotes about trips, kept on the laptop.\n",
  "src/trips.js":
    '"use strict";\n\nconst trips = [{ city: "Busan", days: 3 }];\n\nmodule.exports = { trips };\n',
};

export function makeWorkspace(folder, kind, env) {
  for (const [rel, text] of Object.entries(kind === "desktop" ? EXPENSES : NOTES)) {
    const file = join(folder, ...rel.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Evidence",
        "-c",
        "user.email=person@example.invalid",
        "-c",
        "core.autocrlf=false",
        ...args,
      ],
      { cwd: folder, env, stdio: "pipe", windowsHide: true },
    );
  git("init", "--quiet", "--initial-branch=main");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "--quiet", "-m", "Initial commit of a synthetic project");
  return folder;
}

// ------------------------------------------------------------------------------- processes

function allProcesses() {
  if (windows) {
    const run = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,@{n='Born';e={if ($_.CreationDate) {$_.CreationDate.ToFileTimeUtc()} else {0}}} | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true },
    );
    if (run.status !== 0) throw new Error("The processes of this computer could not be listed.");
    return JSON.parse(run.stdout).map((p) => ({
      pid: p.ProcessId,
      parent: p.ParentProcessId,
      name: p.Name ?? "",
      command: p.CommandLine ?? "",
      born: p.Born,
    }));
  }
  const list = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const command = readFileSync("/proc/" + entry + "/cmdline", "utf8")
        .split("\0")
        .join(" ")
        .trim();
      const stat = readFileSync("/proc/" + entry + "/stat", "utf8");
      const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (rest[0] === "Z") continue;
      list.push({
        pid: Number(entry),
        parent: Number(rest[1]),
        name: stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")),
        command,
      });
    } catch {
      // It ended while the list was read.
    }
  }
  return list;
}

/**
 * The processes of a run: those whose command line names the run folder, and what they started.
 * This process and the ones it came from are never among them.
 */
export function processesOf(folder) {
  const all = allProcesses();
  const byPid = new Map(all.map((p) => [p.pid, p]));
  const own = new Set();
  for (let at = byPid.get(process.pid); at && !own.has(at.pid); at = byPid.get(at.parent))
    own.add(at.pid);
  const wanted = folder.toLowerCase();
  const found = new Set(
    all
      .filter((p) => !own.has(p.pid) && p.command.toLowerCase().includes(wanted))
      .map((p) => p.pid),
  );
  // Windows keeps the number of a parent that ended, and gives the number to a later process: only
  // a process younger than its parent was started by it. Another program is never taken for ours.
  const startedBy = (p) =>
    found.has(p.parent) && (!windows || (p.born > 0 && p.born >= byPid.get(p.parent).born));
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const p of all) if (!own.has(p.pid) && startedBy(p)) found.add(p.pid);
  }
  return all.filter((p) => found.has(p.pid));
}

/** The processes a process started itself. */
export const childrenOf = (pid) => allProcesses().filter((p) => p.parent === pid);

function end(pid, hard) {
  try {
    if (windows) {
      if (hard)
        spawnSync("taskkill", ["/PID", String(pid), "/F"], { stdio: "ignore", windowsHide: true });
    } else process.kill(pid, hard ? "SIGKILL" : "SIGTERM");
  } catch {
    // Gone already.
  }
}

/** Ends what a run left: its host by its own command, then every process of the run folder. */
export async function stopRun({ folder, host, root, env }) {
  if (host && existsSync(host) && existsSync(root))
    spawnSync(host, ["stop", "--root", root], {
      env,
      stdio: "ignore",
      timeout: 15_000,
      windowsHide: true,
    });
  let left = processesOf(folder);
  for (let round = 0; round < 12 && left.length > 0; round += 1) {
    if (round === 3 || round === 7) for (const p of left) end(p.pid, false);
    if (round === 5 || round === 9) for (const p of left) end(p.pid, true);
    await sleep(700);
    left = processesOf(folder);
  }
  return left;
}

/** What LEMON itself wrote down in a run: its host's logs and its output channel in VS Code. */
export function lemonLogs({ userData, root }) {
  const found = [];
  const look = (folder, wanted) => {
    if (!existsSync(folder)) return;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) look(path, wanted);
      else if (wanted.test(entry.name)) found.push(path);
    }
  };
  look(join(root, "logs"), /\.log$/);
  look(join(userData, "logs"), /lemon.*\.log$/i);
  return found.map((path) => ({ name: basename(path), text: readFileSync(path, "utf8") }));
}

/** Removes a folder; Windows lets go of a file a moment after the process that had it ended. */
export function removeFolder(folder) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  } catch {
    // The caller looks whether it is gone.
  }
  return !existsSync(folder);
}
