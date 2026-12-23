// Recording of saves and commits (docs/extension.md section 5.3).
import { execFile } from "node:child_process";
import { statSync, unwatchFile, watchFile, type Stats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import * as vscode from "vscode";
import { hostPath, relativeInside, topOf, type Platform } from "./paths";
import type { LemonService } from "./service";

/** How long HEAD must stay unchanged before its commit is recorded (docs/extension.md 4.3). */
export const COMMIT_SETTLE_MS = 3000;
/** The stat check of `.git/HEAD` and `.git/logs/HEAD`, the floor under the file watcher (4.3). */
export const HEAD_STAT_MS = 1000;

export const EXCLUDED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "out",
  "dist",
  "target",
]);
export const MAX_SAVE_BYTES = 2 * 1024 * 1024;

export interface SaveInput {
  scheme: string;
  /** File system path of the saved document. */
  filePath: string;
  /** The folder its path is taken from: its workspace folder, or the checkout that folder is in. */
  folderPath: string;
  bytes: number;
  platform: Platform;
}

/** The save filter: the path relative to the folder when the save is recorded, else null. */
export function saveFilter(input: SaveInput): string | null {
  if (input.scheme !== "file") return null;
  if (input.bytes > MAX_SAVE_BYTES) return null;
  const rel = relativeInside(input.folderPath, input.filePath, input.platform);
  if (rel === null || rel === "") return null;
  const parts = rel.split("/");
  parts.pop();
  if (parts.some((p) => EXCLUDED_DIRS.has(p))) return null;
  return rel;
}

function git(args: string[], cwd: string): Promise<string> {
  return new Promise((resolveOutput, reject) => {
    execFile(
      "git",
      [
        "-C",
        cwd,
        "--no-optional-locks",
        "-c",
        "core.quotepath=off",
        "-c",
        "log.showSignature=false",
        ...args,
      ],
      // Windows looks for a program in the working folder first, and a project could hold a git.exe.
      {
        cwd: homedir(),
        windowsHide: true,
        timeout: 10_000,
        maxBuffer: 8 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout) => (error ? reject(error) : resolveOutput(stdout)),
    );
  });
}

export interface CommitInfo {
  sha: string;
  subject: string;
  /** `HEAD -> <branch>` for the branch it was made on, empty on a detached HEAD. */
  refs: string;
  files: string[];
  /** When it was made. git keeps whole seconds. */
  at: number;
}

/** One move of HEAD, as git's log of them tells it. */
interface Move {
  sha: string;
  /** When its commit was made, and when HEAD went there, in seconds. */
  made: number;
  moved: number;
  /** What moved it: `commit: Add x`, `checkout: moving from main to topic`, `reset: moving to HEAD`. */
  what: string;
  subject: string;
  refs: string;
}

/** The newest moves that are looked at. */
const MOVES = 50;
/** The clock of another computer that commits in a shared folder may be behind this one by so much. */
const CLOCK_SLACK_MS = 5000;
const MOVE_FORMAT = "--format=%H%x00%ct%x00%gd%x00%gs%x00%s%x00%D";
/** The moves that make one commit each. A rebase makes many, of which only the last is told. */
const MAKES_ONE = /^(commit|merge|pull|cherry-pick|revert)\b/;

function movesOf(log: string): Move[] {
  return log.split("\n").flatMap((line) => {
    const [sha = "", made = "", name = "", what = "", subject = "", refs = ""] = line.split("\0");
    if (!/^[0-9a-f]{40,64}$/.test(sha)) return [];
    const moved = /@\{(\d+)\}$/.exec(name)?.[1] ?? made;
    return [{ sha, made: Number(made), moved: Number(moved), what, subject, refs }];
  });
}

/**
 * The commits made since `since`, oldest first, from git's own log of HEAD's moves, never through a
 * shell. git takes the time of a commit and that of the move to it from one look at the clock, so a
 * move to an older commit made none: a checkout, a reset, a stash, a fast-forward. An amended commit
 * is left out: another took its place.
 */
export async function readCommits(cwd: string, since: number): Promise<CommitInfo[]> {
  const log = ["log", "-g", `-n${MOVES}`, "--date=unix", MOVE_FORMAT, "HEAD"];
  let moves = movesOf(await git(log, cwd));
  // Without a log of its moves (git can be told to keep none), HEAD's own commit and its time.
  if (!/^HEAD\b/.test(moves[0]?.refs ?? "")) {
    moves = movesOf(await git(["log", "-1", MOVE_FORMAT], cwd));
  }
  const from = Math.floor(since / 1000);
  let branch = /^HEAD -> ([^,]+)/.exec(moves[0]?.refs ?? "")?.[1];
  let amended = false;
  const made: Omit<CommitInfo, "files">[] = [];
  for (const [i, move] of moves.entries()) {
    if (move.moved < from) break;
    if (
      Math.abs(move.moved - move.made) <= 1 &&
      !amended &&
      (i === 0 || MAKES_ONE.test(move.what))
    ) {
      // HEAD may have gone back to a commit just made: its place is that of the move that made it.
      const again = made.findIndex((commit) => commit.sha === move.sha);
      if (again >= 0) made.splice(again, 1);
      const refs = branch === undefined ? "" : `HEAD -> ${branch}`;
      made.unshift({ sha: move.sha, subject: move.subject, refs, at: move.made * 1000 });
    }
    amended = move.what.startsWith("commit (amend)");
    const left = /^checkout: moving from (\S+) to /.exec(move.what)?.[1];
    if (left !== undefined) branch = /^[0-9a-f]{40,64}$/.test(left) ? undefined : left;
  }
  return Promise.all(
    made.map(async (commit) => {
      const names = await git(
        ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", commit.sha],
        cwd,
      );
      const files = names.split("\n").filter((f) => f !== "");
      return { ...commit, files: files.slice(0, 1000) };
    }),
  );
}

/** The `.git` directory that serves `folder`: its own, a worktree's, or a parent's. */
export async function findGitDir(folder: string): Promise<string | null> {
  let dir = folder;
  for (;;) {
    const dot = join(dir, ".git");
    try {
      const info = await stat(dot);
      if (info.isDirectory()) return dot;
      const text = await readFile(dot, "utf8");
      const m = /^gitdir:\s*(.+)$/m.exec(text);
      if (m?.[1]) {
        const target = m[1].trim();
        return isAbsolute(target) ? target : resolve(dir, target);
      }
      return null;
    } catch {
      // not here
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** What `HeadWatch` needs of the file system and the clock; unit tests supply fakes. */
export interface HeadWatchDeps {
  /** `fs.watchFile`: a stat every `HEAD_STAT_MS`, no file watch, so the OS cannot refuse it. */
  watchFile(path: string, listener: (curr: Stats, prev: Stats) => void): void;
  unwatchFile(path: string, listener: (curr: Stats, prev: Stats) => void): void;
  /** What a change of the files looks like now: their modification times and sizes. */
  signature(paths: readonly string[]): string;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

export const nodeHeadWatchDeps: HeadWatchDeps = {
  watchFile: (path, listener) =>
    watchFile(path, { interval: HEAD_STAT_MS, persistent: false }, listener),
  unwatchFile: (path, listener) => unwatchFile(path, listener),
  signature: (paths) =>
    paths
      .map((p) => {
        try {
          const s = statSync(p);
          return `${s.mtimeMs}:${s.size}:${s.ino}`;
        } catch {
          return "-";
        }
      })
      .join("|"),
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
};

/**
 * Notices changes of `.git/HEAD` and `.git/logs/HEAD` (docs/extension.md 4.3) and calls
 * `settled` once they have stayed unchanged for `COMMIT_SETTLE_MS`. Two sources report a change:
 * VS Code's file watcher (`changed()`), which the OS can refuse without any error when the
 * per-user inotify instances are used up, and a stat of both files every `HEAD_STAT_MS`, which it
 * cannot. A report of a change that is already waiting does not restart the wait, so the stat check
 * never delays what the watcher saw first.
 */
export class HeadWatch {
  readonly paths: readonly string[];
  private timer: unknown = null;
  private waiting: string | null = null;
  private disposed = false;
  private readonly onStat = (curr: Stats, prev: Stats) => {
    if (curr.mtimeMs !== prev.mtimeMs || curr.size !== prev.size || curr.ino !== prev.ino) {
      this.changed();
    }
  };

  constructor(
    gitDir: string,
    private readonly settled: () => void,
    private readonly deps: HeadWatchDeps = nodeHeadWatchDeps,
  ) {
    this.paths = [join(gitDir, "HEAD"), join(gitDir, "logs", "HEAD")];
    for (const path of this.paths) deps.watchFile(path, this.onStat);
  }

  /** A source reported that HEAD or its log may have changed. */
  changed(): void {
    if (this.disposed) return;
    const now = this.deps.signature(this.paths);
    if (this.timer !== null && now === this.waiting) return;
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.waiting = now;
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      this.waiting = null;
      if (!this.disposed) this.settled();
    }, COMMIT_SETTLE_MS);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
    for (const path of this.paths) this.deps.unwatchFile(path, this.onStat);
  }
}

export class Recorder implements vscode.Disposable {
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly watchers = new Map<string, vscode.Disposable>();
  /** Since when the commits of a folder are not told yet, and the ones that are. */
  private readonly looked = new Map<string, number>();
  private readonly told = new Set<string>();
  private readonly began = Date.now();
  private gitMissingLogged = false;
  private disposed = false;

  constructor(private readonly service: LemonService) {
    this.subscriptions.push(
      vscode.workspace.onDidSaveTextDocument((doc) => void this.onSave(doc)),
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.syncWatchers()),
    );
    void this.syncWatchers();
  }

  private async onSave(doc: vscode.TextDocument): Promise<void> {
    if (!this.service.recording) return;
    // A window on a folder inside a checkout records the files beside that folder too, and names
    // every file from the top of the checkout, as the host does (section 12.5).
    const state = this.service.stateFor(doc.uri);
    if (!state || doc.uri.scheme !== "file") return;
    const { platform } = process;
    const filePath = doc.uri.fsPath;
    const inFolder = relativeInside(state.folder.path, filePath, platform) !== null;
    const text = doc.getText();
    const kept = saveFilter({
      scheme: doc.uri.scheme,
      filePath,
      folderPath: inFolder ? state.folder.path : topOf(state),
      bytes: Buffer.byteLength(text),
      platform,
    });
    const path = hostPath(state, filePath, platform);
    if (kept === null || path === null) return;
    await this.service.record({ source: "vscode", payload: { root: topOf(state), path, text } });
  }

  private async syncWatchers(): Promise<void> {
    if (this.disposed) return;
    const wanted = new Map<string, vscode.WorkspaceFolder>();
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      if (f.uri.scheme === "file") wanted.set(f.uri.toString(), f);
    }
    for (const [key, watcher] of this.watchers) {
      if (!wanted.has(key)) {
        watcher.dispose();
        this.watchers.delete(key);
      }
    }
    for (const [key, folder] of wanted) {
      if (this.watchers.has(key)) continue;
      const gitDir = await findGitDir(folder.uri.fsPath);
      if (!gitDir || this.watchers.has(key) || this.disposed) continue;
      // 3 s after HEAD settles, so that the asynchronous PostToolUse of an agent's own
      // "git commit" reaches the host first and the commit joins that agent's episode.
      const head = new HeadWatch(gitDir, () => void this.recordHead(key, folder));
      this.looked.set(key, Date.now());
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(gitDir), "{HEAD,logs/HEAD}"),
      );
      const fire = () => head.changed();
      this.watchers.set(
        key,
        vscode.Disposable.from(
          watcher,
          watcher.onDidChange(fire),
          watcher.onDidCreate(fire),
          new vscode.Disposable(() => head.dispose()),
        ),
      );
    }
  }

  /**
   * Record the commits made since the last look. Git runs in the top of the checkout: a commit or a
   * branch without the opened folder leaves nothing to run it in.
   */
  async recordHead(key: string, folder: vscode.WorkspaceFolder): Promise<void> {
    const since = this.looked.get(key) ?? this.began;
    const now = Date.now();
    const state = this.service.stateFor(folder.uri);
    const root = state ? topOf(state) : folder.uri.fsPath;
    try {
      const commits = await readCommits(root, since);
      // What is found twice is told once. The first look goes back to the window's start alone.
      this.looked.set(key, now - CLOCK_SLACK_MS);
      for (const commit of commits) {
        const name = `${key}\n${commit.sha}`;
        if (this.told.has(name)) continue;
        // Made while recording is off, it is not told once recording is on again.
        this.told.add(name);
        if (!this.service.recording) continue;
        await this.service.record({ source: "git", payload: { root, ...commit } });
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" && !this.gitMissingLogged) {
        this.gitMissingLogged = true;
        this.service.log.line("git was not found. Commits are not recorded.");
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const w of this.watchers.values()) w.dispose();
    this.watchers.clear();
    for (const s of this.subscriptions) s.dispose();
  }
}
