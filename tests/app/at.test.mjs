// `branch.at` (docs/desktop.md section 9.1, docs/inside.md section 8): a branch with the files of an
// earlier moment, with the real host. The conversations call LEMON with the real hook program, the
// person saves files and commits, and what is asked is the preview of the undo that goes back there.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { TEN, start, ten } from "./day.mjs";
import { cleanup, ensureHost, makeRepo, scratch, waitFor, write } from "./support.mjs";

ensureHost();

const windows = process.platform === "win32";
const X = ten({ 1: "x" });
const Y = ten({ 1: "x", 9: "y" });
const AGAIN = { message: "Preview again." };
const two = (number) => String(number).padStart(2, "0");
/** The name of the branch of a moment, in the time of this computer. */
const named = (moment) => {
  const at = new Date(moment);
  const day = [at.getFullYear(), two(at.getMonth() + 1), two(at.getDate())].join("-");
  return { day, name: `lemon/${day}-${two(at.getHours())}${two(at.getMinutes())}` };
};

/** A day in a repository that no configuration of the person who runs the tests reaches. */
async function day(t, seeds, more) {
  const own = cleanup(t).dir(scratch("at-config"));
  const config = join(own, "gitconfig");
  writeFileSync(config, "");
  const env = { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" };
  const at = await start(t, seeds, { env, ...more });
  const { repo } = at;
  const who = ["-c", "user.name=Synthetic", "-c", "user.email=person@example.invalid"];
  at.git = (...args) => {
    const options = { cwd: repo, encoding: "utf8", env: { ...process.env, ...env }, stdio: "pipe" };
    return execFileSync("git", ["--no-optional-locks", ...who, ...args], options).trimEnd();
  };
  let changes = 0;
  /** The preview of the undo of everything in these files since a moment. */
  at.back = (moment, paths) =>
    at.engine("revert.preview", {
      target: { kind: "files", scope: { since: moment + 1 }, paths, tree: "" },
    });
  at.branch = ({ id, digest }, change = `at-${(changes += 1)}`) =>
    at.client.rpc("branch.at", { project: at.project, preview: id, digest, change });
  at.undone = ({ id, digest }) =>
    at.engine("revert.apply", { preview: id, digest, retire: [], change: "undo" });
  /** The files of a commit with their texts. */
  at.filesOf = (commit) => {
    const names = at.git("ls-tree", "-r", "-z", "--name-only", commit).split("\0").filter(Boolean);
    return Object.fromEntries(names.map((name) => [name, at.git("show", `${commit}:${name}`)]));
  };
  /** Everything in the folder with its time, the bytes of the index, and what is checked out. */
  at.stands = () => {
    const files = {};
    for (const entry of readdirSync(repo, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      const name = path.slice(repo.length + 1).replaceAll("\\", "/");
      if (name === ".git" || name.startsWith(".git/")) continue;
      const { mode, mtimeMs } = lstatSync(path);
      files[name] = [mode, mtimeMs, entry.isFile() ? readFileSync(path, "base64") : null];
    }
    const index = join(repo, ".git/index");
    return {
      files,
      index: existsSync(index) && readFileSync(index, "base64"),
      head: readFileSync(join(repo, ".git/HEAD"), "utf8"),
      status: at.git("status", "--porcelain", "--ignored", "--untracked-files=all"),
    };
  };
  at.refs = () => at.git("for-each-ref", "--format=%(refname) %(objectname)").split("\n");
  /** A moment that nothing else happens in. */
  at.moment = async () => {
    await delay(5);
    const moment = Date.now();
    await delay(5);
    return moment;
  };
  return at;
}

const trimmed = (files) =>
  Object.fromEntries(Object.entries(files).map(([name, text]) => [name, text.trimEnd()]));

test("the branch has the files of the moment, the folder stays, and the undo still works", async (t) => {
  const seeds = {
    ...{ ".gitignore": "*.log\n", "a.ts": TEN, "gone.ts": TEN, "old 이름.ts": TEN },
    ...{ "kept.ts": TEN, "mine.md": "# Mine\n", "src/b.ts": TEN },
  };
  const at = await day(t, seeds);
  const one = await at.talk("claude-code", "claude-0001");
  const other = await at.talk("codex", "0a1b2c3d-0000-7000-8000-000000000002");
  await one.asked("Change the first line");
  await other.asked("Tidy the files");
  // Not committed at the moment, and not since.
  await one.writes("a.ts", X);
  write(at.repo, "build.log", "ignored\n");
  const moment = await at.moment();
  await one.writes("a.ts", Y);
  await one.writes("src/new.ts", TEN);
  await other.writes("gone.ts", null);
  await other.writes("old 이름.ts", null);
  await other.writes("new 이름.ts", TEN);
  await one.writes("src/b.ts", Y);
  await one.done();
  await other.done();
  at.git("add", "src/b.ts");
  at.git("commit", "-q", "-m", "Since then");
  await delay(1500);
  write(at.repo, "mine.md", "# Mine\n\nMore.\n");
  const paths = [
    "a.ts",
    "gone.ts",
    "mine.md",
    "new 이름.ts",
    "old 이름.ts",
    "src/b.ts",
    "src/new.ts",
  ];
  const known = async () => {
    const { files } = await at.engine("changes.list", { scope: { since: moment + 1 } });
    return files.some(({ path }) => path === "mine.md");
  };
  await waitFor(known, { label: "the change of the person", timeout: 30_000 });

  const preview = await at.back(moment, paths);
  assert.equal(preview.ok, true, JSON.stringify(preview.refusal));
  const [before, refs, head] = [at.stands(), at.refs(), at.git("rev-parse", "HEAD")];
  const answer = await at.branch(preview, "once");
  const { day: date, name } = named(moment);
  assert.deepEqual([answer.branch, answer.files], [name, paths.length]);
  assert.deepEqual(at.stands(), before, "the folder, its index and the branch are as they were");
  assert.deepEqual(new Set(at.refs()), new Set([...refs, `refs/heads/${name} ${answer.commit}`]));
  assert.deepEqual(at.filesOf(answer.commit), trimmed({ ...seeds, "a.ts": X }));
  const clock = name.slice(-4).replace(/(..)(..)/, "$1:$2");
  assert.equal(
    at.git("show", "-s", "--format=%P|%an|%s", answer.commit),
    `${head}|LEMON|Files as of ${date} ${clock}`,
  );

  // The same press is answered again and makes nothing; another one gets a number behind the name.
  const press = [1, 2].map(() => at.branch(preview, "once"));
  assert.deepEqual(await Promise.all(press), [answer, answer]);
  assert.equal(at.refs().length, refs.length + 1);
  const next = await at.branch(preview);
  assert.equal(next.branch, `${name}-2`);
  assert.deepEqual(at.filesOf(next.commit), at.filesOf(answer.commit));

  await at.undone(preview);
  for (const [path, text] of Object.entries({ ...seeds, "a.ts": X }))
    assert.equal(at.reads(path), text, path);
  assert.ok(!existsSync(join(at.repo, "src/new.ts")) && !existsSync(join(at.repo, "new 이름.ts")));
  await assert.rejects(at.branch(preview), /Files changed since the preview: .+ Preview again/);
});

test("an undo that is no moment leaves the folder of now without its change", async (t) => {
  const at = await day(t, { "a.ts": TEN, "b.ts": TEN });
  const one = await at.talk("claude-code", "claude-0001");
  const task = await one.asked("Change the first line");
  await one.writes("a.ts", X);
  await one.asked("And the other file");
  await one.writes("b.ts", X);
  const preview = await at.engine("revert.preview", { target: at.some(task, "a.ts") });
  const { branch, commit, files } = await at.branch(preview);
  // Its moment is the one of the preview, a moment ago.
  const names = [0, 60_000].map((ago) => named(Date.now() - ago).name);
  assert.ok(names.includes(branch), branch);
  assert.equal(files, 1);
  assert.deepEqual(at.filesOf(commit), trimmed({ "a.ts": TEN, "b.ts": X }));
});

test("no hook and no program of the repository runs, and a name that is taken stays", async (t) => {
  const at = await day(t, { "a.ts": TEN });
  const one = await at.talk("claude-code", "claude-0001");
  await one.asked("Change the first line");
  const moment = await at.moment();
  await one.writes("a.ts", X);
  const preview = await at.back(moment, ["a.ts"]);
  const { name } = named(moment);
  at.git("branch", `${name}-2`);
  at.git("branch", name);
  // git makes no branch above another one.
  at.git("branch", `${name}-3/mine`);
  const ran = join(at.home, "ran");
  const program = join(at.home, "program");
  const note = `echo "$0 $GIT_INDEX_FILE" >> '${ran.replaceAll("\\", "/")}'`;
  writeFileSync(program, `#!/bin/sh\n${note}\n`);
  chmodSync(program, 0o755);
  const hooks = join(at.repo, ".git/hooks");
  mkdirSync(hooks, { recursive: true });
  for (const hook of ["post-index-change", "pre-commit", "reference-transaction"]) {
    writeFileSync(join(hooks, hook), readFileSync(program));
    chmodSync(join(hooks, hook), 0o755);
  }
  at.git("config", "core.fsmonitor", program.replaceAll("\\", "/"));
  const kept = at.refs().filter((ref) => ref.includes("/lemon/"));
  rmSync(ran, { force: true });
  const { branch } = await at.branch(preview);
  // The look at the project on screen may start the program, but never with the index of the host's own.
  const lines = existsSync(ran) ? readFileSync(ran, "utf8").split("\n") : [];
  const wrong = lines.filter((line) => line.includes("hooks/") || line.includes("tmp/git"));
  assert.deepEqual(wrong, [], "something of the repository ran");
  assert.equal(branch, `${name}-4`);
  assert.ok(kept.every((ref) => at.refs().includes(ref)));
});

test("a branch named lemon leaves no room below it", async (t) => {
  const at = await day(t, { "a.ts": TEN });
  const one = await at.talk("claude-code", "claude-0001");
  await one.asked("Change the first line");
  const moment = await at.moment();
  await one.writes("a.ts", X);
  at.git("branch", "lemon");
  const preview = await at.back(moment, ["a.ts"]);
  const { branch } = await at.branch(preview);
  assert.equal(branch, named(moment).name.replace("/", "-"));
});

test("a file that git ignores is not in the branch", async (t) => {
  const at = await day(t, { ".gitignore": ".env\n", "a.ts": TEN });
  const one = await at.talk("claude-code", "claude-0001");
  await one.asked("Write the settings");
  await one.writes(".env", "KEY=one\n");
  const moment = await at.moment();
  await one.writes(".env", "KEY=two\n");
  await one.writes("a.ts", X);
  const { commit, files } = await at.branch(await at.back(moment, [".env", "a.ts"]));
  assert.equal(files, 1);
  assert.deepEqual(at.filesOf(commit), trimmed({ ".gitignore": ".env\n", "a.ts": TEN }));
});

test("the branch has the lines and the mode that git keeps", { skip: windows }, async (t) => {
  const seeds = { ".gitattributes": "*.txt text eol=crlf\n", "run.sh": "#!/bin/sh\n" };
  const at = await day(t, seeds);
  write(at.repo, "a.txt", "one\r\ntwo\r\n");
  chmodSync(join(at.repo, "run.sh"), 0o755);
  at.git("add", "-A");
  at.git("commit", "-q", "-m", "With a mode");
  const one = await at.talk("claude-code", "claude-0001");
  await one.asked("Change both");
  const moment = await at.moment();
  await one.writes("a.txt", "three\r\n");
  await one.writes("run.sh", "#!/bin/sh\nexit 1\n");
  const { commit, files } = await at.branch(await at.back(moment, ["a.txt", "run.sh"]));
  assert.equal(files, 2);
  assert.equal(at.git("diff", "--raw", "HEAD", commit), "", "it is the last commit again");
});

test("only a preview of the project that is still true makes a branch", async (t) => {
  const at = await day(t, { "a.ts": TEN });
  const one = await at.talk("claude-code", "claude-0001");
  await one.asked("Change the first line");
  const moment = await at.moment();
  await one.writes("a.ts", X);
  const { dir, repo } = makeRepo({ "a.ts": TEN });
  cleanup(t).dir(dir);
  const { project: another } = await at.client.rpc("app.open", { root: repo, change: "open" });
  const preview = await at.back(moment, ["a.ts"]);
  const refs = at.refs();
  const ask = (more) => {
    const { id, digest } = preview;
    const params = { project: at.project, preview: id, digest, change: "wrong", ...more };
    return at.client.rpc("branch.at", params);
  };
  await assert.rejects(ask({ project: another }), AGAIN);
  await assert.rejects(ask({ digest: "0".repeat(64) }), AGAIN);
  await assert.rejects(ask({ preview: "none" }), AGAIN);
  await assert.rejects(ask({ project: "none" }), /This project is not in LEMON any more/);
  write(at.repo, "a.ts", ten({ 2: "mine" }));
  const moved = "Files changed since the preview: a.ts. Preview again.";
  await assert.rejects(ask(), { message: moved });
  assert.deepEqual(at.refs(), refs);
  // Refused, so not stored: the same press works once the file is what the preview saw.
  write(at.repo, "a.ts", X);
  assert.equal((await ask()).branch, named(moment).name);
});

for (const [what, code, begins] of [
  ["no repository", "run.refused.notARepository", null],
  ["a repository without a commit", "run.refused.noCommit", (at) => at.git("init", "-q")],
])
  test(`${what} is refused as a Run is`, async (t) => {
    const at = await day(t, { "a.ts": TEN }, { folder: true });
    begins?.(at);
    const one = await at.talk("claude-code", "claude-0001");
    await one.asked("Change the first line");
    const moment = await at.moment();
    await one.writes("a.ts", X);
    const preview = await at.back(moment, ["a.ts"]);
    const ready = await at.client.rpc("coderun.ready", { workspace: at.project });
    assert.deepEqual([ready.ready, ready.refused.code], [false, code]);
    await assert.rejects(at.branch(preview), { message: ready.refused.text });
  });

test("what git cannot do is refused with nothing made", { skip: windows }, async (t) => {
  const at = await day(t, { "a.ts": TEN });
  const one = await at.talk("claude-code", "claude-0001");
  await one.asked("Change the first line");
  const moment = await at.moment();
  await one.writes("a.ts", X);
  const preview = await at.back(moment, ["a.ts"]);
  const refs = at.refs();
  // A repository in the folder that has no commit yet: git cannot add it.
  const inner = join(at.repo, "inner");
  mkdirSync(inner);
  execFileSync("git", ["init", "-q"], { cwd: inner });
  await assert.rejects(at.branch(preview), /could not capture the folder's state with git/);
  rmSync(inner, { recursive: true });
  // The user root writes in a folder that takes no change all the same.
  if (process.getuid() !== 0) {
    const heads = join(at.repo, ".git/refs/heads");
    chmodSync(heads, 0o555);
    const press = at.branch(preview);
    await assert
      .rejects(press, /git could not make the branch lemon\/[\d-]+:\n.+/)
      .finally(() => chmodSync(heads, 0o755));
  }
  assert.deepEqual(at.refs(), refs);
});
