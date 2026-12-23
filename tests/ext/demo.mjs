// The final demo of beta item B28 (docs/extension.md section 26.1), driven from start to end: a fresh
// copy of a small repository, VS Code with the packed extension in the profile "LEMON Demo", and
// the nine steps through what a person uses. Every step saves frames of the whole window under
// --out/frames and says in --out/demo.log what was checked.
//
//   node tests/ext/demo.mjs                 the stand-in agents: no model, nothing of the person's
//   node tests/ext/demo.mjs --real          the installed, signed-in agents, in a temporary
//                                           repository; run it under the real-sessions lock
//   --task <folder>      the task: what the agents are asked, the repository they work in, and the
//                        names the steps wait for (tests/ext/demo/README.md). A folder outside this
//                        repository; without it the task of the rehearsal, tests/ext/demo itself
//   --check              only checks the task, and the frames of --remote: starts nothing
//   --steps 1,2,5        only these steps, with the ones they stand on
//   --out <folder>       where frames/, demo.log and result.json go
//   --profile <name>     the VS Code profile of the window ("LEMON Demo")
//   --person             the person's own VS Code instead of a temporary one: its user data and its
//                        profile; a new window of it when it is running (see tests/ext/demo/person.mjs)
//   --remote <folder>    where step 8 finds the frames of the real desktop: the folder B06 that
//                        tests/ext/remote-real.mjs wrote for this commit and VSIX. Frames of another
//                        one end the demo before it starts. Without the option: those of
//                        .lemon-dev/beta/evidence/B06 when they are of this commit and VSIX, else a
//                        second LEMON host of this computer in place of desktop
//   --keep               leaves the temporary folder
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
  agentFiles,
  protect,
  removeClaudeTraces,
  removeCursorTraces,
  sha256,
} from "./demo/backup.mjs";
import { framesOfDesktop } from "./demo/b06.mjs";
import { desktopOf } from "./demo/desktop.mjs";
import { Host, hostBinary } from "./demo/host.mjs";
import * as setup from "./demo/setup.mjs";
import { writeScenarios } from "./demo/standins.mjs";
import { inherited, lendProfile, openWindow, personData, runningVSCode } from "./demo/person.mjs";
import { Stage } from "./demo/stage.mjs";
import { finish, NEEDS, STEPS } from "./demo/steps.mjs";
import { checkTask, keepTask, REHEARSAL, taskRecord } from "./demo/task.mjs";
import { launch, sleep, startDisplay, Window } from "./demo/vscode.mjs";

const VERSIONS = {
  claude: "2.1.354 (Claude Code)",
  codex: "codex-cli 0.177.4",
  "cursor-agent": "2026.12.15-99da7c2",
};

function options(argv) {
  const all = {
    real: false,
    person: false,
    keep: false,
    check: false,
    task: REHEARSAL,
    steps: Object.keys(STEPS),
    out: null,
    profile: "LEMON Demo",
    remote: null,
  };
  const flags = ["--real", "--person", "--keep", "--check"];
  for (let i = 0; i < argv.length; i += 1) {
    const [name, inline] = argv[i].split(/=(.*)/s);
    const value = () => {
      const found = inline ?? argv[(i += 1)];
      if (!found) throw new Error(`${name} needs a value.`);
      return found;
    };
    if (flags.includes(name)) all[name.slice(2)] = true;
    else if (name === "--steps")
      all.steps = value()
        .split(",")
        .map((s) => s.trim());
    else if (name === "--out") all.out = resolve(value());
    else if (name === "--remote") all.remote = resolve(value());
    else if (name === "--task") all.task = resolve(value());
    else if (name === "--profile") all.profile = value();
    else throw new Error(`Unknown option ${argv[i]}. See the head of tests/ext/demo.mjs.`);
  }
  for (const step of all.steps)
    if (!STEPS[step]) throw new Error(`There is no step ${step}: the steps are 1 to 9.`);
  all.out ??= join(
    setup.repo,
    ".lemon-dev",
    "reports",
    "beta-final",
    all.real ? "real" : "stand-in",
  );
  return all;
}

/** The asked steps with those they stand on, in order, and those left out before the last one. */
function plan(asked) {
  const wanted = new Set(asked);
  for (let grew = true; grew;) {
    grew = false;
    for (const step of [...wanted])
      for (const need of NEEDS[step] ?? []) if (!wanted.has(need)) grew = !!wanted.add(need);
  }
  // The question and the denial of the first turn need its end before other work begins.
  if (wanted.has("2") && [...wanted].some((step) => Number(step) > 4)) {
    wanted.add("3");
    wanted.add("4");
  }
  const steps = Object.keys(STEPS).filter((step) => wanted.has(step));
  const last = Math.max(0, ...steps.map(Number));
  return {
    steps,
    left: Object.keys(STEPS).filter((step) => !wanted.has(step) && Number(step) < last),
  };
}

/**
 * The lock of the runs that change the person's agent settings, in the main checkout: one at a time
 * on this computer. Where there is no such file, nobody shares the computer.
 */
function realLock() {
  const common = setup.git(
    setup.repo,
    process.env,
    ...["rev-parse", "--path-format=absolute", "--git-common-dir"],
  );
  return join(dirname(common.trim()), ".lemon-dev", "tmp", "real-sessions.lock");
}

const free = (file) => spawnSync("flock", ["--nonblock", file, "true"]).status === 0;

const asked = options(process.argv.slice(2));
const { steps, left } = plan(asked.steps);
// Everything that can be wrong with what was given is said here, before anything is started.
const stop = (text, reasons) => {
  console.error([text, ...reasons].join("\n  - "));
  process.exit(1);
};
const { task, problems } = checkTask(asked.task, { real: asked.real, left });
if (problems.length)
  stop(`The task in ${asked.task} cannot be used (tests/ext/demo/README.md)`, problems);
const { prompts } = task;
const vsix = setup.releaseVsix();
const commit = setup.git(setup.repo, process.env, "rev-parse", "HEAD").trim();
const packed = sha256(readFileSync(vsix.path));
const remote = framesOfDesktop(
  asked.remote ?? join(setup.repo, ".lemon-dev", "beta", "evidence", "B06"),
  { commit, sha256: packed, real: asked.real },
);
if (asked.remote && remote.refused)
  stop(`The frames of ${asked.remote} cannot be used`, remote.refused);
if (asked.check) {
  console.log(
    `The task ${task.names.folder} is whole. ${remote.refused ? `Step 8 would run with a second host of this computer: ${remote.refused.join("; ")}` : `Step 8 has the frames of ${remote.folder}`}.`,
  );
  process.exit(0);
}
const began = Date.now();
rmSync(join(asked.out, "frames"), { recursive: true, force: true });
for (const name of ["demo.log", "result.json", "failed.png", "task"])
  rmSync(join(asked.out, name), { recursive: true, force: true });
mkdirSync(join(asked.out, "task"), { recursive: true });
keepTask(task, join(asked.out, "task"));
if (steps.includes("8") && remote.refused)
  console.log(`Step 8 has no frames of the real desktop: ${remote.refused.join("; ")}`);
const say = (text) => {
  console.log(text);
  writeFileSync(join(asked.out, "demo.log"), text + "\n", { flag: "a" });
};

// One short folder outside every repository holds all of it: on the disk, not in a small /tmp.
const temporary = process.env.TMPDIR ?? "/var/tmp";
const run = mkdtempSync(join(temporary, "lemon-demo-"));
const at = (...parts) => join(run, ...parts);
const folder = at("ws", task.names.folder);
const parts = { display: null, code: null, host: null, desktop: null, profile: null };

/** Ends everything this run started, on every way out. Synchronous: it also runs from "exit". */
let ended = false;
function end() {
  if (ended) return;
  ended = true;
  for (const stop of [
    () => parts.code?.kill(),
    () => parts.host?.stop(),
    () => parts.desktop?.stop(),
    () => parts.display?.stop(),
  ])
    try {
      stop();
    } catch (error) {
      say(`While ending: ${error.message}`);
    }
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    for (let i = 0; i < 20 && setup.processesOf(run).length; i += 1) {
      if (i === 5 || signal === "SIGKILL")
        for (const pid of setup.processesOf(run))
          try {
            process.kill(pid, signal);
          } catch {
            // It has ended meanwhile.
          }
      spawnSync("sleep", ["0.2"]);
    }
  }
  // After VS Code has ended: it writes its windows into its own files on the way out.
  parts.profile?.();
  const left = setup.processesOf(run);
  say(left.length ? `Processes left: ${left.join(", ")}` : "No process of this run is left.");
  if (!asked.keep) rmSync(run, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

let guard = null;
if (asked.real) {
  const lock = realLock();
  if (existsSync(lock) && free(lock))
    throw new Error(`Take the lock first: flock ${lock} node tests/ext/demo.mjs --real`);
  // Orca gives its terminals a Claude Code folder of their own (CLAUDE_CONFIG_DIR); VS Code opened
  // from the desktop uses ~/.claude. The demo takes the one it is given, and says which.
  const { CLAUDE_CONFIG_DIR: given, CODEX_HOME: codexHome } = process.env;
  const claudeDir = given || join(homedir(), ".claude");
  say(`Claude Code uses ${claudeDir} (CLAUDE_CONFIG_DIR is ${given ? "set" : "not set"})`);
  say(`Codex uses ${codexHome || join(homedir(), ".codex")}, Cursor ${join(homedir(), ".cursor")}`);
  // Before anything is written: is somebody signed in there?
  const out = setup.signedOut(
    setup.environment({ real: true, home: "", bin: "", display: process.env.DISPLAY ?? "" }),
  );
  if (out.length) {
    say(`Nothing was changed. Sign in first: ${out.join("; ")}.`);
    end();
    process.exit(1);
  }
  say("Claude Code, Codex and Cursor are signed in there");
  const links = setup.cursorLinks();
  say(`Cursor's agent: ${links}`);
  // What Connect and the agents change comes back on every way out; what other sessions of the
  // person write meanwhile stays.
  guard = protect({
    entries: agentFiles(process.env, homedir()),
    dir: mkdtempSync(join(temporary, "lemon-demo-backup-")),
    home: homedir(),
    folders: [run],
    log: say,
    onSignal: end,
    first: () => {
      end();
      const gone = [...removeClaudeTraces(run, claudeDir), ...removeCursorTraces(run, homedir())];
      say(`Removed what the agents kept of this run: ${gone.join(", ") || "nothing"}`);
      const now = setup.cursorLinks();
      say(
        now === links
          ? "Cursor's agent is the program it was"
          : `CURSOR'S AGENT WAS REPLACED during this run. Before: ${links}. Now: ${now}`,
      );
      return now === links;
    },
  });
} else {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(signal, () => {
      end();
      process.exit(130);
    });
}
process.on("exit", end);

const result = {
  mode: asked.real ? "real" : "stand-in",
  window: asked.person ? "the person's VS Code" : "a VS Code of the demo's own",
  profile: asked.profile,
  task: taskRecord(task),
  commit,
  vsix: { file: basename(vsix.path), version: vsix.version, sha256: packed },
  date: new Date().toISOString(),
  steps,
  agents: {},
};
let stage = null;
let failed = null;
try {
  parts.display = await startDisplay();
  const home = at("home");
  const bin = at("bin");
  if (!asked.real) setup.makeHome(home);
  const env = setup.environment({ real: asked.real, home, bin, display: parts.display.display });
  setup.makeRepository(folder, env, task, task.stages);
  const { program, cli } = setup.installedVSCode();
  const root = at("root");
  mkdirSync(root, { mode: 0o700 });
  const own = setup.settings({ root });
  const where = {
    ...(asked.person ? personData() : { userData: at("u"), extensions: at("x") }),
    profile: asked.profile,
    env,
  };
  const running = asked.person ? runningVSCode(where.userData) : null;
  result.windowWasOpen = running !== null;
  const foreign = running ? inherited(running, env) : [];
  if (foreign.length)
    throw new Error(
      `The open VS Code was started with ${foreign.join(", ")}: its windows would use other settings of the agents than this demo. Close it, or start it from the desktop.`,
    );
  if (asked.person)
    parts.profile = lendProfile({
      ...where,
      own: setup.profileSettings(own),
      open: running !== null,
    });
  else {
    for (const path of [where.userData, where.extensions]) mkdirSync(path, { recursive: true });
    setup.makeProfile(where.userData, asked.profile, own);
  }
  say(setup.ensureExtension(cli, where, vsix, running !== null));
  const binary = hostBinary(where.extensions);
  if (asked.real) setup.writeRealAgents({ bin, env, models: prompts.models });
  else {
    writeScenarios(setup.writeStandIns({ bin, dir: run, host: binary, versions: VERSIONS }), task);
  }
  for (const agent of setup.AGENTS) result.agents[agent] = setup.versionOf(agent, env);
  const start = (log) =>
    launch({
      vscode: program,
      ...where,
      folder,
      log: join(asked.out, log),
      asks: asked.person,
    });
  if (running) {
    const opened = await openWindow({ cli, pid: running, ...where, folder });
    const window = new Window(opened.client, "");
    window.native = opened.native;
    await window.prepare();
    parts.code = { window, kill: () => undefined, stop: opened.end };
  } else parts.code = await start("vscode.log");
  parts.host = new Host(binary, root, env);
  stage = new Stage({
    window: parts.code.window,
    host: parts.host,
    folder,
    env,
    real: asked.real,
    task,
    out: asked.out,
    agents: agentFiles(env, asked.real ? homedir() : home),
    remote: remote.refused ? null : remote,
    // A VS Code the person has open stays open: only one the demo started is quit and started
    // again (B02), a temporary one or the person's own that was closed.
    again: running
      ? null
      : async () => {
          await parts.code.quit();
          const from = Date.now();
          parts.code = await start("vscode-again.log");
          return { window: parts.code.window, from };
        },
    desktop: (parts.desktop = desktopOf({
      binary,
      root,
      repository: folder,
      at,
      env,
      real: asked.real,
      task,
    })),
  });
  for (const step of steps) {
    stage.step = step;
    stage.note("begins");
    const from = Date.now();
    await STEPS[step](stage);
    stage.step = step;
    stage.note(`ended after ${((Date.now() - from) / 1000).toFixed(0)} s`);
  }
  stage.step = "end";
  await finish(stage);
} catch (error) {
  failed = error;
  say(`FAIL  ${error.stack ?? error}`);
  await parts.code?.window.shot(join(asked.out, "failed.png")).catch(() => undefined);
}
parts.host?.close();
await parts.code?.stop().catch(() => undefined);
await sleep(300);
end();
const restored = guard ? guard.restoreNow() : null;
const bad = (stage?.checks ?? []).filter((check) => !check.ok);
Object.assign(result, {
  seconds: Math.round((Date.now() - began) / 1000),
  ok: !failed && bad.length === 0 && restored !== false,
  error: failed ? String(failed.message ?? failed) : null,
  settingsRestored: restored,
  desktop: stage?.state.desktop ?? null,
  // When, where and of what the frames of step 8 are, when they are those of B06.
  remote:
    stage?.state.desktop === "B06"
      ? {
          folder: remote.folder,
          commit,
          vsix: remote.vsix,
          started: remote.started,
          ended: remote.ended,
        }
      : null,
  frames: stage?.frames ?? [],
  checks: stage?.checks ?? [],
  faults: stage?.faults ?? [],
});
writeFileSync(join(asked.out, "result.json"), JSON.stringify(result, null, 2) + "\n");
say(
  `${result.ok ? "The demo passed" : "The demo FAILED"}: ${result.checks.length - bad.length} of ${result.checks.length} checks, ${result.frames.length} frames, ${result.seconds} s. ${asked.out}`,
);
for (const { step, what } of result.faults)
  say(`  a fault of LEMON in this build: step ${step}: ${what}`);
for (const check of bad) say(`  failed: step ${check.step}: ${check.what} ${check.detail ?? ""}`);
process.exit(result.ok ? 0 : 1);
