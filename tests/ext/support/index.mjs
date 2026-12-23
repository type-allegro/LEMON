// Helpers for tests that run a real lemon-host with the journal (docs/extension.md section 10).
// Later extension tests reuse them. Synthetic data only; every process started here is stopped
// by the caller (the `stop` of `serve`) or ends by itself (`record`).
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { constants as osConstants, homedir, tmpdir, userInfo } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { binary, scratch, serve } from "../../host.mjs";

export { binary, scratch, serve };

// Tests never touch the real home folder of this machine (docs/extension.md section 10): the
// home folder and CODEX_HOME of this process, and so of every host and `record` it starts, are
// temporary folders. The real home is only used to say where cargo lives and to fail a test that
// resolves a hook file below it.
export const REAL_HOME = userInfo().homedir;
function isInsideRealHome(path) {
  const rel = relative(REAL_HOME, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

// Windows normally places TEMP under the real profile. Use the shared Public folder for
// synthetic fixtures in that case, so the home guard still checks the actual profile.
const temp = realpathSync(tmpdir());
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
// Every folder a test makes with `scratch`, `makeRepo` or a child process lies inside the
// sandbox home, so the one removal below takes them all, whether a test passed, failed or was
// stopped half way. (Nothing of a run stays in the temporary folder of the machine.)
process.env.LEMON_TEST_TEMP = SANDBOX.home;
process.env.TEMP = SANDBOX.home;
process.env.TMP = SANDBOX.home;
if (process.platform !== "win32") process.env.TMPDIR = SANDBOX.home;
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

/** Builds the debug host unless LEMON_TEST_HOST names one. A build that is up to date is quick. */
export function ensureHost() {
  if (process.env.LEMON_TEST_HOST) return binary;
  // HOME is the sandbox here: cargo and rustup come from the real home folder.
  const env = {
    ...process.env,
    CARGO_HOME: process.env.CARGO_HOME ?? join(REAL_HOME, ".cargo"),
    RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(REAL_HOME, ".rustup"),
  };
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  env[key] = `${join(REAL_HOME, ".cargo", "bin")}${delimiter}${env[key] ?? ""}`;
  execFileSync("cargo", ["build", "--locked", "-p", "lemon-host"], { env, stdio: "ignore" });
  return binary;
}

/**
 * Removes a folder tree. Windows refuses to delete a file that a process still has open and
 * releases it a moment after the process ends, so this retries; stop every process first.
 */
export function removeTree(path) {
  rmSync(path, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
}

/**
 * One cleanup for a test: it stops the hosts first (a running host holds its journal open, and
 * Windows cannot delete it), then removes the folders. `node:test` runs `after` hooks in the order
 * they were registered, so stopping and removing must be one hook.
 */
export function cleanup(t) {
  const hosts = [];
  const dirs = [];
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

export function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();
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
 * Runs `lemon-host record` with `payload` on stdin the way a Claude Code hook does. Resolves with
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

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
let compiled = null;

/**
 * The compiled extension code that runs without VS Code (`client`, `hooks`, `install`, `paths`, `serve`). Builds
 * `extension/out` first, so a test never runs against stale code.
 */
export function extensionCode() {
  if (!compiled) {
    const tsc = join(repo, "node_modules", "typescript", "bin", "tsc");
    execFileSync(process.execPath, [tsc, "-p", join(repo, "extension", "tsconfig.build.json")], {
      cwd: repo,
      stdio: "inherit",
    });
    const load = createRequire(join(repo, "extension", "out", "src", "index.js"));
    compiled = {
      client: load("./client.js"),
      hooks: load("./connect/hooks.js"),
      install: load("./install.js"),
      paths: load("./paths.js"),
      serve: load("./serve.js"),
    };
  }
  return compiled;
}
