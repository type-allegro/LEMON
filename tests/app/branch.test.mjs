// Branches (docs/desktop.md section 9.1, docs/inside.md section 9.1): `git.branches`, `git.fetch`,
// `branch.preview`, `branch.apply` and `git.pull`, with the real host and real repositories. The remote is a
// bare repository on this computer. What is asked wrongly by a program alone is in
// `host/tests/app/git.rs`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { standInAgents } from "../ext/support/standin.mjs";
import { EMAIL, NAME, gitHost } from "./git.mjs";
import {
  calledNow,
  cleanup,
  ensureHost,
  hook,
  record,
  runIs,
  scratch,
  waitFor,
  write,
} from "./support.mjs";

ensureHost();

const windows = process.platform === "win32";
const said = (message) => ({ message });
const FILES = { "a.txt": "1\n2\n3\n4\n5\n", "src/b.txt": "b\n", "src/c.txt": "c\n" };
const names = ({ branches }) => branches.map(({ name }) => name).sort();
const paths = (files) => files.map(({ status, path }) => `${status} ${path}`).sort();
const NO_REMOTE = "This repository has no remote.";
const NOBODY = "git has no name or no e-mail for a merge commit here. Give both.";
const NO_WORDS = "Write the name and the e-mail on one line each, without < and >.";
/** Who the request says makes a merge commit, and how git has that commit then. */
const WHO = { name: "한 사람", email: "h@example.invalid" };
const BY_WHO = "한 사람 <h@example.invalid> 한 사람 <h@example.invalid>";
const BY_OWN = `${NAME} <${EMAIL}> ${NAME} <${EMAIL}>`;
const madeBy = (at) => at.git("log", "-1", "--format=%an <%ae> %cn <%ce>");
/** What the repository itself says of the person. */
const own = (at) =>
  at
    .git("config", "--local", "--list")
    .split("\n")
    .filter((line) => line.startsWith("user."));
const OWN_WHO = ["user.name=한 사람", "user.email=h@example.invalid"];
/** `branch.apply` and `git.pull` with a name and an e-mail in the request, or with a part of them. */
const applyAs = async (at, branch, who) => {
  const { digest } = await at.preview(branch);
  const params = { project: at.project, branch, digest, change: at.fresh(), ...who };
  return at.client.rpc("branch.apply", params);
};
const pullAs = (at, who) =>
  at.client.rpc("git.pull", { project: at.project, change: at.fresh(), ...who });
/** `git.push` to the remote the person chose. */
const pushTo = (at, remote) =>
  at.client.rpc("git.push", { project: at.project, remote, change: at.fresh() });

/** The environment of a host whose git is older than 2.38: it has neither of the two newer ways. */
function olderGit(t) {
  const bin = cleanup(t).dir(scratch("older-git"));
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const script = [
    "#!/bin/sh",
    'for word in "$@"; do',
    '  case "$word" in',
    "    --write-tree) echo 'usage: git merge-tree <base-tree> <branch1> <branch2>' >&2; exit 129 ;;",
    "    *ahead-behind*) echo 'fatal: unknown field name: ahead-behind:HEAD' >&2; exit 128 ;;",
    "  esac",
    "done",
    `exec '${real}' "$@"`,
  ];
  writeFileSync(join(bin, "git"), `${script.join("\n")}\n`, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH}` };
}

/** A program that git starts as `ssh` for the remote `origin`: it notes that it was started. */
function standInSsh(at, script) {
  const folder = join(at.dir, "bin").replaceAll("\\", "/");
  write(folder, "ssh", `#!/bin/sh\necho "$@" >> '${folder}/given'\n${script}\n`);
  chmodSync(join(folder, "ssh"), 0o755);
  at.git("remote", "add", "origin", "ssh://git@host.invalid/notes.git");
  at.git("config", "core.sshCommand", `'${folder}/ssh'`);
  return () => readFileSync(join(folder, "given"), "utf8");
}

for (const [git, env] of [
  ["git", () => ({})],
  ["an older git", olderGit],
])
  test(
    `git.branches lists what the checked-out branch lacks, the newest first, with ${git}`,
    { skip: windows && git !== "git" },
    async (t) => {
      const at = await gitHost(t, { files: FILES, env: env(t) });
      assert.deepEqual(await at.branches(), {
        ...{ into: "main", branches: [], more: 0, fetched: null },
        refused: {
          apply: null,
          fetch: { code: "git.refused.noRemote", args: {}, text: NO_REMOTE },
        },
      });
      at.git("branch", "same");
      const day = 24 * 60 * 60;
      const now = Math.floor(Date.now() / 1000);
      const on = (days) => (at.env = { GIT_COMMITTER_DATE: `${now - days * day} +0000` });
      on(3);
      at.branch("old", { "old.txt": "1\n" });
      at.branch("old", { "old.txt": "2\n" }, { message: 'Say "가" & <b>\n\nMore of it' });
      on(1);
      const newest = at.branch("feature/new", { "new.txt": "new\n" });
      at.env = {};
      at.branch("merged", { "merged.txt": "x\n" });
      at.git("merge", "-q", "--ff-only", "merged");
      at.write("a.txt", "changed\n");

      const before = at.untouched();
      const answer = await at.branches();
      assert.deepEqual(answer.branches, [
        {
          ...{ name: "feature/new", remote: null, commit: newest, title: "Change feature/new" },
          ...{ at: (now - day) * 1000, ahead: 1, behind: 1, worktree: null },
        },
        {
          ...{ name: "old", remote: null, commit: at.git("rev-parse", "old") },
          ...{ title: 'Say "가" & <b>', at: (now - 3 * day) * 1000, ahead: 2, behind: 1 },
          worktree: null,
        },
      ]);
      assert.equal(
        answer.refused.apply.text,
        "These files have changes that are not committed: a.txt. Commit or undo them first.",
      );
      assert.deepEqual(at.untouched(), before, "it changes nothing");
    },
  );

test("the branches of a remote are those of the last fetch", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const origin = at.remote();
  await at.push();
  at.other(origin, "one.txt", { branch: "topic" });
  assert.deepEqual(names(await at.branches()), [], "nobody asked the remote");
  assert.equal((await at.branches()).fetched, null);

  const began = Date.now();
  const { fetched, changed } = await at.fetch();
  assert.equal(changed, 1);
  assert.ok(fetched >= began && fetched <= Date.now());
  const seen = await at.branches();
  assert.deepEqual(
    seen.branches.map(({ name, remote, ahead, behind }) => [name, remote, ahead, behind]),
    [["origin/topic", "origin", 1, 0]],
  );
  assert.ok(Math.abs(seen.fetched - fetched) < 2_000);
  assert.equal(seen.refused.fetch, null);
  assert.equal((await at.fetch()).changed, 0);

  // One moves, one comes and one goes. A branch of the person is none of this.
  at.branch("mine", { "mine.txt": "x\n" });
  at.other(origin, "two.txt", { branch: "later" });
  at.other(origin, "three.txt");
  at.gitIn(origin.path, "branch", "-D", "topic");
  assert.deepEqual(names(await at.branches()), ["mine", "origin/topic"]);
  assert.equal((await at.fetch()).changed, 3);
  assert.deepEqual(names(await at.branches()), ["mine", "origin/later", "origin/main"]);

  // Two branches with one name each keep their own.
  at.git("branch", "origin/later", "mine");
  assert.deepEqual(names(await at.branches()), [
    ...["mine", "origin/later", "origin/main", "remotes/origin/later"],
  ]);
  assert.deepEqual(paths((await at.preview("origin/later")).files), ["added mine.txt"]);
  assert.deepEqual(paths((await at.preview("remotes/origin/later")).files), ["added two.txt"]);
});

test("a fetch asks every remote, and never writes a branch of the repository", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const origin = at.remote();
  const fork = at.remote("fork");
  for (const remote of ["origin", "fork"]) at.git("push", "-q", remote, "main");
  at.other(origin, "one.txt", { branch: "one" });
  at.other(fork, "two.txt", { branch: "two" });
  // A mirror would put the branches of the remote in the place of the person's own.
  at.git("config", "--replace-all", "remote.fork.fetch", "+refs/*:refs/*");
  const mine = at.branch("two", { "mine.txt": "mine\n" });
  assert.equal((await at.fetch()).changed, 2);
  assert.deepEqual(names(await at.branches()), ["fork/two", "origin/one", "two"]);
  assert.equal(at.git("rev-parse", "two"), mine);

  // One that is gone keeps nobody from the other one, and is told.
  rmSync(fork.path, { recursive: true });
  at.other(origin, "three.txt", { branch: "three" });
  await assert.rejects(at.fetch(), ({ message }) => {
    assert.match(message, /^fork cannot be reached:\n/);
    return true;
  });
  assert.ok(names(await at.branches()).includes("origin/three"));
  assert.ok(names(await at.branches()).includes("fork/two"), "nothing is forgotten without it");
});

test("a fetch that cannot be is refused with its sentence", async (t) => {
  const at = await gitHost(t, { files: FILES, env: { LEMON_TEST_GIT_LIMIT_MS: "2500" } });
  await assert.rejects(at.fetch(), said(NO_REMOTE));
  const again = (script) => {
    if (at.git("remote")) at.git("remote", "remove", "origin");
    return standInSsh(at, script);
  };
  const given = again("echo 'git@host.invalid: Permission denied (publickey).' >&2; exit 255");
  await at.branches();
  assert.throws(given, "the list asks no network");
  await assert.rejects(at.fetch(), ({ message }) => {
    assert.match(message, /^origin does not let git in:\n/);
    assert.match(message, /Permission denied \(publickey\)/);
    return true;
  });
  assert.match(given(), /^-o BatchMode=yes .*git@host\.invalid/);
  assert.equal((await at.branches()).fetched, null, "it did not ask with success");

  again("echo 'ssh: Could not resolve hostname host.invalid' >&2; exit 255");
  await assert.rejects(at.fetch(), ({ message }) => {
    assert.match(message, /^origin cannot be reached:\nssh: Could not resolve hostname/);
    return true;
  });

  again("sleep 60");
  const began = Date.now();
  await assert.rejects(
    at.fetch(),
    said("The remote did not answer within 60 seconds, so LEMON stopped the fetch."),
  );
  assert.ok(Date.now() - began < 15_000);

  const plain = await gitHost(t);
  const none = "This folder is not a git repository yet.";
  await assert.rejects(plain.fetch(), said(none));
  await assert.rejects(plain.pull(), said(none));
  await assert.rejects(plain.preview("main"), said(none));
  const { into, branches, refused } = await plain.branches();
  assert.deepEqual(
    [into, branches, refused.apply.text, refused.fetch.text],
    [null, [], none, none],
  );
});

test("the list has 200 branches at most, and says how many there are more", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const now = Math.floor(Date.now() / 1000);
  const lines = [];
  for (let n = 1; n <= 203; n++)
    lines.push(
      ...[`commit refs/heads/many/${n}`, `committer Other <o@example.invalid> ${now - n} +0000`],
      ...["data 1", "x", "from refs/heads/main", ""],
    );
  const env = { ...process.env, GIT_CONFIG_GLOBAL: at.config, GIT_CONFIG_SYSTEM: at.config };
  execFileSync("git", ["fast-import", "--quiet"], { cwd: at.repo, env, input: lines.join("\n") });
  const { branches, more } = await at.branches();
  assert.deepEqual([branches.length, more], [200, 3]);
  assert.deepEqual([branches[0].name, branches.at(-1).name], ["many/1", "many/200"]);
  assert.ok(branches.every(({ ahead, behind }) => ahead === 1 && behind === 0));
});

test("a branch says which worktree has it, and which conversation or Run works there", async (t) => {
  const agents = standInAgents();
  const at = await gitHost(t, { files: FILES, env: agents.env });
  at.clean.dir(agents.dir);
  const { client, project } = at;
  at.branch("side", { "side.txt": "x\n" });
  const copy = join(at.dir, "side copy");
  at.git("worktree", "add", "-q", copy, "side");
  const side = async () => (await at.branches()).branches.find(({ name }) => name === "side");
  assert.deepEqual((await side()).worktree, { path: copy, call: null, run: null });

  const conversation = "c7ec0001-0000-4000-8000-000000000021";
  await client.rpc("call.open", { call: calledNow(at.root, conversation, copy) });
  const tell = (name, more) => record(at.root, hook(conversation, name, copy, more));
  await tell("SessionStart", { source: "startup" });
  await tell("UserPromptSubmit", { prompt: "Go on" });
  const works = async (is) => ((await side()).worktree.call !== null) === is;
  await waitFor(() => works(true), { label: "the turn" });
  assert.deepEqual((await side()).worktree, {
    ...{ path: copy, call: `claude-code/${conversation}`, run: null },
  });
  await tell("Stop", {});
  await waitFor(() => works(false), { label: "the end of the turn" });

  await at.checks("git --version");
  agents.scenario("codex", [
    { expect: "user" },
    { write: { path: "src/new.txt", text: "new\n" } },
    { sleep: 3_000 },
    { result: "Done." },
  ]);
  const { id: run } = await client.rpc("coderun.start", {
    ...{ workspace: project, title: "Add", task: "Add a file", agents: [{ tool: "codex" }] },
    command: "copy",
  });
  const its = async () => (await at.branches()).branches.filter(({ worktree }) => worktree?.run);
  const [begun] = await waitFor(
    async () => {
      const found = await its();
      return found[0]?.worktree.call && found;
    },
    { label: "the turn in the copy" },
  );
  assert.equal(begun.worktree.run, run);
  const calls = (await client.rpc("call.list", { project })).calls;
  assert.equal(calls.find(({ id }) => id === begun.worktree.call).run, run);
  // Its result waits for the person now, and nobody works in the copy.
  await runIs(client, run, "verified");
  const [waits, ...others] = await its();
  assert.deepEqual([waits.worktree.call, waits.worktree.run, others], [null, run, []]);
  const { files } = await at.preview(waits.name);
  assert.deepEqual(paths(files), ["added src/new.txt"]);
});

for (const [git, env] of [
  ["git", () => ({})],
  ["an older git", olderGit],
])
  test(
    `branch.preview says what applying would do and changes nothing, with ${git}`,
    { skip: windows && git !== "git" },
    async (t) => {
      const at = await gitHost(t, { files: FILES, env: env(t) });
      const ran = join(at.dir, "ran").replaceAll("\\", "/");
      at.write("untracked.txt", "x\n");
      // Neither a hook nor what git remembers of conflicts has a place in a preview.
      for (const name of ["pre-merge-commit", "post-checkout", "post-merge", "post-index-change"])
        at.hook(name, `echo x >> '${ran}'`);
      at.git("config", "rerere.enabled", "true");
      const ahead = { "a.txt": "1\n2\n3\n4\n5\n6\n", "src/b.txt": null, "new/한 글.txt": "n\n" };
      at.branch("ahead", ahead);
      rmSync(ran, { force: true });
      let before = at.untouched();
      const forward = await at.preview("ahead");
      const { digest, commits, ...rest } = forward;
      assert.match(digest, /^[0-9a-f]{64}$/);
      assert.deepEqual(rest, {
        ...{ branch: "ahead", into: "main", how: "forward", moreCommits: 0, moreFiles: 0 },
        files: [
          { path: "a.txt", status: "modified", added: 1, removed: 0 },
          { path: "new/한 글.txt", status: "added", added: 1, removed: 0 },
          { path: "src/b.txt", status: "deleted", added: 0, removed: 1 },
        ],
        ...{ conflicts: [], refused: null },
      });
      const [commit] = commits;
      assert.equal(commits.length, 1);
      assert.deepEqual(
        [commit.commit, commit.title, commit.author],
        [at.git("rev-parse", "ahead"), "Change ahead", "Other"],
      );
      assert.ok(Math.abs(commit.at - Date.now()) < 120_000);
      assert.deepEqual(at.untouched(), before);

      // Both sides changed one file, in other lines of it: only what comes in is told.
      at.branch("main-too", { "a.txt": "0\n1\n2\n3\n4\n5\n" });
      at.git("merge", "-q", "--ff-only", "main-too");
      rmSync(ran, { force: true });
      before = at.untouched();
      const merge = await at.preview("ahead");
      assert.deepEqual([merge.how, merge.conflicts, merge.refused], ["merge", [], null]);
      assert.deepEqual(merge.files, forward.files);
      assert.notEqual(merge.digest, digest);
      assert.equal((await at.preview("ahead")).digest, merge.digest);
      assert.deepEqual(at.untouched(), before);

      // The same lines, a file that one side deleted, and one that merges.
      at.branch(
        "clash",
        { "a.txt": "zero\n2\n3\n4\n5\n", "src/c.txt": null, "ok.txt": "ok\n" },
        {
          from: "main~1",
        },
      );
      at.branch("main-again", { "src/c.txt": "changed\n" });
      at.git("merge", "-q", "--ff-only", "main-again");
      rmSync(ran, { force: true });
      before = at.untouched();
      const clash = await at.preview("clash");
      assert.deepEqual([clash.how, clash.conflicts], ["merge", ["a.txt", "src/c.txt"]]);
      assert.equal(
        clash.refused.text,
        "clash and main conflict in: a.txt, src/c.txt. Nothing was changed.",
      );
      assert.deepEqual(paths(clash.files), [
        ...["added ok.txt", "deleted src/c.txt", "modified a.txt"],
      ]);
      assert.deepEqual(at.untouched(), before);
      assert.equal(existsSync(ran), false, "no hook ran");
    },
  );

test("a preview lists the newest 200 commits and says how many there are more", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const now = Math.floor(Date.now() / 1000);
  const lines = [];
  for (let n = 1; n <= 202; n++)
    lines.push(
      ...["commit refs/heads/long", `committer Other <o@example.invalid> ${now - 500 + n} +0000`],
      ...[
        `data ${`Step ${n}`.length}`,
        `Step ${n}`,
        ...(n === 1 ? ["from refs/heads/main"] : []),
        "",
      ],
    );
  const env = { ...process.env, GIT_CONFIG_GLOBAL: at.config, GIT_CONFIG_SYSTEM: at.config };
  execFileSync("git", ["fast-import", "--quiet"], { cwd: at.repo, env, input: lines.join("\n") });
  const { commits, moreCommits } = await at.preview("long");
  assert.deepEqual([commits.length, moreCommits], [200, 2]);
  assert.deepEqual([commits[0].title, commits.at(-1).title], ["Step 202", "Step 3"]);
});

test("a branch that only moves the checked-out one forward makes no commit", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const tip = at.branch("ahead", { "a.txt": "x\n", "src/b.txt": null, "new/n.txt": "n\n" });
  at.write("notes.txt", "mine\n");
  const answer = await at.apply("ahead");
  assert.deepEqual(answer, {
    ...{ branch: "ahead", into: "main", how: "forward", commit: tip, commits: 1 },
    files: [
      { path: "a.txt", status: "modified", added: 1, removed: 5 },
      { path: "new/n.txt", status: "added", added: 1, removed: 0 },
      { path: "src/b.txt", status: "deleted", added: 0, removed: 1 },
    ],
    moreFiles: 0,
  });
  assert.equal(at.head(), tip);
  assert.equal(at.git("symbolic-ref", "HEAD"), "refs/heads/main");
  assert.deepEqual([at.read("a.txt"), at.has("src/b.txt")], ["x\n", false]);
  assert.equal(at.git("status", "--porcelain"), "?? notes.txt");
  assert.deepEqual(names(await at.branches()), []);
  await assert.rejects(at.preview("ahead"), said("main has every commit of ahead already."));
});

test("a branch beside the checked-out one gets one merge commit in the person's name", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const theirs = at.branch("it's/a-topic", { "a.txt": "1\n2\n3\n4\nfive\n" });
  at.branch("mine", { "a.txt": "one\n2\n3\n4\n5\n" });
  at.git("merge", "-q", "--ff-only", "mine");
  const own = at.head();
  // What git was told of merges of this branch for a terminal is no part of what the preview said.
  at.git("config", "branch.main.mergeOptions", "--squash -s ours");
  at.git("config", "merge.ff", "only");
  const answer = await at.apply("it's/a-topic");
  assert.deepEqual([answer.how, answer.commit, answer.commits], ["merge", at.head(), 1]);
  assert.deepEqual(answer.files, [{ path: "a.txt", status: "modified", added: 1, removed: 1 }]);
  assert.equal(at.git("log", "-1", "--format=%P"), `${own} ${theirs}`);
  assert.equal(at.git("log", "-1", "--format=%B").trimEnd(), "Merge branch 'it's/a-topic'");
  assert.equal(
    at.git("log", "-1", "--format=%an <%ae> %cn <%ce>"),
    `${NAME} <${EMAIL}> ${NAME} <${EMAIL}>`,
  );
  assert.equal(at.read("a.txt"), "one\n2\n3\n4\nfive\n");
  assert.equal(at.git("status", "--porcelain"), "");

  // git names the checked-out branch when that is another one than its first.
  const origin = at.remote();
  await at.push();
  at.other(origin, "far.txt", { branch: "far" });
  await at.fetch();
  at.git("checkout", "-q", "-b", "dev");
  at.write("dev.txt", "x\n");
  at.git("add", "-A");
  at.git("commit", "-q", "-m", "Dev");
  await at.apply("origin/far");
  assert.equal(
    at.git("log", "-1", "--format=%B").trimEnd(),
    "Merge remote-tracking branch 'origin/far' into dev",
  );
});

test("with a conflict nothing changes, and the refusal names the files", async (t) => {
  const at = await gitHost(t, { files: FILES });
  at.branch("theirs", { "a.txt": "theirs\n", "src/c.txt": "theirs\n", "new.txt": "x\n" });
  at.branch("ours", { "a.txt": "ours\n", "src/c.txt": "ours\n" });
  at.git("merge", "-q", "--ff-only", "ours");
  const before = at.untouched();
  await assert.rejects(
    at.apply("theirs"),
    said("theirs and main conflict in: a.txt, src/c.txt. Nothing was changed."),
  );
  assert.deepEqual(at.untouched(), before);
});

test("the same press applies a branch once, and an old preview applies none", async (t) => {
  const at = await gitHost(t, { files: FILES });
  at.branch("topic", { "topic.txt": "x\n" });
  at.branch("mine", { "mine.txt": "x\n" });
  at.git("merge", "-q", "--ff-only", "mine");
  at.hook("pre-merge-commit", "echo x >> .git/ran; sleep 1");
  const { digest } = await at.preview("topic");
  const params = { project: at.project, branch: "topic", digest, change: "press" };
  const press = () => at.client.rpc("branch.apply", params);
  const [first, again] = await Promise.all([press(), at.window.client.rpc("branch.apply", params)]);
  assert.deepEqual(again, first);
  assert.deepEqual(await press(), first);
  assert.equal(at.git("rev-list", "--count", "--merges", "HEAD"), "1");
  assert.equal(at.read(".git/ran"), "x\n", "its hook ran once");

  const moved = (name) => said(`${name} or main changed since the preview. Preview again.`);
  at.branch("next", { "next.txt": "x\n" });
  const { digest: old } = await at.preview("next");
  at.branch("next", { "next.txt": "y\n" });
  let before = at.untouched();
  await assert.rejects(at.apply("next", { digest: old }), moved("next"));
  assert.deepEqual(at.untouched(), before);
  const { digest: seen } = await at.preview("next");
  at.write("mine.txt", "y\n");
  await at.commit("Change mine", ["mine.txt"]);
  before = at.untouched();
  await assert.rejects(at.apply("next", { digest: seen }), moved("next"));
  // Another branch at the very same commit is not the one of the preview either.
  const { digest: main } = await at.preview("next");
  at.git("checkout", "-q", "-b", "elsewhere");
  await assert.rejects(
    at.apply("next", { digest: main }),
    said("next or elsewhere changed since the preview. Preview again."),
  );
  assert.equal(at.head(), before.head[1]);
});

test("only a branch that the list names can be asked for", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const tip = at.branch("topic", { "topic.txt": "x\n" });
  at.git("tag", "v1", "topic");
  const { digest } = await at.preview("topic");
  const before = at.untouched();
  for (const branch of [
    ...["--help", "-s", "HEAD", "HEAD~0", "v1", tip, "refs/heads/topic", "heads/topic", "topic~0"],
    ...["topic ", "Topic", "top*", "../topic", "a.txt", "", "topic\0", "topic\n"],
  ]) {
    const none = said(`This repository has no branch ${branch}.`);
    await assert.rejects(at.preview(branch), none);
    await assert.rejects(at.apply(branch, { digest }), none);
  }
  assert.deepEqual(at.untouched(), before);
  await assert.rejects(at.preview("main"), said("main has every commit of main already."));
});

test("a folder with changes that are not committed is refused, with the paths", async (t) => {
  const at = await gitHost(t, { files: FILES });
  at.branch("topic", { "src/b.txt": "topic\n" });
  const { digest } = await at.preview("topic");
  const refuses = async (files) => {
    const before = at.untouched();
    const text = `These files have changes that are not committed: ${files}. Commit or undo them first.`;
    await assert.rejects(at.apply("topic", { digest }), said(text));
    assert.equal((await at.preview("topic")).refused.text, text);
    assert.deepEqual(at.untouched(), before);
  };
  // Also one the branch does not touch, one that is staged, and one that is staged and as it was again.
  at.write("a.txt", "mine\n");
  await refuses("a.txt");
  at.write("src/c.txt", "staged\n");
  at.git("add", "src/c.txt");
  at.write("src/c.txt", "c\n");
  await refuses("a.txt, src/c.txt");
  at.git("reset", "-q", "--hard");
  rmSync(join(at.repo, "a.txt"));
  await refuses("a.txt");
  at.git("reset", "-q", "--hard");
  // git was told not to look at the file: a merge of git itself would write over it.
  at.git("update-index", "--assume-unchanged", "src/b.txt");
  at.write("src/b.txt", "mine\n");
  await refuses("src/b.txt");
  at.git("update-index", "--no-assume-unchanged", "src/b.txt");
  at.git("reset", "-q", "--hard");
  const files = Object.fromEntries(Array.from({ length: 7 }, (_, n) => [`many/${n}.txt`, "x\n"]));
  for (const [name, text] of Object.entries(files)) at.write(name, text);
  at.git("add", "-A");
  await refuses("many/0.txt, many/1.txt, many/2.txt, many/3.txt, many/4.txt, …");
});

test("a file that git does not track is never written over", async (t) => {
  const at = await gitHost(t, { files: { ...FILES, ".gitignore": "*.log\nout/\nlink\n" } });
  const incoming = { "run.log": "theirs\n", "out/a/b.txt": "theirs\n", "link/c.txt": "theirs\n" };
  at.branch("topic", { ...incoming, "plain.txt": "theirs\n" });
  const { digest } = await at.preview("topic");
  const refuses = async (files) => {
    const before = at.untouched();
    const text = `topic adds files where others stand that git does not track: ${files}. Move or delete them first.`;
    await assert.rejects(at.apply("topic", { digest }), said(text));
    assert.deepEqual(at.untouched(), before);
  };
  // git itself refuses only the first of these. The others are ignored, and it would replace them.
  at.write("plain.txt", "mine\n");
  await refuses("plain.txt");
  rmSync(join(at.repo, "plain.txt"));
  at.write("run.log", "mine\n");
  await refuses("run.log");
  rmSync(join(at.repo, "run.log"));
  at.write("out/a", "mine\n");
  await refuses("out/a");
  rmSync(join(at.repo, "out"), { recursive: true });
  at.write("out/a/b.txt/deep.txt", "mine\n");
  await refuses("out/a/b.txt");
  rmSync(join(at.repo, "out"), { recursive: true });
  if (!windows) {
    mkdirSync(join(at.dir, "elsewhere"));
    symlinkSync(join(at.dir, "elsewhere"), join(at.repo, "link"));
    await refuses("link");
    rmSync(join(at.repo, "link"));
  }
  // What stands beside them is nobody's trouble, and neither is an empty folder.
  at.write("out/mine.txt", "mine\n");
  at.write("other.log", "mine\n");
  mkdirSync(join(at.repo, "plain.txt"));
  await at.apply("topic", { digest });
  assert.deepEqual(
    ["run.log", "out/a/b.txt", "plain.txt", "out/mine.txt", "other.log"].map(at.read),
    ["theirs\n", "theirs\n", "theirs\n", "mine\n", "mine\n"],
  );
});

test("a file in the place of a folder, and a folder in the place of a file, come in and go back", async (t) => {
  const at = await gitHost(t, { files: { ...FILES, "deep/er/x.txt": "x\n" } });
  at.branch("topic", { "a.txt": null, "a.txt/now/a.txt": "x\n", "deep/er/x.txt": null });
  at.branch("topic", { "deep/er": "a file\n" });
  at.branch("mine", { "src/b.txt": "mine\n" });
  at.git("merge", "-q", "--ff-only", "mine");
  // The same files on top of the checked-out branch, where git has no merge to take back.
  at.git("branch", "straight");
  at.branch("straight", { "a.txt": null, "a.txt/now/a.txt": "x\n", "deep/er/x.txt": null });
  at.branch("straight", { "deep/er": "a file\n" });
  const before = at.stands();
  const refused = '[ "$1" = prepared ] && grep -q refs/heads/main && exit 1; exit 0';
  for (const [branch, name, script] of [
    ["topic", "pre-merge-commit", "exit 1"],
    ["straight", "reference-transaction", refused],
  ]) {
    at.hook(name, script);
    await assert.rejects(at.apply(branch), ({ message }) => {
      assert.doesNotMatch(message, /not as they were before/);
      return true;
    });
    assert.deepEqual(at.stands(), before, branch);
    rmSync(join(at.repo, ".git/hooks", name));
  }
  await at.apply("topic");
  assert.deepEqual([at.read("a.txt/now/a.txt"), at.read("deep/er")], ["x\n", "a file\n"]);
  assert.equal(at.git("status", "--porcelain"), "");
});

test("a hook or a signature that fails leaves nothing merged, and says its last lines", async (t) => {
  const at = await gitHost(t, { files: FILES });
  at.branch("topic", { "a.txt": "topic\n", "src/b.txt": null, "new/n.txt": "n\n" });
  at.branch("mine", { "src/c.txt": "mine\n" });
  at.git("merge", "-q", "--ff-only", "mine");
  at.write("untracked.txt", "x\n");
  const before = at.stands();
  const fails = async (branch, message) => {
    await assert.rejects(at.apply(branch), said(message));
    assert.deepEqual(at.stands(), before);
    assert.equal(at.has(".git/index.lock"), false);
  };
  for (const name of ["pre-merge-commit", "commit-msg"]) {
    at.hook(name, "echo one; printf '\\033[31mlint: 2 problems\\033[0m\\n' >&2; exit 1");
    await fails(
      "topic",
      /^A hook of this repository stopped the merge:\n(one\n)?lint: 2 problems$/,
    );
    rmSync(join(at.repo, ".git/hooks", name));
  }

  const program = join(at.dir, "no-gpg");
  writeFileSync(program, "#!/bin/sh\necho 'no secret key' >&2\nexit 2\n", { mode: 0o755 });
  at.git("config", "commit.gpgsign", "true");
  at.git("config", "gpg.program", program.replaceAll("\\", "/"));
  await fails("topic", /^The merge commit could not be signed:\n[^]*gpg failed to sign the data/);
  at.git("config", "commit.gpgsign", "false");

  // This one stops the branch itself, after git has written the folder: also where no commit is made.
  at.git("branch", "ahead", at.head());
  at.branch("ahead", { "a.txt": "ahead\n", "src/b.txt": null, "new/n.txt": "n\n" });
  before.refs = at.stands().refs;
  at.hook(
    "reference-transaction",
    '[ "$1" = prepared ] && grep -q refs/heads/main && exit 1; exit 0',
  );
  await fails("ahead", /^git could not merge ahead:\n/);
  await fails("topic", /^git could not merge topic:\n/);
  rmSync(join(at.repo, ".git/hooks/reference-transaction"));
  assert.equal((await at.apply("topic")).commit, at.head());
});

test("what a failing hook wrote into a file that came in is kept, and the refusal names it", async (t) => {
  const at = await gitHost(t, { files: FILES });
  at.branch("topic", { "a.txt": "topic\n", "src/b.txt": "topic\n", "new.txt": "n\n" });
  at.branch("mine", { "src/c.txt": "mine\n" });
  at.git("merge", "-q", "--ff-only", "mine");
  const own = at.head();
  at.hook("pre-merge-commit", "echo formatted > a.txt; echo 'lint failed' >&2; exit 1");
  await assert.rejects(
    at.apply("topic"),
    said(
      "git could not merge topic, and these files are not as they were before: a.txt\nlint failed",
    ),
  );
  assert.equal(at.head(), own);
  assert.equal(at.has(".git/MERGE_HEAD"), false);
  assert.equal(at.git("status", "--porcelain"), " M a.txt");
  assert.deepEqual([at.read("a.txt"), at.read("src/b.txt")], ["formatted\n", "b\n"]);
});

test("a hook that never ends is ended with the merge", async (t) => {
  const at = await gitHost(t, { files: FILES, env: { LEMON_TEST_GIT_LIMIT_MS: "2500" } });
  at.branch("topic", { "a.txt": "topic\n", "new.txt": "n\n" });
  at.branch("mine", { "src/c.txt": "mine\n" });
  at.git("merge", "-q", "--ff-only", "mine");
  const before = at.stands();
  at.hook("pre-merge-commit", "sleep 60");
  await assert.rejects(
    at.apply("topic"),
    said(
      "The merge did not end within 10 minutes, so LEMON stopped it. Check the hooks of this repository.",
    ),
  );
  assert.deepEqual(at.stands(), before);
  rmSync(join(at.repo, ".git/hooks/pre-merge-commit"));
  // One that runs behind the merge keeps nothing from being merged.
  at.hook("post-merge", "sleep 60");
  const answer = await at.apply("topic");
  assert.deepEqual([answer.how, answer.commit], ["merge", at.head()]);
  assert.equal(at.git("status", "--porcelain"), "");
});

test("a folder in which no branch can be applied says why", async (t) => {
  const at = await gitHost(t, { files: FILES });
  at.branch("topic", { "a.txt": "topic\n" });
  at.branch("mine", { "a.txt": "mine\n" });
  at.git("merge", "-q", "--ff-only", "mine");
  at.branch("free", { "free.txt": "x\n" }, { from: "main~1" });
  const { digest } = await at.preview("free");
  const refused = async () => (await at.branches()).refused.apply?.text;

  assert.throws(() => at.git("merge", "topic"));
  const merging = "A merge is not finished in this folder. Finish or cancel it first.";
  assert.equal(await refused(), merging);
  assert.equal((await at.preview("free")).refused.text, merging);
  await assert.rejects(at.apply("free", { digest }), said(merging));
  assert.ok(at.has(".git/MERGE_HEAD"), "the merge of the person goes on");
  at.git("merge", "--abort");

  at.git("checkout", "-q", "--detach");
  const loose = "No branch is checked out in this folder. Check out a branch first.";
  assert.deepEqual([(await at.branches()).into, await refused()], [null, loose]);
  assert.deepEqual(names(await at.branches()), ["free", "topic"]);
  for (const ask of [at.preview("free"), at.apply("free", { digest }), at.pull()])
    await assert.rejects(ask, said(loose));
  at.git("checkout", "-q", "main");

  at.git("checkout", "-q", "--orphan", "alone");
  at.git("commit", "-q", "-m", "Alone");
  await assert.rejects(
    at.preview("free"),
    said("free and alone have no commit in common, so git does not merge them."),
  );

  const unnamed = await gitHost(t, { files: FILES, named: false });
  unnamed.branch("ahead", { "b.txt": "x\n" });
  unnamed.branch("beside", { "c.txt": "x\n" });
  await unnamed.apply("ahead");
  const before = unnamed.untouched();
  assert.equal((await unnamed.preview("beside")).refused.text, NOBODY);
  await assert.rejects(unnamed.apply("beside"), said(NOBODY));
  assert.deepEqual(unnamed.untouched(), before);

  const empty = await gitHost(t);
  empty.git("init", "-q", "-b", "main");
  const none = "This repository has no commit yet, so no branch can be applied to it.";
  const { into, branches, refused: why } = await empty.branches();
  assert.deepEqual([into, branches, why.apply.text], ["main", [], none]);
  await assert.rejects(empty.preview("main"), said(none));
  await assert.rejects(empty.pull(), said(none));
});

test("a refused push goes through after a pull, which pushes nothing itself", async (t) => {
  const at = await gitHost(t, { files: FILES });
  await assert.rejects(at.pull(), said(NO_REMOTE));
  const origin = at.remote();
  await assert.rejects(at.pull(), said("origin has no branch main yet. Push first."));
  await at.push();
  const own = at.head();
  assert.deepEqual(await at.pull(), {
    ...{ branch: "origin/main", into: "main", how: "none", commit: own, commits: 0 },
    ...{ files: [], moreFiles: 0 },
  });

  at.other(origin, "theirs.txt");
  const theirs = origin.head();
  at.write("a.txt", "mine\n");
  await at.commit("Mine", ["a.txt"]);
  const mine = at.head();
  await assert.rejects(at.push(), said(/has commits that this folder does not have/));
  const pulled = await at.pull("pull");
  assert.deepEqual(pulled, {
    ...{ branch: "origin/main", into: "main", how: "merge", commit: at.head(), commits: 1 },
    files: [{ path: "theirs.txt", status: "added", added: 1, removed: 0 }],
    moreFiles: 0,
  });
  assert.equal(at.git("log", "-1", "--format=%P|%an"), `${mine} ${theirs}|${NAME}`);
  assert.equal(origin.head(), theirs, "nothing was pushed");
  assert.deepEqual(await at.push(), { remote: "origin", branch: "main", commits: 2 });
  assert.equal(origin.head(), at.head());

  // Asked again after somebody pushed once more, the same press gives its answer and pulls nothing.
  at.other(origin, "more.txt");
  assert.deepEqual(await at.pull("pull"), pulled);
  assert.equal(at.has("more.txt"), false);
  const forward = await at.pull();
  assert.deepEqual([forward.how, forward.commit], ["forward", origin.head()]);
});

test("a pull that conflicts changes nothing but what is known of the remote", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const origin = at.remote();
  await at.push();
  at.other(origin, "a.txt");
  at.write("a.txt", "mine\n");
  const theirs = origin.head();
  // Files that are not committed are refused as they are for a branch.
  await assert.rejects(
    at.pull(),
    said("These files have changes that are not committed: a.txt. Commit or undo them first."),
  );
  await at.commit("Mine", ["a.txt"]);
  const { refs: _, ...before } = at.untouched();
  await assert.rejects(
    at.pull(),
    said("origin/main and main conflict in: a.txt. Nothing was changed."),
  );
  const { refs, ...after } = at.untouched();
  assert.deepEqual(after, before);
  assert.match(refs, new RegExp(`${theirs} commit\trefs/remotes/origin/main`));
  assert.equal(origin.head(), theirs);
  // The branch it names is one the window can look at.
  assert.deepEqual((await at.preview("origin/main")).conflicts, ["a.txt"]);
});

test("a pull takes the branch that is followed, also when the folder keeps only one of them", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const origin = at.remote();
  at.remote("fork");
  await assert.rejects(at.pull(), said(/^main follows no branch of a remote yet, /));
  at.git("push", "-q", "origin", "main", "main:shared");
  at.git(
    "config",
    "--replace-all",
    "remote.origin.fetch",
    "+refs/heads/main:refs/remotes/origin/main",
  );
  at.git("config", "branch.main.remote", "origin");
  at.git("config", "branch.main.merge", "refs/heads/shared");
  at.other(origin, "shared.txt", { branch: "shared" });
  at.other(origin, "main.txt");
  const pulled = await at.pull();
  assert.deepEqual(
    [pulled.branch, pulled.how, pulled.commit],
    [...["origin/shared", "forward", origin.head("shared")]],
  );
  assert.deepEqual([at.has("shared.txt"), at.has("main.txt")], [true, false]);

  at.gitIn(origin.path, "branch", "-D", "shared");
  const before = at.stands();
  await assert.rejects(at.pull(), said("origin has no branch shared yet. Push first."));
  rmSync(origin.path, { recursive: true });
  await assert.rejects(at.pull(), said(/^origin cannot be reached:\n/));
  assert.deepEqual(at.stands(), before);
});

test("a merge and a pull are the person's while an agent runs a command", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const origin = at.remote();
  at.branch("it's", { "src/b.txt": "topic\n", "topic.txt": "x\n" });
  at.git("commit", "-q", "--allow-empty", "-m", "Second");
  await at.push();
  const conversation = "c7ec0001-0000-4000-8000-000000000022";
  await at.client.rpc("call.open", { call: calledNow(at.root, conversation, at.repo) });
  const use = { tool_name: "Bash", tool_input: { command: "npm run dev" }, tool_use_id: "u1" };
  const tell = (name, more, options) =>
    record(at.root, hook(conversation, name, at.repo, more), options);
  await tell("SessionStart", { source: "startup" });
  await tell("UserPromptSubmit", { prompt: "Go on" });
  await waitFor(async () => (await at.events()).some((e) => e.kind === "prompt"), { label: "it" });
  // The host looks at the project already, and tells a file that the person writes.
  let writes = 0;
  const isSeen = async () => {
    at.write("seen.txt", `${++writes}\n`);
    return (await at.events()).some((event) => event.kind === "edit");
  };
  await waitFor(isSeen, { interval: 1_500, label: "the look at the folder" });

  // While the hook runs, the files stand in the folder and in no commit, as edits of the person do.
  at.hook("pre-merge-commit", "sleep 4; exit 1");
  await assert.rejects(at.apply("it's"), said(/^A hook of this repository/));
  rmSync(join(at.repo, ".git/hooks/pre-merge-commit"));

  await tell("PreToolUse", use, { phase: "pre" });
  const { commit } = await at.apply("it's");
  at.other(origin, "theirs.txt");
  const pulled = await at.pull();
  assert.equal(pulled.how, "merge");
  await tell("PostToolUse", { ...use, tool_response: { stdout: "done" } });
  await tell("Stop", {});
  const ran = (e) => e.kind === "run" && /npm run dev/.test(e.text.text);
  await waitFor(async () => (await at.events()).some(ran), { label: "the command of the agent" });
  // A file the person writes now is told after all that the look found before it.
  at.write("last.txt", "x\n");
  const isLast = (e) => e.kind === "edit" && /last\.txt/.test(JSON.stringify(e));
  const events = await waitFor(
    async () => {
      const events = await at.events();
      return events.some(isLast) && events;
    },
    { label: "the last file" },
  );
  const isOwn = (e) => !ran(e) && !/Second/.test(e.text.text) && ["commit", "run"].includes(e.kind);
  const own = events.filter(isOwn);
  assert.deepEqual(own.map((e) => [e.actor, e.call, e.kind]).sort(), [
    ["person", null, "commit"],
    ["person", null, "commit"],
    ["person", null, "run"],
    ["person", null, "run"],
    ["person", null, "run"],
  ]);
  const texts = own.filter((e) => e.kind === "run").map((e) => e.text.text);
  for (const line of ["git push origin main", "git pull origin main", "git merge 'it'\\''s'"])
    assert.ok(
      texts.some((text) => text.includes(line)),
      `${line}: ${texts.join("; ")}`,
    );
  const commits = own.filter((e) => e.kind === "commit").map((e) => e.text.text.slice(0, 7));
  assert.deepEqual(commits.sort(), [commit.slice(0, 7), pulled.commit.slice(0, 7)].sort());
  const edits = events.filter((e) => e.kind === "edit").map((e) => JSON.stringify(e));
  for (const name of ["b.txt", "topic.txt", "theirs.txt"])
    assert.ok(!edits.some((text) => text.includes(name)), `${name} is nobody's edit`);
});

test("a merge commit takes the name and e-mail of the request where git has none, and keeps them", async (t) => {
  const at = await gitHost(t, { files: FILES, named: false });
  for (const name of ["ahead", "beside", "later"]) at.branch(name, { [`${name}.txt`]: "x\n" });
  // Moving forward makes no commit: none is needed, and none is kept.
  assert.equal((await applyAs(at, "ahead", WHO)).how, "forward");
  assert.deepEqual(own(at), []);

  const before = at.untouched();
  const refused = { code: "branch.refused.identity", args: {}, text: NOBODY };
  assert.deepEqual((await at.preview("beside")).refused, refused);
  for (const who of [{}, { name: WHO.name }, { email: WHO.email }])
    await assert.rejects(applyAs(at, "beside", who), said(NOBODY));
  for (const who of [
    { ...WHO, name: "Han\n[core]" },
    { ...WHO, name: " " },
    { ...WHO, email: "<h@example.invalid>" },
    { ...WHO, email: "h".repeat(201) },
  ])
    await assert.rejects(applyAs(at, "beside", who), said(NO_WORDS));
  assert.deepEqual(at.untouched(), before);
  assert.deepEqual(own(at), []);

  assert.equal((await applyAs(at, "beside", WHO)).how, "merge");
  assert.equal(madeBy(at), BY_WHO);
  assert.deepEqual(own(at), OWN_WHO);
  assert.equal(readFileSync(at.config, "utf8"), "", "the settings of the user are not written");
  // The next one needs none.
  assert.equal((await at.apply("later")).how, "merge");
  assert.equal(madeBy(at), BY_WHO);
});

test("a merge commit is made in git's own name, else in that of the request", async (t) => {
  const at = await gitHost(t, { files: FILES });
  for (const name of ["beside", "mine"]) at.branch(name, { [`${name}.txt`]: "x\n" });
  await at.apply("mine");
  assert.equal((await applyAs(at, "beside", WHO)).how, "merge");
  assert.equal(madeBy(at), BY_OWN);
  assert.deepEqual(own(at), []);

  // git with a name and no e-mail has none of its own: both of the request are used, as for a commit.
  const half = await gitHost(t, { files: FILES, named: false });
  writeFileSync(half.config, "[user]\n\tname = Only Name\n");
  for (const name of ["beside", "mine"]) half.branch(name, { [`${name}.txt`]: "x\n" });
  await half.apply("mine");
  await assert.rejects(half.apply("beside"), said(NOBODY));
  assert.equal((await applyAs(half, "beside", WHO)).how, "merge");
  assert.equal(madeBy(half), BY_WHO);
  assert.deepEqual(own(half), OWN_WHO);
});

test("a pull that needs a merge commit takes the name and e-mail of the request", async (t) => {
  const at = await gitHost(t, { files: FILES, named: false });
  const origin = at.remote();
  await at.push();
  at.other(origin, "theirs.txt");
  // A forward move needs none and keeps none.
  assert.equal((await pullAs(at, WHO)).how, "forward");
  assert.deepEqual(own(at), []);

  at.other(origin, "more.txt");
  at.write("a.txt", "mine\n");
  at.git("commit", "-q", "-a", "-m", "Mine");
  const { refs: _, ...before } = at.untouched();
  await assert.rejects(pullAs(at, {}), said(NOBODY));
  await assert.rejects(pullAs(at, { name: WHO.name }), said(NOBODY));
  await assert.rejects(pullAs(at, { ...WHO, email: "a\nb" }), said(NO_WORDS));
  const { refs: __, ...after } = at.untouched();
  assert.deepEqual(after, before);
  assert.deepEqual(own(at), []);

  assert.equal((await pullAs(at, WHO)).how, "merge");
  assert.equal(madeBy(at), BY_WHO);
  assert.deepEqual(own(at), OWN_WHO);
  at.other(origin, "last.txt");
  at.write("a.txt", "mine again\n");
  at.git("commit", "-q", "-a", "-m", "Mine again");
  assert.equal((await at.pull()).how, "merge");
  assert.equal(madeBy(at), BY_WHO);
});

test("a push that the chosen remote is ahead of goes through after a pull from it, which follows nothing", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const origin = at.remote();
  const fork = at.remote("fork");
  // The fork has the first commit and one of somebody else, and the branch follows none.
  at.git("push", "-q", "fork", "main");
  at.other(fork, "theirs.txt");
  const theirs = fork.head();
  at.write("a.txt", "mine\n");
  await at.commit("Mine", ["a.txt"]);
  const mine = at.head();
  const ahead = "The branch main of fork has commits that this folder does not have.";
  await assert.rejects(pushTo(at, "fork"), said(ahead));

  const pulled = await pullAs(at, { remote: "fork" });
  assert.deepEqual(pulled, {
    ...{ branch: "fork/main", into: "main", how: "merge", commit: at.head(), commits: 1 },
    files: [{ path: "theirs.txt", status: "added", added: 1, removed: 0 }],
    moreFiles: 0,
  });
  assert.equal(at.git("log", "-1", "--format=%P"), `${mine} ${theirs}`);
  assert.equal(fork.head(), theirs, "nothing was pushed");
  assert.throws(() => at.git("rev-parse", "--abbrev-ref", "main@{upstream}"));
  assert.deepEqual((await at.status()).remotes, ["fork", "origin"], "it follows none still");
  assert.equal((await pullAs(at, { remote: "fork" })).how, "none");

  assert.deepEqual(await pushTo(at, "fork"), { remote: "fork", branch: "main", commits: 2 });
  assert.equal(fork.head(), at.head());
  assert.equal(at.git("rev-parse", "--abbrev-ref", "main@{upstream}"), "fork/main");
  assert.deepEqual((await at.status()).remotes, []);
  assert.throws(() => origin.head());
  // The remote it follows now can be named, and a pull without one takes it.
  for (const who of [{ remote: "fork" }, {}]) assert.equal((await pullAs(at, who)).how, "none");
});

test("a chosen remote without the branch brings nothing, and what cannot be pulled asks no remote", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const origin = at.remote();
  const fork = at.remote("fork");
  const nothing = {
    ...{ branch: "fork/main", into: "main", how: "none", commit: at.head(), commits: 0 },
    ...{ files: [], moreFiles: 0 },
  };
  const press = { remote: "fork", change: "press" };
  assert.deepEqual(await pullAs(at, press), nothing);
  assert.deepEqual(await pullAs(at, press), nothing);
  await assert.rejects(
    pullAs(at, { remote: "origin", change: "press" }),
    said("The change ID was used with different content."),
  );
  await assert.rejects(pullAs(at, {}), said(/^main follows no branch of a remote yet, /));
  // A branch that follows one is as before, also with its remote named.
  at.git("config", "branch.main.remote", "origin");
  at.git("config", "branch.main.merge", "refs/heads/main");
  await assert.rejects(
    pullAs(at, { remote: "origin" }),
    said("origin has no branch main yet. Push first."),
  );

  // A remote that cannot be reached would say so, had git asked it.
  rmSync(origin.path, { recursive: true });
  rmSync(fork.path, { recursive: true });
  const before = at.untouched();
  await assert.rejects(
    pullAs(at, { remote: "fork" }),
    said("main follows a branch of origin, not one of fork."),
  );
  for (const name of ["upstream", "--upload-pack=touch ran", origin.path])
    await assert.rejects(
      pullAs(at, { remote: name }),
      said(`This repository has no remote ${name}.`),
      name,
    );
  assert.deepEqual(at.untouched(), before);
  await assert.rejects(pullAs(at, { remote: "origin" }), said(/^origin cannot be reached:\n/));
});
