// What the demo (tests/ext/demo.mjs) stands on: a fresh copy of the demo's repository, a VS Code of
// its own with the release VSIX in the profile the window opens in, and the environment of VS Code
// and the agents. Everything is in one temporary folder outside this repository.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, delimiter, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, "..", "..", "..");

/** The installed VS Code and its command-line program. */
export function installedVSCode() {
  const program =
    process.env.LEMON_VSCODE ??
    ["/usr/share/code/code", "/opt/visual-studio-code/code"].find((path) => existsSync(path));
  if (!program) throw new Error("No installed VS Code found. Set LEMON_VSCODE to its program.");
  return { program, cli: process.env.LEMON_VSCODE_CLI ?? "code" };
}

/** The packed extension of this checkout, taken as built. */
export function releaseVsix() {
  const manifest = JSON.parse(readFileSync(join(repo, "extension", "package.json"), "utf8"));
  const target = `${process.platform}-${process.arch === "arm64" ? "arm64" : "x64"}`;
  const path = join(repo, "out", `lemon-vscode-${manifest.version}-${target}.vsix`);
  if (!existsSync(path))
    throw new Error(`No VSIX at ${path}. Build it with: node scripts/package-extension.mjs`);
  return { path, version: manifest.version };
}

/** The programs of the three agents. */
export const AGENTS = ["claude", "codex", "cursor-agent"];

/** Variables of an agent session that may be running this command, and LEMON's own. */
const SESSION =
  /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CLAUDE_EFFORT|CODEX_SANDBOX.*|CODEX_THREAD_ID|ORCA_.*|LEMON_.*|VSCODE_.*|ELECTRON_.*|TERM_PROGRAM.*)$/;

/**
 * The environment of VS Code and everything it starts. With the stand-ins: a temporary HOME, and a
 * PATH on which `claude`, `codex` and `cursor-agent` are the stand-ins of `bin` alone (every folder
 * with a real one is left out), so LEMON finds and starts them as it finds real ones and no model
 * can be called. With the real agents: the person's own environment, with their sign-ins.
 */
export function environment({ real, home, bin, display }) {
  const env = { ...process.env, DISPLAY: display };
  for (const key of Object.keys(env)) if (SESSION.test(key)) delete env[key];
  delete env.WAYLAND_DISPLAY;
  // Tests of the demo's repository run under node --test: a runner above must not reach them.
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  if (real) return env;
  for (const key of Object.keys(env))
    if (/^(CLAUDE|CODEX|CURSOR|ANTHROPIC|OPENAI|XDG_(CONFIG|DATA|CACHE|STATE)_)/.test(key))
      delete env[key];
  const path = (env.PATH ?? "")
    .split(delimiter)
    .filter((dir) => dir && !AGENTS.some((name) => existsSync(join(dir, name))));
  return {
    ...env,
    HOME: home,
    CODEX_HOME: join(home, ".codex"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    PATH: [bin, ...path].join(delimiter),
  };
}

/** The folders of a temporary HOME for the stand-ins. */
export function makeHome(home) {
  for (const folder of [".claude", ".codex", ".cursor", ".config", ".local/share", ".cache"])
    mkdirSync(join(home, folder), { recursive: true });
  writeFileSync(join(home, ".gitconfig"), "[init]\n\tdefaultBranch = main\n");
  writeFileSync(join(home, ".bashrc"), "HISTCONTROL=ignoreboth\nPS1='\\W $ '\n");
}

export function git(folder, env, ...args) {
  // Without the optional locks: the driver asks for the status while the person commits.
  return execFileSync("git", args, {
    cwd: folder,
    env: { ...env, GIT_OPTIONAL_LOCKS: "0" },
    encoding: "utf8",
    stdio: "pipe",
  });
}

/**
 * A fresh copy of the repository of the task, committed on main. `stages` names the folders of its
 * standins/files whose work is already in it (for a run that leaves steps out).
 */
export function makeRepository(folder, env, task, stages = []) {
  mkdirSync(dirname(folder), { recursive: true });
  cpSync(task.template, folder, { recursive: true });
  git(folder, env, "init", "--quiet", "--initial-branch=main");
  // The person of the demo: nothing of the real person's git configuration is in its history.
  git(folder, env, "config", "user.name", "LEMON Demo");
  git(folder, env, "config", "user.email", "person@example.invalid");
  git(folder, env, "config", "commit.gpgsign", "false");
  git(folder, env, "add", "-A");
  git(folder, env, "commit", "--quiet", "-m", task.names.firstCommit);
  for (const stage of stages) {
    cpSync(join(task.files, stage), folder, { recursive: true });
    git(folder, env, "add", "-A");
    git(folder, env, "commit", "--quiet", "-m", `The work of ${stage}`);
  }
}

/**
 * Settings VS Code keeps for the whole program, not for a profile. In a person's profile they would do
 * nothing, and VS Code would carry some over into the settings of their default profile.
 */
const PROGRAM = [
  "security.workspace.trust.enabled",
  "telemetry.telemetryLevel",
  "update.mode",
  "update.showReleaseNotes",
  "extensions.autoUpdate",
  "extensions.autoCheckUpdates",
  "extensions.ignoreRecommendations",
  "workbench.tips.enabled",
  "window.dialogStyle",
  "window.restoreWindows",
];

/** The settings for a profile of the person's own VS Code. */
export function profileSettings(own) {
  return Object.fromEntries(Object.entries(own).filter(([key]) => !PROGRAM.includes(key)));
}

/** The settings of the demo's own VS Code: nothing of VS Code itself talks over LEMON. */
export function settings({ root }) {
  return {
    "security.workspace.trust.enabled": false,
    "telemetry.telemetryLevel": "off",
    "update.mode": "none",
    "update.showReleaseNotes": false,
    "extensions.autoUpdate": false,
    "extensions.autoCheckUpdates": false,
    "extensions.ignoreRecommendations": true,
    "workbench.startupEditor": "none",
    "workbench.tips.enabled": false,
    "workbench.secondarySideBar.defaultVisibility": "hidden",
    "workbench.colorTheme": "Dark 2026",
    "chat.disableAIFeatures": true,
    "editor.minimap.enabled": false,
    "explorer.compactFolders": false,
    "git.openRepositoryInParentFolders": "never",
    "files.simpleDialog.enable": true,
    "window.dialogStyle": "custom",
    "window.restoreWindows": "none",
    "terminal.integrated.defaultProfile.linux": "demo",
    "terminal.integrated.profiles.linux": {
      // Without arguments: VS Code's shell integration then tells LEMON the person's own commands.
      demo: { path: "bash", icon: "terminal" },
    },
    // The lemon command of the terminal finds its host by LEMON_ROOT, not by the setting: without it
    // the demo would start or ask the person's own host.
    ...(root ? { "lemon.root": root, "terminal.integrated.env.linux": { LEMON_ROOT: root } } : {}),
    "lemon.language": "en",
  };
}

/**
 * A profile of that name in a user-data folder of this demo's own, before VS Code first starts
 * there: `code --profile <name> --install-extension` refuses a profile VS Code does not know.
 * Never used on a person's own user data, where the profile is theirs.
 */
export function makeProfile(userData, name, own) {
  const folder = join(userData, "User", "globalStorage");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "storage.json"),
    JSON.stringify({ userDataProfiles: [{ location: "lemon-demo", name }] }, null, 2),
  );
  const profile = join(userData, "User", "profiles", "lemon-demo");
  // Without this folder VS Code keeps the state of the profile in memory: after a restart LEMON
  // would not know what the person closed or connected.
  mkdirSync(join(profile, "globalStorage"), { recursive: true });
  for (const at of [join(userData, "User"), profile])
    writeFileSync(join(at, "settings.json"), JSON.stringify(own, null, 2));
}

/** VS Code's command-line program with the folders and the profile of this run. */
function code(cli, { userData, extensions, profile, env }, ...args) {
  const run = spawnSync(
    cli,
    [
      ...(userData ? ["--user-data-dir", userData] : []),
      ...(extensions ? ["--extensions-dir", extensions] : []),
      ...(profile ? ["--profile", profile] : []),
      ...args,
    ],
    { env, encoding: "utf8", timeout: 120_000 },
  );
  if (run.status !== 0)
    throw new Error(`code ${args.join(" ")} failed: ${run.stderr || run.stdout}`);
  return run.stdout;
}

/** The ID of LEMON until its publisher had a name. */
const FORMER_ID = "lemon-dev.lemon-vscode";

/** Installs the VSIX in the profile and says which version is in it. */
export function installExtension(cli, where, vsix) {
  code(cli, where, "--install-extension", vsix, "--force");
  const listed = code(cli, where, "--list-extensions", "--show-versions");
  const line = listed.split("\n").find((l) => l.startsWith("type-allegro.lemon-vscode@"));
  if (!line) throw new Error("The VSIX is not in the profile after its installation.");
  return line.trim();
}

/** The paths of every file below `folder`, relative to it. */
const filesBelow = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)));

/**
 * Whether the installed extension in `folder` is the one packed in `packed` (the VSIX's own
 * `extension` folder), file by file: a build can differ in LEMON's host alone. VS Code writes into
 * the package.json it installs, so that one is not compared.
 */
export function isSameBuild(packed, folder) {
  return filesBelow(packed)
    .filter((path) => path !== "package.json")
    .every((path) => {
      const installed = join(folder, path);
      return (
        existsSync(installed) && readFileSync(installed).equals(readFileSync(join(packed, path)))
      );
    });
}

function isBuildOf(vsix, folder) {
  const into = mkdtempSync(join(tmpdir(), "lemon-demo-vsix-"));
  try {
    const run = spawnSync("unzip", ["-q", vsix.path, "extension/*", "-d", into], {
      encoding: "utf8",
    });
    if (run.status !== 0) throw new Error(`unzip ${vsix.path} failed: ${run.stderr || run.error}`);
    return isSameBuild(join(into, "extension"), folder);
  } finally {
    rmSync(into, { recursive: true, force: true });
  }
}

/**
 * The release VSIX in the profile. One of the same bytes stays as it is. In a VS Code that is open,
 * its other windows may run the extension from the same folder: then nothing is written there.
 */
export function ensureExtension(cli, where, vsix, open) {
  const folder = join(where.extensions, `type-allegro.lemon-vscode-${vsix.version}`);
  const listed = code(cli, where, "--list-extensions", "--show-versions");
  // The betas before the publisher had a name: two of LEMON in one window register one command twice.
  const former = listed.split("\n").find((line) => line.startsWith(`${FORMER_ID}@`));
  if (former)
    throw new Error(
      `The profile ${where.profile} has ${former.trim()} too, LEMON under its former ID. Take it out first: code --profile "${where.profile}" --uninstall-extension ${FORMER_ID}, then reload its windows.`,
    );
  const same =
    listed.includes(`type-allegro.lemon-vscode@${vsix.version}`) && isBuildOf(vsix, folder);
  if (same) return `${vsix.version} of this VSIX is in the profile ${where.profile} already`;
  if (open && existsSync(folder))
    throw new Error(
      `The open VS Code has another build of ${vsix.version}. Install this VSIX first: code --profile "${where.profile}" --install-extension ${vsix.path} --force, then reload its windows.`,
    );
  return `Installed ${installExtension(cli, where, vsix.path)} in the profile ${where.profile}`;
}

/** The place of a named profile of a user-data folder, or null while VS Code does not know it. */
export function profileFolder(userData, name) {
  const file = join(userData, "User", "globalStorage", "storage.json");
  if (!existsSync(file)) return null;
  const found = (JSON.parse(readFileSync(file, "utf8")).userDataProfiles ?? []).find(
    (p) => p.name === name,
  );
  return found ? join(userData, "User", "profiles", found.location) : null;
}

/** The first line a program's --version prints, or null when it is not installed. */
export function versionOf(program, env) {
  const run = spawnSync(program, ["--version"], { env, encoding: "utf8", timeout: 15_000 });
  return run.status === 0 ? (run.stdout.trim().split(/\r?\n/)[0] ?? null) : null;
}

/**
 * The launchers of the stand-ins in `bin`: `claude` and `codex` run the host's stand-in agent
 * (docs/extension.md section 7.9) with the scenario file the demo writes before it starts one;
 * `cursor-agent` runs standins/cursor-agent.cjs.
 */
export function writeStandIns({ bin, dir, host, versions }) {
  mkdirSync(bin, { recursive: true });
  const scenarios = join(dir, "standin-scenarios");
  mkdirSync(scenarios, { recursive: true });
  const copies = join(dir, "standins");
  mkdirSync(copies, { recursive: true });
  for (const name of ["cursor-agent.cjs", "hooks.cjs"])
    cpSync(join(here, "standins", name), join(copies, name));
  const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
  const agent = (name, tool) => [
    `[ "$1" = "--version" ] && { echo ${q(versions[name])}; exit 0; }`,
    `export LEMON_STANDIN_SCRIPT=${q(join(scenarios, name + ".json"))}`,
    `export LEMON_STANDIN_LOG=${q(join(dir, "standin.log"))}`,
    // A Run starts its agents in their worktrees: each has its own scenario.
    `case "$PWD" in *worktree*|*/runs/*) LEMON_STANDIN_SCRIPT=${q(join(scenarios, name + "-run.json"))} ;; esac`,
    `case "$PWD" in */worktrees/*/merge) LEMON_STANDIN_SCRIPT=${q(join(scenarios, "claude-merge.json"))} ;; esac`,
    `case "$PWD" in */desktop/ws/*) LEMON_STANDIN_SCRIPT=${q(join(scenarios, name + "-desktop.json"))} ;; esac`,
    `exec ${q(host)} stand-in-agent --tool ${tool} "$@"`,
  ];
  const launchers = {
    claude: agent("claude", "claude-code"),
    codex: agent("codex", "codex"),
    "cursor-agent": [
      `[ "$1" = "--version" ] && { echo ${q(versions["cursor-agent"])}; exit 0; }`,
      `exec ${q(process.execPath)} ${q(join(copies, "cursor-agent.cjs"))} "$@"`,
    ],
  };
  for (const [name, lines] of Object.entries(launchers)) {
    writeFileSync(join(bin, name), ["#!/bin/sh", ...lines, ""].join("\n"));
    chmodSync(join(bin, name), 0o755);
  }
  // Node and npm for the tests of the demo's repository, wherever the filtered PATH lost them.
  for (const name of ["node", "npm", "npx"]) {
    const program = join(dirname(process.execPath), name);
    if (existsSync(program)) symlinkSync(program, join(bin, name));
  }
  return scenarios;
}

/**
 * The installed agents, as the person has them, held to a small cost without a change to their
 * settings: a `codex` of the demo's own, first on PATH, starts the real one at low effort and without
 * its question about an update; Claude Code takes its model from the environment.
 */
export function writeRealAgents({ bin, env, models }) {
  mkdirSync(bin, { recursive: true });
  const found = spawnSync("sh", ["-c", "command -v codex"], { env, encoding: "utf8" });
  const codex = found.stdout.trim();
  if (codex) {
    const own = join(bin, "codex");
    writeFileSync(
      own,
      `#!/bin/sh\nexec '${codex}' -c model_reasoning_effort='"low"' -c check_for_update_on_startup=false "$@"\n`,
    );
    chmodSync(own, 0o755);
  }
  env.PATH = [bin, env.PATH].join(delimiter);
  env.ANTHROPIC_MODEL = models["claude-code"];
}

/**
 * The agents whose own command says that nobody is signed in, asked the way LEMON asks before a start
 * (docs/extension.md section 7.6). What the commands print names the person: it is not kept.
 */
export function signedOut(env) {
  const ask = (program, ...args) =>
    spawnSync(program, args, { env, encoding: "utf8", timeout: 30_000 });
  const claude = ask("claude", "auth", "status", "--json");
  const cursor = ask("cursor-agent", "status");
  return [
    [/"loggedIn":\s*true/.test(claude.stdout ?? ""), "Claude Code (run claude, then /login)"],
    [ask("codex", "login", "status").status === 0, "Codex (run codex login)"],
    [
      cursor.status === 0 && !/not logged in/i.test(cursor.stdout),
      "Cursor (run cursor-agent login)",
    ],
  ].flatMap(([signed, name]) => (signed ? [] : [name]));
}

/**
 * Where the person's two commands of Cursor's agent point. Version 2026.12.15 can replace itself with
 * another program ("Grok Build", signed out) in the background when it runs interactively, without
 * asking. The demo runs it with -p and --disable-auto-update, which does not, and compares this before
 * and after.
 */
export function cursorLinks() {
  return ["cursor-agent", "agent"]
    .map((name) => {
      try {
        return `${name} -> ${readlinkSync(join(homedir(), ".local", "bin", name))}`;
      } catch {
        return `${name}: no link`;
      }
    })
    .join(", ");
}

/** The processes whose command line names a folder of this run. */
export function processesOf(folder) {
  const out = spawnSync("pgrep", ["-f", folder], { encoding: "utf8" }).stdout ?? "";
  return out
    .split("\n")
    .map(Number)
    .filter((pid) => pid > 0 && pid !== process.pid && pid !== process.ppid);
}
