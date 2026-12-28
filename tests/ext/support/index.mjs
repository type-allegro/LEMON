// Helpers for tests that run a real lemonade-host with the journal (docs/extension.md section 10).
// Synthetic data only; every process started here is stopped
// by the caller (the `stop` of `serve`) or ends by itself (`record`).
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { constants as osConstants, homedir, tmpdir, userInfo } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { binary, scratch, serve } from "../../host.mjs";

export { binary, scratch, serve };

// Tests never touch the real home folder of this machine (docs/extension.md section 10): the
// home folder and CODEX_HOME of this process, and so of every host and `record` it starts, are
// temporary folders. The real home is only used to say where cargo lives and to fail a test that
// resolves a hook file below it.
export const REAL_HOME = userInfo().homedir;
const isInside = (folder, path) => {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
};
// The folder LEMON_TEST_TEMP names is for tests alone, so it may lie in the real home folder.
const named = process.env.LEMON_TEST_TEMP;
if (named) mkdirSync(named, { recursive: true });
const testTemp = named ? realpathSync(named) : null;
const isInsideRealHome = (path) =>
  isInside(REAL_HOME, path) && !(testTemp && isInside(testTemp, path));

// Windows normally places TEMP under the real profile. Use the shared Public folder for
// synthetic fixtures in that case, so the home guard still checks the actual profile.
const temp = testTemp ?? realpathSync(tmpdir());
const sandboxBase =
  process.platform === "win32" && isInsideRealHome(temp) ? process.env.PUBLIC : temp;
if (!sandboxBase) throw new Error("No temporary folder outside the real home (PUBLIC is unset)");
assertOutsideRealHome(realpathSync(sandboxBase));
const sandboxHome = realpathSync(mkdtempSync(join(sandboxBase, "lemon-home-")));
export const SANDBOX = { home: sandboxHome, codexHome: join(sandboxHome, ".codex-test") };
process.env.HOME = SANDBOX.home;
process.env.USERPROFILE = SANDBOX.home;
process.env.CODEX_HOME = SANDBOX.codexHome;
process.env.CLAUDE_CONFIG_DIR = join(SANDBOX.home, ".claude");
process.env.XDG_CONFIG_HOME = join(SANDBOX.home, ".config");
process.env.XDG_DATA_HOME = join(SANDBOX.home, ".local", "share");
// PowerShell looks for the place of its cache below the home folder. Where it finds none, it writes the
// cache into the folder a test runs in.
process.env.PSModuleAnalysisCachePath = join(SANDBOX.home, "powershell-modules");
// Every folder a test makes with `scratch`, `makeRepo` or a child process lies inside the
// sandbox home, so the one removal below takes them all, whether a test passed, failed or was
// stopped half way. (Nothing of a run stays in the temporary folder of the machine.)
process.env.LEMON_TEST_TEMP = SANDBOX.home;
process.env.TEMP = SANDBOX.home;
process.env.TMP = SANDBOX.home;
if (process.platform !== "win32") process.env.TMPDIR = SANDBOX.home;
// A folder without git stays one when the sandbox lies in a checkout. The host stops at the home
// folder by itself.
process.env.GIT_CEILING_DIRECTORIES = SANDBOX.home;
function removeSandbox() {
  try {
    rmSync(sandboxHome, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  } catch (error) {
    process.stderr.write(`The test folder ${sandboxHome} could not be removed: ${error.message}\n`);
  }
}
process.on("exit", removeSandbox);
// A run that is stopped by a signal does not reach "exit" without this.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.once(signal, () => {
    removeSandbox();
    process.exit(128 + (osConstants.signals[signal] ?? 0));
  });
}

/** Fails when `path` is inside the real home folder (or is the home folder of this machine). */
export function assertOutsideRealHome(path) {
  if (isInsideRealHome(path)) {
    throw new Error(`${path} is inside the real home folder ${REAL_HOME}`);
  }
}
assertOutsideRealHome(homedir());
assertOutsideRealHome(SANDBOX.codexHome);

/** For cargo and rustc: HOME is the sandbox here, and they lie in the real home folder. */
export function rustEnv(extra = {}) {
  const env = {
    ...process.env,
    CARGO_HOME: process.env.CARGO_HOME ?? join(REAL_HOME, ".cargo"),
    RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(REAL_HOME, ".rustup"),
    ...extra,
  };
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  env[key] = `${join(REAL_HOME, ".cargo", "bin")}${delimiter}${env[key] ?? ""}`;
  return env;
}

/** Builds the debug program of the package `name`. A build that is up to date is quick. */
export function build(name) {
  const args = ["build", "--locked", "-p", name];
  execFileSync("cargo", args, { env: rustEnv(), stdio: "ignore" });
}

/** Builds the debug host unless LEMON_TEST_HOST names one. */
export function ensureHost() {
  if (!process.env.LEMON_TEST_HOST) build("lemonade-host");
  return binary;
}

/**
 * Removes a folder tree. Windows refuses to delete a file that a process still has open and
 * releases it a moment after the process ends, so this retries; stop every process first.
 */
export function removeTree(path) {
  rmSync(path, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
}

const cleanups = new WeakMap();

/**
 * Ends what a test holds open below its folders (a database, a program that stands in one) before
 * they are removed: Windows removes none of them until then.
 */
export function atEnd(t, stop) {
  const hosts = cleanups.get(t);
  if (hosts) hosts.push({ stop: async () => stop() });
  else t.after(stop);
}

/**
 * One cleanup for a test: it stops the hosts first (a running host holds its journal open, and
 * Windows cannot delete it), then removes the folders. `node:test` runs `after` hooks in the order
 * they were registered, so stopping and removing must be one hook.
 */
export function cleanup(t) {
  const hosts = [];
  const dirs = [];
  if (!cleanups.has(t)) cleanups.set(t, hosts);
  t.after(async () => {
    for (const host of hosts.reverse()) await host.stop().catch(() => undefined);
    for (const dir of dirs) removeTree(dir);
  });
  return {
    host: (host) => (hosts.push(host), host),
    dir: (dir) => (dirs.push(dir), dir),
  };
}

/** The instruction of section 5.9 as `record` prints it: the binary that runs, with its shell. */
const INSTRUCTION_HEAD =
  "When you assume something the user did not say (a default, a limit, a naming or data choice), record it once by running: ";
const INSTRUCTION_TAIL = 'note --key "<short name>" --value "<what you assumed>" --why "<reason>"';
export const instruction = (powershell = false) => {
  const bin = realpathSync(binary).replaceAll("\\", "/");
  const form = powershell && process.platform === "win32" ? `& "${bin}"` : `"${bin}"`;
  return `${INSTRUCTION_HEAD}${form} ${INSTRUCTION_TAIL}`;
};

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Test Author",
  GIT_AUTHOR_EMAIL: "author@example.invalid",
  GIT_COMMITTER_NAME: "Test Author",
  GIT_COMMITTER_EMAIL: "author@example.invalid",
};
delete GIT_ENV.GIT_DIR;
delete GIT_ENV.GIT_WORK_TREE;

/** What a git says that ended before it began, because the host's git just removed a worktree or, on Windows, replaced `.git/config`. */
const MET_ANOTHER =
  /while reading the configuration files|fatal: Invalid path '[^\n]*\/worktrees\//;

export function git(cwd, ...args) {
  for (let left = 20; ; left--) {
    try {
      return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();
    } catch (error) {
      if (left === 0 || !MET_ANOTHER.test(String(error.stderr))) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

/** A temporary git repository `<dir>/repo` on branch main with the given files committed. */
export function makeRepo(files = { "src/a.txt": "alpha one\nbeta two\ngamma three\n" }) {
  const dir = realpathSync(scratch("journal-repo"));
  const repo = join(dir, "repo");
  try {
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    for (const [name, text] of Object.entries(files)) write(repo, name, text);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "Initial synthetic commit");
  } catch (error) {
    // The caller never gets `dir` to remove.
    removeTree(dir);
    throw error;
  }
  return {
    dir,
    repo,
    /** A worktree `<dir>/wt` on a new branch. */
    worktree(branch = "feature") {
      const wt = join(dir, "wt");
      git(repo, "worktree", "add", "-q", "-b", branch, wt);
      return wt;
    },
  };
}

export function write(root, name, text) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

/**
 * Runs `lemonade-host record` with `payload` on stdin the way a Claude Code hook does. Resolves with
 * the exit code, stdout and the milliseconds it took.
 */
export async function record(root, payload, { phase = "post", source = "claude-code", raw } = {}) {
  const started = performance.now();
  const child = spawn(binary, ["record", "--root", root, "--source", source, "--phase", phase], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stdin.on("error", () => {});
  child.stdin.end(raw ?? JSON.stringify(payload));
  const [code] = await once(child, "close");
  return { code, stdout: out, ms: performance.now() - started };
}

export function hook(session, name, cwd, extra = {}) {
  return { session_id: session, hook_event_name: name, cwd, ...extra };
}

/** Calls `fn` until it returns something truthy, or fails after `timeout` ms. */
export async function waitFor(fn, { timeout = 10_000, interval = 50, label = "condition" } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}`);
    await delay(interval);
  }
}

/** Resolves the Run once it is in `state`. A wait in vain says how the Run stood instead. */
export async function runIs(client, run, state, options = {}) {
  let shown;
  try {
    return await waitFor(
      async () => {
        shown = await client.rpc("coderun.show", { run });
        return shown.state === state && shown;
      },
      { timeout: 60_000, ...options, label: `the Run is ${state}` },
    );
  } catch (error) {
    if (shown) error.message += `. It was: ${JSON.stringify(shown).slice(0, 4000)}`;
    throw error;
  }
}

/**
 * Reads every event of a workspace through journal.since, page by page, as a client does
 * (docs/extension.md section 3.1): an event that changes after it was read (a risk signal linked
 * to its event, a step or an episode filled in) comes again on a later page with a new `seq` and
 * the same `id`, and replaces the one read before, in the place where that one was.
 */
export async function allEvents(client, workspace) {
  const events = new Map();
  let after = 0;
  for (;;) {
    const page = await client.rpc("journal.since", { workspace, after, limit: 1000 });
    for (const event of page.events) events.set(event.id, event);
    if (page.last === after || page.events.length === 0) return [...events.values()];
    after = page.last;
  }
}
