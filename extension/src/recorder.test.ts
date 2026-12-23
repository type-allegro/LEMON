import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({
  folders: [] as { uri: { scheme: string; fsPath: string; toString(): string } }[],
  save: undefined as undefined | ((doc: unknown) => void),
}));

vi.mock("vscode", async (importOriginal) => {
  const none = () => ({ dispose() {} });
  return {
    ...(await importOriginal<typeof import("vscode")>()),
    RelativePattern: class {},
    workspace: {
      get workspaceFolders() {
        return ui.folders;
      },
      getWorkspaceFolder: (uri: { fsPath: string }) =>
        ui.folders.find((f) => uri.fsPath.startsWith(f.uri.fsPath + "/")),
      onDidSaveTextDocument: (listener: (doc: unknown) => void) => {
        ui.save = listener;
        return none();
      },
      onDidChangeWorkspaceFolders: none,
      createFileSystemWatcher: () => ({ ...none(), onDidChange: none, onDidCreate: none }),
    },
  };
});

import { checkoutOf, hostPath, type OpenedFolder } from "./paths";
import {
  COMMIT_SETTLE_MS,
  HeadWatch,
  MAX_SAVE_BYTES,
  Recorder,
  findGitDir,
  nodeHeadWatchDeps,
  saveFilter,
  type HeadWatchDeps,
} from "./recorder";
import type { LemonService } from "./service";

const input = (over = {}) => ({
  scheme: "file",
  filePath: "/w/src/a.ts",
  folderPath: "/w",
  bytes: 100,
  platform: "linux" as const,
  ...over,
});

describe("save filter (section 5.3)", () => {
  it("records a file inside the folder with its relative path", () => {
    expect(saveFilter(input())).toBe("src/a.ts");
    expect(saveFilter(input({ filePath: "/w/README.md" }))).toBe("README.md");
  });

  it("skips documents that are not files in the folder", () => {
    expect(saveFilter(input({ scheme: "untitled" }))).toBeNull();
    expect(saveFilter(input({ scheme: "vscode-userdata" }))).toBeNull();
    expect(saveFilter(input({ filePath: "/other/a.ts" }))).toBeNull();
    expect(saveFilter(input({ filePath: "/w2/a.ts" }))).toBeNull();
    expect(saveFilter(input({ filePath: "/w" }))).toBeNull();
  });

  it("skips .git, node_modules, out, dist and target at any depth", () => {
    for (const dir of [".git", "node_modules", "out", "dist", "target"]) {
      expect(saveFilter(input({ filePath: `/w/${dir}/x.js` }))).toBeNull();
      expect(saveFilter(input({ filePath: `/w/pkg/${dir}/deep/x.js` }))).toBeNull();
    }
  });

  it("keeps files whose name only looks like an excluded folder", () => {
    expect(saveFilter(input({ filePath: "/w/src/out" }))).toBe("src/out");
    expect(saveFilter(input({ filePath: "/w/outer/a.ts" }))).toBe("outer/a.ts");
    expect(saveFilter(input({ filePath: "/w/.github/ci.yml" }))).toBe(".github/ci.yml");
  });

  it("allows 2 MiB and refuses more", () => {
    expect(saveFilter(input({ bytes: MAX_SAVE_BYTES }))).toBe("src/a.ts");
    expect(saveFilter(input({ bytes: MAX_SAVE_BYTES + 1 }))).toBeNull();
  });

  it("works with Windows paths", () => {
    const win = { platform: "win32" as const, folderPath: "C:\\w" };
    expect(saveFilter(input({ ...win, filePath: "C:\\w\\src\\a.ts" }))).toBe("src/a.ts");
    expect(saveFilter(input({ ...win, filePath: "C:\\w\\node_modules\\a.js" }))).toBeNull();
  });
});

/** Fake stat check: the test sets what the files look like and reports stat changes by hand. */
function fakeHead() {
  const listeners = new Map<string, (curr: Stats, prev: Stats) => void>();
  let sig = "a";
  const stat = (mtimeMs: number, size: number) => ({ mtimeMs, size, ino: 1 }) as Stats;
  const deps: HeadWatchDeps = {
    watchFile: (path, listener) => void listeners.set(path, listener),
    unwatchFile: (path, listener) => {
      if (listeners.get(path) === listener) listeners.delete(path);
    },
    signature: () => sig,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
  };
  return {
    deps,
    listeners,
    /** The files changed: the next stat check sees it. */
    change(next: string) {
      sig = next;
    },
    /** The stat check of `.git/logs/HEAD` found a difference. */
    statTick() {
      const listener = listeners.get(join("/w/.git", "logs", "HEAD"));
      listener?.(stat(Date.now(), 20), stat(Date.now() - 1000, 10));
    },
  };
}

describe("HEAD watching (section 4.3)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("watches both files with a stat check, so a commit is noticed when VS Code's watcher never fires", () => {
    const head = fakeHead();
    const settled = vi.fn();
    const watch = new HeadWatch("/w/.git", settled, head.deps);
    expect([...head.listeners.keys()]).toEqual([
      join("/w/.git", "HEAD"),
      join("/w/.git", "logs", "HEAD"),
    ]);
    // The OS refused the file watch (inotify instances used up): only the stat check reports.
    head.change("b");
    head.statTick();
    vi.advanceTimersByTime(COMMIT_SETTLE_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(settled).toHaveBeenCalledTimes(1);
    watch.dispose();
  });

  it("the stat check reporting the change the watcher already reported does not delay the record", () => {
    const head = fakeHead();
    const settled = vi.fn();
    const watch = new HeadWatch("/w/.git", settled, head.deps);
    head.change("b");
    watch.changed(); // VS Code's watcher, at once
    vi.advanceTimersByTime(800);
    head.statTick(); // the same change, seen by the next stat
    vi.advanceTimersByTime(COMMIT_SETTLE_MS - 800);
    expect(settled).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(settled).toHaveBeenCalledTimes(1);
    watch.dispose();
  });

  it("waits until HEAD has stayed unchanged for 3 s: a further change restarts the wait", () => {
    const head = fakeHead();
    const settled = vi.fn();
    const watch = new HeadWatch("/w/.git", settled, head.deps);
    head.change("b");
    watch.changed();
    vi.advanceTimersByTime(2000);
    head.change("c");
    head.statTick();
    vi.advanceTimersByTime(COMMIT_SETTLE_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(settled).toHaveBeenCalledTimes(1);
    watch.dispose();
  });

  it("dispose stops both stat checks and drops a pending wait", () => {
    const head = fakeHead();
    const settled = vi.fn();
    const watch = new HeadWatch("/w/.git", settled, head.deps);
    head.change("b");
    watch.changed();
    watch.dispose();
    expect(head.listeners.size).toBe(0);
    vi.advanceTimersByTime(COMMIT_SETTLE_MS * 2);
    watch.changed();
    vi.advanceTimersByTime(COMMIT_SETTLE_MS * 2);
    expect(settled).not.toHaveBeenCalled();
  });

  it("the node signature changes when git appends to logs/HEAD and stands in for missing files", () => {
    const dir = mkdtempSync(join(tmpdir(), "lemon-head-"));
    try {
      const git = join(dir, ".git");
      mkdirSync(join(git, "logs"), { recursive: true });
      const paths = [join(git, "HEAD"), join(git, "logs", "HEAD")];
      expect(nodeHeadWatchDeps.signature(paths)).toBe("-|-");
      writeFileSync(paths[0]!, "ref: refs/heads/main\n");
      writeFileSync(
        paths[1]!,
        "0000 1111 Test <t@example.invalid> 1 +0000\tcommit (initial): one\n",
      );
      const before = nodeHeadWatchDeps.signature(paths);
      appendFileSync(paths[1]!, "1111 2222 Test <t@example.invalid> 2 +0000\tcommit: two\n");
      expect(nodeHeadWatchDeps.signature(paths)).not.toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * A window on one folder of a real repository, as LemonService holds it: the state of the opened
 * folder with the checkout `journal.open` answered, and what the recorder sends to the host.
 */
describe.skipIf(process.platform === "win32")("a window on a folder inside a checkout", () => {
  let base = "";
  /** git at `made` (s) on its clock, now without it. */
  const gitAt = (made: number | undefined, cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_CONFIG_GLOBAL: join(base, "none"),
          GIT_CONFIG_NOSYSTEM: "1",
          ...(made === undefined ? {} : { GIT_COMMITTER_DATE: `${made} +0000` }),
        },
      },
    ).trim();
  const git = (cwd: string, ...args: string[]) => gitAt(undefined, cwd, ...args);
  /** Commits everything there is, as somebody did an hour ago. */
  const old = (cwd: string, subject: string) => {
    git(cwd, "add", ".");
    gitAt(Math.floor(Date.now() / 1000) - 3600, cwd, "commit", "--quiet", "-m", subject);
  };
  const put = (path: string, text = "x\n") => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
    return path;
  };

  /** Of each commit told: its subject, its branch and its files. */
  const told = (sent: { payload: Record<string, unknown> }[]) =>
    sent.map(({ payload }) => [payload.subject, payload.refs, payload.files]);

  /** The recorder of a window on `folder`; `tree` is the worktree it is in, "" for the main one. */
  function open(folder: string, repository: string, tree = "") {
    const uri = { scheme: "file", fsPath: folder, toString: () => "file://" + folder };
    const opened = { uri };
    ui.folders = [opened];
    const state: OpenedFolder = {
      folder: { path: folder },
      workspace: { root: repository },
      checkout: checkoutOf({ root: repository, tree }, folder, process.platform),
    };
    const sent: { source: string; payload: Record<string, unknown> }[] = [];
    const switches = { recording: true };
    const service = {
      get recording() {
        return switches.recording;
      },
      stateList: () => [state],
      stateFor: (file: { scheme: string; fsPath: string }) =>
        file.scheme === "file" && hostPath(state, file.fsPath, process.platform) !== null
          ? state
          : undefined,
      record: async (params: (typeof sent)[number]) => {
        sent.push(params);
        return 1;
      },
      log: { line() {} },
    } as unknown as LemonService;
    const recorder = new Recorder(service);
    return {
      recorder,
      sent,
      switches,
      save: async (path: string, text = "saved\n") => {
        ui.save!({ uri: { scheme: "file", fsPath: path }, getText: () => text });
        await Promise.resolve();
      },
      commit: () =>
        recorder.recordHead(uri.toString(), opened as Parameters<Recorder["recordHead"]>[1]),
    };
  }

  let repository = "";
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "lemon-rec-")));
    repository = join(base, "shop");
    put(join(repository, "app", "src", "main.ts"));
    put(join(repository, "lib", "x.ts"));
    git(repository, "init", "--quiet", "--initial-branch=main");
    old(repository, "First");
  });
  afterEach(() => {
    ui.folders = [];
    rmSync(base, { recursive: true, force: true });
  });

  it("records a person's save beside the opened folder, by its path from the top", async () => {
    const w = open(join(repository, "app"), repository);
    await w.save(join(repository, "lib", "x.ts"));
    await w.save(join(repository, "app", "src", "main.ts"));
    await w.save(join(repository, "README.md"));
    expect(w.sent).toEqual(
      ["lib/x.ts", "app/src/main.ts", "README.md"].map((path) => ({
        source: "vscode",
        payload: { root: repository, path, text: "saved\n" },
      })),
    );
    w.recorder.dispose();
  });

  it("names a file of a worktree from the top of that worktree", async () => {
    git(repository, "worktree", "add", "--quiet", "-b", "wt", join(base, "wt"));
    const w = open(join(base, "wt", "app"), repository, "../wt");
    await w.save(join(base, "wt", "lib", "x.ts"));
    // The same file of the main checkout is another file, and not of this window.
    await w.save(join(repository, "lib", "x.ts"));
    expect(w.sent.map(({ payload }) => [payload.root, payload.path])).toEqual([
      [join(base, "wt"), "lib/x.ts"],
    ]);
    w.recorder.dispose();
  });

  it("keeps the filter's rules beside the folder, and records nothing outside the checkout", async () => {
    const w = open(join(repository, "app"), repository);
    await w.save(join(base, "elsewhere", "a.ts"));
    await w.save(join(base, "shop-two", "a.ts"));
    for (const dir of ["node_modules", "dist", ".git", "app/out"])
      await w.save(join(repository, dir, "a.js"));
    await w.save(join(repository, "lib", "big.txt"), "x".repeat(MAX_SAVE_BYTES + 1));
    expect(w.sent).toEqual([]);
    w.recorder.dispose();
    // A window on a folder that is itself in a generated one records that folder, as before.
    const inside = open(join(repository, "target", "site"), repository);
    await inside.save(join(repository, "target", "site", "a.ts"));
    await inside.save(join(repository, "target", "other.ts"));
    expect(inside.sent.map(({ payload }) => payload.path)).toEqual(["target/site/a.ts"]);
    inside.recorder.dispose();
  });

  it("records a commit as a window on the top does, in a worktree too", async () => {
    git(repository, "worktree", "add", "--quiet", "-b", "wt", join(base, "wt"));
    for (const [top, tree, gitDir] of [
      [repository, "", join(repository, ".git")],
      [join(base, "wt"), "../wt", join(repository, ".git", "worktrees", "wt")],
    ] as const) {
      // The watcher reads HEAD and its log in the folder git writes them to.
      expect(await findGitDir(join(top, "app"))).toBe(gitDir);
      const windows = [top, join(top, "app")].map((folder) => open(folder, repository, tree));
      const before = Date.now();
      put(join(top, "lib", "x.ts"), `changed in "${tree}"\n`);
      put(join(top, "app", "src", "new.ts"));
      git(top, "add", ".");
      git(top, "commit", "--quiet", "-m", "Second");
      for (const w of windows) await w.commit();
      const [first, second] = windows.map((w) => w.sent);
      expect(first).toMatchObject([
        {
          source: "git",
          payload: { root: top, subject: "Second", files: ["app/src/new.ts", "lib/x.ts"] },
        },
      ]);
      const { at } = first![0]!.payload as { at: number };
      expect(at).toBeGreaterThan(before - 1000);
      expect(at).toBeLessThanOrEqual(Date.now());
      expect(second).toEqual(first);
      for (const w of windows) w.recorder.dispose();
    }
  });

  it("records a commit that took the opened folder away", async () => {
    const w = open(join(repository, "app"), repository);
    git(repository, "rm", "-r", "--quiet", "app");
    git(repository, "commit", "--quiet", "-m", "Drop app");
    await w.commit();
    expect(w.sent).toMatchObject([
      { source: "git", payload: { root: repository, subject: "Drop app" } },
    ]);
    w.recorder.dispose();
  });

  it("records nothing when HEAD only goes to a commit that was there before", async () => {
    git(repository, "checkout", "--quiet", "-b", "topic");
    put(join(repository, "lib", "topic.ts"));
    old(repository, "On topic");
    git(repository, "checkout", "--quiet", "main");
    const w = open(repository, repository);
    put(join(repository, "lib", "x.ts"), "not committed\n");
    const moves = [
      ["stash", "push", "--quiet"],
      ["checkout", "--quiet", "topic"],
      ["reset", "--quiet", "--hard", "HEAD~1"],
      ["reset", "--quiet", "--hard", "ORIG_HEAD"],
      ["checkout", "--quiet", "main"],
      ["merge", "--quiet", "--ff-only", "topic"],
    ];
    for (const move of moves) {
      git(repository, ...move);
      await w.commit();
      expect(told(w.sent), move.join(" ")).toEqual([]);
    }
    w.recorder.dispose();
  });

  it("records every commit since the last look with the branch it was made on, each once", async () => {
    const w = open(repository, repository);
    put(join(repository, "lib", "a.ts"));
    git(repository, "add", ".");
    git(repository, "commit", "--quiet", "-m", "One");
    git(repository, "checkout", "--quiet", "-b", "topic");
    put(join(repository, "lib", "b.ts"));
    git(repository, "add", ".");
    git(repository, "commit", "--quiet", "-m", "Two, to be amended");
    git(repository, "commit", "--quiet", "--amend", "-m", "Two");
    git(repository, "checkout", "--quiet", "main");
    await w.commit();
    const both = [
      ["One", "HEAD -> main", ["lib/a.ts"]],
      ["Two", "HEAD -> topic", ["lib/b.ts"]],
    ];
    expect(told(w.sent)).toEqual(both);
    await w.commit();
    expect(told(w.sent)).toEqual(both);
    w.recorder.dispose();
  });

  it("leaves out a commit made just before the window opened", async () => {
    put(join(repository, "lib", "a.ts"));
    git(repository, "add", ".");
    gitAt(Math.floor(Date.now() / 1000) - 2, repository, "commit", "--quiet", "-m", "Before");
    const w = open(repository, repository);
    put(join(repository, "lib", "b.ts"));
    git(repository, "add", ".");
    git(repository, "commit", "--quiet", "-m", "After");
    await w.commit();
    expect(told(w.sent)).toEqual([["After", "HEAD -> main", ["lib/b.ts"]]]);
    w.recorder.dispose();
  });

  it("records of a rebase the commit it ended at, and a merge", async () => {
    git(repository, "checkout", "--quiet", "-b", "topic");
    for (const name of ["s1", "s2"]) {
      put(join(repository, "lib", name));
      old(repository, name);
    }
    git(repository, "checkout", "--quiet", "main");
    put(join(repository, "lib", "main.ts"));
    old(repository, "On main");
    git(repository, "checkout", "--quiet", "topic");
    const w = open(repository, repository);
    git(repository, "rebase", "--quiet", "main");
    await w.commit();
    expect(told(w.sent)).toEqual([["s2", "HEAD -> topic", ["lib/s2"]]]);
    git(repository, "checkout", "--quiet", "main");
    git(repository, "merge", "--quiet", "--no-ff", "--no-edit", "topic");
    await w.commit();
    expect(told(w.sent).slice(1)).toEqual([["Merge branch 'topic'", "HEAD -> main", []]]);
    w.recorder.dispose();
  });

  it("records HEAD's own commit when git keeps no log of its moves", async () => {
    git(repository, "config", "core.logAllRefUpdates", "false");
    rmSync(join(repository, ".git", "logs"), { recursive: true });
    const w = open(repository, repository);
    await w.commit();
    expect(w.sent).toEqual([]);
    put(join(repository, "lib", "a.ts"));
    git(repository, "add", ".");
    git(repository, "commit", "--quiet", "-m", "Without a log");
    await w.commit();
    expect(told(w.sent)).toEqual([["Without a log", "HEAD -> main", ["lib/a.ts"]]]);
    w.recorder.dispose();
  });

  it("does not tell later what was committed while recording was off", async () => {
    const w = open(repository, repository);
    w.switches.recording = false;
    git(repository, "commit", "--quiet", "--allow-empty", "-m", "Off the record");
    await w.commit();
    w.switches.recording = true;
    git(repository, "commit", "--quiet", "--allow-empty", "-m", "On again");
    await w.commit();
    expect(told(w.sent)).toEqual([["On again", "HEAD -> main", []]]);
    w.recorder.dispose();
  });
});
