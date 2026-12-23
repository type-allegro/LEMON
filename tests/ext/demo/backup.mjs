// The settings backup of the demo with the real agents (tests/ext/demo.mjs --real), after the evidence
// runner's (tests/ext/evidence/backup.mjs, whose rules of the shared files are G8-GAPSCAN-1's work):
// before anything starts, every file that Connect, Disconnect or the agents may change in the person's
// home is copied to a folder outside the repository; on every exit, error and Ctrl+C the copies are
// written back byte for byte, files and folders that did not exist before are removed, and the trust
// entries Codex wrote for the temporary folders are taken out of config.toml. Each file's sha256 is
// printed before and after, and a file that differs fails the run.
//
// Three kinds of files are not put back whole:
// - .claude.json, which every live Claude Code session of the account writes: only what the run added
//   is taken out of it (shared.mjs), and an entry of the run that is left fails the run.
// - The person's git ignore file: Claude Code adds one line to it when a project has a
//   .claude/settings.local.json, which Connect writes. Only that line goes, when it was not there.
// - A file another program of the same agent changed meanwhile: it stays as that program left it,
//   when nothing of LEMON and of the run is in it.
//
// Auth files are never read, copied or printed: ~/.codex/auth.json, ~/.claude/.credentials.json and
// Cursor's tokens are not in the list, and a folder copy skips any name that looks like one.
// Everything here is synchronous, so that the restore also runs from process.on("exit").
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";

import { compare, compareWords, takeOut } from "./shared.mjs";

/** Names that are never read or copied, wherever they are. */
const AUTH = /^(auth\.json|\.credentials\.json|credentials.*|.*token.*|.*\.key|.*\.pem)$/i;

/** What Claude Code 2.1.354 adds to the person's git ignore file (seen in a real run, 2026-12-21). */
const IGNORED = "**/.claude/settings.local.json";

/**
 * The files and folders of the person's home that Connect, Disconnect or the agents may change
 * (docs/extension.md sections 4.2, 4.5, 4.6, 4.14, 10.6 and 27.1), resolved the way the extension
 * and the agents resolve them: CLAUDE_CONFIG_DIR and CODEX_HOME when they are set.
 */
export function agentFiles(env, home) {
  const claudeDir = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const claudeJson = env.CLAUDE_CONFIG_DIR
    ? join(env.CLAUDE_CONFIG_DIR, ".claude.json")
    : join(home, ".claude.json");
  const codexHome = env.CODEX_HOME || join(home, ".codex");
  const cursor = join(home, ".cursor");
  return [
    { path: claudeJson, kind: "file", shared: true },
    { path: join(claudeDir, "settings.json"), kind: "file", agent: "claude" },
    { path: join(claudeDir, "settings.local.json"), kind: "file", agent: "claude" },
    { path: join(claudeDir, "skills", "lemon"), kind: "dir" },
    { path: join(codexHome, "config.toml"), kind: "file", agent: "codex" },
    { path: join(codexHome, "hooks.json"), kind: "file", agent: "codex" },
    { path: join(codexHome, "AGENTS.md"), kind: "file", agent: "codex" },
    { path: join(codexHome, "version.json"), kind: "file", agent: "codex" },
    { path: join(codexHome, "skills", "lemon"), kind: "dir" },
    { path: join(home, ".agents", "skills", "lemon"), kind: "dir" },
    { path: join(cursor, "mcp.json"), kind: "file", agent: "cursor-agent" },
    { path: join(cursor, "hooks.json"), kind: "file", agent: "cursor-agent" },
    { path: join(cursor, "cli-config.json"), kind: "file", agent: "cursor-agent" },
    { path: join(cursor, "rules", "lemon.mdc"), kind: "file", agent: "cursor-agent" },
    {
      path: join(env.XDG_CONFIG_HOME || join(home, ".config"), "git", "ignore"),
      kind: "file",
      line: IGNORED,
    },
  ];
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Every regular file below a folder, as paths relative to it, auth-like names left out. */
function filesBelow(dir) {
  const out = [];
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (AUTH.test(entry.name)) continue;
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(relative(dir, path));
    }
  };
  walk(dir);
  return out.sort();
}

/** The sha256 of a file, or of a folder's files and names together; null when it does not exist. */
export function digest(entry) {
  if (!existsSync(entry.path)) return null;
  if (entry.kind === "file") return sha256(readFileSync(entry.path));
  const hash = createHash("sha256");
  for (const rel of filesBelow(entry.path)) {
    hash.update(rel.split(sep).join("/") + "\0");
    hash.update(readFileSync(join(entry.path, rel)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** The folders above `path` up to (not including) `home` that do not exist yet. */
function missingParents(path, home) {
  const out = [];
  let at = dirname(path);
  while (at.startsWith(home + sep) && !existsSync(at)) {
    out.push(at);
    at = dirname(at);
  }
  return out;
}

/**
 * Copies every entry that exists to `dir` (created; it must be outside the repository) and
 * returns the manifest the restore needs. `log` gets one line per entry with its sha256.
 */
export function backup(entries, dir, home, log = () => undefined) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const manifest = { dir, home, entries: [] };
  entries.forEach((entry, index) => {
    if (AUTH.test(entry.path.split(sep).at(-1) ?? "")) throw new Error("refusing an auth file");
    const existed = existsSync(entry.path);
    const record = {
      ...entry,
      index,
      existed,
      sha256: digest(entry),
      created: existed ? [] : missingParents(entry.path, home),
      files: [],
    };
    if (existed) {
      const stat = lstatSync(entry.path);
      if (entry.kind === "file") {
        const copy = join(dir, `${index}`);
        copyFileSync(entry.path, copy);
        record.files.push({ rel: "", copy, mode: stat.mode & 0o777 });
      } else {
        for (const rel of filesBelow(entry.path)) {
          const copy = join(dir, `${index}`, rel);
          mkdirSync(dirname(copy), { recursive: true });
          copyFileSync(join(entry.path, rel), copy);
          record.files.push({ rel, copy, mode: lstatSync(join(entry.path, rel)).mode & 0o777 });
        }
      }
    }
    manifest.entries.push(record);
    log(`backup  ${record.sha256 ?? "absent".padEnd(64)}  ${entry.path}`);
  });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

/**
 * Removes the `[projects."<path>"]` tables (and their keys) that Codex wrote for the given folders
 * from config.toml text. Other text is kept as it is.
 */
export function withoutTrust(text, folders) {
  const lines = text.split(/(?<=\n)/);
  const out = [];
  let skipping = false;
  for (const line of lines) {
    const table = /^\s*\[(.+)\]\s*$/.exec(line.replace(/\r?\n$/, ""));
    if (table) {
      const name = table[1];
      skipping = folders.some(
        (folder) =>
          name === `projects."${folder}"` ||
          name === `projects.'${folder}'` ||
          name.startsWith(`projects."${folder}/`) ||
          name.startsWith(`projects.'${folder}/`),
      );
    }
    if (!skipping) out.push(line);
  }
  return out.join("");
}

const linesOf = (text) => text.split(/(?<=\n)/);
const isLine = (line) => (text) => text.replace(/\r?\n$/, "") === line;

/**
 * Takes the entry's line out of its file when the backup has none, and removes the file, with the
 * folders made for it, when it did not exist before and nothing else is in it. Returns what it did.
 */
function takeOutLine(entry) {
  if (!existsSync(entry.path)) return "not there";
  const mine = isLine(entry.line);
  if (entry.existed && linesOf(readFileSync(entry.files[0].copy, "utf8")).some(mine))
    return "the line was there before";
  const lines = linesOf(readFileSync(entry.path, "utf8"));
  const rest = lines.filter((text) => !mine(text)).join("");
  const found = rest !== lines.join("");
  if (!entry.existed && rest === "") {
    rmSync(entry.path, { force: true });
    for (const folder of entry.created) {
      try {
        rmdirSync(folder);
      } catch {
        // Not empty: something else lives there now.
      }
    }
    return "took out the line of this run and the file it had made";
  }
  if (found) writeFileSync(entry.path, rest);
  return found ? "took out the line of this run" : "nothing of this run in it";
}

/**
 * Takes away what cursor-agent keeps about the workspaces of a run: the project folder it names after
 * the workspace's path (transcripts, a log) and the chats of those transcripts. Only names that hold
 * the run's own random folder are touched, and no file in them is read. Returns what went.
 */
export function removeCursorTraces(run, home) {
  if (!/^lemon-demo-[A-Za-z0-9]{6}$/.test(basename(run))) return [];
  const prefix = run.replace(/^\W+/, "").replace(/[^A-Za-z0-9]+/g, "-") + "-";
  const names = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
  const projects = join(home, ".cursor", "projects");
  const chats = join(home, ".cursor", "chats");
  const gone = [];
  for (const name of names(projects).filter((n) => n.startsWith(prefix))) {
    const ids = new Set(names(join(projects, name, "agent-transcripts")));
    for (const group of ids.size > 0 ? names(chats) : []) {
      const mine = names(join(chats, group)).filter((id) => ids.has(id));
      for (const id of mine) rmSync(join(chats, group, id), { recursive: true, force: true });
      if (mine.length === 0) continue;
      try {
        rmdirSync(join(chats, group));
      } catch {
        // It holds a chat of someone else.
      }
      gone.push(`chats/${group}`);
    }
    rmSync(join(projects, name), { recursive: true, force: true });
    gone.push(`projects/${name}`);
  }
  return gone;
}

/**
 * Takes away what Claude Code keeps about the folders of a run (transcripts): the project folders it
 * names after their paths, in the `projects` folder of `claudeDir`. Only names that hold the run's
 * own random folder are touched. Returns what went.
 */
export function removeClaudeTraces(run, claudeDir) {
  if (!/^lemon-demo-[A-Za-z0-9]{6}$/.test(basename(run))) return [];
  const prefix = run.replace(/[^A-Za-z0-9]/g, "-") + "-";
  const projects = join(claudeDir, "projects");
  const mine = existsSync(projects)
    ? readdirSync(projects).filter((name) => name.startsWith(prefix))
    : [];
  for (const name of mine) rmSync(join(projects, name), { recursive: true, force: true });
  return mine.map((name) => `projects/${name}`);
}

/** Whether a program of this agent runs that did not come with the run. */
function othersRun(agent, folders) {
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const words = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").slice(0, 2);
      if (!words.some((word) => basename(word).startsWith(agent))) continue;
      const cwd = readlinkSync(`/proc/${pid}/cwd`);
      if (!folders.some((folder) => (cwd + "/").startsWith(folder + "/"))) return true;
    } catch {
      // It ended, or belongs to another user.
    }
  }
  return false;
}

/**
 * Whether the change of a file since the backup is another program's: one of the same agent runs, and
 * the file holds nothing of this run and no more of LEMON than before.
 */
function changedByOthers(entry, folders) {
  if (!existsSync(entry.path) || digest(entry) === entry.sha256) return false;
  const [before, now] = [entry.files[0].copy, entry.path].map((path) => readFileSync(path, "utf8"));
  const ofLemon = (text) => text.match(/lemon/gi)?.length ?? 0;
  return (
    !folders.some((folder) => now.includes(folder)) &&
    ofLemon(now) <= ofLemon(before) &&
    othersRun(entry.agent, folders)
  );
}

/** Removes what is below a folder, except auth-like names (never touched) and the folders holding them. */
function clearBelow(dir) {
  if (!existsSync(dir)) return;
  if (!lstatSync(dir).isDirectory()) {
    rmSync(dir, { force: true });
    return;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (AUTH.test(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      clearBelow(path);
      try {
        rmdirSync(path);
      } catch {
        // It still holds an auth-like file.
      }
    } else {
      rmSync(path, { force: true });
    }
  }
}

/**
 * Writes every entry back as it was: the bytes and modes of the backup, or nothing where nothing
 * was (a file or folder made since is removed, with the empty folders made for it). The trust
 * entries for `folders` are taken out of config.toml first, so they are gone even when the restore
 * of that file fails. Returns one line per entry and whether every sha256 equals the one before.
 */
export function restore(manifest, { folders = [], log = () => undefined } = {}) {
  const report = [];
  for (const entry of manifest.entries) {
    let error = null;
    try {
      if (entry.kind === "file" && entry.path.endsWith("config.toml") && existsSync(entry.path)) {
        const text = readFileSync(entry.path, "utf8");
        const cleaned = withoutTrust(text, folders);
        if (cleaned !== text) writeFileSync(entry.path, cleaned);
      }
      if (entry.line) {
        const did = takeOutLine(entry);
        const after = digest(entry);
        report.push({ path: entry.path, before: entry.sha256, after, ok: true, error: null });
        log(
          `restore ${(after ?? "absent").padEnd(64)}  ${entry.path}\n        ${did}${after === entry.sha256 ? "" : "; others changed the file during the run"}`,
        );
        continue;
      }
      if (!entry.existed) {
        rmSync(entry.path, { recursive: true, force: true });
        for (const folder of entry.created) {
          try {
            rmdirSync(folder);
          } catch {
            // Not empty: something else lives there now.
          }
        }
      } else if (entry.shared && existsSync(entry.path)) {
        const taken = folders.reduce((n, folder) => n + takeOut(entry.path, folder), 0);
        const [before, now] = [entry.files[0].copy, entry.path].map((f) => readFileSync(f, "utf8"));
        const states = folders.map((folder) => compare(before, now, folder));
        if (states.some((c) => c.ownAfter > 0 || c.namesRun))
          error = "it still names a folder of this run";
        report.push({
          path: entry.path,
          before: entry.sha256,
          after: digest(entry),
          ok: !error,
          error,
        });
        log(
          `restore ${"shared".padEnd(64)}  ${entry.path}${error ? " DIFFERS: " + error : ""}\n` +
            `        other sessions write it too: took out ${taken} member(s) of this run; without the projects of others: ${states.map(compareWords).join(" | ")}`,
        );
        continue;
      } else if (entry.kind === "file" && changedByOthers(entry, folders)) {
        const after = digest(entry);
        report.push({ path: entry.path, before: entry.sha256, after, ok: true, error: null });
        log(
          `restore ${after}  ${entry.path}\n        another ${entry.agent} changed it during the run: it stays, nothing of this run is in it`,
        );
        continue;
      } else if (entry.kind === "file") {
        const [only] = entry.files;
        if (existsSync(entry.path) && lstatSync(entry.path).isDirectory())
          rmSync(entry.path, { recursive: true, force: true });
        mkdirSync(dirname(entry.path), { recursive: true });
        writeFileSync(entry.path, readFileSync(only.copy), { mode: only.mode });
      } else {
        clearBelow(entry.path);
        mkdirSync(entry.path, { recursive: true });
        for (const file of entry.files) {
          const target = join(entry.path, file.rel);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, readFileSync(file.copy), { mode: file.mode });
        }
      }
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    const after = digest(entry);
    const trustLeft =
      entry.kind === "file" &&
      entry.path.endsWith("config.toml") &&
      existsSync(entry.path) &&
      withoutTrust(readFileSync(entry.path, "utf8"), folders) !== readFileSync(entry.path, "utf8");
    const ok = after === entry.sha256 && !error && !trustLeft;
    report.push({ path: entry.path, before: entry.sha256, after, ok, error, trustLeft });
    log(
      `restore ${(after ?? "absent").padEnd(64)}  ${entry.path}${ok ? "" : " DIFFERS" + (error ? ": " + error : "")}`,
    );
  }
  return { ok: report.every((r) => r.ok), report };
}

/**
 * The guard of a demo with the real agents: backs `entries` up now and restores them once on every way
 * out of the process: a normal exit, an uncaught error, an unhandled rejection, and SIGINT (Ctrl+C),
 * SIGTERM or SIGHUP (`onSignal` runs first, to stop what the run started). `folders` is read at
 * restore time, so the caller may add the workspaces it makes later. Returns `restoreNow()`, which
 * restores (once) and says whether every file is as it was; a difference makes the exit code 1. `first` runs
 * before the restore on every way out and says whether it could do its part.
 */
export function protect({
  entries,
  dir,
  home,
  folders = [],
  log = () => undefined,
  onSignal = () => undefined,
  first = () => true,
}) {
  log("Backing up the agent settings:");
  const manifest = backup(entries, dir, home, log);
  let result = null;
  const restoreNow = () => {
    if (result !== null) return result;
    let cleaned = false;
    try {
      cleaned = first();
    } catch (error) {
      log(`Error: ${error instanceof Error ? error.message : String(error)}`);
    }
    log("Restoring the agent settings:");
    result = restore(manifest, { folders, log }).ok;
    log(
      result
        ? "The agent settings hold nothing of this run, and what was there before is there."
        : "A FILE DIFFERS from before the run.",
    );
    // The copies may hold account details (an email in a settings file): once every file is back
    // they are removed; after a failed restore they stay for the
    // person to restore by hand.
    if (result) rmSync(dir, { recursive: true, force: true });
    else log(`The backup copies stay in ${dir} for a restore by hand.`);
    result = result && cleaned;
    return result;
  };
  process.on("exit", (code) => {
    if (!restoreNow() && code === 0) process.exitCode = 1;
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      log(`${signal}: stopping.`);
      try {
        onSignal(signal);
      } finally {
        process.exit(restoreNow() ? 130 : 1);
      }
    });
  }
  const fatal = (error) => {
    log(`Error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    restoreNow();
    process.exit(1);
  };
  process.on("uncaughtException", fatal);
  process.on("unhandledRejection", fatal);
  return { manifest, restoreNow };
}
