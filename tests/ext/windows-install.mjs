#!/usr/bin/env node
// B25 on Windows (docs/extension.md sections 0 and 20.2): one command installs the Windows VSIX as a
// person does, opens LEMON in a real VS Code, drives one Claude Code session from the window, records
// another through the hooks, and writes windows-install.md with its frames.
//
//   node tests/ext/windows-install.mjs [--real] [--vsix <file>] [--out <folder>] [--folder <folder>]
//
//   --real    the installed, signed-in Claude Code on claude-sonnet-5-6. Connect then changes the
//             person's own ~/.claude.json and ~/.claude: they are copied before anything starts and
//             restored on every way out (windows-install/settings.mjs), and a lock
//             (%TEMP%\lemon-real-sessions.lock) keeps two such runs apart. Without it the agents are
//             the stand-ins of section 7.9, with a home folder of the run.
//   --vsix    the VSIX (default out/lemon-vscode-<version>-win32-x64.vsix, built by
//             node scripts/package-extension.mjs --target win32-x64: 4 minutes on the 12-core desktop
//             once the release host is built, 5 more for the first build of the host)
//   --out     where windows-install.md and frames/ go (default .lemon-dev/beta/evidence/B25)
//   --folder  the folder of the run, whose name the frames show (default C:\lemon-win). It must not
//             exist, is made by the run and removed at its end.
//
// VS Code is LEMON_VSCODE (its Code.exe), else the installed one. It gets a user-data and an
// extensions folder of the run: the person's own windows, profile and LEMON are never touched. The
// window is driven and photographed over the DevTools protocol (windows-install/cdp.mjs) and stays
// under the person's windows.
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Missing, Window, sleep, until } from "./windows-install/cdp.mjs";
import { frameFault, leaksIn, privateValues } from "./windows-install/frames.mjs";
import { report } from "./windows-install/report.mjs";
import { guard, hashOf, settingsFiles } from "./windows-install/settings.mjs";
import { withMonth, writeStandIns } from "./windows-install/standins.mjs";
import { COMMANDS, driven, firstRun, recorded } from "./windows-install/steps.mjs";
import {
  closeWindow,
  ownProcesses,
  placeWindow,
  processes,
  stop,
  takeLock,
  windowsVersion,
} from "./windows-install/win.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const FRAME = { width: 1600, height: 1000 };
const MODEL = "claude-sonnet-5-6";
/** Nothing here takes this long; a run that does is stuck, and ends with its cleanup. */
const LIMIT_MS = 30 * 60_000;

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0
    ? args[at + 1]
    : args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
};
function refuse(message) {
  console.error(`windows-install: ${message}`);
  process.exit(2);
}
if (process.platform !== "win32") refuse("this command runs on Windows.");
const real = args.includes("--real");
const manifest = JSON.parse(readFileSync(join(repo, "extension", "package.json"), "utf8"));
const vsix = resolve(
  option("vsix") ?? join(repo, "out", `lemon-vscode-${manifest.version}-win32-x64.vsix`),
);
const outDir = resolve(option("out") ?? join(repo, ".lemon-dev", "beta", "evidence", "B25"));
const base = resolve(option("folder") ?? "C:\\lemon-win");
if (!existsSync(vsix))
  refuse(`no VSIX at ${vsix}. Build it: node scripts/package-extension.mjs --target win32-x64`);
if (existsSync(base)) refuse(`${base} exists. Remove it, or name another folder with --folder.`);
const codeExe =
  process.env.LEMON_VSCODE ??
  join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "Code.exe");
if (!existsSync(codeExe)) refuse("no installed VS Code. Set LEMON_VSCODE to its Code.exe.");

const began = Date.now();
const log = (line) =>
  console.log(`[${((Date.now() - began) / 1000).toFixed(1).padStart(6)} s] ${line}`);

/** The person's environment, without the variables of an agent session that runs this command. */
function environment(folders) {
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (
      /^(CLAUDECODE|CLAUDE_(?!CONFIG_DIR)|CODEX_(?!HOME)|ORCA_|LEMON_|VSCODE_|ELECTRON_|AI_AGENT)/i.test(
        key,
      )
    )
      delete env[key];
  // A PowerShell 7 above this process would leave its module path to the Windows PowerShell of the
  // terminal, which then loads none of its own modules.
  for (const key of Object.keys(env)) if (/^PSModulePath$/i.test(key)) delete env[key];
  if (real) return { ...env, ANTHROPIC_MODEL: MODEL };
  for (const key of Object.keys(env))
    if (/^(CLAUDE|CODEX|CURSOR|ANTHROPIC|OPENAI|XDG_)/i.test(key)) delete env[key];
  const { home } = folders;
  const path = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    LEMON_EXTERNAL_PROVIDERS: "off",
    LEMON_AGENT_BIN_DIR: join(folders.agents, "bin"),
    [path]: `${join(folders.agents, "bin")};${env[path] ?? ""}`,
  };
}

/** The values of the signed-in account that no text or frame may hold; kept in memory only. */
function accountValues(env) {
  if (!real) return [];
  const run = spawnSync("claude", ["auth", "status", "--json"], {
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });
  let status = {};
  try {
    status = JSON.parse(run.stdout);
  } catch {
    // Handled below: without the values no frame could be checked for them.
  }
  if (!status.email)
    throw new Missing("Claude Code named no signed-in account, so no frame can be checked for it.");
  const email = String(status.email ?? "");
  return [email, email.split("@")[0], status.orgName, status.orgId].filter(Boolean);
}

async function main() {
  const temporary = realpathSync.native(mkdtempSync(join(tmpdir(), "lemon-win-")));
  const home = real ? homedir() : join(base, "home");
  const folders = {
    base,
    temporary,
    home,
    workspace: join(base, "expense-cli"),
    userData: join(base, "vscode"),
    extensions: join(base, "extensions"),
    agents: join(base, "agents"),
    // LEMON keeps its data inside the person's profile on Windows. The run's own home has the
    // default place; with the person's home it is a temporary folder of the run.
    root: real ? join(temporary, "root") : join(home, "AppData", "Local", "lemon-vscode"),
  };
  const env = environment(folders);
  const settings = settingsFiles(home, folders.workspace, env);
  const frames = join(outDir, "frames");
  let secrets = [];
  const run = {
    real,
    folders,
    settings,
    model: MODEL,
    date: new Date().toISOString(),
    version: manifest.version,
    vsixName: basename(vsix),
    vsixHash: hashOf(vsix),
    workspaceName: basename(folders.workspace),
    launch: [],
    times: [],
    frames: [],
    hashes: {},
    seen: { lines: [] },
    leftOver: new Set(),
    after: [],
    log,
    see(line) {
      run.seen.lines.push(line);
      log(line);
    },
    time(what, from) {
      const seconds = `${((Date.now() - from) / 1000).toFixed(1)} s`;
      run.times.push([what, seconds]);
      log(`${what}: ${seconds}`);
    },
    git: (...a) => spawnSync("git", a, { cwd: folders.workspace, env, encoding: "utf8" }).stdout,
    /** The `lemon` command of the run's root (section 21.1), its answer parsed. */
    lemon(...a) {
      const cli = join(folders.root, "bin", "lemon.exe");
      const answer = spawnSync(
        cli,
        [...a, "--workspace", folders.workspace, "--root", folders.root],
        { env, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
      );
      if (answer.status !== 0) throw new Error(`lemon ${a.join(" ")}: ${answer.stderr.trim()}`);
      return JSON.parse(answer.stdout);
    },
    lemonLog() {
      const logs = join(folders.userData, "logs");
      const file = readdirSync(logs, { recursive: true }).find((f) => /-LEMON\.log$/.test(f));
      return file ? readFileSync(join(logs, file), "utf8") : "";
    },
    /**
     * Saves a frame once LEMON's page `view` shows every one of `texts` (and the workbench every one
     * of `workbench`). A frame of the wrong size, with a blank page or that shows a private value
     * fails the run.
     */
    async shot(
      name,
      caption,
      { view = "session", texts = [], workbench = [], toasts = false } = {},
    ) {
      const { window } = run;
      if (!toasts) await clearToasts(window);
      await until(
        `${[...texts, ...workbench].join(", ")} on the screen for the frame ${name}`,
        async () => {
          const page = await window.text(view);
          if (!page || /Reading the project…/.test(page)) return false;
          if (!texts.every((t) => page.includes(t))) return false;
          if (workbench.length === 0) return true;
          const all = (await window.allText()).replace(/\s+/g, " ");
          return workbench.every((t) => all.includes(t));
        },
      );
      await sleep(400);
      const png = await window.capture();
      const shown = leaksIn(await window.allText(), secrets);
      if (shown.length > 0)
        throw new Missing(`The frame ${name} would show ${shown.join(" and ")}; it was not saved.`);
      const fault = frameFault(png, { ...FRAME, regions: await window.webviews() });
      if (fault) throw new Missing(`The frame ${name} is no evidence: ${fault}.`);
      const file = `${String(run.frames.length + 1).padStart(2, "0")}-${name}.png`;
      writeFileSync(join(frames, file), png);
      run.frames.push({ file, caption });
      log(`frame ${file}`);
    },
  };

  let release = () => undefined;
  let restore = () => null;
  let code = null;
  let ended = false;
  const mine = () =>
    ownProcesses(processes(), {
      folders: [base, temporary],
      roots: code?.pid ? [code.pid] : [],
      since: began - 1000,
    });
  /** Runs once on every way out, whatever failed before it; everything in it is synchronous. */
  const cleanup = () => {
    if (ended) return;
    ended = true;
    let left = [];
    // The window with all its children and the host first, by their own ways: the list of processes
    // below can take a minute on a busy machine, or fail.
    if (code && code.exitCode === null)
      spawnSync("taskkill", ["/PID", String(code.pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 60_000,
      });
    const host = join(folders.root, "bin", "lemon-host.exe");
    if (existsSync(host))
      spawnSync(host, ["stop", "--root", folders.root], {
        env,
        windowsHide: true,
        timeout: 60_000,
      });
    try {
      for (let i = 0; i < 5 && (left = mine()).length > 0; i += 1) stop(left);
    } catch (error) {
      log(`the processes of the run could not be listed: ${error.message}`);
    }
    run.restored = restore();
    for (const line of run.restored ?? [])
      log(`restore ${line.after} ${line.name}${line.note ? ` (${line.note})` : ""}`);
    removeTranscripts();
    const failed = (run.restored ?? []).some((line) => !line.ok);
    for (const folder of [base, ...(failed ? [] : [temporary])])
      try {
        rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
      } catch (error) {
        log(`${folder} could not be removed: ${error.message}`);
      }
    if (failed) log(`A SETTINGS FILE WAS NOT RESTORED. Its copy is in ${temporary}.`);
    release();
  };
  // Claude Code keeps the transcripts of the run's sessions under a folder named after the workspace.
  const transcripts = join(
    env.CLAUDE_CONFIG_DIR || join(home, ".claude"),
    "projects",
    folders.workspace.replace(/[^A-Za-z0-9]/g, "-"),
  );
  const hadTranscripts = existsSync(transcripts);
  const removeTranscripts = () => {
    if (!hadTranscripts)
      rmSync(transcripts, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  process.on("exit", cleanup);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"])
    process.on(signal, () => {
      log(`${signal}: stopping.`);
      process.exit(130);
    });
  const watchdog = setTimeout(() => {
    log(`The run took more than ${LIMIT_MS / 60_000} minutes.`);
    process.exit(1);
  }, LIMIT_MS);
  watchdog.unref();

  try {
    log(`${real ? "Real sessions" : "Stand-in sessions"}; ${vsix}; out ${outDir}`);
    if (real) release = await takeLock(join(tmpdir(), "lemon-real-sessions.lock"), log);
    secrets = privateValues({
      home: homedir(),
      computer: hostname(),
      account: accountValues(env),
    });
    prepare(folders, env, settings);
    rmSync(frames, { recursive: true, force: true });
    rmSync(join(outDir, "windows-install.md"), { force: true });
    rmSync(join(outDir, "failed"), { recursive: true, force: true });
    mkdirSync(frames, { recursive: true });
    ({ restore } = guard(settings, join(temporary, "settings"), folders.workspace));

    const from = Date.now();
    codeCli(
      [
        "--user-data-dir",
        folders.userData,
        "--extensions-dir",
        folders.extensions,
        "--install-extension",
        vsix,
        "--force",
      ],
      env,
    );
    run.time("code --install-extension", from);
    const installed = readdirSync(folders.extensions).find((n) =>
      n.startsWith(`${manifest.publisher}.${manifest.name}-`),
    );
    if (!installed) throw new Missing("The VSIX did not install.");
    run.packedHost = join(folders.extensions, installed, "bin", "win32-x64", "lemon-host.exe");
    if (!real)
      writeStandIns({
        dir: folders.agents,
        host: run.packedHost,
        commands: COMMANDS,
        main: withMonth(readFileSync(join(folders.workspace, "cli", "main.js"), "utf8")),
      });

    run.versions = {
      windows: windowsVersion(),
      vscode: codeCli(["--version"], env).split(/\r?\n/).slice(0, 3).join(" "),
      claude: spawnSync("claude --version", { shell: true, env, encoding: "utf8" }).stdout.trim(),
    };

    run.launch = [
      folders.workspace,
      `--user-data-dir=${folders.userData}`,
      `--extensions-dir=${folders.extensions}`,
      "--remote-debugging-port=0",
      "--locale=en",
      "--force-device-scale-factor=1",
      // Windows tells Chromium when a window is covered, and it then stops drawing: not here, where
      // the window lies under the person's own.
      "--disable-features=CalculateNativeWinOcclusion",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--skip-welcome",
      "--skip-release-notes",
    ];
    run.launched = Date.now();
    code = spawn(codeExe, run.launch, { env, stdio: "ignore", cwd: folders.workspace });
    run.window = await Window.connect(folders.userData);
    await fitWindow(run.window, code.pid);

    await firstRun(run);
    await driven(run);
    await recorded(run);

    // The person closes the window; the host goes on by design (section 2.3) until it is told to stop.
    await run.window.close();
    closeWindow(code.pid);
    await until("VS Code to close", () => code.exitCode !== null);
    run.after.push("The window closed as with its close button, and VS Code ended.");
    const answer = spawnSync(
      join(folders.root, "bin", "lemon-host.exe"),
      ["stop", "--root", folders.root],
      { env, encoding: "utf8", windowsHide: true },
    );
    if (answer.status !== 0) throw new Missing(`lemon-host stop exited ${answer.status}.`);
    const left = await until(
      "every process of the run to end",
      () => (mine().length === 0 ? "none" : undefined),
      30_000,
      1000,
    );
    run.after.push(`\`lemon-host stop\` ended the host. Processes of the run left: ${left}.`);
  } catch (error) {
    run.error = error instanceof Error ? error.message : String(error);
    log(`FAILED: ${error instanceof Error ? error.stack : error}`);
    await keepLogs(run).catch((e) => log(`no logs kept: ${e.message}`));
  }

  // The hashes of the start are those of the copies made before anything ran, those of the end are
  // taken after the restore.
  cleanup();
  for (const line of run.restored ?? []) {
    if (run.hashes[line.name])
      Object.assign(run.hashes[line.name], { start: line.before, end: line.after });
    if (!line.ok) run.error ??= `${line.name} is not what it was before the run`;
  }
  const local = "<workspace>/.claude/settings.local.json";
  if (run.hashes[local]) Object.assign(run.hashes[local], { start: "absent", end: "absent" });
  for (const folder of [base, temporary])
    if (existsSync(folder)) run.error ??= `${folder} is still there`;
  if (!run.error)
    run.after.push(
      `The folders of the run and the transcripts of its sessions were removed.${real ? " Claude Code's own prompt history (~/.claude/history.jsonl), which every session on the computer writes, keeps the line typed in the terminal." : ""}`,
    );
  if (run.versions) {
    let text = report(run);
    for (const [path, name] of [
      [folders.root, "<root>"],
      [temporary, "<temporary>"],
      [home, "~"],
    ])
      for (const form of [path, path.replace(/\\/g, "/"), path.replace(/\\/g, "\\\\")])
        text = text.split(form).join(name);
    const shown = leaksIn(text, secrets);
    if (shown.length > 0) {
      run.error = `the report would show ${shown.join(" and ")}`;
      log(`windows-install.md was not written: ${run.error}.`);
    } else writeFileSync(join(outDir, "windows-install.md"), text);
  }
  log(run.error ? `windows-install FAILED: ${run.error}` : `windows-install passed: ${outDir}`);
  process.exit(run.error ? 1 : 0);
}

/** The folders, the repository and the profile of the run. */
function prepare(folders, env, settings) {
  for (const dir of [join(folders.userData, "User"), folders.extensions, folders.agents])
    mkdirSync(dir, { recursive: true });
  if (!real) {
    mkdirSync(join(folders.home, ".claude"), { recursive: true });
    for (const dir of ["Roaming", "Local"])
      mkdirSync(join(folders.home, "AppData", dir), { recursive: true });
    // A settings file as a person has one, so that Connect has bytes to keep.
    const json = settings.find((s) => s.name === "~/.claude.json").path;
    writeFileSync(json, '{\n  "numStartups": 12,\n  "projects": {},\n  "theme": "dark"\n}\n');
  }
  cpSync(join(here, "windows-install", "template"), folders.workspace, { recursive: true });
  const git = (...a) => {
    const r = spawnSync("git", a, { cwd: folders.workspace, env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
  };
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.name", "Person");
  git("config", "user.email", "person@example.invalid");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "--quiet", "-m", "A synthetic expense command line");
  const shellIntegration = codeCli(["--locate-shell-integration-path", "pwsh"], env)
    .trim()
    .replaceAll("'", "''");
  writeFileSync(
    join(folders.userData, "User", "settings.json"),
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
        "chat.disableAIFeatures": true,
        "editor.minimap.enabled": false,
        // No download of type packages when a .js file opens.
        "typescript.disableAutomaticTypeAcquisition": true,
        "js/ts.tsserver.automaticTypeAcquisition.enabled": false,
        // The rows of the terminal are text in the page, so that they can be read and checked.
        "terminal.integrated.gpuAcceleration": "off",
        "terminal.integrated.defaultProfile.windows": "PowerShell without a profile",
        "terminal.integrated.profiles.windows": {
          "PowerShell without a profile": {
            path: "powershell.exe",
            // VS Code adds its shell integration to a plain PowerShell only, and LEMON records the
            // terminal's commands with it, so this one loads the same script itself.
            args: ["-NoLogo", "-NoProfile", "-NoExit", "-Command", `. '${shellIntegration}'`],
          },
        },
        "terminal.integrated.env.windows": { IS_DEMO: "1" },
        "lemon.language": "en",
        ...(real ? { "lemon.root": folders.root } : {}),
      },
      null,
      2,
    ),
  );
}

/** Runs the installed `code` command; returns what it printed. */
function codeCli(list, env) {
  const cmd = join(dirname(codeExe), "bin", "code.cmd");
  const line = [cmd, ...list].map((a) => `"${a}"`).join(" ");
  const r = spawnSync(line, { shell: true, env, encoding: "utf8", windowsHide: true });
  if (r.status !== 0)
    throw new Error(`code ${list.at(-2) ?? list[0]} exited ${r.status}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Gives the window's page the size of a frame, whatever its borders take. */
async function fitWindow(window, pid) {
  let { width, height } = FRAME;
  for (let i = 0; i < 4; i += 1) {
    if (placeWindow(pid, width, height) === 0) throw new Missing("VS Code shows no window.");
    await sleep(700);
    const size = await window.size();
    if (size.width === FRAME.width && size.height === FRAME.height) return;
    width += FRAME.width - size.width;
    height += FRAME.height - size.height;
  }
  throw new Missing("The VS Code window did not take the size of the frames.");
}

async function clearToasts(window) {
  const shown = () =>
    window.evaluate(
      `document.querySelectorAll(".notifications-toasts.visible .notification-toast").length`,
    );
  if ((await shown()) === 0) return;
  await window.command("Notifications: Clear All Notifications");
  await until("the notifications to go", async () => (await shown()) === 0);
}

/** After a failure: the last frame and the logs, in <out>/failed. They are not evidence. */
async function keepLogs(run) {
  const dir = join(outDir, "failed");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const logs = join(run.folders.userData, "logs");
  if (existsSync(logs)) writeFileSync(join(dir, "lemon.log"), run.lemonLog());
  const standin = join(run.folders.agents, "standin.log");
  if (existsSync(standin)) cpSync(standin, join(dir, "standin.log"));
  if (!run.window) return;
  writeFileSync(join(dir, "window.txt"), await run.window.allText());
  writeFileSync(join(dir, "window.png"), await run.window.capture());
}

await main();
