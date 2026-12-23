// VS Code for the measurements: where it is, how it is started on a display, and the settings of a
// test window. Nothing is downloaded: a machine without VS Code cannot measure N2, N3 and N5.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";

export const SETTINGS = {
  "security.workspace.trust.enabled": false,
  "telemetry.telemetryLevel": "off",
  "update.mode": "none",
  "extensions.autoUpdate": false,
  "extensions.autoCheckUpdates": false,
  "workbench.startupEditor": "none",
  "workbench.tips.enabled": false,
  "editor.minimap.enabled": false,
  "git.autoRepositoryDetection": false,
  "workbench.secondarySideBar.defaultVisibility": "hidden",
  "chat.disableAIFeatures": true,
};

function codeBesideCommand() {
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  for (const dir of (process.env[key] ?? "").split(delimiter).filter(Boolean)) {
    if (!existsSync(join(dir, "code.cmd"))) continue;
    const exe = join(dir, "..", "Code.exe");
    if (existsSync(exe)) return resolve(exe);
  }
  return null;
}

/** The VS Code program: LEMON_VSCODE, else the installed one, else undefined. */
export function findVSCode() {
  if (process.env.LEMON_VSCODE) return process.env.LEMON_VSCODE;
  const candidates = [];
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

/** The `code` command line tool that belongs to the program (for `--install-extension`). */
export function findCodeCli(vscode) {
  if (process.env.LEMON_VSCODE_CLI) return process.env.LEMON_VSCODE_CLI;
  if (process.platform === "win32") {
    const cmd = join(dirname(vscode), "bin", "code.cmd");
    return existsSync(cmd) ? cmd : "code.cmd";
  }
  if (process.platform === "darwin") {
    const cli = join(dirname(dirname(vscode)), "Resources", "app", "bin", "code");
    return existsSync(cli) ? cli : "code";
  }
  const cli = join(dirname(vscode), "bin", "code");
  return existsSync(cli) ? cli : "code";
}

/**
 * VS Code needs a display. On Linux this process starts again under xvfb-run, like
 * tests/ext/vscode.mjs, unless it already runs under one. Returns only in the process that has the
 * display; the first process exits with the exit code of the second.
 */
export function ensureDisplay() {
  if (
    process.platform !== "linux" ||
    process.env.LEMON_EXT_XVFB === "1" ||
    process.env.XAUTHORITY?.includes("xvfb-run") ||
    spawnSync("xvfb-run", ["--help"], { stdio: "ignore" }).status !== 0
  ) {
    return;
  }
  const again = spawnSync(
    "xvfb-run",
    ["-a", "-s", "-screen 0 1600x1000x24", process.execPath, ...process.argv.slice(1)],
    { stdio: "inherit", env: { ...process.env, LEMON_EXT_XVFB: "1" } },
  );
  process.exit(again.status ?? 1);
}

/**
 * Takes out of this process's environment what a VS Code extension host passes to its children:
 * ELECTRON_RUN_AS_NODE would make the next VS Code start as plain Node, and the VSCODE_* variables
 * name the running window's own sockets. Called before a window of ours is started from a window.
 */
export function cleanElectronEnvironment(env = process.env) {
  for (const key of Object.keys(env)) {
    if (/^(ELECTRON_|VSCODE_|CHROME_DESKTOP$|NODE_OPTIONS$)/.test(key)) delete env[key];
  }
  return env;
}

/** The folders and settings of one VS Code window: user data, extensions, a journal root. */
export function windowFolders(base, settings) {
  const userData = join(base, "ud");
  const extensions = join(base, "ex");
  const root = join(base, "root");
  for (const dir of [userData, extensions, join(userData, "User")])
    mkdirSync(dir, { recursive: true });
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(userData, "User", "settings.json"),
    JSON.stringify({ ...SETTINGS, "lemon.root": root, ...settings }, null, 2),
  );
  return { userData, extensions, root };
}

/** Arguments every window of ours is started with. */
export function windowArgs({ userData, extensions }) {
  return [
    `--user-data-dir=${userData}`,
    `--extensions-dir=${extensions}`,
    "--disable-gpu",
    ...(process.platform === "linux" ? ["--ozone-platform=x11", "--no-sandbox"] : []),
    "--disable-telemetry",
    "--skip-welcome",
    "--skip-release-notes",
    "--disable-workspace-trust",
    "--disable-updates",
  ];
}
