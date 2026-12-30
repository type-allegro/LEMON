// What the window does with the files of a project, asked by a paired computer (docs/inside.md section 9.3,
// docs/remote.md section 3): two real hosts that are paired on loopback, each with a clone. All of it
// happens on the computer that is asked. Synthetic data only; no model and no network.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { RemoteClient } from "../remote/client.mjs";
import { pairRoots } from "../remote/tools.mjs";
import { gitHost } from "./git.mjs";
import {
  appHost,
  atEnd,
  attachWindow,
  calledNow,
  ensureHost,
  startHook,
  waitFor,
} from "./support.mjs";

ensureHost();

const FILES = { "src/a.txt": "a\n", "src/b.txt": "b\n" };
const PERSON = { name: "Far Person", email: "far@example.invalid" };
const BEAT = { visible: true, focused: false, project: null };
/** The one of a test inside a test: `node --test` would run nothing in a host that has it. */
const PLAIN = { NODE_TEST_CONTEXT: undefined, FORCE_COLOR: undefined, NO_COLOR: undefined };
/** A module that is wrong, and the test that says so. */
const WRONG = {
  "package.json": JSON.stringify({ type: "module" }),
  "src/total.mjs": "export const total = (list) => list.reduce((sum, one) => sum + one, 1);\n",
  "test/total.test.mjs": [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'import { total } from "../src/total.mjs";',
    'test("adds the amounts", () => assert.equal(total([2, 3]), 5));',
    "",
  ].join("\n"),
};

/** What an answer or a refusal says, to compare the one over the link with the one here. */
const said = (promise) =>
  promise.then(
    (value) => ({ value }),
    ({ message, kind, data }) => ({ message, kind, code: data?.coded?.code ?? null }),
  );

/**
 * The project of `gitHost` on the computer `desktop`, and the computer `laptop` with a clone of it. `far`
 * asks the host of desktop for the project over the link, `here` as the window of desktop does.
 */
async function computers(t, options) {
  const at = await gitHost(t, options);
  const { dir, clean, project } = at;
  const root = join(dir, "laptop");
  const clone = join(dir, "clone");
  at.gitIn(dir, "clone", "-q", at.repo, clone);
  const env = { GIT_CONFIG_GLOBAL: at.config, GIT_CONFIG_NOSYSTEM: "1" };
  const laptop = await appHost(t, { root, clean, env });
  await attachWindow(t, root);
  const opened = await laptop.client.rpc("app.open", { root: clone, change: "open" });
  await pairRoots(dir, { hostRoot: at.root, clientRoot: root });
  at.laptop = { root, clone, project: opened.project };
  at.connect = async () => {
    const link = new RemoteClient(root, { host: "desktop" });
    atEnd(t, () => link.close());
    assert.equal((await link.rpc("hello")).remote, true);
    return link;
  };
  at.link = await at.connect();
  const own = new RemoteClient(at.root);
  atEnd(t, () => own.close());
  at.far = (method, params) => at.link.rpc(method, { project, ...params });
  at.here = (method, params) => own.rpc(method, { project, ...params });
  /** A request says the same on both ways, whether it is answered or refused. */
  at.same = async (method, params) => {
    const [there, here] = [await said(at.far(method, params)), await said(at.here(method, params))];
    assert.deepEqual(there, here, method);
    return there;
  };
  at.event = async (id) => (await at.events()).find((event) => event.id === id);
  at.ended = (id) =>
    waitFor(
      async () => {
        const event = await at.event(id);
        return event?.until ? event : null;
      },
      { label: "the end of the check", timeout: 30_000 },
    );
  return at;
}

test("a commit that a paired computer asks for is made here, once, in the name that it gives", async (t) => {
  const at = await computers(t, { files: FILES, named: false });
  const before = at.head();
  at.write("src/a.txt", "changed\n");
  at.write("src/b.txt", "stays\n");
  const { value: status } = await at.same("git.status", {});
  assert.deepEqual([status.name, status.email], [null, null]);
  assert.deepEqual(
    status.files.map(({ path, status }) => [path, status]),
    [
      ["src/a.txt", "modified"],
      ["src/b.txt", "modified"],
    ],
  );
  const commit = { message: "Change a", files: ["src/a.txt"], change: "press" };
  const nameless = await at.same("git.commit", { ...commit, change: "nameless" });
  assert.match(nameless.code, /^git\.refused\./);
  assert.equal(at.head(), before);

  const made = await at.far("git.commit", { ...commit, ...PERSON });
  assert.equal(made.commit, at.head());
  assert.equal(
    at.git("log", "-1", "--format=%an <%ae>|%s"),
    `${PERSON.name} <${PERSON.email}>|Change a`,
  );
  assert.deepEqual(at.filesOf(), ["M src/a.txt"]);
  // The same press again, over the link and in the window here: one commit.
  assert.deepEqual(await at.far("git.commit", { ...commit, ...PERSON }), made);
  assert.deepEqual(await at.here("git.commit", { ...commit, ...PERSON }), made);
  assert.equal(at.git("rev-list", "--count", "HEAD"), "2");
  assert.equal(at.gitIn(at.laptop.clone, "rev-parse", "HEAD"), before, "the clone there stays");
  assert.equal(at.gitIn(at.laptop.clone, "status", "--porcelain"), "");
});

test("every request over the link is checked as one of the window here", async (t) => {
  const at = await computers(t, { files: FILES });
  const before = at.untouched();
  const other = { project: at.laptop.project };
  const outside = "../clone/src/a.txt";
  const wrong = [
    ["git.status", other, "not_found"],
    ["git.status", { files: [outside] }, "invalid"],
    ["git.commit", { message: "x", files: [outside], change: "c1" }, "invalid"],
    ["git.commit", { ...other, message: "x", files: ["src/a.txt"], change: "c2" }, "not_found"],
    ["git.push", { change: "c3" }, "conflict"],
    ["git.push", { ...other, change: "c4" }, "not_found"],
    ["git.push", { change: "a b" }, "invalid"],
    ["git.pull", { ...other, change: "c5" }, "not_found"],
    ["git.fetch", { ...other, change: "c6" }, "not_found"],
    ["git.branches", other, "not_found"],
    ["branch.preview", { branch: "--all" }, null],
    ["branch.preview", { ...other, branch: "main" }, "not_found"],
    ["branch.apply", { branch: "none", digest: "0", change: "c7" }, null],
    ["branch.at", { preview: "none", digest: "0", change: "c8" }, null],
    ["check.command", { path: outside }, "invalid"],
    ["check.command", other, "not_found"],
    ["check.failed", { path: outside }, "invalid"],
    ["check.run", { path: outside, change: "c9" }, "invalid"],
    ["check.run", { ...other, change: "c10" }, "not_found"],
    ["app.checks", { ...other, command: "npm test", change: "c11" }, "not_found"],
    ["app.checks", { command: "npm test\nnpm test", change: "c12" }, "invalid"],
    ["file.write", { path: outside, text: "x", was: "0", change: "c13" }, "invalid"],
    [
      "file.write",
      { ...other, path: "src/a.txt", text: "x", was: "0", change: "c14" },
      "not_found",
    ],
  ];
  for (const [method, params, kind] of wrong) {
    // A remote channel answers 20 requests per second (docs/remote.md section 3).
    await delay(50);
    const answer = await at.same(method, params);
    assert.ok(!("value" in answer), `${method} ${JSON.stringify(params)} was not refused`);
    assert.notEqual(answer.kind, "unsupported", method);
    if (kind) assert.equal(answer.kind, kind, `${method} ${JSON.stringify(params)}`);
  }
  assert.deepEqual(at.untouched(), before);
  assert.equal(at.gitIn(at.laptop.clone, "status", "--porcelain"), "");
});

test("a push, a fetch and a pull over the link are between this repository and its remote", async (t) => {
  const at = await computers(t, { files: FILES });
  const origin = at.remote();
  const pushed = await at.far("git.push", { change: "send" });
  assert.deepEqual(pushed, { remote: "origin", branch: "main", commits: 1 });
  assert.equal(origin.head(), at.head());

  at.other(origin, "theirs.txt");
  at.write("mine.txt", "mine\n");
  await at.far("git.commit", { message: "Mine", files: ["mine.txt"], change: "mine" });
  assert.deepEqual(await at.far("git.push", { change: "send" }), pushed, "the same press again");
  assert.notEqual(origin.head(), at.head(), "it pushed nothing more");
  const refused = await at.same("git.push", { change: "newer" });
  assert.match(refused.message, /has commits that this folder does not have/);

  const { fetched, changed } = await at.far("git.fetch", { change: "ask" });
  assert.ok(fetched > 0);
  assert.equal(changed, 1);
  const { value: list } = await at.same("git.branches", {});
  assert.deepEqual(
    list.branches.map(({ name, ahead, behind }) => [name, ahead, behind]),
    [["origin/main", 1, 1]],
  );

  const pulled = await at.far("git.pull", { change: "bring" });
  assert.deepEqual([pulled.how, pulled.into, pulled.commits], ["merge", "main", 1]);
  assert.equal(at.read("theirs.txt"), "theirs\n");
  const merged = at.head();
  assert.deepEqual(await at.far("git.pull", { change: "bring" }), pulled);
  assert.equal(at.head(), merged);
  assert.equal((await at.far("git.push", { change: "again" })).commits, 2);
  assert.equal(origin.head(), merged);
});

test("a branch here is looked at and applied over the link", async (t) => {
  const at = await computers(t, { files: FILES });
  const topic = at.branch("topic", { "src/a.txt": "topic\n" });
  const { value: list } = await at.same("git.branches", {});
  assert.deepEqual(
    list.branches.map(({ name, commit }) => [name, commit]),
    [["topic", topic]],
  );
  const before = at.untouched();
  const { value: seen } = await at.same("branch.preview", { branch: "topic" });
  assert.deepEqual([seen.how, seen.conflicts, seen.refused], ["forward", [], null]);
  assert.deepEqual(at.untouched(), before, "a preview changes nothing");

  // It moved since the preview, so that one does not count any more.
  const next = at.branch("topic", { "src/b.txt": "topic too\n" });
  const apply = { branch: "topic", digest: seen.digest };
  const stale = await at.same("branch.apply", { ...apply, change: "early" });
  assert.equal(stale.code, "branch.refused.moved");
  assert.deepEqual(at.untouched().files, before.files);

  const { digest } = await at.far("branch.preview", { branch: "topic" });
  const applied = await at.far("branch.apply", { ...apply, digest, change: "bring" });
  assert.deepEqual([applied.how, applied.commit, at.head()], ["forward", next, next]);
  assert.equal(at.read("src/b.txt"), "topic too\n");
  assert.deepEqual(await at.far("branch.apply", { ...apply, digest, change: "bring" }), applied);
});

test("a file is saved over the link while it is what was read, and an earlier moment becomes a branch", async (t) => {
  const at = await computers(t, { files: FILES });
  const path = "src/a.txt";
  const hashOf = async () =>
    (await at.link.rpc("journal.file", { workspace: at.project, path })).hash;
  const was = await hashOf();
  const moment = Date.now();
  await delay(5);
  const save = { path, text: "saved from there\n", was, change: "save" };
  const saved = await at.far("file.write", save);
  assert.deepEqual(saved, { hash: await hashOf(), size: save.text.length });
  assert.equal(at.read(path), save.text);
  assert.deepEqual(await at.far("file.write", save), saved, "the same press again");
  const stale = await at.same("file.write", { ...save, text: "older\n", change: "late" });
  assert.deepEqual([stale.kind, stale.code], ["stale", "file.refused.changed"]);
  const git = await at.same("file.write", { ...save, path: ".git/config", change: "git" });
  assert.equal(git.code, "file.refused.git");
  assert.equal(at.read(path), save.text);

  const preview = await at.link.rpc("revert.preview", {
    workspace: at.project,
    target: { kind: "files", scope: { since: moment + 1 }, paths: [path], tree: "" },
  });
  assert.equal(preview.ok, true, JSON.stringify(preview.refusal));
  const before = at.untouched();
  const from = { preview: preview.id, digest: preview.digest, change: "from-there" };
  const made = await at.far("branch.at", from);
  assert.match(made.branch, /^lemon\/\d{4}-\d\d-\d\d-\d{4}$/);
  assert.equal(at.git("show", `${made.branch}:${path}`), "a", "as it was at that moment");
  assert.deepEqual(await at.far("branch.at", from), made);
  assert.equal(
    at.git("for-each-ref", "--format=%(refname)", "refs/heads/lemon"),
    `refs/heads/${made.branch}`,
  );
  const { refs, ...after } = at.untouched();
  assert.notEqual(refs, before.refs);
  assert.deepEqual({ ...after, refs: before.refs }, before, "the folder stays");
});

test("the checks of a project are set, run and stopped over the link, and are in its events here", async (t) => {
  const at = await computers(t, { files: WRONG, env: PLAIN });
  const command = "node --test --test-reporter=spec";
  const set = await at.far("app.checks", { command, change: "set" });
  assert.equal(set.set, command);
  const { projects } = await at.client.rpc("app.state", {});
  assert.deepEqual(projects.find(({ id }) => id === at.project).checks, set);
  assert.deepEqual((await at.same("check.command", {})).value, { command, whole: true });

  const run = await at.far("check.run", { change: "run" });
  assert.deepEqual(await at.far("check.run", { change: "run" }), run, "the same press again");
  const ended = await at.ended(run.event);
  assert.equal(ended.actor, "person");
  assert.equal((await at.events()).filter(({ actor }) => actor === "person").length, 1);
  const { value: failed } = await at.same("check.failed", { path: "src/total.mjs" });
  assert.equal(failed.event, run.event);
  assert.deepEqual(
    failed.tests.map(({ path, title }) => [path, title]),
    [["test/total.test.mjs", "adds the amounts"]],
  );

  writeFileSync(join(at.repo, "stay.mjs"), "setInterval(() => {}, 1000);\n");
  await at.far("app.checks", { command: "node stay.mjs", change: "stay" });
  const began = performance.now();
  const { event } = await at.far("check.run", { change: "long" });
  // It runs by itself: the link is free for the next request at once.
  assert.equal(
    (await at.link.rpc("app.events", { project: at.project })).events.at(-1).until,
    null,
  );
  assert.ok(performance.now() - began < 5_000);
  const second = await at.same("check.run", { change: "second" });
  assert.equal(second.code, "check.refused.running");
  assert.deepEqual(await at.link.rpc("check.stop", { event, change: "stop" }), {});
  assert.ok((await at.ended(event)).until > 0);
});

test("a long push holds the requests of that computer alone, and its window keeps its place", async (t) => {
  const at = await computers(t, { files: FILES });
  const origin = at.remote();
  // Longer than a window may be silent (docs/desktop.md section 3.2).
  at.hook("pre-push", "echo x >> .git/ran; sleep 6");
  const call = calledNow(at.root, "one", at.repo, { agent: "codex" });
  await at.client.rpc("call.open", { call });
  // The person sits at the other computer: only the window there can answer a request.
  await at.window.set({ visible: false });
  await at.link.rpc("app.attach", { pid: 1, version: "0.0.0", visible: true });
  const order = [];
  const asked = (name, promise) => promise.then((answer) => (order.push(name), answer));
  const push = asked("push", at.far("git.push", { change: "send" }));
  await waitFor(() => at.has(".git/ran"), { label: "the hook of the push" });
  const behind = asked("beat", at.link.rpc("app.beat", BEAT));
  const hook = startHook(at.root, "codex", {
    ...{ hook_event_name: "PermissionRequest", session_id: "one", turn_id: "turn-1", cwd: at.repo },
    ...{ tool_name: "Bash", tool_input: { command: "npm publish" } },
  });
  const status = await asked("here", at.here("git.status", {}));
  assert.equal(status.branch, "main");
  assert.deepEqual(await push, { remote: "origin", branch: "main", commits: 1 });
  assert.equal(origin.head(), at.head());
  await behind;
  assert.deepEqual(order, ["here", "push", "beat"]);

  const { requests } = await at.link.rpc("app.state", {});
  const open = requests.find(({ state }) => state === "open");
  assert.ok(open, "the request waited for the window there");
  const decision = { approval: open.id, decision: "allow", change: "allow" };
  await at.link.rpc("approval.decide", decision);
  assert.equal((await hook.done).json.hookSpecificOutput.decision.behavior, "allow");
});

test("a push whose link was cut goes on here, and the same press again gets its answer", async (t) => {
  const at = await computers(t, { files: FILES });
  const origin = at.remote();
  at.hook("pre-push", "echo x >> .git/ran; sleep 6");
  const cut = said(at.far("git.push", { change: "send" }));
  await waitFor(() => at.has(".git/ran"), { label: "the hook of the push" });
  await at.link.kill();
  assert.ok(!("value" in (await cut)));
  // The window sends such a write again when the computer is back (docs/remote.md section 4).
  at.link = await at.connect();
  const pushed = await at.far("git.push", { change: "send" });
  assert.deepEqual(pushed, { remote: "origin", branch: "main", commits: 1 });
  assert.equal(origin.head(), at.head());
  assert.equal(at.read(".git/ran"), "x\n", "it was pushed once");
});
