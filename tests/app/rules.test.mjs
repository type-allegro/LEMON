// Rules for all projects, rules the person makes by hand, and how often each was used (docs/inside.md
// section 6, docs/desktop.md section 7.9, docs/extension.md section 8.4). The host and the hook are the
// real programs; the agents are this test and the stand-in agents of LEMON's own work. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { standInAgents } from "../ext/support/standin.mjs";
import { refusalOf } from "./record.mjs";
import {
  appHost,
  attachWindow,
  calledNow,
  cleanup,
  ensureHost,
  makeRepo,
  scratch,
  startHook,
  waitFor,
} from "./support.mjs";

ensureHost();

/** A hook that waits though a rule answers would keep a test for a day. */
const LIMIT = { timeout: 120_000 };
const CLAUDE = "claude-code";
const AGENTS = [CLAUDE, "codex", "cursor"];
const ALL = "*";

/** A command as each agent asks for it. */
const command = (line) => ({
  tool_name: "Bash",
  tool_input: { command: line, description: "Synthetic" },
});
/** A new file as Claude Code and Codex ask for it. */
const file = {
  [CLAUDE]: (repo, path) => ({
    tool_name: "Write",
    tool_input: { file_path: join(repo, path), content: "new\n" },
  }),
  codex: (repo, path) => ({
    tool_name: "apply_patch",
    tool_input: { command: `*** Begin Patch\n*** Add File: ${path}\n+new\n*** End Patch\n` },
  }),
};

/** A rule without what every one has of its own. */
const short = ({ workspace, agent, toolName, match, session, risk }) => ({
  ...{ workspace, agent, toolName, match, session, risk },
});

/** A window and its host, with two projects in each of which every agent called LEMON. */
async function desk(t) {
  const clean = cleanup(t);
  const agents = standInAgents();
  clean.dir(agents.dir);
  const home = clean.dir(scratch("home"));
  const gitconfig = join(home, "gitconfig");
  writeFileSync(gitconfig, "");
  const env = { ...agents.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" };
  let host = await appHost(t, { env, clean });
  const { root } = host;
  let window = await attachWindow(t, root);
  const own = {
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: undefined,
    CLAUDE_CONFIG_DIR: undefined,
  };
  const at = { root, agents, clean };
  const rpc = (method, params) => window.client.rpc(method, params);
  at.rpc = rpc;
  at.refused = (method, params) => refusalOf(window.client, method, params);

  /** A project whose conversations called LEMON. */
  at.project = async (files = { "src/a.txt": "one\n", "docs/guide.md": "# Guide\n" }) => {
    const { dir, repo } = makeRepo(files);
    clean.dir(dir);
    const conversation = randomUUID();
    let id;
    for (const agent of AGENTS) {
      const call = calledNow(root, conversation, repo, { agent });
      id = (await host.client.rpc("call.open", { call })).project.id;
    }
    return { id, repo, conversation };
  };

  /** Runs the hook of an agent, which waits for as long as nobody answers. */
  const hook = (agent, { repo, conversation }, payload) => {
    const cursor = agent === "cursor";
    const started = startHook(
      root,
      agent,
      {
        hook_event_name: cursor ? "beforeShellExecution" : "PermissionRequest",
        ...(cursor
          ? { command: payload.tool_input.command, sandbox: false, conversation_id: conversation }
          : payload),
        ...{ cwd: repo, session_id: conversation, transcript_path: null },
      },
      { env: own },
    );
    t.after(() => started.child.kill("SIGKILL"));
    return started;
  };
  at.hook = hook;
  const approvals = async (project) =>
    (await rpc("approval.list", { workspace: project.id })).approvals;
  at.waiting = async (project) => (await approvals(project)).find((one) => one.state === "pending");

  /** What the hook of a request ends with: the rule that allowed it, or `null` when the person is asked. */
  at.answeredBy = async (agent, project, payload, decision = "deny") => {
    const before = new Set((await approvals(project)).map(({ id }) => id));
    const { done } = hook(agent, project, payload);
    let over = null;
    void done.then((end) => (over = end));
    let open;
    await waitFor(async () => over !== null || (open = await at.waiting(project)) !== undefined, {
      ...{ interval: 20, timeout: 30_000, label: "a request or the end of its hook" },
    });
    if (open) {
      await rpc("approval.decide", { approval: open.id, decision, change: randomUUID() });
      await done;
      return null;
    }
    const { code, stderr, json } = await done;
    assert.deepEqual([code, stderr], [0, ""]);
    const request = (await approvals(project)).find(({ id }) => !before.has(id));
    assert.equal(request?.decidedBy, "rule", "the record says that a rule allowed it");
    assert.equal(json.hookSpecificOutput.decision.behavior, "allow");
    return request.rule;
  };

  /** `Always` for a request, with the scope the person chose. Answers the rule it made. */
  at.always = async (agent, project, payload, scope) => {
    const { done } = hook(agent, project, payload);
    const open = await waitFor(() => at.waiting(project), { label: "the request" });
    const { requests } = await rpc("app.state", { project: project.id });
    const [offer] = requests.find(({ id }) => id === open.id).offers;
    const rules = await at.rules(project.id);
    await rpc("approval.decide", {
      ...{ approval: open.id, decision: "allowAlways", change: randomUUID() },
      rule: { ...offer.rule, ...scope },
    });
    assert.equal((await done).json.hookSpecificOutput.decision.behavior, "allow");
    const known = new Set(rules.map(({ id }) => id));
    const made = (await at.rules(project.id)).filter(({ id }) => !known.has(id));
    assert.equal(made.length, 1, "one rule");
    return made[0];
  };

  at.rules = async (workspace) => (await rpc("approval.rules", { workspace })).rules;
  /** How often a rule was used, and when last. */
  at.use = async (workspace, id) => {
    const { used, last } = (await at.rules(workspace)).find((rule) => rule.id === id);
    return { used, last };
  };
  at.add = async (project, what, change = randomUUID()) =>
    (await rpc("rule.add", { project, what, change })).rules;
  at.remove = (rule) => rpc("approval.removeRule", { rule: rule.id, change: randomUUID() });

  /**
   * Work that is started in the app: the stand-in agent asks for one thing and does it. Answers the
   * rule that allowed it, or `null` when the person is asked.
   */
  at.works = async (agent, project, steps) => {
    const before = new Set((await approvals(project)).map(({ id }) => id));
    agents.scenario(agent === CLAUDE ? "claude" : agent, [
      ...[{ expect: "user" }, ...steps, { result: "Done." }],
    ]);
    const { session } = await rpc("session.start", {
      ...{ workspace: project.id, tool: agent, mode: "direct", prompt: "Do it." },
      ...{ tools: { edit: "ask", bash: "ask", web: "ask" }, change: randomUUID() },
    });
    const request = await waitFor(
      async () => (await approvals(project)).find(({ id }) => !before.has(id)),
      { timeout: 30_000, label: "the request of the work" },
    );
    if (request.state === "pending")
      await rpc("approval.decide", {
        ...{ approval: request.id, decision: "deny", change: randomUUID() },
      });
    await rpc("session.stop", { session, change: randomUUID() });
    if (request.decidedBy !== "rule") return null;
    assert.equal(request.state, "approved");
    return request.rule;
  };

  /** The next host of the same data folder, with its window. */
  at.next = async () => {
    window.hang();
    const gone = once(host.process, "exit");
    host.process.kill("SIGKILL");
    await gone;
    host = await appHost(t, { root, env, clean });
    window = await attachWindow(t, root);
  };
  return at;
}

const runs = (line) => [{ approve: { tool: "Bash", input: { command: line } } }, { run: line }];

// ---- all projects ----------------------------------------------------------------------------------

test(
  "a rule for all projects answers in a second project, one for its project alone does not",
  LIMIT,
  async (t) => {
    const at = await desk(t);
    const [one, two] = [await at.project(), await at.project()];
    const rule = await at.always(CLAUDE, one, command("npm run lint"), { everywhere: true });
    assert.deepEqual(short(rule), {
      ...{ workspace: ALL, agent: ALL, toolName: "Bash", match: { commandPrefix: ["npm", "run"] } },
      ...{ session: null, risk: [] },
    });
    for (const agent of [CLAUDE, "codex"]) {
      assert.equal(await at.answeredBy(agent, two, command("npm run build")), rule.id, agent);
      assert.equal(await at.answeredBy(agent, one, command("cd src && npm run build")), rule.id);
      assert.equal(await at.answeredBy(agent, two, command("npm run a && npm run b")), null);
      assert.equal(await at.works(agent, two, runs("npm run test")), rule.id, agent);
    }

    const own = await at.always(CLAUDE, one, command("touch made.txt"), {});
    assert.equal(own.workspace, one.id);
    assert.equal(await at.answeredBy(CLAUDE, one, command("touch other.txt")), own.id);
    assert.equal(await at.answeredBy(CLAUDE, two, command("touch other.txt")), null);
    assert.equal(await at.works(CLAUDE, one, runs("touch more.txt")), own.id);
    assert.equal(await at.works(CLAUDE, two, runs("touch more.txt")), null);
  },
);

test("the rules of the project answer before those of all projects", LIMIT, async (t) => {
  const at = await desk(t);
  const [one, two] = [await at.project(), await at.project()];
  const [everywhere] = await at.add(null, { command: "touch" });
  const [own] = await at.add(one.id, { command: "touch" });
  assert.equal(await at.answeredBy(CLAUDE, one, command("touch a.txt")), own.id);
  assert.equal(await at.answeredBy(CLAUDE, two, command("touch a.txt")), everywhere.id);
});

test("a rule for all projects asks for a risk it was not made for", LIMIT, async (t) => {
  const at = await desk(t);
  const [one, two] = [await at.project(), await at.project()];
  const push = command("git push origin main");
  const rule = await at.always(CLAUDE, one, push, { everywhere: true });
  assert.deepEqual(rule.risk, ["network"]);
  assert.equal(await at.answeredBy(CLAUDE, two, push), rule.id);
  const force = "git push --force origin main";
  for (const agent of [CLAUDE, "codex"])
    assert.equal(await at.answeredBy(agent, two, command(force)), null, agent);
  assert.equal(await at.works(CLAUDE, two, runs(force)), null);
  // The card names the rule that would have covered it.
  const { done } = at.hook(CLAUDE, two, command(force));
  const open = await waitFor(() => at.waiting(two), { label: "the request" });
  const { requests } = await at.rpc("app.state", { project: two.id });
  const card = requests.find(({ id }) => id === open.id);
  assert.equal(card.detail.rule.code, "ask.rule.risk");
  await at.rpc("approval.decide", { approval: open.id, decision: "deny", change: randomUUID() });
  await done;
});

test("only a rule that the request offers is kept for all projects", LIMIT, async (t) => {
  const at = await desk(t);
  const one = await at.project();
  const { done } = at.hook(CLAUDE, one, command("touch a.txt"));
  const { id } = await waitFor(() => at.waiting(one), { label: "the request" });
  const offered = {
    match: { commandPrefix: ["touch"] },
    ...{ agent: ALL, session: null, risk: [], everywhere: true },
  };
  for (const [what, change] of [
    ["other words", { match: { commandPrefix: ["rm"] } }],
    ["every command", { match: { any: true } }],
    ["a risk the request does not have", { risk: ["force"] }],
  ]) {
    const rule = { ...offered, ...change };
    const params = { approval: id, decision: "allowAlways", rule, change: randomUUID() };
    assert.equal((await at.refused("approval.decide", params)).kind, "invalid", what);
  }
  assert.deepEqual(await at.rules(ALL), []);
  await at.rpc("approval.decide", {
    ...{ approval: id, decision: "allowAlways", rule: offered, change: randomUUID() },
  });
  await done;
  assert.equal((await at.rules(ALL)).length, 1);
});

// ---- how often a rule was used ---------------------------------------------------------------------

test("the list says how often each rule was used and when last", LIMIT, async (t) => {
  const at = await desk(t);
  const [one, two] = [await at.project(), await at.project()];
  const [own] = await at.add(one.id, { command: "touch" });
  const [all] = await at.add(null, { command: "npm run" });
  const never = { used: 0, last: null };
  for (const rule of await at.rules(one.id))
    assert.deepEqual({ used: rule.used, last: rule.last }, never, rule.id);

  const begun = Date.now();
  assert.equal(await at.answeredBy(CLAUDE, one, command("touch a.txt")), own.id);
  const first = await at.use(one.id, own.id);
  assert.equal(first.used, 1);
  assert.ok(first.last >= begun && first.last <= Date.now(), "the last time " + first.last);
  assert.deepEqual(await at.use(one.id, all.id), never, "another rule");
  assert.equal(await at.answeredBy(CLAUDE, one, command("mkdir a")), null);
  assert.deepEqual(await at.use(one.id, own.id), first, "a request that the person answered");

  // The requests of every project count for a rule of all of them.
  for (const project of [one, two, two])
    assert.equal(await at.answeredBy(CLAUDE, project, command("npm run a")), all.id);
  const third = await at.use(one.id, all.id);
  assert.equal(third.used, 3);
  assert.deepEqual(await at.use(two.id, all.id), third);

  // A rule every project has counts too.
  const reads = await at.works(CLAUDE, one, runs("ls"));
  const byDefault = (await at.rules(one.id)).find(({ id }) => id === reads);
  assert.deepEqual([byDefault.match, byDefault.used], [{ readOnly: true }, 1]);

  const before = await at.rules(one.id);
  await at.next();
  assert.deepEqual(await at.rules(one.id), before, "after a new start");
  assert.equal(await at.answeredBy(CLAUDE, one, command("touch b.txt")), own.id);
  assert.equal((await at.use(one.id, own.id)).used, 2);
});

test(
  "a command of Cursor that a rule lets pass counts, one that nobody asks about does not",
  LIMIT,
  async (t) => {
    const at = await desk(t);
    const one = await at.project();
    const push = command("git push origin main");
    const rule = await at.always(CLAUDE, one, push, { everywhere: true });
    const passes = async (payload) => {
      const { code, stderr } = await at.hook("cursor", one, payload).done;
      assert.deepEqual([code, stderr, await at.waiting(one)], [0, "", undefined]);
    };
    await passes(push);
    assert.equal((await at.use(ALL, rule.id)).used, 1);
    const plain = await at.always(CLAUDE, one, command("touch a.txt"), {});
    await passes(command("touch b.txt"));
    assert.deepEqual(await at.use(one.id, plain.id), { used: 0, last: null });
  },
);

test("the rules of all projects are listed with those of a project and alone", LIMIT, async (t) => {
  const at = await desk(t);
  const [one, two] = [await at.project(), await at.project()];
  assert.deepEqual(await at.rules(ALL), [], "no rule is made by asking");
  const [own] = await at.add(one.id, { command: "touch" });
  const all = await at.add(null, { command: "npm run" });
  assert.equal(await at.answeredBy(CLAUDE, two, command("npm run a")), all[0].id);
  const listed = await at.rules(ALL);
  assert.deepEqual(
    listed.map(({ id, workspace, used }) => [id, workspace, used]),
    [
      [all[0].id, ALL, 1],
      [all[1].id, ALL, 0],
    ],
  );
  assert.ok(listed[0].last > 0 && listed[1].last === null);
  const ids = async (workspace) => (await at.rules(workspace)).map(({ id }) => id);
  assert.deepEqual((await ids(one.id)).slice(-2), [all[0].id, all[1].id], "after its own");
  assert.ok((await ids(one.id)).includes(own.id));
  assert.ok(!(await ids(two.id)).includes(own.id));
  assert.equal((await at.refused("approval.rules", { workspace: "w-none" })).kind, "not_found");
});

test(
  "a rule of all projects is told to every window, its use to that of the project",
  LIMIT,
  async (t) => {
    const at = await desk(t);
    const [one, two] = [await at.project(), await at.project()];
    const seq = async () => (await at.rpc("journal.wait", { after: 0, timeoutMs: 0 })).seq;
    const told = async (after) => (await at.rpc("journal.wait", { after, timeoutMs: 0 })).changed;
    let before = await seq();
    const [rule] = await at.add(null, { command: "touch" });
    assert.ok((await told(before)).includes(ALL));
    before = await seq();
    assert.equal(await at.answeredBy(CLAUDE, two, command("touch a.txt")), rule.id);
    const changed = await told(before);
    assert.ok(changed.includes(two.id));
    assert.ok(!changed.includes(ALL) && !changed.includes(one.id), changed.join());
    before = await seq();
    await at.remove(rule);
    assert.ok((await told(before)).includes(ALL));
  },
);

// ---- rules by hand ---------------------------------------------------------------------------------

/** The names a tool has: Claude Code's, which Cursor's commands have too, and Codex's. */
const NAMES = { command: ["Bash", "command"], edit: ["Edit", "fileChange"] };
const made = (workspace, tool, match, risk = []) =>
  NAMES[tool].map((toolName) => ({
    ...{ workspace, agent: ALL, toolName, match, session: null, risk },
  }));
const writes = (repo, agent, path) => [
  agent === CLAUDE
    ? { approve: { tool: "Write", input: { file_path: join(repo, path), content: "new\n" } } }
    : { approve: {} },
  { write: { path, text: "new\n" } },
];

test("a rule by hand is one for each name of the tool, for every agent", LIMIT, async (t) => {
  const at = await desk(t);
  const one = await at.project();
  const plain = (rules) => rules.map(({ id: _, created: __, seq: ___, ...rule }) => rule);
  const own = { workspace: one.id, agent: "*", session: null, used: 0, last: null };
  const words = { match: { commandPrefix: ["git", "push"] }, risk: ["network"] };
  assert.deepEqual(plain(await at.add(one.id, { command: "git push" })), [
    { ...own, ...words, toolName: "Bash" },
    { ...own, ...words, toolName: "command" },
  ]);
  const files = { match: { pathGlob: "src/**" }, risk: [] };
  assert.deepEqual(plain(await at.add(null, { path: "src/" })), [
    { ...own, ...files, workspace: "*", toolName: "Edit" },
    { ...own, ...files, workspace: "*", toolName: "fileChange" },
  ]);
});

test("a rule by hand lets the same command of Cursor pass", LIMIT, async (t) => {
  const at = await desk(t);
  const [one, two] = [await at.project(), await at.project()];
  const push = command("git push origin main");
  const passes = async (project) => {
    const { code, stderr } = await at.hook("cursor", project, push).done;
    assert.deepEqual([code, stderr, await at.waiting(project)], [0, "", undefined]);
  };
  assert.equal(await at.answeredBy("cursor", one, push), null, "without a rule");
  const [own] = await at.add(one.id, { command: "git push" });
  await passes(one);
  assert.equal((await at.use(one.id, own.id)).used, 1);
  assert.equal(await at.answeredBy("cursor", two, push), null, "in another project");
  const [all] = await at.add(null, { command: "git push" });
  await passes(two);
  assert.equal((await at.use(ALL, all.id)).used, 1);
  const force = command("git push --force origin main");
  assert.equal(await at.answeredBy("cursor", one, force), null, "another risk");
});

test("a rule by hand for a command answers what begins with its words", LIMIT, async (t) => {
  const at = await desk(t);
  const [one, two] = [await at.project(), await at.project()];
  const own = await at.add(one.id, { command: "  npm  run 'build' " });
  assert.deepEqual(
    own.map(short),
    made(one.id, "command", { commandPrefix: ["npm", "run", "build"] }),
  );
  const all = await at.add(null, { command: "touch" });
  assert.deepEqual(all.map(short), made(ALL, "command", { commandPrefix: ["touch"] }));
  for (const agent of [CLAUDE, "codex"]) {
    const build = command("npm run build -- --watch");
    assert.equal(await at.answeredBy(agent, one, build), own[0].id, agent);
    assert.equal(await at.answeredBy(agent, one, command("npm run lint")), null, agent);
    assert.equal(await at.answeredBy(agent, two, build), null, agent);
    assert.equal(await at.answeredBy(agent, two, command("touch a.txt")), all[0].id, agent);
    assert.equal(await at.works(agent, two, runs("touch a.txt")), all[0].id, agent);
  }
  // Read as a request is: what stands before the program is no part of the rule.
  const [read] = await at.add(one.id, { command: "cd web && CI=1 make $TARGET" });
  assert.deepEqual(read.match, { commandPrefix: ["make", "$TARGET"] });
  const [script] = await at.add(one.id, { command: "bash scripts/build.sh" });
  assert.deepEqual(script.match, { commandPrefix: ["bash", "scripts/build.sh"] });
});

test("a rule by hand is made for the risk that its own words have", LIMIT, async (t) => {
  const at = await desk(t);
  const one = await at.project();
  const push = await at.add(one.id, { command: "git push" });
  assert.deepEqual(
    push.map(short),
    made(one.id, "command", { commandPrefix: ["git", "push"] }, ["network"]),
  );
  assert.equal(await at.answeredBy(CLAUDE, one, command("git push origin main")), push[0].id);
  assert.equal(await at.answeredBy(CLAUDE, one, command("git push --force")), null);
  const everywhere = await at.add(null, { command: "rm notes.txt" });
  assert.deepEqual(everywhere[0].risk, [], "a file of the project in every project");
  const [manifest] = await at.add(one.id, { path: "package.json" });
  assert.deepEqual(manifest.risk, ["dependencies"]);
});

test("a rule by hand for a path answers the edits there", LIMIT, async (t) => {
  const at = await desk(t);
  const [one, two] = [await at.project(), await at.project()];
  const own = await at.add(one.id, { path: "src/" });
  assert.deepEqual(own.map(short), made(one.id, "edit", { pathGlob: "src/**" }));
  const all = await at.add(null, { path: "docs/guide.md" });
  assert.deepEqual(all.map(short), made(ALL, "edit", { pathGlob: "docs/guide.md" }));
  for (const agent of [CLAUDE, "codex"]) {
    const writing = ({ repo }, path) => file[agent](repo, path);
    const below = "src/deep/new.txt";
    assert.equal(await at.answeredBy(agent, one, writing(one, below)), own[0].id, agent);
    assert.equal(await at.answeredBy(agent, one, writing(one, "srcs/new.txt")), null, agent);
    assert.equal(await at.answeredBy(agent, two, writing(two, below)), null, agent);
    for (const project of [one, two]) {
      const guide = await at.answeredBy(agent, project, writing(project, "docs/guide.md"));
      assert.equal(guide, all[0].id, agent);
    }
    assert.equal(await at.answeredBy(agent, two, writing(two, "docs/other.md")), null, agent);
    const work = writes(one.repo, agent, "src/made-" + agent + ".txt");
    assert.equal(await at.works(agent, one, work), own[0].id, agent);
  }
  const globs = [];
  for (const [project, path] of [
    [one.id, "src"],
    [null, "docs"],
    [one.id, "./docs//"],
    [one.id, "new-folder/"],
    [one.id, "new-file"],
    [one.id, "app/[id]/page.tsx"],
    [one.id, "."],
  ])
    globs.push((await at.add(project, { path }))[0].match.pathGlob);
  assert.deepEqual(globs, [
    ...["src/**", "docs/**", "docs/**", "new-folder/**", "new-file", "app/[id]/page.tsx", "**"],
  ]);
});

test("what no rule may cover is refused with its sentence", LIMIT, async (t) => {
  const at = await desk(t);
  const one = await at.project();
  const outside = at.clean.dir(scratch("outside"));
  mkdirSync(join(outside, "there"));
  symlinkSync(join(outside, "there"), join(one.repo, "away"), "junction");
  const commands = {
    empty: ["", "   ", "CI=1", '""'],
    long: ["echo " + "a".repeat(2_000)],
    several: [
      "npm test && rm a",
      "npm test | tee a",
      "npm test; ls",
      "npm test &",
      "a\nb",
      "cd web &&",
    ],
    assignment: ["PATH=./x npm test", "NODE_OPTIONS=--require=./x.js npm test"],
    comment: ["npm test # all of them"],
    expansion: ["echo $(id)", "echo `id`", "echo ${a:-b}", "npm test $'a'"],
    shell: [
      ...["bash -lc 'npm test'", "/usr/bin/zsh -c ls", "sh", "bash -x a.sh", "./tools/bash -lc ls"],
      ...["powershell -Command ls", "pwsh.exe -c ls", "cmd /c dir", "CI=1 sh -c ls"],
    ],
    quote: ["echo 'a", 'echo "a'],
    writes: ["cat a > b", "cat a 2>> b", "echo a >b"],
  };
  const paths = {
    noPath: ["", "  "],
    outside: [
      ...["/etc/", "/", "../other/", "src/../../a", "src/../docs", "~/notes", "~", "C:/work/"],
      "away/",
      "away/a.txt",
    ],
    pattern: ["src/*.ts", "**", "src/**", "a?.txt"],
    path: ["a".repeat(600)],
  };
  const sentences = new Map();
  const refuses = async (project, what, code) => {
    const answer = await at.refused("rule.add", { project, what, change: randomUUID() });
    const about = JSON.stringify([project, what]).slice(0, 80);
    assert.deepEqual([answer.kind, answer.code], ["invalid", `rule.refused.${code}`], about);
    assert.match(answer.message, /\.$/, about);
    sentences.set(code, answer.message);
  };
  for (const [code, lines] of Object.entries(commands))
    for (const line of lines)
      for (const project of [one.id, null]) await refuses(project, { command: line }, code);
  for (const [code, all] of Object.entries(paths))
    for (const path of all) {
      await refuses(one.id, { path }, code);
      // Where a link leads is known of a project alone.
      if (!path.startsWith("away/")) await refuses(null, { path }, code);
    }
  assert.equal(new Set(sentences.values()).size, sentences.size, "one sentence for each reason");
  const nine = { command: "a b c d e f g h i" };
  const params = { project: one.id, what: nine, change: randomUUID() };
  assert.equal((await at.refused("rule.add", params)).code, "approval.refused.ruleWords");
  const unknown = { project: "w-none", what: { command: "touch" }, change: randomUUID() };
  assert.deepEqual((({ kind, code }) => [kind, code])(await at.refused("rule.add", unknown)), [
    "not_found",
    "app.refused.unknownProject",
  ]);
  for (const what of [
    {},
    { command: "touch", path: "src/" },
    { command: 1 },
    { other: "a" },
    "touch",
  ])
    assert.equal(
      (await at.refused("rule.add", { project: null, what, change: randomUUID() })).kind,
      "invalid",
    );
  // A project that is left out is not all of them.
  const nowhere = { what: { command: "touch" }, change: randomUUID() };
  assert.equal((await at.refused("rule.add", nowhere)).kind, "invalid");
  assert.deepEqual(await at.rules(ALL), []);
  assert.ok((await at.rules(one.id)).every(({ match }) => match.readOnly || match.lemonNotes));
});

test("a rule that is there is answered and not made twice", LIMIT, async (t) => {
  const at = await desk(t);
  const one = await at.project();
  const params = { project: one.id, what: { command: "touch" }, change: "the-same" };
  const first = (await at.rpc("rule.add", params)).rules;
  assert.deepEqual((await at.rpc("rule.add", params)).rules, first, "the same change");
  assert.equal(
    (await at.refused("rule.add", { ...params, what: { command: "mkdir" } })).kind,
    "conflict",
  );
  const count = (await at.rules(one.id)).length;
  assert.deepEqual(await at.add(one.id, { command: " touch " }), first);
  assert.equal((await at.rules(one.id)).length, count);
  // One that counts elsewhere is another rule.
  const all = await at.add(null, { command: "touch" });
  assert.equal(all.length, 2);
  assert.ok(all.every(({ id }) => !first.some((rule) => rule.id === id)));

  // The rule of an `Always` stands for both names of the tool.
  const always = await at.always(CLAUDE, one, command("mkdir a"), {});
  assert.deepEqual(
    (await at.add(one.id, { command: "mkdir" })).map(({ id }) => id),
    [always.id],
  );

  for (const rule of first) await at.remove(rule);
  assert.deepEqual((await at.rpc("rule.add", params)).rules, first, "the change was done");
  const ids = (await at.rules(one.id)).map(({ id }) => id);
  assert.ok(
    first.every(({ id }) => !ids.includes(id)),
    "and brings nothing back",
  );
  const again = await at.add(one.id, { command: "touch" });
  assert.ok(again.every(({ id }) => ids.length > 0 && !first.some((rule) => rule.id === id)));
});

// ---- removing and emptying -------------------------------------------------------------------------

test(
  "a removed rule of all projects answers nowhere, and comes back as it was sent",
  LIMIT,
  async (t) => {
    const at = await desk(t);
    const [one, two] = [await at.project(), await at.project()];
    const [rule, other] = await at.add(null, { command: "touch" });
    assert.equal(await at.answeredBy(CLAUDE, two, command("touch a.txt")), rule.id);
    assert.deepEqual(await at.remove(rule), { removed: true });
    assert.deepEqual(await at.rules(ALL), [other]);
    const beside = await at.answeredBy(CLAUDE, two, command("touch a.txt"));
    assert.equal(beside, other.id, "each of the two covers the command");
    assert.deepEqual(await at.remove(other), { removed: true });
    assert.deepEqual(await at.rules(ALL), []);
    for (const project of [one, two])
      assert.equal(await at.answeredBy(CLAUDE, project, command("touch a.txt")), null);
    // What the window sends to undo a removal: the rule as it was listed, without its own numbers.
    const { id: _, created: __, seq: ___, ...listed } = rule;
    const back = await at.rpc("approval.saveRule", {
      ...{ rule: { ...listed, used: 1, last: 5 }, change: randomUUID() },
    });
    assert.deepEqual(short(back), short(rule));
    assert.deepEqual([back.used, back.last], [0, null], "it is a new rule");
    assert.equal(await at.answeredBy(CLAUDE, two, command("touch a.txt")), back.id);
  },
);

test("emptying a project leaves the rules of all projects as they are", LIMIT, async (t) => {
  const at = await desk(t);
  const [one, two] = [await at.project(), await at.project()];
  const [rule] = await at.add(null, { command: "touch" });
  await at.add(one.id, { command: "mkdir" });
  for (const project of [one, one, two])
    assert.equal(await at.answeredBy(CLAUDE, project, command("touch a.txt")), rule.id);
  const before = await at.rules(ALL);
  assert.equal(before[0].used, 3);
  await at.rpc("app.empty", { project: one.id, change: randomUUID() });
  assert.deepEqual(await at.rules(ALL), before);
  assert.equal(await at.answeredBy(CLAUDE, two, command("touch b.txt")), rule.id);
  const left = await at.rpc("approval.rules", { workspace: one.id }).catch(() => ({ rules: [] }));
  assert.ok(left.rules.every(({ match }) => !match.commandPrefix?.includes("mkdir")));
});
