import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  allEvents,
  cleanup,
  ensureHost,
  git,
  hook,
  makeRepo,
  record,
  scratch,
  serve,
  waitFor,
  write,
} from "./support/index.mjs";

ensureHost();

const SESSION = "11112222-3333-4444-5555-666677778888";
const WT_SESSION = "aaaabbbb-cccc-dddd-eeee-ffff00001111";

async function edit(root, session, cwd, path, text, name = "Write") {
  const input = { file_path: path, content: text };
  const pre = await record(
    root,
    hook(session, "PreToolUse", cwd, { tool_name: name, tool_input: input }),
    { phase: "pre" },
  );
  assert.equal(pre.code, 0);
  writeFileSync(path, text);
  const post = await record(
    root,
    hook(session, "PostToolUse", cwd, { tool_name: name, tool_input: input, tool_response: {} }),
  );
  assert.equal(post.code, 0);
}

test("record feeds the journal through a real host and every method reads it back", async (t) => {
  const clean = cleanup(t);
  const root = clean.dir(scratch("journal-root"));
  const fixture = makeRepo();
  clean.dir(fixture.dir);
  const { repo } = fixture;
  const wt = fixture.worktree();
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);

  const hello = await rpc("hello");
  for (const name of [
    "journal.blame",
    "journal.decide",
    "journal.decisions",
    "journal.episode",
    "journal.episodes",
    "journal.file",
    "journal.open",
    "journal.record",
    "journal.since",
    "journal.status",
    "journal.version",
    "journal.workspaces",
  ]) {
    assert.ok(hello.methods.includes(name), name);
  }

  // journal.open: the main checkout and a path inside its worktree give one workspace.
  const workspace = await rpc("journal.open", { root: repo });
  assert.equal(workspace.name, "repo");
  assert.match(workspace.id, /^[0-9a-f]{16}$/);
  // The answer also names the tree of the checkout the path is in, as the sessions there do; a
  // folder inside a checkout is in the tree of that checkout.
  const { tree, ...listed } = workspace;
  assert.equal(tree, "");
  const openedThere = await rpc("journal.open", { root: wt });
  assert.deepEqual({ ...openedThere, tree }, workspace);
  assert.match(openedThere.tree, /^\.\.\/.*[^/]$/);
  assert.deepEqual(await rpc("journal.open", { root: join(repo, "src") }), workspace);
  assert.deepEqual((await rpc("journal.workspaces", {})).workspaces, [listed]);
  await assert.rejects(rpc("journal.open", { root: "relative/path" }), /absolute/);
  await assert.rejects(rpc("journal.open", { root: repo, extra: 1 }), /not valid/);

  // A synthetic Claude Code session in the main checkout.
  const a = join(repo, "src/a.txt");
  const hooks = async (name, extra) =>
    assert.equal((await record(root, hook(SESSION, name, repo, extra))).code, 0);
  await hooks("SessionStart", { source: "startup", model: "claude-test-1" });
  await hooks("UserPromptSubmit", { prompt: "Tighten the alpha line\nplease" });
  await edit(root, SESSION, repo, a, "alpha one\nbeta TWO\ngamma three\ndelta four\n", "Edit");
  await hooks("PostToolUseFailure", {
    tool_name: "Bash",
    tool_input: { command: "cargo test --locked" },
    error: "Exit code 101\nthread 'main' panicked",
    duration_ms: 1200,
  });
  await hooks("PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: "cargo test --locked" },
    tool_response: { stdout: "test result: ok", stderr: "", interrupted: false },
  });
  await hooks("PostToolUse", { tool_name: "Read", tool_input: { file_path: a } });
  writeFileSync(join(repo, "src/b.txt"), "committed by the agent\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "Agent commit");
  await hooks("PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: 'git commit -m "Agent commit"' },
    tool_response: { stdout: "[main abc1234] Agent commit", stderr: "" },
  });
  await hooks("Stop", { last_assistant_message: "I tightened the line." });
  await hooks("SessionEnd", { reason: "other" });

  // A second session inside the git worktree.
  const wtFile = join(wt, "src/w.txt");
  await record(root, hook(WT_SESSION, "SessionStart", wt, {}));
  await edit(root, WT_SESSION, wt, wtFile, "worktree line one\nworktree line two\n");

  // The spool is ingested by the host within a moment.
  const ready = async () => {
    const events = await allEvents(host.client, workspace.id);
    return events.length >= 11 ? events : null;
  };
  const events = await waitFor(ready, { label: "11 events" });
  assert.deepEqual(
    events.map((e) => e.kind),
    [
      "session",
      "prompt",
      "edit",
      "command",
      "command",
      "read",
      "command",
      "message",
      "session",
      "session",
      "edit",
    ],
  );

  // journal.since twice: the cursor returns nothing new, then only what comes next.
  const first = await rpc("journal.since", { workspace: workspace.id, after: 0, limit: 1000 });
  assert.equal(first.events.length, 11);
  assert.ok(first.last >= first.events.at(-1).seq);
  const again = await rpc("journal.since", {
    workspace: workspace.id,
    after: first.last,
    limit: 1000,
  });
  assert.deepEqual(again.events, []);
  assert.deepEqual(again.sessions, []);
  assert.deepEqual(again.episodes, []);
  assert.equal(again.last, first.last);
  const page = await rpc("journal.since", { workspace: workspace.id, after: 0, limit: 3 });
  assert.equal(page.events.length, 3);
  assert.equal(page.last, page.events[2].seq);
  await assert.rejects(
    rpc("journal.since", { workspace: workspace.id, after: 0, limit: 0 }),
    /limit/,
  );

  // sessions, episodes and episode (section 22.2): a session is the conversation, an episode the
  // work of one instruction inside it.
  const { sessions } = await rpc("journal.sessions", { workspace: workspace.id, limit: 10 });
  assert.equal(sessions.length, 2);
  const claude = sessions.find((s) => s.agentSession === SESSION);
  const inWorktree = sessions.find((s) => s.agentSession === WT_SESSION);
  assert.equal(claude.title, "Tighten the alpha line");
  assert.equal(claude.actor, "claude-code");
  assert.equal(claude.model, "claude-test-1");
  assert.equal(claude.state, "ended");
  assert.equal(claude.branch, "main");
  assert.equal(claude.tree, "");
  assert.deepEqual(claude.counts, {
    episodes: 1,
    prompts: 1,
    edits: 1,
    commands: 3,
    failures: 1,
  });
  assert.equal(claude.verification.state, "passed");
  assert.equal(claude.verification.checks[0].exitCode, 0);
  assert.equal(inWorktree.tree, "../wt");
  assert.equal(inWorktree.branch, "feature");
  assert.equal(inWorktree.state, "running");
  assert.deepEqual(
    sessions.map((s) => s.updated),
    sessions.map((s) => s.updated).sort((x, y) => y - x),
  );
  // Only the Claude Code session got an instruction; the worktree session has no episode.
  const { episodes } = await rpc("journal.episodes", { workspace: workspace.id, limit: 10 });
  assert.deepEqual(
    episodes.map((e) => [e.session, e.number, e.actor, e.title]),
    [[claude.id, 1, "claude-code", "Tighten the alpha line"]],
  );
  const [episode] = episodes;
  assert.deepEqual(claude.episodes, [episode.id]);
  assert.deepEqual(inWorktree.episodes, []);
  assert.deepEqual(episode.counts, { edits: 1, commands: 3, failures: 1 });
  assert.equal(episode.verification.state, "passed");
  const detail = await rpc("journal.episode", { workspace: workspace.id, id: episode.id });
  assert.equal(detail.episode.id, episode.id);
  assert.equal(detail.session.id, claude.id);
  // The episode starts at its instruction: the session start before it belongs to no episode.
  assert.equal(detail.events.length, 8);
  assert.deepEqual(
    detail.events.map((e) => [e.session, e.episode]),
    detail.events.map(() => [claude.id, episode.id]),
  );
  assert.equal(detail.events[0].kind, "prompt");
  assert.deepEqual(detail.decisions, []);
  // The steps of the episode: one verify step per run of the tests, the fact of each result
  // (section 9.4: a pass after the edit is not stated a second time).
  assert.deepEqual(
    detail.steps.map((s) => [s.session, s.episode, s.kind, s.text]),
    [
      [claude.id, episode.id, "verify", "cargo test --locked failed (exit 101)"],
      [claude.id, episode.id, "verify", "cargo test --locked passed"],
    ],
  );
  const failed = detail.events.find((e) => e.kind === "command" && e.detail.failed);
  assert.equal(failed.detail.exitCode, 101);
  assert.equal(failed.detail.check, true);
  assert.equal(failed.detail.durationMs, 1200);
  await assert.rejects(
    rpc("journal.episode", { workspace: workspace.id, id: 9999 }),
    /This work is not in the records/,
  );
  await assert.rejects(
    rpc("journal.episode", { workspace: "0".repeat(16), id: 1 }),
    /This project is not in the records/,
  );

  // blame with unsaved text
  const editEvent = detail.events.find((e) => e.kind === "edit");
  assert.equal(editEvent.detail.path, "src/a.txt");
  assert.deepEqual([editEvent.detail.added, editEvent.detail.removed], [2, 1]);
  const unsaved = "alpha one\nbeta TWO\ntyped but not saved\ngamma three\ndelta four\n";
  const blame = await rpc("journal.blame", {
    workspace: workspace.id,
    tree: "",
    path: "src/a.txt",
    text: unsaved,
  });
  assert.equal(blame.known, true);
  assert.deepEqual(
    blame.ranges.map((r) => [r.start, r.end, r.event, r.session, r.episode, r.actor, r.exact]),
    [
      [2, 2, editEvent.id, claude.id, episode.id, "claude-code", true],
      [5, 5, editEvent.id, claude.id, episode.id, "claude-code", true],
    ],
  );
  const unknown = await rpc("journal.blame", {
    workspace: workspace.id,
    tree: "",
    path: "src/none.txt",
    text: "x\n",
  });
  assert.deepEqual(unknown, { ranges: [], known: false });
  const inTree = await rpc("journal.blame", {
    workspace: workspace.id,
    tree: "../wt",
    path: "src/w.txt",
    text: "worktree line one\nworktree line two\n",
  });
  // An edit before any instruction keeps its session and has no episode.
  assert.deepEqual([inTree.ranges[0].session, inTree.ranges[0].episode], [inWorktree.id, null]);

  // version: the baseline is the committed text
  const version = await rpc("journal.version", {
    workspace: workspace.id,
    id: editEvent.detail.version,
  });
  assert.equal(version.text, "alpha one\nbeta TWO\ngamma three\ndelta four\n");
  assert.equal(version.previous, "alpha one\nbeta two\ngamma three\n");
  assert.equal(version.version.path, "src/a.txt");
  assert.equal(version.version.event, editEvent.id);

  // file: what is on the disk now, in the checkout and in a worktree
  const bytes = readFileSync(join(repo, "src/a.txt"));
  assert.deepEqual(await rpc("journal.file", { workspace: workspace.id, path: "src/a.txt" }), {
    path: "src/a.txt",
    tree: "",
    text: bytes.toString("utf8"),
    hash: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
  });
  const inWt = await rpc("journal.file", {
    workspace: workspace.id,
    tree: "../wt",
    path: "src/w.txt",
  });
  assert.equal(inWt.text, "worktree line one\nworktree line two\n");
  await assert.rejects(
    rpc("journal.file", { workspace: workspace.id, path: "../wt/src/w.txt" }),
    /The path is not valid/,
  );
  await assert.rejects(
    rpc("journal.file", { workspace: workspace.id, path: "src/none.txt" }),
    /There is no file at src\/none\.txt\./,
  );

  // decisions and decide, with an idempotent change ID
  assert.deepEqual((await rpc("journal.decisions", { workspace: workspace.id })).decisions, []);
  const created = await rpc("journal.decide", {
    workspace: workspace.id,
    change: "change-1",
    action: "create",
    key: "storage",
    value: "SQLite",
    rationale: "local first",
    paths: ["host/src"],
  });
  assert.equal(created.decision.status, "decided");
  assert.equal(created.decision.number, 1);
  const repeated = await rpc("journal.decide", {
    workspace: workspace.id,
    change: "change-1",
    action: "create",
    key: "storage",
    value: "SQLite",
    rationale: "local first",
    paths: ["host/src"],
  });
  assert.deepEqual(repeated, created);
  await assert.rejects(
    rpc("journal.decide", {
      workspace: workspace.id,
      change: "change-1",
      action: "create",
      key: "storage",
      value: "Other",
    }),
    /different content/,
  );
  const replaced = await rpc("journal.decide", {
    workspace: workspace.id,
    change: "change-2",
    action: "replace",
    id: created.decision.id,
    value: "Postgres",
  });
  assert.equal(replaced.decision.supersedes, created.decision.id);
  await assert.rejects(
    rpc("journal.decide", {
      workspace: workspace.id,
      change: "change-3",
      action: "confirm",
      id: created.decision.id,
    }),
    /no longer current/,
  );
  const decisions = (await rpc("journal.decisions", { workspace: workspace.id })).decisions;
  assert.deepEqual(
    decisions.map((d) => d.status),
    ["decided", "replaced"],
  );
  assert.equal(decisions[1].replacedBy, replaced.decision.id);

  // record: a save in the editor (a person) and the commit of git. A save writes the file before
  // it is recorded, as VS Code does: a scan of the agent's command that runs after it (late on a
  // busy machine) then finds the saved text, not a change of its own.
  const saved = "alpha one\nbeta TWO\ngamma three\ndelta four\nepsilon five\n";
  write(repo, "src/a.txt", saved);
  assert.deepEqual(
    await rpc("journal.record", {
      source: "vscode",
      payload: { root: repo, path: "src/a.txt", text: saved },
    }),
    { stored: 1 },
  );
  assert.deepEqual(
    await rpc("journal.record", {
      source: "vscode",
      payload: { root: repo, path: "src/a.txt", text: saved },
    }),
    { stored: 0 },
  );
  // A first save of a tracked file stores the committed text as its baseline (git show HEAD:),
  // of an untracked file an empty one.
  write(repo, "src/b.txt", "committed by the agent\nand a person\n");
  const trackedSave = await rpc("journal.record", {
    source: "vscode",
    payload: { root: repo, path: "src/b.txt", text: "committed by the agent\nand a person\n" },
  });
  assert.deepEqual(trackedSave, { stored: 1 });
  write(repo, "src/new.txt", "n1\nn2\n");
  await rpc("journal.record", {
    source: "vscode",
    payload: { root: repo, path: "src/new.txt", text: "n1\nn2\n" },
  });
  const sha = git(repo, "rev-parse", "HEAD");
  const subject = git(repo, "log", "-1", "--format=%s");
  const at = Number(git(repo, "log", "-1", "--format=%ct")) * 1000;
  const gitRecord = {
    source: "git",
    payload: { root: repo, sha, subject, refs: "HEAD -> main", files: ["src/b.txt"], at },
  };
  assert.deepEqual(await rpc("journal.record", gitRecord), { stored: 1 });
  assert.deepEqual(await rpc("journal.record", gitRecord), { stored: 0 });
  await assert.rejects(rpc("journal.record", { source: "nothing", payload: {} }), /Unknown source/);
  const after = await allEvents(host.client, workspace.id);
  const saves = after.filter((e) => e.actor === "person" && e.kind === "edit");
  assert.deepEqual(
    saves.map((e) => [e.detail.path, e.detail.added, e.detail.removed]),
    [
      ["src/a.txt", 1, 0],
      ["src/b.txt", 1, 0],
      ["src/new.txt", 2, 0],
    ],
  );
  const commit = after.find((e) => e.kind === "commit");
  assert.equal(commit.detail.subject, "Agent commit");
  assert.equal(commit.detail.branch, "main");
  assert.deepEqual(
    [commit.session, commit.episode],
    [claude.id, episode.id],
    "the commit joins the agent episode that ran git commit",
  );
  assert.equal(commit.actor, "claude-code");
  const people = (await rpc("journal.sessions", { workspace: workspace.id, limit: 10 })).sessions;
  const yours = people.find((s) => s.actor === "person");
  assert.equal(yours.title, "Your edits");
  assert.equal(yours.counts.edits, 3);
  // A commit of a tree where no agent ran git commit goes to a git episode of the day.
  const lone = {
    source: "git",
    payload: {
      root: wt,
      sha: "0123456789abcdef0123456789abcdef01234567",
      subject: "Elsewhere",
      refs: "",
      files: [],
    },
  };
  assert.deepEqual(await rpc("journal.record", lone), { stored: 1 });
  const gitSession = (
    await rpc("journal.sessions", { workspace: workspace.id, limit: 10 })
  ).sessions.find((s) => s.actor === "git");
  assert.equal(gitSession.title, "Commits");
  assert.equal(gitSession.tree, "../wt");

  // A spool document sent through journal.record goes the same way as a spool file.
  const doc = {
    v: 1,
    source: "claude-code",
    phase: "post",
    at: Date.now(),
    cwd: repo,
    pid: 1,
    payload: hook("via-record-1234", "UserPromptSubmit", repo, { prompt: "Sent without a file" }),
    files: [],
  };
  assert.deepEqual(await rpc("journal.record", { source: "claude-code", payload: doc }), {
    stored: 1,
  });
  await assert.rejects(rpc("journal.record", { source: "cursor", payload: doc }), /does not match/);

  const status = await rpc("journal.status", {});
  assert.equal(status.workspaces, 1);
  assert.equal(status.spoolPending, 0);
  assert.equal(status.spoolBad, 0);
  assert.ok(status.seq >= (await allEvents(host.client, workspace.id)).length);

  // A bad file goes to spool/bad and shows in the status.
  mkdirSync(join(root, "spool"), { recursive: true });
  writeFileSync(join(root, "spool", "0000000000000000-0-dead.json"), "{ not json");
  await waitFor(async () => (await rpc("journal.status", {})).spoolBad === 1, {
    label: "bad file",
  });
  assert.deepEqual(readdirSync(join(root, "spool", "bad")), ["0000000000000000-0-dead.json"]);
  const finalStatus = await rpc("journal.status", {});
  assert.equal(finalStatus.spoolPending, 0);

  // Stop the host, leave a spool file, start it again: ingested once.
  const before = (await allEvents(host.client, workspace.id)).length;
  await host.stop();
  const pending = {
    v: 1,
    source: "claude-code",
    phase: "post",
    at: Date.now(),
    cwd: repo,
    pid: 2,
    payload: hook(SESSION, "UserPromptSubmit", repo, { prompt: "Written while the host was down" }),
    files: [],
  };
  const name = `${String(pending.at).padStart(16, "0")}-2-beef.json`;
  writeFileSync(join(root, "spool", name), JSON.stringify(pending));
  const second = clean.host(await serve(root));
  await waitFor(async () => (await allEvents(second.client, workspace.id)).length === before + 1, {
    label: "restart ingest",
  });
  await delay(700);
  const events2 = await allEvents(second.client, workspace.id);
  assert.equal(events2.length, before + 1);
  assert.equal(events2.at(-1).detail.text, "Written while the host was down");
  assert.deepEqual(
    readdirSync(join(root, "spool")).filter((n) => n.endsWith(".json")),
    [],
  );
  // The same file again is a duplicate by name only if its name repeats: it is new data here.
  const claudeAfter = (
    await second.client.rpc("journal.sessions", { workspace: workspace.id, limit: 10 })
  ).sessions.find((s) => s.agentSession === SESSION);
  assert.equal(claudeAfter.counts.prompts, 2);
  // The new instruction started the session's second episode, numbered after the first one of
  // the workspace (episodes are numbered per workspace).
  const { episodes: afterEpisodes } = await second.client.rpc("journal.episodes", {
    workspace: workspace.id,
    limit: 10,
    session: claudeAfter.id,
  });
  assert.equal(afterEpisodes.length, 2);
  assert.equal(afterEpisodes[1].id, episode.id);
  assert.ok(afterEpisodes[0].number > episode.number);
  assert.deepEqual(claudeAfter.episodes, [episode.id, afterEpisodes[0].id]);
});

test("record ignores a bad stdin and a fresh host has an empty journal", async (t) => {
  const clean = cleanup(t);
  const root = clean.dir(scratch("journal-bad"));
  const result = await record(root, null, { raw: "this is not JSON" });
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "");
  const host = clean.host(await serve(root));
  assert.equal((await host.client.rpc("journal.status", {})).seq, 0);
});
