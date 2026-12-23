// Runs on the desktop, in the temporary folder that remote-real.mjs had made there: starts a VS Code
// of its own with the packed extension and the driver, carries the laptop's commands to the driver
// and its answers back (over the relay the workers of this project already use), and cleans up on
// every way out, also when the laptop is gone.
//   node desktop-runner.mjs <run folder>        LEMON_RR_RELAY=<address of the relay>
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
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
} from "./machine.mjs";
import { watchLoad } from "./load.mjs";
import { removeSessions, takeOut } from "./own-entries.mjs";

const kit = dirname(fileURLToPath(import.meta.url));
const run = process.argv[2];
const relay = process.env.LEMON_RR_RELAY;
const job = JSON.parse(readFileSync(join(kit, "job.json"), "utf8"));
/** The laptop writes its sign of life every 10 s; after this long without a new one it is gone. */
const GONE_MS = 120_000;
const LIMIT_MS = 50 * 60_000;

const say = (line) => console.log(line);
const get = async (name) => {
  const answer = await fetch(relay + "/files/" + job.prefix + "-" + name, {
    signal: AbortSignal.timeout(10_000),
  });
  return answer.ok ? answer.text() : null;
};
const post = async (name, body) => {
  const answer = await fetch(relay + "/return/" + job.prefix + "-" + name, {
    method: "POST",
    body,
    signal: AbortSignal.timeout(60_000),
  });
  if (!answer.ok) throw new Error("The relay did not take " + name + ": " + answer.status);
};

// ------------------------------------------------------------ the person's own agent settings

const claudeFolder = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
const codexFolder = process.env.CODEX_HOME || join(homedir(), ".codex");
/** The settings a run must leave as they were. No credential file is among them. */
const SETTINGS = {
  "Claude Code settings.json": join(claudeFolder, "settings.json"),
  "Claude Code settings.local.json": join(claudeFolder, "settings.local.json"),
  "Codex config.toml": join(codexFolder, "config.toml"),
  "Codex hooks.json": join(codexFolder, "hooks.json"),
  "Cursor hooks.json": join(homedir(), ".cursor", "hooks.json"),
  "Cursor mcp.json": join(homedir(), ".cursor", "mcp.json"),
};
const settingsNow = () =>
  Object.fromEntries(Object.entries(SETTINGS).map(([name, file]) => [name, hashOf(file)]));

/** Claude Code's own file, which every live session of the account writes. */
const claudeJson = join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json");

/** Takes out what the installed Claude Code wrote down about this run's own sessions. */
async function removeOwnEntries() {
  if (!job.real) return null;
  const { folders, sessions } = await removeSessions(claudeFolder, basename(run));
  const own = { folders, sessions, projects: 0, left: true, error: null };
  try {
    own.projects = await takeOut(claudeJson, run);
    own.left = existsSync(claudeJson) && readFileSync(claudeJson, "utf8").includes(basename(run));
  } catch (error) {
    own.error = error instanceof Error ? error.message : String(error);
  }
  return own;
}

// ------------------------------------------------------------------------------------- the run

const root = job.real ? join(run, "root") : join(run, "home", "root");
const home = job.real ? homedir() : join(run, "home");
const planFile = join(run, "plan.json");
const env = environment({
  standIns: !job.real,
  home,
  bin: join(run, "bin"),
  plan: planFile,
  model: job.model,
});
// The host's own times (its slow passes, scans and git status), for the logs of the run.
const trace = join(run, "spool-trace.log");
env.LEMON_SPOOL_TRACE = trace;
const plan = {
  role: "desktop",
  real: job.real,
  model: job.model,
  workspace: join(run, "ws", "expense-tracker"),
  root,
  userData: join(run, "u"),
  extensions: join(run, "x"),
  inbox: join(run, "inbox"),
  outbox: join(run, "outbox"),
  pictures: join(run, "pictures"),
  ready: join(run, "ready"),
  result: join(run, "result.json"),
  log: join(run, "driver.log"),
  standins: job.real ? null : { scenarios: join(run, "standins"), log: join(run, "standin.log") },
  versions: {},
};
const windowLog = join(run, "vscode.log");
const before = settingsNow();
const load = watchLoad();
let host = null;
let problem = null;
let stopped = false;

async function start() {
  for (const folder of [
    plan.userData,
    plan.extensions,
    plan.inbox,
    plan.outbox,
    plan.pictures,
    root,
  ])
    mkdirSync(folder, { recursive: true });
  if (!job.real) {
    makeHome(home);
    writeFileSync(plan.standins.log, "");
  }
  const vscode = installedVSCode();
  if (!vscode) throw new Error("No installed VS Code was found on the desktop.");
  makeWorkspace(plan.workspace, "desktop", env);
  const extension = installExtension({
    vscode,
    vsix: join(run, "lemon.vsix"),
    userData: plan.userData,
    extensions: plan.extensions,
    env,
    id: job.extension,
  });
  installDriver({ driver: join(kit, "driver"), extensions: plan.extensions });
  host = join(
    extension,
    "bin",
    target,
    process.platform === "win32" ? "lemon-host.exe" : "lemon-host",
  );
  if (!job.real)
    writeStandIns({
      bin: join(run, "bin"),
      scenarios: plan.standins.scenarios,
      host,
      log: plan.standins.log,
    });
  // The versions of the installed agents are part of the evidence, also of a stand-in run.
  plan.versions = {
    claude: versionOf("claude", process.env),
    codex: versionOf("codex", process.env),
  };
  writeSettings(plan.userData, root);
  writeFileSync(planFile, JSON.stringify(plan, null, 2));
  say("VS Code " + vscode + ", " + (job.real ? "real" : "stand-in") + " agents");
  return startWindow({
    vscode,
    workspace: plan.workspace,
    userData: plan.userData,
    extensions: plan.extensions,
    env,
    log: (text) => appendFileSync(windowLog, text),
  });
}

/** Carries commands and answers until the window ends, the laptop says stop, or it is gone. */
async function carry(window) {
  let open = true;
  void window.ended.then(() => (open = false)).catch(() => (open = false));
  const started = Date.now();
  let next = 1;
  let carrying = false;
  let greeted = false;
  let sign = "";
  let heard = Date.now();
  let looked = 0;
  while (open) {
    await sleep(250);
    try {
      if (!greeted && existsSync(plan.ready)) {
        await post("r0.json", JSON.stringify({ value: "ready" }));
        greeted = true;
        say("ready");
      }
      if (Date.now() - looked > 4000) {
        looked = Date.now();
        const now = await get("alive.json");
        if (now && now !== sign) {
          sign = now;
          heard = Date.now();
        }
        if ((await get("stop.json")) !== null) {
          say("the laptop said stop");
          stopped = true;
          break;
        }
      }
      if (!carrying) {
        const command = await get("c" + next + ".json");
        if (command) {
          const inbox = join(plan.inbox, "c" + next + ".json");
          writeFileSync(inbox + ".part", command);
          renameSync(inbox + ".part", inbox);
          carrying = true;
        }
      }
      const outbox = join(plan.outbox, "r" + next + ".json");
      if (carrying && existsSync(outbox)) {
        await post("r" + next + ".json", readFileSync(outbox));
        rmSync(outbox, { force: true });
        carrying = false;
        next += 1;
      }
    } catch (error) {
      say("relay: " + (error instanceof Error ? error.message : String(error)));
    }
    if (Date.now() - heard > GONE_MS) {
      problem = "the laptop gave no sign of life for " + GONE_MS / 1000 + " s";
      break;
    }
    if (Date.now() - started > LIMIT_MS) {
      problem = "the desktop's window ran for more than " + LIMIT_MS / 60_000 + " minutes";
      break;
    }
  }
  // A person would close the window: the driver ends its sessions and does it, also when the laptop
  // stopped early. The host goes after it, or the open window would start it again.
  if (open && (stopped || problem))
    writeFileSync(
      join(plan.inbox, "c" + (carrying ? next + 1 : next) + ".json"),
      JSON.stringify({ command: "quit" }),
    );
  for (let i = 0; i < 120 && open; i += 1) await sleep(500);
}

let cleaning = null;
function cleanUp() {
  cleaning ??= (async () => {
    const left = await stopRun({ folder: run, host, root, env });
    const result = existsSync(plan.result) ? JSON.parse(readFileSync(plan.result, "utf8")) : null;
    const logs = ["driver.log", "vscode.log", "standin.log", basename(trace)]
      .filter((name) => existsSync(join(run, name)))
      .map((name) => "== " + name + "\n" + readFileSync(join(run, name), "utf8").slice(-400_000));
    for (const { name, text } of lemonLogs(plan))
      logs.push("== LEMON: " + name + "\n" + text.slice(-400_000));
    await post("log.txt", logs.join("\n") || "no log").catch((error) => say(String(error)));
    if (existsSync(plan.pictures))
      for (const name of readdirSync(plan.pictures))
        await post("p-" + name, readFileSync(join(plan.pictures, name))).catch((error) =>
          say(String(error)),
        );
    const own = await removeOwnEntries();
    // This file is in the run folder too; Windows lets a running script's folder go.
    process.chdir(homedir());
    const removed = removeFolder(run);
    const end = {
      problem:
        problem ??
        result?.error ??
        (result || stopped ? null : "the desktop's driver wrote no result"),
      problems: result?.problems ?? [],
      left: left.map((p) => p.name),
      stillRunning: processesOf(run).map((p) => p.name),
      removed,
      own,
      settings: { before, after: settingsNow() },
      load: { processors: load.processors, samples: load.samples },
      // An agent that ran here may have written the run's folder into one of them.
      mentions: Object.entries(SETTINGS)
        .filter(
          ([, file]) => existsSync(file) && readFileSync(file, "utf8").includes(basename(run)),
        )
        .map(([name]) => name),
    };
    await post("end.json", JSON.stringify(end)).catch((error) => say(String(error)));
    say("processes left: " + end.stillRunning.length + ", folder removed: " + removed);
    if (end.problem) say("problem: " + end.problem);
    return end;
  })();
  return cleaning;
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"])
  process.on(signal, () => void cleanUp().then(() => process.exit(1)));

try {
  await carry(await start());
} catch (error) {
  problem = error instanceof Error ? error.message : String(error);
}
const end = await cleanUp();
process.exit(end.problem || end.stillRunning.length > 0 || !end.removed ? 1 : 0);
