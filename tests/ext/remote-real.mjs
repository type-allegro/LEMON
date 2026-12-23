#!/usr/bin/env node
// B06 of docs/extension.md section 0 on two real computers, in one command on the laptop (Linux):
//
//   node tests/ext/remote-real.mjs [--real] [--out <folder>] [--keep]
//
// It installs the packed extension into a temporary VS Code here (under xvfb-run) and into another
// one on the real desktop (Windows), pairs the two over the tailnet the way a person does, and from
// the laptop's LEMON window watches, approves, denies and messages a session there, has a Run done
// there and applies it once, and starts a task there. Then it cuts the link for more than a minute
// while the desktop goes on, lets it come back by itself, and compares the events of both computers
// by ID. It writes <out>/B06/desktop.md with its frames, and run.json (of which commit, VSIX files
// and agents they are; the final demo asks), and cleans up both computers on every exit.
//
//   --real            the agents installed and signed in on the desktop (Claude Code on --model).
//                     Without it: the stand-in agents of section 7.9 on both sides, no model call.
//                     No agent runs on the laptop in either mode, and LEMON there has a temporary
//                     home, so no agent file of the laptop's person can change.
//   --out             where the evidence goes (default .lemon-dev/beta/evidence).
//   --keep            also keep the logs of a run that passed, in <out>/.runs/remote-real-<time>. The
//                     logs of a failed run are always kept there, and its evidence is not written.
//   --vsix            the laptop's VSIX (default out/lemon-vscode-<version>-linux-x64.vsix).
//   --desktop-vsix    the desktop's VSIX: a path here, or the name of a file already in the relay's
//                     folder (default out/lemon-vscode-<version>-win32-x64.vsix).
//   --model           the model of the real Claude Code sessions (default claude-haiku-5-5).
//
// The desktop is reached with .lemon-dev/tools/desk-run.mjs of the main checkout, which runs one
// PowerShell script there; commands and answers of the scenario travel over the same relay.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  childrenOf,
  environment,
  hashOf,
  installDriver,
  installExtension,
  installedVSCode,
  lemonLogs,
  makeHome,
  makeWorkspace,
  processesOf,
  removeFolder,
  sleep,
  startWindow,
  stopRun,
  target,
  versionOf,
  writeSettings,
  writeStandIns,
} from "./remote-real/machine.mjs";
import { loadBetween, watchLoad } from "./remote-real/load.mjs";
import { record, render } from "./remote-real/report.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const kit = join(here, "remote-real");

// ------------------------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const FLAGS = ["--real", "--keep"];
const VALUES = ["--out", "--vsix", "--desktop-vsix", "--model"];
const usage =
  "Usage: node tests/ext/remote-real.mjs [--real] [--out <folder>] [--keep] [--vsix <file>] [--desktop-vsix <file or relay name>] [--model <model>]";
const given = {};
for (let i = 0; i < argv.length; i += 1) {
  const [name, inline] = argv[i].split(/=(.*)/s);
  if (FLAGS.includes(name) && inline === undefined) given[name.slice(2)] = true;
  else if (VALUES.includes(name) && (inline ?? argv[i + 1]) !== undefined)
    given[name.slice(2)] = inline ?? argv[(i += 1)];
  else {
    console.error("Unknown argument " + argv[i] + ".\n" + usage);
    process.exit(2);
  }
}
const real = given.real === true;
const model = given.model ?? "claude-haiku-5-5";
if (!/^claude-(haiku|sonnet)-[0-9-]+$/.test(model)) {
  console.error("The real sessions run on a Haiku or Sonnet model, not on " + model + ".");
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(join(repo, "extension", "package.json"), "utf8"));
const packed = (name) =>
  join(repo, "out", "lemon-vscode-" + manifest.version + "-" + name + ".vsix");
const out = resolve(given.out ?? join(repo, ".lemon-dev", "beta", "evidence"));

// ---------------------------------------------------------------------------------- the road

/** The checkout the coordinator works in: its .lemon-dev has the relay and desk-run.mjs. */
const main = dirname(
  execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: repo,
    encoding: "utf8",
  }).trim(),
);
const dev = join(main, ".lemon-dev");
const deskRun = join(dev, "tools", "desk-run.mjs");
const relayFiles = join(dev, "relay", "files");
const incoming = join(dev, "incoming");

async function run() {
  if (process.platform !== "linux") throw new Error("The laptop of this scenario runs Linux.");
  for (const needed of [deskRun, relayFiles, incoming])
    if (!existsSync(needed)) throw new Error("No " + needed + ": the desktop cannot be reached.");
  const vsix = resolve(given.vsix ?? packed(target));
  if (!existsSync(vsix))
    throw new Error("No VSIX at " + vsix + ". Build it with node scripts/package-extension.mjs.");
  const asked = given["desktop-vsix"] ?? packed("win32-x64");
  const there = existsSync(resolve(asked)) ? resolve(asked) : join(relayFiles, basename(asked));
  if (!existsSync(there))
    throw new Error("No VSIX for the desktop at " + asked + " or in " + relayFiles + ".");
  const vscode = installedVSCode();
  if (!vscode) throw new Error("No installed VS Code was found on the laptop. Set LEMON_VSCODE.");

  // What run.json says of this run: the commit of the programs, the two files that are installed.
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  const fileOf = (path) => ({ file: basename(path), sha256: hashOf(path) });
  const installed = { laptop: fileOf(vsix), desktop: fileOf(there) };

  const started = Date.now();
  const tag = randomBytes(4).toString("hex");
  const prefix = "rr-" + tag;
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "lemon-rr-")));
  const logs = join(folder, "logs");
  const staged = join(folder, "out");
  mkdirSync(logs, { recursive: true });
  mkdirSync(staged, { recursive: true });
  const say = (line) => {
    console.log(line);
    appendFileSync(join(logs, "runner.log"), new Date().toISOString() + " " + line + "\n");
  };
  say(
    "Two-computer run " +
      tag +
      " (" +
      (real ? "real agents on " + model : "stand-in agents") +
      "), out " +
      out,
  );

  const state = { window: null, desk: null, env: null, host: null, root: join(folder, "root") };
  let over = null;
  /** Ends both sides and removes what the run made. Safe to call more than once. */
  const finish = () => {
    over ??= (async () => {
      writeFileSync(join(relayFiles, prefix + "-stop.json"), "{}");
      const left = await stopRun({ folder, host: state.host, root: state.root, env: state.env });
      if (left.length > 0)
        say("still running on the laptop: " + left.map((p) => p.name).join(", "));
      if (state.desk) {
        // The desktop ends its window and its host, sends its logs and removes its folder.
        const done = await Promise.race([state.desk.ended, sleep(240_000).then(() => null)]);
        if (done === null) {
          say("The desktop did not finish cleaning up within 4 minutes.");
          state.desk.stop();
        }
      }
      clearInterval(state.alive);
      state.follow?.();
      const end = join(incoming, prefix + "-end.json");
      const desktopEnd = existsSync(end) ? JSON.parse(readFileSync(end, "utf8")) : null;
      for (const name of readdirSync(incoming).filter((n) => n.startsWith(prefix + "-"))) {
        // The answers of the scenario itself are removed as they are read; what is left are logs.
        if (!/-r\d+\.json$/.test(name))
          copyFileSync(join(incoming, name), join(logs, name.slice(prefix.length + 1)));
        rmSync(join(incoming, name), { force: true });
      }
      for (const name of readdirSync(relayFiles).filter((n) => n.startsWith(prefix + "-")))
        rmSync(join(relayFiles, name), { force: true });
      return { left, desktopEnd };
    })();
    return over;
  };
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      say("Stopped by " + signal + "; cleaning up both computers.");
      void finish().then(() => {
        removeFolder(folder);
        process.exit(1);
      });
    });

  let facts = null;
  const failures = [];
  const settings = laptopSettings();
  const before = hashes(settings);
  const load = watchLoad();
  try {
    startDesktop(state, { prefix, folder, there, say });
    const plan = prepareLaptop(state, { prefix, folder, staged, logs, vsix, vscode });
    await ready(state, prefix, say);
    say("The desktop's window is ready; starting the laptop's.");
    const window = startWindow({
      vscode,
      workspace: plan.workspace,
      userData: plan.userData,
      extensions: plan.extensions,
      env: state.env,
      log: (text) => appendFileSync(join(logs, "laptop-vscode.log"), text),
    });
    state.follow = follow(plan.log, (line) => say("  " + line));
    const minutes = 45;
    const late = await Promise.race([
      window.ended.then(() => false),
      sleep(minutes * 60_000).then(() => true),
    ]);
    if (late) failures.push("The laptop's window ran for more than " + minutes + " minutes.");
    if (existsSync(plan.result)) {
      const result = JSON.parse(readFileSync(plan.result, "utf8"));
      facts = result.facts;
      if (result.error) failures.push(result.error);
      failures.push(...result.problems);
    } else failures.push("The laptop's driver wrote no result.");
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }

  const { left, desktopEnd } = await finish();
  if (left.length > 0) failures.push("Processes of the run are left on the laptop.");
  if (!desktopEnd) failures.push("The desktop did not say how it ended.");
  else {
    if (desktopEnd.problem) failures.push("On the desktop: " + desktopEnd.problem);
    failures.push(...desktopEnd.problems.map((p) => "On the desktop: " + p));
    if (desktopEnd.stillRunning.length > 0)
      failures.push("Still running on the desktop: " + desktopEnd.stillRunning.join(", "));
    if (desktopEnd.mentions.length > 0)
      failures.push(
        "Settings of the desktop name the run's folder: " + desktopEnd.mentions.join(", "),
      );
    if (desktopEnd.own?.left)
      failures.push(
        "Claude Code's .claude.json on the desktop still names the run's folder" +
          (desktopEnd.own.error ? ": " + desktopEnd.own.error : "."),
      );
    if (!desktopEnd.removed)
      failures.push("The temporary folder on the desktop could not be removed.");
  }
  const after = hashes(settings);
  const mentions = Object.entries(settings)
    .filter(([, file]) => existsSync(file) && readFileSync(file, "utf8").includes(folder))
    .map(([name]) => name);
  if (mentions.length > 0)
    failures.push("Settings of the laptop name the run's folder: " + mentions.join(", "));

  const complete = facts?.ended !== undefined && desktopEnd;
  if (facts)
    writeFileSync(
      join(logs, "facts.json"),
      JSON.stringify({ facts, desktopEnd, failures, laptopLoad: load.samples }, null, 2),
    );
  if (complete) {
    const ended = Date.now();
    const text = render({
      facts,
      failures,
      desktopEnd,
      real,
      model,
      started,
      ended,
      command: "node tests/ext/remote-real.mjs" + (real ? " --real" : ""),
      laptop: {
        agents: {
          claude: versionOf("claude", process.env),
          codex: versionOf("codex", process.env),
        },
        vsix: basename(vsix),
        settings: { before, after },
        load,
      },
      desktop: { vsix: "lemon-vscode-" + manifest.version + "-win32-x64.vsix" },
      frames: readdirSync(join(staged, "B06")).filter((name) => name.endsWith(".png")),
      hide: [homedir(), folder, basename(homedir())],
    });
    writeFileSync(join(staged, "B06", "desktop.md"), text);
    writeFileSync(
      join(staged, "B06", "run.json"),
      record({ commit, real, started, ended, vsix: installed }),
    );
  }
  const passed = failures.length === 0 && complete;
  if (passed) {
    const evidence = join(out, "B06");
    mkdirSync(evidence, { recursive: true });
    // Only the files this command writes are replaced; another scenario's file stays.
    for (const name of readdirSync(evidence))
      if (["desktop.md", "run.json"].includes(name) || /^remote-.*\.png$/.test(name))
        rmSync(join(evidence, name));
    for (const name of readdirSync(join(staged, "B06")))
      copyFileSync(join(staged, "B06", name), join(evidence, name));
    say("Wrote " + evidence + ": " + readdirSync(join(staged, "B06")).sort().join(", "));
  }
  if (!passed || given.keep) {
    const kept = join(
      out,
      ".runs",
      "remote-real-" + new Date(started).toISOString().replace(/[-:]/g, "").slice(0, 15),
    );
    mkdirSync(kept, { recursive: true });
    cpSync(logs, kept, { recursive: true });
    for (const name of ["laptop-driver.log", "laptop-standin.log"])
      if (existsSync(join(folder, name))) copyFileSync(join(folder, name), join(kept, name));
    for (const { name, text } of lemonLogs({ userData: join(folder, "u"), root: state.root }))
      appendFileSync(join(kept, "laptop-lemon.log"), "== " + name + "\n" + text);
    if (!passed) cpSync(staged, join(kept, "out"), { recursive: true });
    say("Logs: " + kept);
  }
  const removed = removeFolder(folder);
  const leftHere = processesOf(folder);
  if (!removed || leftHere.length > 0)
    failures.push("The laptop's temporary folder or a process of it is left.");
  for (const failure of failures) console.log("FAILED: " + failure);
  const busy = (samples = []) => {
    const seen = loadBetween(samples, started, Date.now() + 60_000);
    return seen ? seen.mean + "% (highest " + seen.highest + "%)" : "unknown";
  };
  console.log(
    "CPU load during the run: laptop " +
      busy(load.samples) +
      ", desktop " +
      busy(desktopEnd?.load?.samples) +
      ".",
  );
  console.log(
    (failures.length === 0 ? "Passed" : "Failed") +
      " in " +
      Math.round((Date.now() - started) / 1000) +
      " s. Laptop: folder removed " +
      removed +
      ", processes left " +
      leftHere.length +
      ". Desktop: folder removed " +
      (desktopEnd?.removed ?? "unknown") +
      ", processes left " +
      (desktopEnd?.stillRunning.length ?? "unknown") +
      ".",
  );
  return failures.length === 0 ? 0 : 1;
}

/** Says every new line of a growing file. Returns how to stop. */
function follow(file, line) {
  let read = 0;
  const look = () => {
    if (!existsSync(file)) return;
    const lines = readFileSync(file, "utf8").split("\n").slice(0, -1);
    // The driver's own time stands before each line; ours is in runner.log.
    for (const text of lines.slice(read)) line(text.replace(/^\S+Z /, ""));
    read = lines.length;
  };
  const timer = setInterval(look, 500);
  return () => {
    clearInterval(timer);
    look();
  };
}

/** The agents' settings on the laptop. No agent runs here; the hashes show that nothing changed. */
function laptopSettings() {
  const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const codex = process.env.CODEX_HOME || join(homedir(), ".codex");
  return {
    "Claude Code settings.json": join(claude, "settings.json"),
    "Codex config.toml": join(codex, "config.toml"),
    "Codex hooks.json": join(codex, "hooks.json"),
    "Cursor hooks.json": join(homedir(), ".cursor", "hooks.json"),
    "Cursor mcp.json": join(homedir(), ".cursor", "mcp.json"),
  };
}
const hashes = (files) =>
  Object.fromEntries(Object.entries(files).map(([name, file]) => [name, hashOf(file)]));

// -------------------------------------------------------------------------------- the desktop

/** Puts the desktop's half on the relay and starts it there with desk-run.mjs. */
function startDesktop(state, { prefix, folder, there, say }) {
  const files = {};
  const collect = (dir, base) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = base ? base + "/" + entry.name : entry.name;
      if (entry.isDirectory()) collect(join(dir, entry.name), rel);
      else if (!entry.name.endsWith(".test.mjs"))
        files[rel] = readFileSync(join(dir, entry.name), "utf8");
    }
  };
  collect(kit, "");
  files["job.json"] = JSON.stringify({
    prefix,
    real,
    model: real ? model : null,
    extension: manifest.publisher + "." + manifest.name,
  });
  const put = (name, write) => {
    const file = join(relayFiles, prefix + "-" + name);
    write(file);
    return { name: prefix + "-" + name, sha: hashOf(file) };
  };
  const bundle = put("kit.json", (file) => writeFileSync(file, JSON.stringify(files)));
  const vsix = put("lemon.vsix", (file) => copyFileSync(there, file));
  const sign = join(relayFiles, prefix + "-alive.json");
  const beat = () => {
    writeFileSync(sign + ".part", JSON.stringify({ at: Date.now() }));
    renameSync(sign + ".part", sign);
  };
  beat();
  state.alive = setInterval(beat, 10_000);
  const script = join(folder, "desktop.ps1");
  writeFileSync(
    script,
    String.raw`
# What earlier runs of this command left of desk-run.mjs here, and this script itself.
Get-ChildItem .lemon-dev -File |
  Where-Object { $_.Name -match '^rr-[0-9a-f]{8}-.*\.(json|ps1)$' -and $_.LastWriteTime -lt (Get-Date).AddMinutes(-10) } |
  Remove-Item -Force -ErrorAction SilentlyContinue
Get-ChildItem .lemon-dev -File -Filter '@@PREFIX@@-*.ps1' | Remove-Item -Force -ErrorAction SilentlyContinue
$dir = Join-Path $env:TEMP 'lemon-@@PREFIX@@'
New-Item -ItemType Directory -Path $dir | Out-Null
$ended = 1
try {
  foreach ($f in @(@('@@KIT@@', 'kit.json', '@@KITSHA@@'), @('@@VSIX@@', 'lemon.vsix', '@@VSIXSHA@@'))) {
    curl.exe --noproxy '*' -fsS "$relay/files/$($f[0])" -o (Join-Path $dir $f[1])
    if ($LASTEXITCODE -or (Get-FileHash (Join-Path $dir $f[1])).Hash -ne $f[2]) { throw "transfer of $($f[1])" }
  }
  $bundle = [IO.File]::ReadAllText((Join-Path $dir 'kit.json')) | ConvertFrom-Json -AsHashtable
  foreach ($name in $bundle.Keys) {
    $file = Join-Path (Join-Path $dir 'kit') $name
    New-Item -ItemType Directory -Force -Path (Split-Path $file) | Out-Null
    [IO.File]::WriteAllText($file, $bundle[$name])
  }
  $env:LEMON_RR_RELAY = $relay
  node (Join-Path $dir 'kit/desktop-runner.mjs') $dir
  $ended = $LASTEXITCODE
} finally {
  for ($i = 0; $i -lt 20 -and (Test-Path $dir); $i++) {
    Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue
    if (Test-Path $dir) { Start-Sleep -Milliseconds 500 }
  }
  "run folder left: $(Test-Path $dir)"
}
if ($ended) { throw "the desktop's runner ended with exit $ended" }
`
      .replaceAll("@@PREFIX@@", prefix)
      .replace("@@KIT@@", bundle.name)
      .replace("@@KITSHA@@", bundle.sha)
      .replace("@@VSIX@@", vsix.name)
      .replace("@@VSIXSHA@@", vsix.sha),
  );
  const desk = spawn(process.execPath, [deskRun, prefix, basename(script)], {
    // Its command line does not name the run folder: the laptop's own cleanup must not end it.
    cwd: folder,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ORC_DESK_TIMEOUT: "3600" },
    // A signal of the terminal must not end it before the desktop has cleaned up.
    detached: true,
  });
  const lines = [];
  for (const stream of [desk.stdout, desk.stderr])
    stream.on("data", (chunk) => {
      lines.push(chunk.toString("utf8"));
      appendFileSync(join(folder, "logs", "desk-run.log"), chunk);
    });
  const ended = new Promise((done) => desk.once("close", (code) => done(code ?? 1)));
  state.desk = { ended, code: null, said: () => lines.join(""), stop: () => desk.kill() };
  void ended.then((code) => (state.desk.code = code));
  say("Started the desktop's half with desk-run.mjs.");
}

/** Waits for the desktop's window; its end before that is the failure. */
async function ready(state, prefix, say) {
  const file = join(incoming, prefix + "-r0.json");
  const until = Date.now() + 10 * 60_000;
  while (!existsSync(file)) {
    if (state.desk.code !== null)
      throw new Error(
        "The desktop's half ended before its window was ready: " +
          state.desk.said().trim().slice(-1500),
      );
    if (Date.now() > until)
      throw new Error("The desktop's window was not ready within 10 minutes.");
    await sleep(500);
  }
  rmSync(file, { force: true });
}

// --------------------------------------------------------------------------------- the laptop

/** The laptop's VS Code: its own user data, extensions, home and LEMON root in the run folder. */
function prepareLaptop(state, { prefix, folder, staged, logs, vsix, vscode }) {
  const home = join(folder, "home");
  const plan = {
    role: "laptop",
    real,
    model,
    out: staged,
    pictures: logs,
    workspace: join(folder, "ws", "travel-notes"),
    root: state.root,
    userData: join(folder, "u"),
    extensions: join(folder, "x"),
    result: join(folder, "result.json"),
    log: join(folder, "laptop-driver.log"),
    standins: { scenarios: join(folder, "standins"), log: join(folder, "laptop-standin.log") },
    relay: { files: relayFiles, incoming, prefix },
    versions: {},
  };
  for (const dir of [plan.userData, plan.extensions]) mkdirSync(dir, { recursive: true });
  mkdirSync(plan.root, { mode: 0o700 });
  makeHome(home);
  const planFile = join(folder, "plan.json");
  state.env = environment({ standIns: true, home, bin: join(folder, "bin"), plan: planFile });
  makeWorkspace(plan.workspace, "laptop", state.env);
  const extension = installExtension({
    vscode,
    vsix,
    userData: plan.userData,
    extensions: plan.extensions,
    env: state.env,
    id: manifest.publisher + "." + manifest.name,
  });
  installDriver({ driver: join(kit, "driver"), extensions: plan.extensions });
  state.host = join(extension, "bin", target, "lemon-host");
  writeStandIns({
    bin: join(folder, "bin"),
    scenarios: plan.standins.scenarios,
    host: state.host,
    log: plan.standins.log,
  });
  writeSettings(plan.userData, plan.root);
  writeFileSync(planFile, JSON.stringify(plan, null, 2));
  return plan;
}

// ------------------------------------------------------------------------------------ display

// The laptop's window lives on a display of its own: under xvfb-run unless the caller did that. The
// parent waits for the child, whose own handlers clean up on Ctrl+C.
if (process.env.LEMON_REMOTE_REAL_XVFB !== "1") {
  if (spawnSync("xvfb-run", ["--help"], { stdio: "ignore" }).status !== 0) {
    console.error("xvfb-run is needed: the laptop's window opens on a display of its own.");
    process.exit(1);
  }
  // In a group of its own, so that Ctrl+C does not end the display under the cleanup: only the
  // command itself is told, and xvfb-run ends after it.
  const child = spawn(
    "xvfb-run",
    ["-a", "-s", "-screen 0 1600x1000x24", process.execPath, ...process.argv.slice(1)],
    { stdio: "inherit", detached: true, env: { ...process.env, LEMON_REMOTE_REAL_XVFB: "1" } },
  );
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(signal, () => {
      for (const p of childrenOf(child.pid))
        if (p.command.includes("remote-real.mjs")) process.kill(p.pid, signal);
    });
  child.on("close", (code) => process.exit(code ?? 1));
} else {
  process.exit(
    await run().catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }),
  );
}
