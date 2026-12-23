#!/usr/bin/env node
// The evidence runner of docs/extension.md section 0: one command drives the packed extension in a
// real VS Code through scripted scenarios and writes the evidence files of B02-B24 with their exact
// names under .lemon-dev/beta/evidence/<item>/.
//
//   node tests/ext/evidence.mjs --scenario=<name>[,<name>...] [--real] [--out <folder>] [--shots-only]
//
// Scenarios: claude, codex, cursor, claude-hooks, run, import, three, map, otlp
// (tests/ext/evidence/scenarios; map opens three workspaces, one VS Code each).
//   --real        the person's installed claude, codex and cursor-agent with their existing logins,
//                 the person's HOME, LEMON_EXTERNAL_PROVIDERS not set. Every file Connect or the
//                 agents may change is backed up first and restored byte for byte on every exit;
//                 from .claude.json, which other live sessions write too, only the run's own
//                 entries are taken out (tests/ext/evidence/backup.mjs). It starts only under the
//                 lock of the runs that change those files (flock .lemon-dev/tmp/real-sessions.lock
//                 of the main checkout) and with all three agents signed in, and it fails when
//                 Cursor's agent is another program at the end than at the start. Without --real:
//                 the stand-in agents of section 7.9 on LEMON_AGENT_BIN_DIR,
//                 LEMON_EXTERNAL_PROVIDERS=off and a temporary HOME.
//   --out         where the evidence goes (default .lemon-dev/beta/evidence).
//   --shots-only  write only the screenshots and frames of the scenarios, not their md and json.
//   --claude-model, --codex-model, --cursor-model, --codex-effort
//                 with --real: the model (and Codex's reasoning effort) of every session the
//                 scenarios start or type, instead of the person's own default. Each evidence file
//                 names them.
//   --subagent=foreground
//                 without --real: the sub-agent of claude-hooks works within the turn, the form of
//                 older transcripts, instead of in the background, as Claude Code 2.1.355 starts
//                 every one (background, the default).
//   --tmp         where the temporary folders go (default: the system's temporary folder, which keeps
//                 the workspace outside the repository and the Unix socket paths of VS Code and the
//                 Codex daemon under their 107-character limit). LEMON_EVIDENCE_TMP does the same.
//                 Everything there is removed at the end (LEMON_EVIDENCE_KEEP=1 keeps it).
//
// It packs nothing itself: it installs out/lemon-vscode-<version>-<target>.vsix (built by
// node scripts/package-extension.mjs; the otlp scenario also takes out/lemon-dev-sdk-<version>.tgz
// from node scripts/package-sdk.mjs) into a temporary VS Code user-data and extensions folder,
// never the person's default profile, opens a fresh copy of the workspace template
// (tests/ext/evidence/template, a small git repository), and runs the in-VS Code driver
// (tests/ext/evidence/driver, plain CommonJS) once per scenario. On Linux it runs under xvfb-run.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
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
import { tmpdir, userInfo } from "node:os";
import { basename, delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";
import { lockFile, lockedByParent } from "./cursor-editor/profile.mjs";
import { cursorLinks, signedOut } from "./demo/setup.mjs";
import { releaseVsix, vsixLine } from "./install-evidence/editor.mjs";
import {
  agentFiles,
  keepClaudeTranscripts,
  protect,
  removeClaudeTraces,
  removeCursorTraces,
} from "./evidence/backup.mjs";
import daemon from "./evidence/driver/daemon.cjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const evidence = join(here, "evidence");
export const SCENARIOS = [
  "claude",
  "codex",
  "cursor",
  "claude-hooks",
  "run",
  "import",
  "three",
  "map",
  "otlp",
];

// ------------------------------------------------------------------------------- arguments

const OPTIONS = [
  ["--scenario", "--real", "--out", "--shots-only", "--tmp", "--subagent"],
  ["--claude-model", "--codex-model", "--codex-effort", "--cursor-model"],
].flat();

function parse(argv) {
  const value = (name) => {
    const eq = argv.find((a) => a.startsWith(`--${name}=`));
    if (eq) return eq.slice(name.length + 3);
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  // A model or an effort goes into a typed command as it is, so only plain words are taken.
  const word = (name) => {
    const text = value(name);
    if (text !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(text)) {
      console.error(`--${name} takes one plain word.`);
      process.exit(2);
    }
    return text ?? null;
  };
  // An option that would be read over stops here: the run would not be the one that was asked for.
  const strange = argv.filter((a) => a.startsWith("--") && !OPTIONS.includes(a.split("=")[0]));
  if (strange.length > 0) {
    console.error(`${strange.join(", ")}: no option of this command.`);
    process.exit(2);
  }
  const scenarios = (value("scenario") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    scenarios,
    real: argv.includes("--real"),
    shotsOnly: argv.includes("--shots-only"),
    out: resolve(value("out") ?? join(repo, ".lemon-dev", "beta", "evidence")),
    tmp: value("tmp") ?? process.env.LEMON_EVIDENCE_TMP,
    subagent: word("subagent") ?? "background",
    models: {
      claude: word("claude-model"),
      codex: word("codex-model"),
      codexEffort: word("codex-effort"),
      cursor: word("cursor-model"),
    },
  };
}

const args = parse(process.argv.slice(2));
const usage =
  "Usage: node tests/ext/evidence.mjs --scenario=<name>[,<name>...] [--real] [--out <folder>] [--shots-only]\n" +
  "       [--claude-model <id>] [--codex-model <id>] [--codex-effort <level>] [--cursor-model <id>]\n" +
  "       [--subagent=background|foreground]\n" +
  `Scenarios: ${SCENARIOS.join(", ")}.`;
if (args.scenarios.length === 0) {
  console.error(usage);
  process.exit(2);
}
if (!["foreground", "background"].includes(args.subagent)) {
  console.error(`--subagent is foreground or background.\n${usage}`);
  process.exit(2);
}
const unknown = args.scenarios.filter((s) => !SCENARIOS.includes(s));
if (unknown.length > 0) {
  console.error(`Unknown scenario ${unknown.join(", ")}.\n${usage}`);
  process.exit(2);
}

// --------------------------------------------------------------------------------- the VSIX

const manifest = JSON.parse(readFileSync(join(repo, "extension", "package.json"), "utf8"));
const target = process.platform + "-" + (process.arch === "arm64" ? "arm64" : "x64");
const vsix = join(repo, "out", `lemon-vscode-${manifest.version}-${target}.vsix`);
if (!existsSync(vsix)) {
  console.error(
    `No VSIX at ${relative(repo, vsix)}. Build it first with: node scripts/package-extension.mjs`,
  );
  process.exit(1);
}
// The otlp scenario's SDK script uses the packed SDK (section 21.2), also taken as built.
const sdkPack = join(repo, "out", `lemon-dev-sdk-${manifest.version}.tgz`);
if (args.scenarios.includes("otlp") && !existsSync(sdkPack)) {
  console.error(
    `No SDK pack at ${relative(repo, sdkPack)}. Build it first with: node scripts/package-sdk.mjs`,
  );
  process.exit(1);
}

// ------------------------------------------------------------------------------- the helpers

/** Process IDs whose command line names the run folder: VS Code, lemon-host and the stand-ins. */
function processesOf(folder) {
  const text = spawnSync("pgrep", ["-f", folder], { encoding: "utf8" }).stdout ?? "";
  return text
    .split("\n")
    .map((line) => Number(line.trim()))
    .filter(
      (pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid && pid !== process.ppid,
    );
}

function stopProcesses(pids, signal) {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // Gone already.
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The installed VS Code: LEMON_VSCODE, else the usual places. */
function installedVSCode() {
  if (process.env.LEMON_VSCODE) return process.env.LEMON_VSCODE;
  const candidates =
    process.platform === "linux"
      ? ["/usr/share/code/code", "/opt/visual-studio-code/code"]
      : process.platform === "darwin"
        ? ["/Applications/Visual Studio Code.app/Contents/MacOS/Electron"]
        : [join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "Code.exe")];
  return candidates.find((c) => existsSync(c));
}

/** The VS Code command-line program that installs extensions: LEMON_VSCODE_CLI, else `code`. */
const codeCli = () => process.env.LEMON_VSCODE_CLI ?? "code";

/** The first line `<tool> --version` prints, or "not installed". Never prints anything else. */
function versionOf(command, env) {
  const run = spawnSync(command, ["--version"], { env, encoding: "utf8", timeout: 15_000 });
  const line = (run.stdout ?? "").trim().split(/\r?\n/)[0];
  return run.status === 0 && line ? line : "not installed";
}

/** Environment variables of an agent session that ran this command (Claude Code, Codex, Orca). */
const SESSION_VARIABLES =
  /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CLAUDE_EFFORT|CODEX_SANDBOX.*|CODEX_THREAD_ID|ORCA_.*)$/;

/**
 * The environment of VS Code and everything it starts. Stand-in mode: a temporary HOME, the
 * stand-ins first on PATH and on LEMON_AGENT_BIN_DIR, no model. Real mode: the person's own
 * environment, without the variables of the agent session that may be running this command.
 */
function environment({ real, home, bin, plan }) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (SESSION_VARIABLES.test(key) || key.startsWith("LEMON_")) delete env[key];
  }
  delete env.WAYLAND_DISPLAY;
  // The checks of the scenario's repository run under `node --test`. Under a runner that is itself a
  // test (runner.test.mjs) they would inherit this, run nothing and pass.
  delete env.NODE_TEST_CONTEXT;
  env.LEMON_EVIDENCE_PLAN = plan;
  if (real) return env;
  for (const key of Object.keys(env)) {
    if (/^(CLAUDE|CODEX|CURSOR|ANTHROPIC|OPENAI|XDG_)/.test(key)) delete env[key];
  }
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: join(home, ".codex"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    LEMON_EXTERNAL_PROVIDERS: "off",
    LEMON_AGENT_BIN_DIR: bin,
    PATH: `${bin}${delimiter}${env.PATH ?? ""}`,
  };
}

/**
 * The stand-in launchers (section 7.9) in `bin`: `claude -p`, `claude auth`, `codex app-server`
 * and `codex login` exec `lemon-host stand-in-agent` with the scenario the driver writes; an
 * interactive `claude`, a terminal `codex` and `cursor-agent` run the stand-ins of
 * tests/ext/evidence/standins, copied into the run folder so that their command lines name it.
 */
function writeStandIns({ bin, dir, host, scenarios, log }) {
  mkdirSync(bin, { recursive: true });
  const copies = join(dir, "standins");
  cpSync(join(evidence, "standins"), copies, { recursive: true });
  const node = process.execPath;
  const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
  const env = (tool) =>
    `LEMON_STANDIN_SCRIPT=${q(join(scenarios, `${tool}.json`))} LEMON_STANDIN_LOG=${q(log)}`;
  const launchers = {
    claude: [
      'case "$1" in',
      "  --version) echo '2.1.355 (Claude Code) stand-in'; exit 0 ;;",
      `  auth) exec env ${env("claude")} ${q(host)} stand-in-agent --tool claude-code "$@" ;;`,
      "esac",
      // Driven sessions (section 7.2) run `claude -p --output-format stream-json`: the host's stand-in.
      // A person's interactive or plain -p run: the terminal stand-in.
      'for a in "$@"; do',
      `  [ "$a" = "stream-json" ] && exec env ${env("claude")} ${q(host)} stand-in-agent --tool claude-code "$@"`,
      "done",
      `exec ${q(node)} ${q(join(copies, "claude-tui.cjs"))} "$@"`,
    ],
    codex: [
      'case "$1" in',
      "  --version) echo 'codex-cli 0.177.4 stand-in'; exit 0 ;;",
      `  app-server|login) exec env ${env("codex")} ${q(host)} stand-in-agent --tool codex "$@" ;;`,
      "esac",
      `exec ${q(node)} ${q(join(copies, "codex-tui.cjs"))} "$@"`,
    ],
    "cursor-agent": [
      'case "$1" in',
      "  --version|-v) echo '2026.12.15-stand-in'; exit 0 ;;",
      "esac",
      `exec ${q(node)} ${q(join(copies, "cursor-agent.cjs"))} "$@"`,
    ],
  };
  for (const [name, lines] of Object.entries(launchers)) {
    const file = join(bin, name);
    writeFileSync(file, ["#!/bin/sh", ...lines, ""].join("\n"));
    chmodSync(file, 0o755);
  }
}

/** A fresh copy of the workspace template: a git repository on main with one commit. */
/**
 * The workspace a scenario opens, made outside the repository and committed:
 * - "template": a fresh copy of tests/ext/evidence/template;
 * - "repo": the files this repository tracks (git ls-files; LEMON-START and .lemon-dev are left out);
 * - "samples/expense-cli": the expense-cli demo; this repository keeps it as the synthetic copy
 *   host/tests/flow/fixtures/expense-cli (the code-flow oracle's input), copied without the
 *   oracle's expected.json;
 * - "generated-clusters": a synthetic TypeScript monorepo with more than 400 source files, so the
 *   map's top level is clusters (section 12.6).
 * `receipts` adds that many files to data/receipts, by turns with text, with binary content and
 * empty: what an agent deletes at once in the claude scenario (B16).
 */
function makeWorkspace(folder, env, kind = "template", receipts = 0) {
  if (kind === "template") {
    cpSync(join(evidence, "template"), folder, { recursive: true });
  } else if (kind === "repo") {
    const tracked = execFileSync("git", ["ls-files", "-z"], {
      cwd: repo,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\0")
      .filter((p) => p && !p.startsWith("LEMON-START/") && !p.startsWith(".lemon-dev/"));
    for (const rel of tracked) {
      const from = join(repo, rel);
      if (!existsSync(from) || !statSync(from).isFile()) continue;
      mkdirSync(dirname(join(folder, rel)), { recursive: true });
      copyFileSync(from, join(folder, rel));
    }
  } else if (kind === "samples/expense-cli") {
    const sample = existsSync(join(repo, "samples", "expense-cli"))
      ? join(repo, "samples", "expense-cli")
      : join(repo, "host", "tests", "flow", "fixtures", "expense-cli");
    cpSync(sample, folder, {
      recursive: true,
      filter: (from) => basename(from) !== "expected.json",
    });
  } else if (kind === "generated-clusters") {
    generateMonorepo(folder);
  } else {
    throw new Error(`Unknown workspace kind ${kind}.`);
  }
  for (let i = 1; i <= receipts; i += 1) {
    const receipt = join(folder, "data", "receipts", `receipt-${String(i).padStart(2, "0")}`);
    mkdirSync(dirname(receipt), { recursive: true });
    if (i % 3 === 0) writeFileSync(`${receipt}.txt`, "");
    else if (i % 3 === 1) writeFileSync(`${receipt}.txt`, `Receipt ${i}: 4.50\n`);
    else writeFileSync(`${receipt}.png`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, i]));
  }
  // The template's failing test (test/ledger.test.js) is outside every test glob of the repository
  // (scripts/verify.mjs runs tests/*.test.mjs and tests/ext/*.test.mjs only).
  const git = (...a) =>
    execFileSync(
      "git",
      ["-c", "user.name=Evidence", "-c", "user.email=person@example.invalid", ...a],
      { cwd: folder, env, stdio: "pipe" },
    );
  git("init", "--quiet", "--initial-branch=main");
  git("add", "-A");
  git("commit", "--quiet", "-m", "Initial commit of the synthetic expense tracker");
  return folder;
}

/** A synthetic monorepo: apps and packages above 40 files each, importing each other. */
function generateMonorepo(folder) {
  const groups = [
    {
      dir: "apps/api/src",
      areas: ["routes", "auth", "billing", "orders", "search", "admin"],
      per: 25,
      uses: ["packages/core/src"],
    },
    {
      dir: "apps/web/src",
      areas: ["pages", "forms", "charts", "cart", "account"],
      per: 24,
      uses: ["packages/ui/src", "packages/core/src"],
    },
    { dir: "packages/core/src", areas: ["money", "dates", "ids", "errors"], per: 20, uses: [] },
    {
      dir: "packages/ui/src",
      areas: ["buttons", "tables", "layout"],
      per: 18,
      uses: ["packages/core/src"],
    },
    { dir: "tools/cli/src", areas: ["commands"], per: 45, uses: ["packages/core/src"] },
  ];
  const fileOf = (dir, area, i) => `${dir}/${area}/${area}${i}.ts`;
  const write = (rel, text) => {
    mkdirSync(dirname(join(folder, rel)), { recursive: true });
    writeFileSync(join(folder, rel), text);
  };
  const importOf = (from, to, name) => {
    let spec = relative(dirname(from), to).replace(/\\/g, "/").replace(/\.ts$/, "");
    if (!spec.startsWith(".")) spec = "./" + spec;
    return `import { ${name} } from "${spec}";\n`;
  };
  for (const g of groups) {
    g.areas.forEach((area, a) => {
      for (let i = 1; i <= g.per; i += 1) {
        const rel = fileOf(g.dir, area, i);
        let text = `// ${area} ${i} of ${g.dir.split("/").slice(0, 2).join("/")} (synthetic).\n`;
        if (i > 1) text += importOf(rel, fileOf(g.dir, area, i - 1), `${area}${i - 1}`);
        g.uses.forEach((dir, u) => {
          const target = groups.find((x) => x.dir === dir);
          const tArea = target.areas[(a + i + u) % target.areas.length];
          const tIndex = 1 + ((i * 7 + u) % target.per);
          if (i % 3 === 0) text += importOf(rel, fileOf(dir, tArea, tIndex), `${tArea}${tIndex}`);
        });
        text += `\nexport function ${area}${i}(value: number): number {\n  return value + ${i};\n}\n`;
        write(rel, text);
      }
    });
  }
  write(
    "package.json",
    JSON.stringify(
      { name: "budget-monorepo", private: true, workspaces: ["apps/*", "packages/*", "tools/*"] },
      null,
      2,
    ) + "\n",
  );
  write(
    "README.md",
    "# budget-monorepo\n\nA synthetic monorepo for the evidence of the Project Map's clusters.\n",
  );
  write(
    "scripts/build.ts",
    'import { money1 } from "../packages/core/src/money/money1";\n\nexport const built = money1(1);\n',
  );
}

// ----------------------------------------------------------------------------------- main

/** Ends the command before anything is written when a run with the real agents may not start. */
function mayRunReal() {
  const lock = lockFile(repo);
  if (existsSync(dirname(lock)) && !lockedByParent(lock)) {
    console.error(`Take the lock first: flock ${lock} node tests/ext/evidence.mjs --real ...`);
    process.exit(2);
  }
  const out = signedOut(environment({ real: true, home: "", bin: "", plan: "" }));
  if (out.length > 0) {
    console.error(`Nothing was changed. Sign in first: ${out.join("; ")}.`);
    process.exit(1);
  }
}

async function main() {
  const real = args.real;
  if (real) mayRunReal();
  const base = resolve(args.tmp ?? tmpdir());
  mkdirSync(base, { recursive: true });
  const run = realpathSync(mkdtempSync(join(base, "lemon-ev-")));
  const runLog = join(run, "runner.log");
  const say = (line) => {
    console.log(line);
    try {
      writeFileSync(runLog, line + "\n", { flag: "a" });
    } catch {
      // The log is a convenience.
    }
  };
  say(`Evidence run ${run} (${real ? "real agents" : "stand-in agents"}), out ${args.out}`);
  // Every evidence file names the package it is about, and the commit that was built.
  const packed = vsixLine(releaseVsix());
  say(`VSIX ${packed.replaceAll("`", "")}`);
  if (real && relative(repo, run).split(sep)[0] !== "..") {
    say("In real mode the temporary folders must be outside the repository (--tmp).");
    process.exit(2);
  }
  const realHome = userInfo().homedir;
  const home = real ? (process.env.HOME ?? realHome) : join(run, "home");

  // Real mode: the backup comes before anything starts, and the restore runs on every way out.
  let restoreNow = () => true;
  if (real) {
    const backupDir = join(run, "settings-backup");
    const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
    const codexDir = process.env.CODEX_HOME || join(home, ".codex");
    say(
      `Agent folders: Claude Code ${claudeDir} (${process.env.CLAUDE_CONFIG_DIR ? "CLAUDE_CONFIG_DIR" : "~/.claude"}), Codex ${codexDir} (${process.env.CODEX_HOME ? "CODEX_HOME" : "~/.codex"}), Cursor ${join(home, ".cursor")}`,
    );
    say(
      "Credential files there (auth.json, .credentials.json, tokens) are never read, copied or printed.",
    );
    // The daemon of codex goes before the files are restored, for it writes there too; one that a
    // killed run left goes now.
    const daemonGone = () => daemon.removeDaemon({ out: args.out, log: say });
    if (!daemonGone()) process.exit(1);
    // cursor-agent 2026.12.15 can replace itself with another program when it runs interactively. The
    // scenarios run it with -p and --disable-auto-update, which does not.
    const links = cursorLinks();
    say(`Cursor's agent: ${links}`);
    ({ restoreNow } = protect({
      entries: agentFiles(process.env, home),
      dir: backupDir,
      home,
      folders: [run],
      log: say,
      onSignal: () => stopProcesses(processesOf(run), "SIGTERM"),
      first: () => {
        const stopped = daemonGone();
        const gone = removeCursorTraces(run, home);
        if (gone.length > 0) say(`Removed what Cursor kept of this run: ${gone.join(", ")}`);
        const claude = removeClaudeTraces(run, claudeDir, args.out, join(args.out, ".transcripts"));
        if (claude.gone.length > 0)
          say(
            `Removed what Claude Code kept of this run: ${claude.gone.join(", ")}; copied to .transcripts, because an evidence file names them: ${claude.kept.join(", ") || "none"}`,
          );
        const now = cursorLinks();
        say(
          now === links
            ? "Cursor's agent is the program it was"
            : `CURSOR'S AGENT WAS REPLACED during this run. Before: ${links}. Now: ${now}`,
        );
        return stopped && now === links;
      },
    }));
  } else {
    // There is nothing to restore, but a run that is stopped leaves no host, agent or folder behind.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.on(signal, () => {
        say(`${signal}: stopping.`);
        stopProcesses(processesOf(run), "SIGKILL");
        if (!process.env.LEMON_EVIDENCE_KEEP) rmSync(run, { recursive: true, force: true });
        process.exit(130);
      });
    }
  }

  const vscode = installedVSCode();
  if (!vscode) {
    say("No installed VS Code found. Set LEMON_VSCODE to its executable.");
    process.exit(1);
  }
  const { runTests } = await import("@vscode/test-electron");
  const results = [];
  const elsewhere = {};
  for (const scenario of args.scenarios) {
    // A scenario with parts runs one VS Code per part, each on its own workspace (map).
    const doc = JSON.parse(readFileSync(join(evidence, "scenarios", `${scenario}.json`), "utf8"));
    Object.assign(elsewhere, doc.elsewhere ?? {});
    for (const part of doc.parts ?? [null]) {
      results.push(
        await runScenario({
          scenario,
          part,
          run,
          real,
          home,
          realHome,
          vscode,
          runTests,
          packed,
          say,
        }),
      );
    }
  }

  // Summary: every file written, and what failed.
  say("");
  let failed = 0;
  for (const result of results) {
    say(
      `== ${result.name}: ${result.ok ? "passed" : "FAILED"} in ${Math.round(result.ms / 1000)} s`,
    );
    for (const file of result.files) say(`   wrote ${file}`);
    for (const missing of result.missing) say(`   MISSING ${missing}`);
    if (result.error) say(`   error: ${result.error}`);
    if (!result.ok) failed += 1;
  }
  for (const [rel, how] of Object.entries(elsewhere)) say(`   produced elsewhere: ${rel} (${how})`);
  const left = processesOf(run);
  if (left.length > 0) {
    say(`Still running after the scenarios: ${left.join(", ")}`);
    failed += 1;
  }
  if (real && !restoreNow()) failed += 1;
  if (!process.env.LEMON_EVIDENCE_KEEP) rmSync(run, { recursive: true, force: true });
  else say(`Kept ${run}`);
  say(failed === 0 ? "Evidence runner passed." : `Evidence runner: ${failed} failure(s).`);
  process.exit(failed === 0 ? 0 : 1);
}

/** One scenario in its own VS Code, workspace, root and (stand-in mode) home. */
async function runScenario({
  scenario,
  part,
  run,
  real,
  home,
  realHome,
  vscode,
  runTests,
  packed,
  say,
}) {
  const started = Date.now();
  const name = part ? `${scenario}-${part.name}` : scenario;
  const dir = join(run, name);
  // Where the logs of this scenario are kept when it fails, relative to the out folder; the md
  // files name it next to a finding.
  const keepRel = `.runs/${name}-${started}`;
  const userData = join(dir, "u");
  const extensions = join(dir, "x");
  const root = join(dir, "root");
  const bin = join(dir, "bin");
  const scenarios = join(dir, "standin-scenarios");
  const standinLog = join(dir, "standin.log");
  const scenarioHome = real ? home : join(dir, "home");
  for (const folder of [userData, join(userData, "User"), extensions, scenarios]) {
    mkdirSync(folder, { recursive: true });
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  if (!real) {
    for (const folder of [".claude", ".codex", ".cursor", ".config", ".local/share"]) {
      mkdirSync(join(scenarioHome, folder), { recursive: true });
    }
    writeFileSync(
      join(scenarioHome, ".gitconfig"),
      "[user]\n\tname = Evidence Person\n\temail = person@example.invalid\n[init]\n\tdefaultBranch = main\n",
    );
    // HISTCONTROL as Debian and Ubuntu give it to every new home: with it VS Code's bash integration
    // names a pipeline by its first command only, so a stand-in run meets what a real one does.
    // The prompt is short because VS Code starts a terminal with 80 columns and widens it then: bash
    // 5.3 draws a longer prompt (one with the path of this folder) again with its cursor 8 columns
    // too far to the left, and VS Code, which reads the typed command from the screen, tells it
    // without its beginning or as an empty text.
    writeFileSync(join(scenarioHome, ".bashrc"), "HISTCONTROL=ignoreboth\nPS1='\\W $ '\n");
    // Section 27.1: a stand-in run never resolves a configuration, transcript or skill path below
    // the machine's real home folder.
    const rel = relative(realHome, scenarioHome);
    if (rel === "" || !rel.startsWith("..")) {
      throw new Error(
        `The temporary HOME ${scenarioHome} lies under the real home folder ${realHome}; use --tmp outside it.`,
      );
    }
  }
  const plan = join(dir, "plan.json");
  const env = environment({ real, home: scenarioHome, bin, plan });
  const workspace = makeWorkspace(
    join(dir, "ws", part?.folder ?? "expense-tracker"),
    env,
    part?.workspace ?? "template",
    JSON.parse(readFileSync(join(evidence, "scenarios", `${scenario}.json`), "utf8")).receipts,
  );
  const result = { scenario, name, ok: false, files: [], missing: [], error: null, ms: 0 };
  const capture = [];
  let watchdog = null;
  try {
    // Install the VSIX into this scenario's own extensions folder and user data.
    execFileSync(
      codeCli(),
      [
        "--extensions-dir",
        extensions,
        "--user-data-dir",
        userData,
        "--install-extension",
        vsix,
        "--force",
      ],
      { env, stdio: "pipe" },
    );
    const installed = readdirSync(extensions).find((n) =>
      n.startsWith(`${manifest.publisher}.${manifest.name}-`),
    );
    if (!installed) throw new Error("The VSIX did not install.");
    const hostBinary = join(extensions, installed, "bin", target, "lemon-host");
    if (!real) writeStandIns({ bin, dir, host: hostBinary, scenarios, log: standinLog });
    const versions = {
      claude: versionOf(real ? "claude" : join(bin, "claude"), env),
      codex: versionOf(real ? "codex" : join(bin, "codex"), env),
      cursorAgent: versionOf(real ? "cursor-agent" : join(bin, "cursor-agent"), env),
    };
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
          "chat.disableAIFeatures": true,
          "editor.minimap.enabled": false,
          "git.autoRepositoryDetection": false,
          "terminal.integrated.shellIntegration.enabled": true,
          "terminal.integrated.defaultProfile.linux": "bash",
          "files.simpleDialog.enable": true,
          "window.dialogStyle": "custom",
          "lemon.root": root,
          "lemon.language": "en",
        },
        null,
        2,
      ),
    );
    writeFileSync(
      plan,
      JSON.stringify(
        {
          scenario,
          part: part?.name ?? null,
          mode: real ? "real" : "stand-in",
          models: real ? args.models : {},
          subagent: args.subagent,
          shotsOnly: args.shotsOnly,
          out: args.out,
          repo,
          run: dir,
          workspace,
          root,
          home: scenarioHome,
          hostBinary,
          lemonBin: join(root, "bin", "lemon"),
          standin: real ? null : { dir: scenarios, log: standinLog, bin },
          versions,
          scenarioFile: join(evidence, "scenarios", `${scenario}.json`),
          result: join(dir, "result.json"),
          log: join(dir, "driver.log"),
          keptLogs: keepRel,
          userData,
          packed,
          sdkPack,
          node: process.execPath,
        },
        null,
        2,
      ),
    );
    say(`\n== ${name}: VS Code ${vscode}, workspace ${workspace}`);
    say(
      `   versions: claude ${versions.claude}; codex ${versions.codex}; cursor-agent ${versions.cursorAgent}`,
    );
    const minutes = 20;
    watchdog = setTimeout(() => {
      say(`The ${name} scenario took more than ${minutes} minutes. Stopping what it started.`);
      stopProcesses(processesOf(dir), "SIGKILL");
    }, minutes * 60_000);
    const sink = new Writable({
      write(chunk, _encoding, done) {
        for (const line of chunk.toString("utf8").split("\n")) {
          if (!line) continue;
          capture.push(line);
          if (capture.length > 4000) capture.shift();
          if (line.startsWith("[evidence]")) say(`   ${line.slice(11)}`);
        }
        done();
      },
    });
    const saved = { ...process.env };
    // runTests starts VS Code with process.env and extensionTestsEnv: hand it exactly `env`.
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, env);
    try {
      await runTests({
        vscodeExecutablePath: vscode,
        stdout: sink,
        stderr: sink,
        extensionDevelopmentPath: join(evidence, "driver"),
        extensionTestsPath: join(evidence, "driver", "run.cjs"),
        launchArgs: [
          workspace,
          `--user-data-dir=${userData}`,
          `--extensions-dir=${extensions}`,
          "--disable-gpu",
          ...(process.platform === "linux" ? ["--ozone-platform=x11"] : []),
          "--disable-telemetry",
          "--skip-welcome",
          "--skip-release-notes",
          "--disable-workspace-trust",
          // The driver reads the text the webviews show over the DevTools protocol, on a port
          // Chromium picks on 127.0.0.1 and writes to <user-data>/DevToolsActivePort.
          "--remote-debugging-port=0",
        ],
        extensionTestsEnv: env,
      });
    } finally {
      for (const key of Object.keys(process.env)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  } finally {
    if (watchdog) clearTimeout(watchdog);
    writeFileSync(join(dir, "vscode.log"), capture.join("\n") + "\n");
    await sleep(500);
    const left = processesOf(dir);
    if (left.length > 0) {
      say(`   stopping ${left.length} process(es) the ${name} scenario left running`);
      stopProcesses(left, "SIGTERM");
      await sleep(1500);
      stopProcesses(processesOf(dir), "SIGKILL");
      await sleep(500);
    }
  }
  try {
    const driven = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
    result.files = driven.files ?? [];
    result.missing = driven.missing ?? [];
    result.ok = !result.error && driven.ok === true && result.missing.length === 0;
    if (!result.error && driven.error) result.error = driven.error;
  } catch {
    result.error ??= "The driver wrote no result.";
  }
  if (!result.ok) {
    const logs = [
      "driver.log",
      "vscode.log",
      "failed.png",
      ...readdirSync(dir).filter((n) => /^terminal-/.test(n)),
    ]
      .map((n) => join(dir, n))
      .filter(existsSync);
    const keep = join(args.out, ...keepRel.split("/"));
    mkdirSync(keep, { recursive: true });
    for (const log of logs) copyFileSync(log, join(keep, basename(log)));
    if (existsSync(standinLog)) copyFileSync(standinLog, join(keep, "standin.log"));
    // The journal with its write-ahead log: the host keeps it in WAL mode, so journal.sqlite alone
    // can be empty. The scenario's processes are stopped by now, so the three files agree.
    for (const n of ["journal.sqlite", "journal.sqlite-wal", "journal.sqlite-shm"])
      if (existsSync(join(root, n))) copyFileSync(join(root, n), join(keep, n));
    if (real) {
      const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
      keepClaudeTranscripts(run, name, claudeDir, join(keep, "transcripts"));
    }
    say(`   logs and journal of the failed scenario: ${keep}`);
  }
  result.ms = Date.now() - started;
  return result;
}

// ---------------------------------------------------------------------------------- display

// A display is needed on Linux: run under xvfb-run unless the caller already did. The parent waits
// for the child, whose own handlers restore the backup on Ctrl+C.
if (
  process.platform === "linux" &&
  process.env.LEMON_EVIDENCE_XVFB !== "1" &&
  spawnSync("xvfb-run", ["--help"], { stdio: "ignore" }).status === 0
) {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => undefined);
  const child = spawn(
    "xvfb-run",
    ["-a", "-s", "-screen 0 1600x1000x24", process.execPath, ...process.argv.slice(1)],
    { stdio: "inherit", env: { ...process.env, LEMON_EVIDENCE_XVFB: "1" } },
  );
  child.on("close", (code) => process.exit(code ?? 1));
} else {
  await main();
}
