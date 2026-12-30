// The commits and pushes of the person (docs/desktop.md section 9.1): `git.status`, `git.commit`,
// `git.push`, `git.look`, `git.init` and the check command of a project, with the real host and real
// repositories. What is asked wrongly by a program alone is in `host/tests/app/git.rs`.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { standInAgents } from "../ext/support/standin.mjs";
import { EMAIL, NAME, gitHost } from "./git.mjs";
import { calledNow, ensureHost, hook, record, runIs, waitFor, write } from "./support.mjs";

ensureHost();

const windows = process.platform === "win32";
const said = (message) => ({ message });
const FILES = { "src/a.txt": "a\n", "src/b.txt": "b\n", "src/c.txt": "c\n", "src/d.txt": "d\n" };
const paths = (files) => files.map(({ status, path }) => `${status} ${path}`).sort();
const noneFollowed = (branch) =>
  `${branch} follows no branch of a remote yet, and this repository has several remotes: fork, origin.`;
const ahead = (remote) =>
  `The branch main of ${remote} has commits that this folder does not have.`;
const noSuch = (remote) => `This repository has no remote ${remote}.`;
/** `git.push` with the remote the person chose. */
const pushTo = (at, remote, change = at.fresh()) =>
  at.client.rpc("git.push", { project: at.project, remote, change });

test("git.status tells the branch, where it goes, who commits and what differs, and changes nothing", async (t) => {
  const at = await gitHost(t, { files: { ...FILES, ".gitignore": "out/\n" } });
  const clean = await at.status();
  assert.deepEqual(clean, {
    repository: "ready",
    branch: "main",
    target: null,
    refused: {
      commit: null,
      push: {
        code: "git.refused.noRemote",
        args: {},
        text: "This repository has no remote.",
      },
    },
    name: NAME,
    email: EMAIL,
    files: [],
    more: 0,
    remotes: [],
  });

  const origin = at.remote();
  assert.deepEqual((await at.status()).target, {
    ...{ remote: "origin", branch: "main", follows: false, ahead: 1, behind: 0 },
  });
  await at.push();
  at.other(origin, "theirs.txt");
  at.git("fetch", "-q");

  at.write("src/a.txt", "changed\n");
  at.write("src/b.txt", "staged\n");
  at.git("add", "src/b.txt");
  rmSync(join(at.repo, "src/c.txt"));
  at.write("new/한 글.txt", "new\n");
  at.write("out/ignored.txt", "x\n");
  // Staged, and then as the last commit has it again: the folder does not differ there.
  at.write("src/d.txt", "for a moment\n");
  at.git("add", "src/d.txt");
  at.write("src/d.txt", "d\n");
  const index = readFileSync(join(at.repo, ".git/index"));
  const status = await at.status();
  assert.deepEqual(paths(status.files), [
    "added new/한 글.txt",
    "deleted src/c.txt",
    "modified src/a.txt",
    "modified src/b.txt",
  ]);
  assert.deepEqual(status.target, {
    ...{ remote: "origin", branch: "main", follows: true, ahead: 0, behind: 1 },
  });
  const some = await at.status(["src/a.txt", "src/d.txt", "new"]);
  assert.deepEqual(paths(some.files), ["modified src/a.txt"], "a folder is no file");
  assert.deepEqual(readFileSync(join(at.repo, ".git/index")), index);
});

test("a file that left the index and stands in the folder is compared with the last commit", async (t) => {
  const at = await gitHost(t, { files: FILES });
  at.git("rm", "-q", "--cached", "src/a.txt", "src/b.txt");
  at.write("src/b.txt", "changed\n");
  assert.deepEqual(paths((await at.status()).files), ["modified src/b.txt"]);
  await at.commit("Change b", ["src/b.txt"]);
  assert.deepEqual(at.filesOf(), ["M src/b.txt"]);
});

test("a commit takes exactly its files, as they stand in the folder", async (t) => {
  const at = await gitHost(t, { files: { ...FILES, "gone.txt": "x\n" } });
  const odd = windows ? "new/a [1].txt" : "new/a*.txt";
  // Of the files of the commit: one staged in part, a new one, one with letters git could read, and one
  // that is gone.
  at.write("src/a.txt", "half\n");
  at.git("add", "src/a.txt");
  at.write("src/a.txt", "whole\n");
  at.write(odd, "odd\n");
  at.write("-n", "dash\n");
  rmSync(join(at.repo, "gone.txt"));
  // Of the others: one staged, one changed, a new one that is staged, and new ones that are not.
  at.write("src/b.txt", "staged\n");
  at.write("staged.txt", "new\n");
  at.git("add", "src/b.txt", "staged.txt");
  at.write("src/c.txt", "changed\n");
  at.write("new/ab.txt", "beside\n");
  const before = at.head();
  const message = '# Prices; $(touch made) `x`\n\n\n  Second  paragraph "한글"\n# not a comment';
  const answer = await at.commit(message, ["src/a.txt", odd, "-n", "gone.txt", "src/d.txt"]);
  assert.equal(answer.commit, at.head());
  assert.deepEqual(paths(answer.files), [
    "added -n",
    `added ${odd}`,
    "deleted gone.txt",
    "modified src/a.txt",
  ]);
  assert.deepEqual(at.filesOf().sort(), ["A -n", `A ${odd}`, "D gone.txt", "M src/a.txt"]);
  assert.equal(at.git("show", "HEAD:src/a.txt"), "whole");
  assert.equal(at.git("rev-parse", "HEAD^"), before);
  assert.equal(at.git("log", "-1", "--format=%an <%ae>"), `${NAME} <${EMAIL}>`);
  assert.equal(at.git("log", "-1", "--format=%B").trimEnd(), message);
  assert.equal(at.has("made"), false, "no shell read the message");
  assert.deepEqual(at.git("status", "--porcelain", "--untracked-files=all").split("\n").sort(), [
    " M src/c.txt",
    "?? new/ab.txt",
    "A  staged.txt",
    "M  src/b.txt",
  ]);
});

test("the same press commits and pushes once, also while the first one runs", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const origin = at.remote();
  at.write("src/a.txt", "changed\n");
  at.hook("pre-commit", "echo x >> .git/ran; sleep 1");
  const press = () => at.commit("Change a", ["src/a.txt"], { change: "press" });
  // The window's connections answer one request at a time, so the second comes on another one.
  const second = at.window.client.rpc("git.commit", {
    ...{ project: at.project, message: "Change a", files: ["src/a.txt"], change: "press" },
  });
  const [first, again] = await Promise.all([press(), second]);
  assert.deepEqual(again, first);
  assert.deepEqual(await press(), first);
  assert.equal(at.git("rev-list", "--count", "HEAD"), "2");
  assert.equal(at.read(".git/ran"), "x\n", "its hook ran once");
  await assert.rejects(
    at.commit("Another", ["src/b.txt"], { change: "press" }),
    said("The change ID was used with different content."),
  );
  const pushed = await at.push("send");
  assert.deepEqual(pushed, { remote: "origin", branch: "main", commits: 2 });
  at.write("src/b.txt", "later\n");
  await at.commit("Change b", ["src/b.txt"]);
  assert.deepEqual(await at.push("send"), pushed);
  assert.equal(origin.head(), at.git("rev-parse", "HEAD^"), "the later commit was not pushed");
});

test("a commit that cannot be is refused with its sentence", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const before = at.head();
  at.write("src/a.txt", "changed\n");
  const outside = join(at.dir, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "x\n");
  if (!windows) symlinkSync(outside, join(at.repo, "link"));
  const wrong = [
    "../outside/secret.txt",
    join(outside, "secret.txt"),
    ".git/config",
    "src/../../x",
  ];
  if (!windows) wrong.push("link/secret.txt");
  for (const path of wrong)
    await assert.rejects(
      at.commit("x", ["src/a.txt", path]),
      said(`${path} is not a file of this project.`),
      path,
    );
  await assert.rejects(
    at.commit("x", ["src/b.txt", "none.txt"]),
    said("None of these files differs from the last commit."),
  );
  await assert.rejects(at.commit("x", []), said("Choose at least one file."));
  const long = "Give a message of 1 to 10,000 characters.";
  for (const message of ["", " \n ", "가".repeat(10_001)])
    await assert.rejects(at.commit(message, ["src/a.txt"]), said(long));

  at.git("checkout", "-q", "--detach");
  const loose = "No branch is checked out in this folder. Check out a branch first.";
  await assert.rejects(at.commit("x", ["src/a.txt"]), said(loose));
  assert.deepEqual(
    [(await at.status()).branch, (await at.status()).refused.commit.text],
    [null, loose],
  );
  at.git("checkout", "-q", "main");
  assert.equal(at.head(), before);
  assert.equal(at.git("status", "--porcelain", "src"), " M src/a.txt");

  await at.commit("가".repeat(10_000), ["src/a.txt"]);
  assert.notEqual(at.head(), before);
});

test("a folder in the middle of a merge or a rebase takes no commit", async (t) => {
  const at = await gitHost(t, { files: FILES });
  at.git("checkout", "-q", "-b", "side");
  at.write("src/a.txt", "side\n");
  at.git("commit", "-q", "-am", "Side");
  at.git("checkout", "-q", "main");
  at.write("src/a.txt", "main\n");
  at.git("commit", "-q", "-am", "Main");
  at.write("src/b.txt", "mine\n");
  for (const [args, stop, text] of [
    [
      ["merge", "side"],
      ["merge", "--abort"],
      "A merge is not finished in this folder. Finish or cancel it first.",
    ],
    [
      ["rebase", "--autostash", "side"],
      ["rebase", "--abort"],
      "A rebase is not finished in this folder. Finish or cancel it first.",
    ],
    [
      ["cherry-pick", "side"],
      ["cherry-pick", "--abort"],
      "A cherry-pick or a revert is not finished in this folder. Finish or cancel it first.",
    ],
  ]) {
    assert.throws(() => at.git(...args));
    const before = at.head();
    await assert.rejects(at.commit("x", ["src/b.txt"]), said(text));
    const status = await at.status();
    assert.equal(status.refused.commit.text, text);
    assert.ok(paths(status.files).includes("conflict src/a.txt"), args[0]);
    assert.equal(at.head(), before);
    at.git(...stop);
  }
});

test("a hook or a signing that fails leaves nothing committed, and says its last lines", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const before = at.head();
  at.write("src/a.txt", "changed\n");
  at.write("new.txt", "new\n");
  const was = at.git("status", "--porcelain");
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  at.hook(
    "pre-commit",
    `${lines.map((line) => `echo '${line}'`).join("\n")}\nprintf '\\033[31mlint: 2 problems\\033[0m\\n' >&2\nexit 1`,
  );
  const files = ["src/a.txt", "new.txt"];
  await assert.rejects(at.commit("x", files), ({ message }) => {
    assert.match(message, /^A hook of this repository stopped the commit:\n/);
    assert.match(message, /line 30\nlint: 2 problems$/);
    assert.doesNotMatch(message, /line 1\n/);
    return true;
  });
  const isAsItWas = () => {
    assert.equal(at.head(), before);
    assert.equal(at.git("status", "--porcelain"), was, "the new file is not left in the index");
    assert.equal(at.has(".git/index.lock"), false);
  };
  isAsItWas();

  rmSync(join(at.repo, ".git/hooks/pre-commit"));
  const program = join(at.dir, "no-gpg");
  writeFileSync(program, "#!/bin/sh\necho 'no secret key' >&2\nexit 2\n", { mode: 0o755 });
  at.git("config", "commit.gpgsign", "true");
  at.git("config", "gpg.program", program.replaceAll("\\", "/"));
  await assert.rejects(at.commit("x", files), ({ message }) => {
    assert.match(message, /^The commit could not be signed:\n/);
    assert.match(message, /gpg failed to sign the data/);
    return true;
  });
  isAsItWas();
  at.git("config", "commit.gpgsign", "false");
  assert.equal((await at.commit("x", files)).commit, at.head());
});

test("a hook that never ends is ended with the commit, and the next commit goes through", async (t) => {
  const at = await gitHost(t, { files: FILES, env: { LEMON_TEST_GIT_LIMIT_MS: "1500" } });
  const before = at.head();
  at.write("src/a.txt", "changed\n");
  at.write("new.txt", "new\n");
  at.hook("pre-commit", "sleep 60");
  await assert.rejects(
    at.commit("x", ["src/a.txt", "new.txt"]),
    said(
      "The commit did not end within 10 minutes, so LEMON stopped it. Check the hooks of this repository.",
    ),
  );
  assert.equal(at.head(), before);
  rmSync(join(at.repo, ".git/hooks/pre-commit"));
  assert.deepEqual(at.git("status", "--porcelain").split("\n"), [" M src/a.txt", "?? new.txt"]);
  await at.commit("x", ["src/a.txt", "new.txt"]);
  assert.deepEqual(at.filesOf(), ["A new.txt", "M src/a.txt"]);
});

test("a commit without a name asks for one, and keeps it for this repository alone", async (t) => {
  const at = await gitHost(t, { files: FILES, named: false });
  at.write("src/a.txt", "changed\n");
  const { name, email } = await at.status();
  assert.deepEqual([name, email], [null, null]);
  const missing = "git has no name or no e-mail for a commit here. Give both.";
  await assert.rejects(at.commit("x", ["src/a.txt"]), said(missing));
  await assert.rejects(at.commit("x", ["src/a.txt"], { name: "Han" }), said(missing));
  await assert.rejects(
    at.commit("x", ["src/a.txt"], { name: "Han\n[core]", email: "h@example.invalid" }),
    said("Write the name and the e-mail on one line each, without < and >."),
  );
  assert.equal(at.git("config", "--local", "--list").includes("user."), false);
  await at.commit("x", ["src/a.txt"], { name: "한 사람", email: "h@example.invalid" });
  assert.equal(
    at.git("log", "-1", "--format=%an <%ae> %cn"),
    "한 사람 <h@example.invalid> 한 사람",
  );
  assert.equal(at.git("config", "--local", "user.name"), "한 사람");
  assert.equal(readFileSync(at.config, "utf8"), "");
  at.write("src/b.txt", "changed\n");
  await at.commit("y", ["src/b.txt"]);
  assert.equal(at.git("log", "-1", "--format=%ae"), "h@example.invalid");
});

test("a push goes to the branch that is followed, else to the only remote, which is followed from then on", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const origin = at.remote();
  at.write("src/a.txt", "changed\n");
  await at.commit("Change a", ["src/a.txt"]);
  assert.deepEqual(await at.push(), { remote: "origin", branch: "main", commits: 2 });
  assert.equal(origin.head(), at.head());
  assert.equal(at.git("rev-parse", "--abbrev-ref", "main@{upstream}"), "origin/main");
  assert.deepEqual(await at.push(), { remote: "origin", branch: "main", commits: 0 });

  // A second remote does not matter to a branch that follows one, under whatever name.
  const fork = at.remote("fork");
  at.git("checkout", "-q", "-b", "mine");
  at.git("config", "branch.mine.remote", "origin");
  at.git("config", "branch.mine.merge", "refs/heads/shared");
  at.write("src/b.txt", "changed\n");
  await at.commit("Change b", ["src/b.txt"]);
  assert.deepEqual((await at.status()).target, {
    ...{ remote: "origin", branch: "shared", follows: true, ahead: 1, behind: 0 },
  });
  assert.deepEqual(await at.push(), { remote: "origin", branch: "shared", commits: 1 });
  assert.equal(origin.head("shared"), at.head());
  assert.throws(() => fork.head("shared"));
});

test("a push that cannot be is refused with its sentence, and forces nothing", async (t) => {
  const at = await gitHost(t, { files: FILES });
  await assert.rejects(at.push(), said("This repository has no remote."));
  const origin = at.remote();
  at.remote("fork");
  const several = noneFollowed("main");
  await assert.rejects(at.push(), said(several));
  assert.equal((await at.status()).refused.push.text, several);
  at.git("remote", "remove", "fork");

  await at.push();
  at.other(origin, "theirs.txt");
  const theirs = origin.head();
  at.write("src/a.txt", "changed\n");
  await at.commit("Change a", ["src/a.txt"]);
  await assert.rejects(at.push(), said(ahead("origin")));
  assert.equal(origin.head(), theirs);

  at.git("checkout", "-q", "--detach");
  const loose = "No branch is checked out in this folder. Check out a branch first.";
  await assert.rejects(at.push(), said(loose));
  at.git("checkout", "-q", "main");
  at.git("reset", "-q", "--hard", "origin/main");
  at.write("src/b.txt", "changed\n");
  await at.commit("Change b", ["src/b.txt"]);
  at.hook("pre-push", "echo 'tests failed' >&2; exit 1");
  await assert.rejects(at.push(), ({ message }) => {
    assert.match(message, /^git could not push:\ntests failed\n/);
    return true;
  });
});

test("a branch that follows none goes to the remote the person chooses, and follows it from then on", async (t) => {
  const at = await gitHost(t, { files: FILES });
  assert.deepEqual((await at.status()).remotes, [], "no remote");
  const origin = at.remote();
  assert.deepEqual((await at.status()).remotes, [], "one remote needs no choice");
  const fork = at.remote("fork");
  const before = await at.status();
  assert.deepEqual([before.target, before.remotes], [null, ["fork", "origin"]]);
  assert.deepEqual(before.refused.push, {
    code: "git.refused.severalRemotes",
    args: { branch: "main", remotes: "fork, origin" },
    text: noneFollowed("main"),
  });
  at.git("checkout", "-q", "--detach");
  assert.deepEqual((await at.status()).remotes, [], "no branch is checked out");
  at.git("checkout", "-q", "main");

  // The first of the two.
  const head = at.head();
  assert.deepEqual(await pushTo(at, "fork"), { remote: "fork", branch: "main", commits: 1 });
  assert.equal(fork.head(), head);
  assert.throws(() => origin.head());
  assert.equal(at.git("rev-parse", "--abbrev-ref", "main@{upstream}"), "fork/main");
  const after = await at.status();
  assert.deepEqual(after.target, {
    ...{ remote: "fork", branch: "main", follows: true, ahead: 0, behind: 0 },
  });
  assert.deepEqual([after.remotes, after.refused.push], [[], null]);

  // The second of the two, for another branch.
  at.git("checkout", "-q", "-b", "side");
  assert.deepEqual((await at.status()).remotes, ["fork", "origin"]);
  assert.deepEqual(await pushTo(at, "origin"), { remote: "origin", branch: "side", commits: 1 });
  assert.equal(origin.head("side"), head);
  assert.throws(() => fork.head("side"));
  assert.equal(at.git("rev-parse", "--abbrev-ref", "side@{upstream}"), "origin/side");
  const side = await at.status();
  assert.deepEqual([side.target.remote, side.remotes], ["origin", []]);

  // A branch that follows one takes its remote, and no other one.
  assert.deepEqual(await pushTo(at, "origin"), { remote: "origin", branch: "side", commits: 0 });
  at.write("src/a.txt", "changed\n");
  await at.commit("Change a", ["src/a.txt"]);
  await assert.rejects(
    pushTo(at, "fork"),
    said("side follows a branch of origin, not one of fork."),
  );
  assert.equal(origin.head("side"), head);
  assert.throws(() => fork.head("side"));
});

test("a push to a remote that is not there or is ahead sends nothing, and one press sends once", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const origin = at.remote();
  await assert.rejects(pushTo(at, "fork"), said(noSuch("fork")));
  const fork = at.remote("fork");
  const stands = at.untouched();
  for (const name of [
    ...["upstream", "Origin", "", "fork ", "origin fork", origin.path],
    ...["-f", "--mirror", "--delete", "--all", "--receive-pack=touch ran"],
  ])
    await assert.rejects(pushTo(at, name), said(noSuch(name)), name);
  assert.deepEqual(at.untouched(), stands);
  assert.throws(() => origin.head());
  assert.throws(() => fork.head());

  at.other(fork, "theirs.txt");
  const theirs = fork.head();
  await assert.rejects(pushTo(at, "fork"), said(ahead("fork")));
  assert.equal(fork.head(), theirs);
  assert.deepEqual((await at.status()).remotes, ["fork", "origin"], "it still follows none");

  // A remote that does not take it is named too.
  write(origin.path, "hooks/pre-receive", "#!/bin/sh\nexit 1\n");
  chmodSync(join(origin.path, "hooks/pre-receive"), 0o755);
  await assert.rejects(pushTo(at, "origin"), said(/^origin did not accept the push:\n/));
  assert.deepEqual((await at.status()).remotes, ["fork", "origin"]);
  rmSync(join(origin.path, "hooks/pre-receive"));

  const sent = await pushTo(at, "origin", "press");
  const first = at.head();
  at.write("src/a.txt", "changed\n");
  await at.commit("Change a", ["src/a.txt"]);
  assert.deepEqual(await pushTo(at, "origin", "press"), sent);
  assert.equal(origin.head(), first);
  await assert.rejects(
    pushTo(at, "fork", "press"),
    said("The change ID was used with different content."),
  );
});

test("a remote whose name begins with a dash is a remote to git, never an option", async (t) => {
  const at = await gitHost(t, { files: FILES });
  at.remote();
  const path = join(at.dir, "dash.git");
  at.gitIn(at.dir, "init", "-q", "--bare", "-b", "main", path);
  at.git("remote", "add", "--", "-x", path);
  assert.deepEqual((await at.status()).remotes, ["-x", "origin"]);
  assert.deepEqual(await pushTo(at, "-x"), { remote: "-x", branch: "main", commits: 1 });
  assert.equal(at.gitIn(path, "rev-parse", "main"), at.head());
  assert.equal((await at.status()).target.remote, "-x");
});

/** A program that git starts as `ssh`: it notes what it was given. */
function standInSsh(at, script) {
  const folder = join(at.dir, "bin");
  write(
    folder,
    "ssh",
    `#!/bin/sh\necho "$@" > '${folder.replaceAll("\\", "/")}/given'\n${script}\n`,
  );
  chmodSync(join(folder, "ssh"), 0o755);
  at.git("remote", "add", "origin", "ssh://git@host.invalid/notes.git");
  at.git("config", "core.sshCommand", `'${join(folder, "ssh").replaceAll("\\", "/")}' -i key`);
  return () => readFileSync(join(folder, "given"), "utf8");
}

test("a remote that lets nobody in is told with its last lines, and nobody is asked in a terminal", async (t) => {
  const at = await gitHost(t, { files: FILES });
  const given = standInSsh(
    at,
    "echo 'git@host.invalid: Permission denied (publickey).' >&2; exit 255",
  );
  await assert.rejects(at.push(), ({ message }) => {
    assert.match(message, /^origin did not accept the push:\n/);
    assert.match(message, /Permission denied \(publickey\)/);
    return true;
  });
  assert.match(given(), /^-i key -o BatchMode=yes .*git@host\.invalid/);

  // One that cannot be reached refused nobody.
  at.git("remote", "remove", "origin");
  standInSsh(at, "echo 'ssh: Could not resolve hostname host.invalid' >&2; exit 255");
  await assert.rejects(at.push(), ({ message }) => {
    assert.match(message, /^git could not push:\nssh: Could not resolve hostname/);
    return true;
  });
});

test("a push that never ends is ended", async (t) => {
  const at = await gitHost(t, { files: FILES, env: { LEMON_TEST_GIT_LIMIT_MS: "1500" } });
  standInSsh(at, "sleep 60");
  const began = Date.now();
  await assert.rejects(
    at.push(),
    said("The push did not end within 60 seconds, so LEMON stopped it."),
  );
  assert.ok(Date.now() - began < 15_000);
});

test("git.look says what a first commit would take and changes nothing", async (t) => {
  const at = await gitHost(t);
  assert.equal((await at.status()).repository, "none");
  assert.equal((await at.status()).refused.commit.text, "This folder is not a git repository yet.");
  at.write("README.md", "hello\n");
  at.write("src/main.js", "1\n");
  at.write("node_modules/a/index.js", "12345\n");
  at.write("node_modules/a/node_modules/b/index.js", "1\n");
  at.write("web/node_modules/c.js", "1\n");
  at.write("dist/app.js", "1\n");
  at.write("target/debug/x", "1\n");
  at.write(".env", "TOKEN=synthetic\n");
  at.write(".env.example", "TOKEN=\n");
  at.write("keys/server.pem", "synthetic\n");
  at.write(".gitignore", "target/\n");
  const look = await at.look();
  assert.deepEqual(look, {
    ...{ repository: "none", files: 10, bytes: 61, most: 50_000 },
    folders: [
      { name: "node_modules", files: 3, bytes: 10 },
      { name: "dist", files: 1, bytes: 2 },
    ],
    secrets: [".env", "keys/server.pem"],
    ...{ name: NAME, email: EMAIL },
  });
  assert.equal(at.has(".git"), false);
  const home = "LEMON makes no repository of the home folder.";
  await at.client.rpc("app.open", { root: process.env.HOME, change: "home" });
  await assert.rejects(at.look(process.env.HOME), said(home));
  await assert.rejects(
    at.look(join(at.repo, "src")),
    said("This project is not in LEMON any more."),
  );
});

test("git.init commits a folder as it stands, without what is ignored", async (t) => {
  const at = await gitHost(t);
  at.write("README.md", "hello\n");
  at.write("node_modules/a/index.js", "1\n");
  at.write("keys/server.pem", "synthetic\n");
  at.write(".env", "TOKEN=synthetic\n");
  at.write(".gitignore", "*.log");
  at.write("run.log", "x\n");
  // A repository of its own is no file of this one.
  at.gitIn(at.dir, "init", "-q", join(at.repo, "vendor/lib"));
  at.write("vendor/lib/x.txt", "x\n");
  // The host looks at the project already, and knows it as a folder without git.
  let writes = 0;
  const isSeen = async () => {
    at.write("seen.log", `${++writes}\n`);
    return (await at.events()).some((event) => event.kind === "edit");
  };
  await waitFor(isSeen, { interval: 1_500, label: "the look at the folder" });
  const ignore = ["node_modules", ".env", "keys/server.pem"];
  const press = () => at.init(ignore, { change: "make" });
  const made = await press();
  assert.deepEqual(made, { commit: at.head(), branch: "main", files: 2 });
  assert.deepEqual(await press(), made);
  assert.equal(at.git("rev-list", "--count", "HEAD"), "1");
  assert.deepEqual(at.filesOf(), ["A .gitignore", "A README.md"]);
  assert.equal(at.read(".gitignore"), "*.log\nnode_modules\n.env\n/keys/server.pem\n");
  assert.equal(at.git("log", "-1", "--format=%s|%an"), `Initial commit|${NAME}`);
  assert.equal(at.git("status", "--porcelain"), "?? vendor/");
  await assert.rejects(at.init(), said("This folder is a repository with a commit already."));
  await assert.rejects(at.look(), said("This folder is a repository with a commit already."));

  // The project was on screen all the time: a later commit is told without a new host.
  at.write("later.txt", "x\n");
  at.git("add", "later.txt");
  at.git("commit", "-q", "-m", "Later");
  await waitFor(
    async () => (await at.events()).some((e) => e.kind === "commit" && /Later/.test(e.text.text)),
    { label: "the commit of the terminal" },
  );
});

test("git.init makes a repository of an empty folder, and the first commit of one without any", async (t) => {
  const at = await gitHost(t, { named: false });
  const missing = "git has no name or no e-mail for a commit here. Give both.";
  await assert.rejects(at.init(), said(missing));
  assert.equal(at.has(".git"), false);
  const made = await at.init([], { name: "Han", email: "h@example.invalid" });
  assert.deepEqual([made.branch, made.files, at.head()], ["main", 0, made.commit]);
  assert.equal(at.git("config", "--local", "user.email"), "h@example.invalid");

  const other = await gitHost(t);
  other.git("init", "-q", "-b", "trunk");
  other.write("a.txt", "a\n");
  other.write("node_modules/x.js", "x\n");
  // Staged by the person before they knew: it is ignored now.
  other.git("add", "-A");
  assert.equal((await other.look()).repository, "empty");
  assert.equal((await other.status()).repository, "empty");
  // What fails leaves the folder as it was.
  other.hook("pre-commit", "echo no >&2; exit 1");
  const before = other.git("status", "--porcelain");
  await assert.rejects(
    other.init(["node_modules"]),
    said("A hook of this repository stopped the commit:\nno"),
  );
  assert.equal(other.has(".gitignore"), false);
  assert.equal(other.git("status", "--porcelain"), before);
  rmSync(join(other.repo, ".git/hooks/pre-commit"));
  assert.equal((await other.init(["node_modules"])).branch, "trunk");
  assert.deepEqual(other.filesOf(), ["A .gitignore", "A a.txt"]);
  assert.equal(other.git("status", "--porcelain"), "");
});

test("a folder with more than 50,000 files to commit is refused until some are ignored", async (t) => {
  const at = await gitHost(t);
  for (let folder = 0; folder < 51; folder++) {
    const path = join(at.repo, "data", String(folder));
    mkdirSync(path, { recursive: true });
    for (let file = 0; file < 1_000; file++) writeFileSync(join(path, String(file)), "");
  }
  assert.equal((await at.look()).files, 51_000);
  await assert.rejects(
    at.init(),
    said(
      "The first commit would take more than 50,000 files. Ignore the folders that need no commit.",
    ),
  );
  assert.equal(at.has(".git"), false);
  assert.equal((await at.init(["data"])).files, 1);
});

test("a commit and a push are the person's while an agent runs a command", async (t) => {
  const at = await gitHost(t, { files: FILES });
  at.remote();
  const conversation = "c7ec0001-0000-4000-8000-000000000009";
  const call = calledNow(at.root, conversation, at.repo);
  await at.client.rpc("call.open", { call });
  const use = { tool_name: "Bash", tool_input: { command: "npm run dev" }, tool_use_id: "u1" };
  const tell = (name, more, options) =>
    record(at.root, hook(conversation, name, at.repo, more), options);
  await tell("SessionStart", { source: "startup" });
  await tell("UserPromptSubmit", { prompt: "Go on" });
  await tell("PreToolUse", use, { phase: "pre" });
  await waitFor(async () => (await at.events()).some((e) => e.kind === "prompt"), { label: "it" });
  at.write("src/a.txt", "changed\n");
  await at.commit("Don't guess", ["src/a.txt"]);
  await at.push();
  await tell("PostToolUse", { ...use, tool_response: { stdout: "done" } });
  const ran = (e) => e.kind === "run" && /npm run dev/.test(e.text.text);
  const events = await waitFor(
    async () => {
      const events = await at.events();
      return events.some(ran) && events;
    },
    { label: "the command of the agent" },
  );
  const own = events.filter((e) => !ran(e) && ["commit", "run"].includes(e.kind));
  assert.deepEqual(own.map((e) => [e.actor, e.call, e.kind]).sort(), [
    ["person", null, "commit"],
    ["person", null, "run"],
    ["person", null, "run"],
  ]);
  const texts = own.filter((e) => e.kind === "run").map((e) => e.text.text);
  assert.ok(
    texts.some((text) => text.includes("git push origin main")),
    texts.join("; "),
  );
});

test("the check command of a project is the one of the person, else the one LEMON finds", async (t) => {
  const agents = standInAgents();
  const at = await gitHost(t, {
    files: { ...FILES, "package.json": JSON.stringify({ scripts: { test: "node --test" } }) },
    env: agents.env,
  });
  at.clean.dir(agents.dir);
  const { client, project } = at;
  const known = async () => (await client.rpc("app.state", {})).projects[0].checks;
  const asked = () => client.rpc("check.command", { project });
  assert.deepEqual(await known(), { set: null, found: "npm test" });
  const { seq } = await client.rpc("app.state", {});
  assert.deepEqual(await at.checks("  git --version "), {
    set: "git --version",
    found: "npm test",
  });
  const changed = await client.rpc("app.state", { after: seq });
  assert.deepEqual(changed.projects[0].checks, { set: "git --version", found: "npm test" });
  assert.deepEqual(await asked(), { command: "git --version", whole: true });

  const { event } = await client.rpc("check.run", { project, change: "run" });
  const ended = await waitFor(
    async () => (await at.events()).find((e) => e.id === event && e.until !== null),
    { label: "the check" },
  );
  assert.match(ended.text.text, /git --version/);

  agents.scenario("codex", [
    { expect: "user" },
    { write: { path: "src/new.txt", text: "new\n" } },
    { result: "Done." },
  ]);
  const start = (command, more) =>
    client.rpc("coderun.start", {
      ...{ workspace: project, title: command, task: "Add a file", agents: [{ tool: "codex" }] },
      ...{ command, ...more },
    });
  const { id: run } = await start("copy");
  const shown = await runIs(client, run, "verified");
  assert.equal(shown.verify, "git --version");
  assert.match(shown.verification.command ?? shown.verify, /git --version/);

  const long = "Give the check command on one line, at most 2,000 characters.";
  for (const command of ["a\nb", "x".repeat(2_001)])
    await assert.rejects(at.checks(command), said(long));
  assert.deepEqual(await at.checks(" "), { set: null, found: "npm test" });
  assert.deepEqual(await asked(), { command: "npm test", whole: true });
});
