// Helpers of the tests of `git.*` (docs/desktop.md section 9.1): repositories in temporary folders, with
// a bare repository on this computer as the remote. git never reads the configuration of the person who
// runs the tests: the host and every git here have files of the test in its place.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { appHost, attachWindow, cleanup, scratch, write } from "./support.mjs";

export const NAME = "Synthetic Person";
export const EMAIL = "person@example.invalid";

/**
 * A host of a window with a project on screen. `files` are in its first commit, and without them the
 * folder is no repository. With `named: false` git knows no name and no e-mail.
 */
export async function gitHost(t, { files, env, named = true } = {}) {
  const clean = cleanup(t);
  const dir = clean.dir(scratch("git"));
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const config = join(dir, "gitconfig");
  const system = join(dir, "gitsystem");
  writeFileSync(system, "");
  writeFileSync(config, named ? `[user]\n\tname = ${NAME}\n\temail = ${EMAIL}\n` : "");
  const own = { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_SYSTEM: system };
  const at = { dir, repo, config, env: {} };
  /** git in a folder, by another person than the one of the project. `at.env` is for all of them. */
  at.gitIn = (cwd, ...args) => {
    const who = ["-c", "user.name=Other", "-c", "user.email=other@example.invalid"];
    const options = { cwd, encoding: "utf8", env: { ...process.env, ...own, ...at.env } };
    return execFileSync("git", [...who, ...args], { ...options, stdio: "pipe" }).trimEnd();
  };
  at.git = (...args) => at.gitIn(repo, ...args);
  if (files) {
    at.git("init", "-q", "-b", "main");
    for (const [name, text] of Object.entries(files)) write(repo, name, text);
    at.git("add", "-A");
    at.git("commit", "-q", "-m", "First");
  }
  const host = await appHost(t, { env: { ...own, ...env }, clean });
  const { client } = host;
  const { project } = await client.rpc("app.open", { root: repo, change: "open" });
  const window = await attachWindow(t, host.root, { project });
  let changes = 0;
  let clones = 0;
  const fresh = () => `change-${++changes}`;
  Object.assign(at, host, { project, window, fresh });

  at.status = (files) => client.rpc("git.status", { project, ...(files && { files }) });
  at.commit = (message, files, more) =>
    client.rpc("git.commit", { project, message, files, change: fresh(), ...more });
  at.push = (change = fresh()) => client.rpc("git.push", { project, change });
  at.branches = () => client.rpc("git.branches", { project });
  at.fetch = (change = fresh()) => client.rpc("git.fetch", { project, change });
  at.pull = (change = fresh()) => client.rpc("git.pull", { project, change });
  at.preview = (branch) => client.rpc("branch.preview", { project, branch });
  /** Applies a branch as a preview of it says that is made now, or with the digest of an older one. */
  at.apply = async (branch, { digest, change = fresh() } = {}) => {
    const seen = digest ?? (await at.preview(branch)).digest;
    return client.rpc("branch.apply", { project, branch, digest: seen, change });
  };
  at.look = (root = repo) => client.rpc("git.look", { root });
  at.init = (ignore = [], more) =>
    client.rpc("git.init", { root: repo, ignore, change: fresh(), ...more });
  at.checks = (command) => client.rpc("app.checks", { project, command, change: fresh() });
  at.events = async () => (await client.rpc("app.events", { project })).events;

  at.head = () => at.git("rev-parse", "HEAD");
  /** The files of a commit, as `A path` in the order of git. */
  at.filesOf = (commit = "HEAD") =>
    at
      .git("show", "--no-renames", "--name-status", "--format=", "-z", commit)
      .split("\0")
      .filter(Boolean)
      .reduce(
        (all, one, i) => (i % 2 ? [...all.slice(0, -1), `${all.at(-1)} ${one}`] : [...all, one]),
        [],
      );
  /** A hook of the repository, in the shell git runs it with. */
  at.hook = (name, script) => {
    const path = join(repo, ".git/hooks", name);
    write(repo, `.git/hooks/${name}`, `#!/bin/sh\n${script}\n`);
    chmodSync(path, 0o755);
  };
  /** A bare repository beside the project, and the remote `name` that names it. */
  at.remote = (name = "origin") => {
    const path = join(dir, `${name}.git`);
    at.gitIn(dir, "init", "-q", "--bare", "-b", "main", path);
    at.git("remote", "add", name, path);
    return { path, head: (branch = "main") => at.gitIn(path, "rev-parse", branch) };
  };
  /** Somebody else commits and pushes to a branch of a remote, `main` if none is named. */
  at.other = (remote, file, { text = "theirs\n", branch = "main" } = {}) => {
    const clone = join(dir, `other-${++clones}`);
    at.gitIn(dir, "clone", "-q", remote.path, clone);
    write(clone, file, text);
    at.gitIn(clone, "add", "-A");
    at.gitIn(clone, "commit", "-q", "-m", `Add ${file}`);
    at.gitIn(clone, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  };
  /**
   * A new commit on a branch, which begins at `from` when there is none. It is made in a worktree that
   * goes again, so the folder of the project never sees it. A file without a text is deleted.
   */
  at.branch = (name, files, { from = "main", message = `Change ${name}` } = {}) => {
    const copy = join(dir, `copy-${++clones}`);
    const known = at.git("for-each-ref", "--format=x", `refs/heads/${name}`);
    if (known) at.git("worktree", "add", "-q", copy, name);
    else at.git("worktree", "add", "-q", "--no-track", "-b", name, copy, from);
    for (const [file, text] of Object.entries(files)) {
      if (text === null) rmSync(join(copy, file));
      else write(copy, file, text);
    }
    at.gitIn(copy, "add", "-A", "--force");
    at.gitIn(copy, "commit", "-q", "--allow-empty", "-m", message);
    at.git("worktree", "remove", "--force", copy);
    return at.git("rev-parse", `refs/heads/${name}`);
  };
  const quiet = (...args) => at.git("--no-optional-locks", ...args);
  /** What stands in the folder, by name: each file with its text or where it leads, and its time. */
  const standing = (times) => {
    const found = {};
    for (const entry of readdirSync(repo, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      const name = path.slice(repo.length + 1).replaceAll("\\", "/");
      if (name === ".git" || name.startsWith(".git/")) continue;
      const kind = lstatSync(path);
      const text = kind.isDirectory()
        ? "folder"
        : kind.isSymbolicLink()
          ? readlinkSync(path)
          : readFileSync(path, "utf8");
      found[name] = times ? [text, kind.mtimeMs] : text;
    }
    return found;
  };
  /** The branch, every ref, the index and the folder, as they are for a person. */
  at.stands = () => ({
    head: [quiet("symbolic-ref", "-q", "HEAD"), at.head()],
    refs: quiet("for-each-ref"),
    index: quiet("ls-files", "--stage"),
    status: quiet("status", "--porcelain", "--ignored", "--untracked-files=all"),
    merges: existsSync(join(repo, ".git/MERGE_HEAD")),
    files: standing(false),
  });
  /** As `stands`, to the byte of the index and the time of each file. */
  at.untouched = () => ({
    ...at.stands(),
    index: readFileSync(join(repo, ".git/index"), "base64"),
    files: standing(true),
  });
  at.write = (name, text) => write(repo, name, text);
  at.read = (name) => readFileSync(join(repo, name), "utf8");
  at.has = (name) => existsSync(join(repo, name));
  return at;
}
