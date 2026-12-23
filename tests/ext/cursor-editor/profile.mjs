// The person's Cursor profile during a run of tests/ext/cursor-editor.mjs. The sign-in lives there,
// so the run uses it as it is and leaves it as it was: the settings Connect or Cursor may write are
// copied first and written back byte for byte on every exit (tests/ext/evidence/backup.mjs), what the
// run's own folder made there is removed, and every other change is listed.
//
// Never read, copied or printed: the state database (state.vscdb), any other database, and any file
// whose name says it holds a login. Of those only the name, the size and the time are looked at.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { protect } from "../evidence/backup.mjs";
import { sha256, sleep } from "../install-evidence/editor.mjs";

export const HOME = homedir();
export const CURSOR = join(HOME, ".cursor");
export const USER_DATA = join(HOME, ".config", "Cursor");
export const USER = join(USER_DATA, "User");
export const PROGRAM = process.env.LEMON_CURSOR ?? "/usr/share/cursor/cursor";
export const CLI = process.env.LEMON_CURSOR_CLI ?? "cursor";

/** Names whose content is never read. */
const PRIVATE =
  /(\.vscdb|\.db|\.sqlite3?)([-.].*)?$|auth|token|credential|secret|cookie|\.(key|pem)$/i;

/** The settings of Cursor that Connect, LEMON's window or a start of Cursor may write. */
export const SETTINGS = [
  { path: join(CURSOR, "hooks.json"), kind: "file" },
  { path: join(CURSOR, "mcp.json"), kind: "file" },
  { path: join(CURSOR, "cli-config.json"), kind: "file" },
  { path: join(CURSOR, "argv.json"), kind: "file" },
  { path: join(CURSOR, "rules", "lemon.mdc"), kind: "file" },
  { path: join(CURSOR, "extensions", "extensions.json"), kind: "file" },
  { path: join(USER, "settings.json"), kind: "file" },
  { path: join(USER, "keybindings.json"), kind: "file" },
  { path: join(USER, "snippets"), kind: "dir" },
  // The windows Cursor opens at its next start: the person's, not the run's.
  { path: join(USER, "globalStorage", "storage.json"), kind: "file" },
  // Claude Code adds a line here when it saves a permission; no agent of a run may leave one.
  { path: join(HOME, ".config", "git", "ignore"), kind: "file" },
];

// ------------------------------------------------------------------------- is Cursor open

/** The main processes of a Cursor that uses the person's profile. */
export function personsCursor() {
  const text = spawnSync("pgrep", ["-af", "/cursor/cursor"], { encoding: "utf8" }).stdout ?? "";
  return text
    .split("\n")
    .filter((line) => /^\d+ \S*\/share\/cursor\/cursor(\s|$)/.test(line))
    .filter((line) => !/--type=/.test(line))
    .filter((line) => !/--user-data-dir[= ](?!\S*\.config\/Cursor(\s|$))/.test(line))
    .map((line) => Number(line.split(" ", 1)[0]));
}

/** Waits until the person's Cursor is closed; it is never closed here. False when it stays open. */
export async function waitForClosed(minutes, log) {
  const end = Date.now() + minutes * 60_000;
  for (let told = false; personsCursor().length > 0; told = true) {
    if (!told)
      log("The person's Cursor is open. Waiting up to " + minutes + " min for it to close.");
    if (Date.now() > end) return false;
    await sleep(5000);
  }
  return true;
}

// ---------------------------------------------------------------------------------- the lock

/**
 * Runs that change the agents' settings on this laptop hold one lock (flock). True when a parent of
 * this process holds it: the kernel lists the holder in /proc/locks.
 */
export function lockedByParent(file) {
  if (!existsSync(file)) return false;
  const inode = String(statSync(file).ino);
  const holders = readFileSync("/proc/locks", "utf8")
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((f) => f[1] === "FLOCK" && f[5]?.split(":")[2] === inode)
    .map((f) => Number(f[4]));
  for (let pid = process.pid; pid > 1;) {
    if (holders.includes(pid)) return true;
    pid = Number(/^PPid:\s+(\d+)/m.exec(readFileSync("/proc/" + pid + "/status", "utf8"))[1]);
  }
  return false;
}

/** The lock of the main checkout this worktree belongs to. */
export function lockFile(repo) {
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: repo,
    encoding: "utf8",
  }).trim();
  return join(dirname(common), ".lemon-dev", "tmp", "real-sessions.lock");
}

// ---------------------------------------------------------------------- what a run changed

/** What Cursor brings up to date by itself at a start: written back, like the settings. */
const OWN = ["skills-cursor", "plugins", "sandbox-policies"].map((name) => join(CURSOR, name));

/** The files of the profile: path -> { size, mtime, mode, sha } (sha null for a private file). */
export function snapshot(roots = [CURSOR, USER]) {
  const out = new Map();
  const walk = (dir, top) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path, top);
        continue;
      }
      try {
        const stat = lstatSync(path);
        const open = entry.isFile() && !PRIVATE.test(relative(top, path)) && stat.size <= 16 << 20;
        out.set(path, {
          size: stat.size,
          mtime: stat.mtimeMs,
          mode: stat.mode & 0o777,
          sha: open ? sha256(readFileSync(path)) : null,
        });
      } catch {
        // Gone between the listing and the read.
      }
    }
  };
  for (const root of roots) walk(root, root);
  return out;
}

/** The paths that differ between two snapshots: { path, what } with added, changed or removed. */
export function changes(before, after) {
  const out = [];
  for (const [path, now] of after) {
    const old = before.get(path);
    if (!old) out.push({ path, what: "added" });
    else if (
      old.sha !== now.sha ||
      (now.sha === null && (old.size !== now.size || old.mtime !== now.mtime))
    )
      out.push({ path, what: "changed" });
  }
  for (const path of before.keys()) if (!after.has(path)) out.push({ path, what: "removed" });
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

const list = (dir) => {
  try {
    return readdirSync(dir).map((name) => join(dir, name));
  } catch {
    return [];
  }
};

/** What Cursor made for the run's own repository (it names it), and its log folders of the run. */
function madeByRun(run, before, logs) {
  const slug = run.replace(/[^A-Za-z0-9]/g, "-").replace(/^-+/, "");
  const known = [...before.keys()];
  const isNew = (path) => !known.some((k) => k === path || k.startsWith(path + "/"));
  const names = (file) => {
    try {
      return readFileSync(file, "utf8").includes(run);
    } catch {
      return false;
    }
  };
  const checkpoints = join(USER, "globalStorage", "anysphere.cursor-commits", "checkpoints");
  return [
    ...list(join(CURSOR, "projects")).filter(
      (d) => basename(d).startsWith(slug) || basename(d).startsWith(".agent-data-cleanup-"),
    ),
    ...list(join(USER, "workspaceStorage")).filter((d) => names(join(d, "workspace.json"))),
    ...list(join(USER, "History")).filter((d) => names(join(d, "entries.json"))),
    ...list(checkpoints).filter((d) => names(join(d, "metadata.json"))),
  ]
    .filter(isNew)
    .concat(list(join(USER_DATA, "logs")).filter((d) => !logs.has(d)));
}

/**
 * Copies what a run may change and returns `restore()`, which writes it back byte for byte, once,
 * on every way out of the process. `stop` ends the run's own Cursor first, so it cannot write
 * again. Everything is synchronous: it also runs from process.on("exit").
 */
export function guardProfile({ run, log, stop }) {
  const dir = mkdtempSync(join(tmpdir(), "lemon-cursor-backup-"));
  const before = snapshot();
  const logs = new Set(list(join(USER_DATA, "logs")));
  const hadPort = existsSync(join(USER_DATA, "DevToolsActivePort"));
  const copies = new Map();
  let result = null;
  const restoreOwn = () => {
    const failed = [];
    for (const { path, what } of changes(
      new Map([...before].filter(([p]) => OWN.some((o) => p.startsWith(o + "/")))),
      snapshot(OWN),
    )) {
      const old = before.get(path);
      try {
        if (what === "added") {
          rmSync(path, { force: true });
          // The folders made for it, up to Cursor's own one.
          for (let at = dirname(path); !OWN.includes(at) && list(at).length === 0; at = dirname(at))
            rmdirSync(at);
        } else if (copies.has(path)) {
          mkdirSync(dirname(path), { recursive: true });
          rmSync(path, { force: true });
          writeFileSync(path, readFileSync(copies.get(path)), { mode: old.mode });
          utimesSync(path, old.mtime / 1000, old.mtime / 1000);
        }
      } catch (error) {
        failed.push(shown(path) + ": " + error.message);
      }
    }
    return failed;
  };
  const guard = {};
  const restore = () => {
    if (result) return result;
    result = { ok: false, during: [], after: [], made: [], failed: [] };
    stop();
    result.during = changes(before, snapshot());
    result.made = madeByRun(run, before, logs);
    for (const path of result.made) rmSync(path, { recursive: true, force: true });
    if (!hadPort) rmSync(join(USER_DATA, "DevToolsActivePort"), { force: true });
    result.failed = restoreOwn();
    const settings = guard.settings.restoreNow();
    result.after = changes(before, snapshot());
    result.ok = settings && result.failed.length === 0;
    if (result.ok) rmSync(dir, { recursive: true, force: true });
    else log("The copies stay in " + dir + " for a restore by hand: " + result.failed.join("; "));
    return result;
  };
  // Registered before protect's own handler, so that a crash restores everything too.
  process.on("exit", restore);
  let n = 0;
  for (const [path, file] of before) {
    if (file.sha === null || !OWN.some((o) => path.startsWith(o + "/"))) continue;
    const copy = join(dir, "own-" + n++);
    copyFileSync(path, copy);
    copies.set(path, copy);
  }
  guard.settings = protect({
    entries: SETTINGS,
    dir: join(dir, "settings"),
    home: HOME,
    log,
    onSignal: stop,
  });
  return { ...guard, before, restore };
}

// -------------------------------------------------------------------- Cursor's log of its hooks

/**
 * What Cursor's own log says about hooks since `since`: when it loaded the hooks of the user file and
 * which steps ran LEMON's handlers. Of the payloads between the lines Cursor starts with a time only
 * the four counts of tokens are taken, by their names: the rest holds the person's account.
 */
export function hookLog(since) {
  const files = list(join(USER_DATA, "logs"))
    .flatMap(list)
    .filter((d) => /\/window\d+$/.test(d))
    .flatMap(list)
    .filter((d) => /\/output_\w+$/.test(d))
    .flatMap(list)
    .filter((f) => /\/cursor\.hooks\..*\.log$/.test(f) && statSync(f).mtimeMs >= since);
  const out = { loaded: [], ran: {}, tokens: {} };
  for (const file of files) {
    let step = null;
    let live = false;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = /^\[(\d{4}-\d\d-\d\dT[\d:.]+Z)\] (.*)$/.exec(line);
      if (m) live = Date.parse(m[1]) >= since;
      if (live && step)
        for (const [, name, n] of line.matchAll(
          /"((?:input|output|cache_read|cache_write)_tokens)"\s*:\s*(\d+)/g,
        ))
          (out.tokens[step] ??= {})[name] = Number(n);
      if (!m || !live) continue;
      const loaded = /^Loaded (\d+) user hook\(s\) for steps: (.*)$/.exec(m[2]);
      if (loaded) out.loaded.push({ at: Date.parse(m[1]), count: Number(loaded[1]) });
      step = /^Found \d+ hook\(s\) to execute for step: (\w+)/.exec(m[2])?.[1] ?? step;
      if (/^Executing hook \d+\/\d+ from user config/.test(m[2]) && step)
        out.ran[step] = (out.ran[step] ?? 0) + 1;
    }
  }
  return out;
}

/** True when Cursor could not watch its own settings folder (the system's inotify limit). */
export function blindWatcher(since) {
  return list(join(USER_DATA, "logs"))
    .flatMap(list)
    .map((d) => join(d, "fileWatcher.log"))
    .filter((f) => existsSync(f) && statSync(f).mtimeMs >= since)
    .some((f) => /Failed to watch \S*\/\.cursor for changes.*EMFILE/.test(readFileSync(f, "utf8")));
}

/** A path of the profile without the home folder. */
export const shown = (path) => (path.startsWith(HOME + "/") ? "~" + path.slice(HOME.length) : path);
