// Codex and Cursor through the real binary (docs/extension.md sections 5.5, 5.6 and 10): one
// full session of each, fed to `lemonade-host record` as the hooks would, ingested by a real host and
// read back through `lemonade-host client`, then journal.blame on their lines.
import assert from "node:assert/strict";
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  REAL_HOME,
  SANDBOX,
  allEvents,
  assertOutsideRealHome,
  binary,
  cleanup,
  ensureHost,
  makeRepo,
  record,
  scratch,
  serve,
  waitFor,
  write,
} from "./support/index.mjs";

ensureHost();

const CODEX = "019e0000-1111-2222-3333-444455556666";
const CURSOR = "6f1c0000-aaaa-bbbb-cccc-001122334455";

test("the home folder and CODEX_HOME of these tests are temporary folders", () => {
  assertOutsideRealHome(homedir());
  assertOutsideRealHome(process.env.CODEX_HOME);
  assert.equal(process.env.HOME, SANDBOX.home);
  // The guard itself: a hook file in the real home folder is refused.
  assert.throws(() => assertOutsideRealHome(join(REAL_HOME, ".codex", "hooks.json")));
  assert.throws(() => assertOutsideRealHome(join(REAL_HOME, ".cursor", "hooks.json")));
});

async function ok(promise) {
  const result = await promise;
  assert.equal(result.code, 0);
  return result;
}

test("a full Codex session is one episode of actor codex, and blame names codex", async (t) => {
  const root = scratch("sources-codex");
  const fixture = makeRepo({
    "src/a.txt": "alpha one\nbeta two\ngamma three\n",
    "src/old.txt": "bye\n",
  });
  const { repo } = fixture;
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);
  const workspace = await rpc("journal.open", { root: repo });

  const payload = (name, extra = {}) => ({
    session_id: CODEX,
    turn_id: "turn-1",
    hook_event_name: name,
    cwd: repo,
    model: "gpt-test-1",
    ...extra,
  });
  const hook = async (name, extra, phase = "post") =>
    ok(record(root, payload(name, extra), { source: "codex", phase }));
  /** The two hooks of one apply_patch, with the change landing on disk between them. */
  const patch = async (text, land) => {
    const tool = { tool_name: "apply_patch", tool_input: { command: text } };
    await hook("PreToolUse", tool, "pre");
    land();
    await hook("PostToolUse", { ...tool, tool_response: "Success" });
  };

  await hook("SessionStart", { source: "startup" });
  await hook("UserPromptSubmit", { prompt: "Tighten beta, add b.txt, drop old.txt" });
  await patch(
    "*** Begin Patch\n*** Update File: src/a.txt\n@@\n-beta two\n+beta TWO\n+beta extra\n*** Add File: src/b.txt\n+brand\n+new\n*** Delete File: src/old.txt\n*** End Patch\n",
    () => {
      write(repo, "src/a.txt", "alpha one\nbeta TWO\nbeta extra\ngamma three\n");
      write(repo, "src/b.txt", "brand\nnew\n");
      unlinkSync(join(repo, "src/old.txt"));
    },
  );
  await hook("PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: "cargo test --locked" },
    tool_response: { exit_code: 101, output: "thread 'main' panicked" },
  });
  await hook("PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: "cargo test --locked" },
    tool_response: "Exit code: 0\nWall time: 1 seconds\nOutput:\ntest result: ok",
  });
  await hook("PostToolUse", { tool_name: "mcp__docs__search", tool_input: { q: "x" } });
  await hook("Stop", { last_assistant_message: "Done: beta is upper case now." });
  await hook("SessionEnd", { reason: "exit" });

  const events = await waitFor(
    async () => {
      const all = await allEvents(host.client, workspace.id);
      return all.length >= 10 ? all : null;
    },
    { label: "10 events" },
  );
  assert.deepEqual(
    events.map((e) => e.kind),
    [
      "session",
      "prompt",
      "edit",
      "edit",
      "edit",
      "command",
      "command",
      "tool",
      "message",
      "session",
    ],
  );
  assert.ok(events.every((e) => e.actor === "codex"));
  // Section 22.2: the conversation is one session, and its one instruction one episode.
  const { sessions } = await rpc("journal.sessions", { workspace: workspace.id, limit: 10 });
  assert.equal(sessions.length, 1);
  const session = sessions[0];
  assert.equal(session.actor, "codex");
  assert.equal(session.agentSession, CODEX);
  assert.equal(session.title, "Tighten beta, add b.txt, drop old.txt");
  assert.equal(session.model, "gpt-test-1");
  assert.equal(session.state, "ended");
  assert.equal(session.branch, "main");
  assert.deepEqual(session.counts, {
    episodes: 1,
    prompts: 1,
    edits: 3,
    commands: 2,
    failures: 1,
  });
  assert.equal(session.verification.state, "passed");
  const { episodes } = await rpc("journal.episodes", { workspace: workspace.id, limit: 10 });
  assert.deepEqual(
    episodes.map((e) => [e.session, e.actor, e.title]),
    [[session.id, "codex", "Tighten beta, add b.txt, drop old.txt"]],
  );
  const ep = episodes[0];
  assert.deepEqual(session.episodes, [ep.id]);
  assert.deepEqual(ep.counts, { edits: 3, commands: 2, failures: 1 });
  assert.equal(ep.verification.state, "passed");

  const commands = events.filter((e) => e.kind === "command");
  assert.deepEqual(
    commands.map((c) => [c.detail.exitCode, c.detail.failed, c.summary]),
    [
      [101, true, "Ran cargo test --locked (exit 101)"],
      [0, false, "Ran cargo test --locked (passed)"],
    ],
  );
  const edits = events.filter((e) => e.kind === "edit");
  assert.deepEqual(
    edits.map((e) => [e.detail.path, e.detail.added, e.detail.removed]),
    [
      ["src/a.txt", 2, 1],
      ["src/b.txt", 2, 0],
      ["src/old.txt", 0, 1],
    ],
  );
  // Exact versions: the baseline of a.txt (the committed text) is the version before the edit.
  const version = await rpc("journal.version", {
    workspace: workspace.id,
    id: edits[0].detail.version,
  });
  assert.equal(version.text, "alpha one\nbeta TWO\nbeta extra\ngamma three\n");
  assert.equal(version.previous, "alpha one\nbeta two\ngamma three\n");

  const blame = await rpc("journal.blame", {
    workspace: workspace.id,
    tree: "",
    path: "src/a.txt",
    text: "alpha one\nbeta TWO\nbeta extra\ngamma three\n",
  });
  assert.equal(blame.known, true);
  assert.deepEqual(
    blame.ranges.map((r) => [r.start, r.end, r.actor, r.session, r.episode, r.exact]),
    [[2, 3, "codex", session.id, ep.id, true]],
  );
  const created = await rpc("journal.blame", {
    workspace: workspace.id,
    tree: "",
    path: "src/b.txt",
    text: "brand\nnew\n",
  });
  assert.deepEqual(
    created.ranges.map((r) => [r.start, r.end, r.actor]),
    [[1, 2, "codex"]],
  );
});

test("a full Cursor session is one episode of actor cursor, and blame names cursor", async (t) => {
  const root = scratch("sources-cursor");
  const fixture = makeRepo({ "src/a.txt": "alpha one\nbeta two\ngamma three\n" });
  const { repo } = fixture;
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);
  const workspace = await rpc("journal.open", { root: repo });

  const payload = (name, extra = {}) => ({
    conversation_id: CURSOR,
    generation_id: "gen-1",
    hook_event_name: name,
    cursor_version: "2.0.0",
    model: "cursor-test-1",
    workspace_roots: [repo],
    ...extra,
  });
  const hook = async (name, extra, phase = "post", source = "cursor") =>
    ok(record(root, payload(name, extra), { source, phase }));
  const a = join(repo, "src/a.txt");

  // sessionStart carries session_id; the other hooks conversation_id.
  const start = payload("sessionStart", { session_id: CURSOR, is_background_agent: false });
  delete start.conversation_id;
  await ok(record(root, start, { source: "cursor" }));
  await hook("beforeSubmitPrompt", { prompt: "Make gamma loud\nand explain" });
  const input = { file_path: a, old_string: "gamma three", new_string: "GAMMA THREE" };
  await hook("preToolUse", { tool_name: "StrReplace", tool_input: input }, "pre");
  writeFileSync(a, "alpha one\nbeta two\nGAMMA THREE\n");
  await hook("afterFileEdit", {
    file_path: a,
    edits: [{ old_string: "gamma three", new_string: "GAMMA THREE" }],
  });
  await hook("postToolUse", { tool_name: "StrReplace", tool_input: input, tool_output: "{}" });
  await hook("postToolUse", {
    tool_name: "Shell",
    tool_input: { command: "npm test" },
    tool_output: JSON.stringify({ exitCode: 1, stdout: "1 failing", stderr: "" }),
    duration: 900,
  });
  await hook("postToolUse", {
    tool_name: "Shell",
    tool_input: { command: "npm test" },
    tool_output: JSON.stringify({ exitCode: 0, stdout: "all passing" }),
  });
  await hook("postToolUse", { tool_name: "Read", tool_input: { file_path: a }, tool_output: "{}" });
  await hook("postToolUseFailure", {
    tool_name: "Shell",
    tool_input: { command: "sleep 99" },
    error_message: "timed out",
  });
  await hook("afterAgentResponse", { text: "GAMMA is loud now." });
  // Cursor also runs Claude Code hooks: that channel of this conversation is ignored.
  await ok(
    record(
      root,
      {
        session_id: "unused",
        conversation_id: CURSOR,
        cursor_version: "2.0.0",
        hook_event_name: "UserPromptSubmit",
        cwd: repo,
        prompt: "Make gamma loud\nand explain",
      },
      { source: "claude-code" },
    ),
  );
  await hook("stop", { status: "completed", loop_count: 0 });
  await hook("sessionEnd", { reason: "completed" });

  const kinds = [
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
  ];
  const events = await waitFor(
    async () => {
      const all = await allEvents(host.client, workspace.id);
      return all.length >= kinds.length ? all : null;
    },
    { label: "the events" },
  );
  assert.deepEqual(
    events.map((e) => e.kind),
    kinds,
  );
  assert.ok(events.every((e) => e.actor === "cursor"));
  const { sessions } = await rpc("journal.sessions", { workspace: workspace.id, limit: 10 });
  assert.equal(sessions.length, 1, "the other channel did not make a second session");
  const session = sessions[0];
  assert.equal(session.actor, "cursor");
  assert.equal(session.agentSession, CURSOR);
  assert.equal(session.title, "Make gamma loud");
  assert.equal(session.model, "cursor-test-1");
  assert.equal(session.state, "ended");
  assert.deepEqual(session.counts, {
    episodes: 1,
    prompts: 1,
    edits: 1,
    commands: 3,
    failures: 2,
  });
  assert.equal(session.verification.state, "passed");
  const { episodes } = await rpc("journal.episodes", { workspace: workspace.id, limit: 10 });
  assert.deepEqual(
    episodes.map((e) => [e.session, e.actor, e.title]),
    [[session.id, "cursor", "Make gamma loud"]],
  );
  const ep = episodes[0];
  assert.deepEqual(ep.counts, { edits: 1, commands: 3, failures: 2 });
  assert.equal(ep.verification.state, "passed");
  const shell = events.filter((e) => e.kind === "command");
  assert.deepEqual(
    shell.map((c) => [c.detail.exitCode, c.detail.failed, c.detail.output]),
    [
      [1, true, "1 failing"],
      [0, false, "all passing"],
      [null, true, "timed out"],
    ],
  );
  assert.equal(shell[0].detail.durationMs, 900);
  const stop = events.at(-2);
  assert.equal(stop.detail.phase, "stop");
  assert.equal(stop.detail.reason, "completed");

  const edit = events.find((e) => e.kind === "edit");
  const version = await rpc("journal.version", {
    workspace: workspace.id,
    id: edit.detail.version,
  });
  assert.equal(version.text, "alpha one\nbeta two\nGAMMA THREE\n");
  assert.equal(version.previous, "alpha one\nbeta two\ngamma three\n");
  const blame = await rpc("journal.blame", {
    workspace: workspace.id,
    tree: "",
    path: "src/a.txt",
    text: "alpha one\nbeta two\nGAMMA THREE\n",
  });
  assert.deepEqual(
    blame.ranges.map((r) => [r.start, r.end, r.actor, r.session, r.episode, r.exact]),
    [[3, 3, "cursor", session.id, ep.id, true]],
  );
});

test("a Cursor conversation that starts in the Claude Code channel goes on in the native one", async (t) => {
  const root = scratch("sources-channels");
  const fixture = makeRepo();
  const { repo } = fixture;
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const workspace = await host.client.rpc("journal.open", { root: repo });
  const id = "channel-conv-0001";
  await ok(
    record(
      root,
      {
        conversation_id: id,
        cursor_version: "2",
        hook_event_name: "UserPromptSubmit",
        cwd: repo,
        prompt: "first",
      },
      { source: "claude-code" },
    ),
  );
  await ok(
    record(
      root,
      {
        conversation_id: id,
        cursor_version: "2",
        hook_event_name: "beforeSubmitPrompt",
        workspace_roots: [repo],
        prompt: "first",
      },
      { source: "cursor" },
    ),
  );
  await ok(
    record(
      root,
      {
        conversation_id: id,
        cursor_version: "2",
        hook_event_name: "stop",
        workspace_roots: [repo],
        status: "completed",
      },
      { source: "cursor" },
    ),
  );
  await waitFor(async () => (await host.client.rpc("journal.status", {})).spoolPending === 0, {
    label: "the spool to drain",
  });
  // Both channels reported the prompt: it is one event. The stop only the native one reported.
  const events = await allEvents(host.client, workspace.id);
  assert.deepEqual(
    events.map((e) => [e.kind, e.detail.phase ?? null]),
    [
      ["prompt", null],
      ["session", "stop"],
    ],
  );
  const { sessions } = await host.client.rpc("journal.sessions", {
    workspace: workspace.id,
    limit: 5,
  });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].counts.prompts, 1);
  assert.equal(sessions[0].state, "idle");
  const { episodes } = await host.client.rpc("journal.episodes", {
    workspace: workspace.id,
    limit: 5,
  });
  assert.deepEqual(
    episodes.map((e) => e.session),
    [sessions[0].id],
  );
});

const FIXTURES = fileURLToPath(new URL("../../host/tests/journal/fixtures/", import.meta.url));

test("a headless Cursor agent session gets its prompt and reply from the transcript", async (t) => {
  const root = scratch("sources-cursor-agent");
  const fixture = makeRepo();
  const { repo } = fixture;
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);
  const workspace = await rpc("journal.open", { root: repo });

  // The four payloads recorded from cursor-agent 2026.12.15 (`-p`): its transcript is copied
  // next to the repository, and the checkout stands in for the recorded folder.
  const transcript = join(fixture.dir, "agent-transcript.jsonl");
  copyFileSync(join(FIXTURES, "cursor-agent-2026.12.15-transcript.jsonl"), transcript);
  const bin = binary.replaceAll("\\", "/");
  const hooks = readFileSync(join(FIXTURES, "cursor-agent-2026.12.15-hooks.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const payload = JSON.parse(line);
      payload.workspace_roots = [repo];
      payload.transcript_path = transcript;
      if (payload.tool_input?.command) {
        payload.tool_input.command = payload.tool_input.command
          .replaceAll("/work/units", repo.replaceAll("\\", "/"))
          .replaceAll("/work/scratch/cursor-real/root/bin/lemonade-host", bin);
      }
      return payload;
    });
  assert.equal(hooks.length, 4);
  for (const payload of hooks) await ok(record(root, payload, { source: "cursor" }));

  const kinds = ["session", "prompt", "command", "command", "decision", "message", "session"];
  const events = await waitFor(
    async () => {
      const all = await allEvents(host.client, workspace.id);
      return all.length >= kinds.length ? all : null;
    },
    { label: "the events" },
  );
  assert.deepEqual(
    events.map((e) => e.kind),
    kinds,
  );
  assert.ok(events.every((e) => e.actor === "cursor"));
  const [prompt, message] = [events[1], events[5]];
  assert.match(prompt.detail.text, /^Run `npm test` and look at the failure\./);
  assert.match(prompt.detail.text, /say in one sentence what you changed\.$/);
  assert.ok(!prompt.detail.text.includes("<user_query>"));
  assert.match(message.detail.text, /^Tests pass\.\n\nI corrected `toCelsius`/);
  const { sessions } = await rpc("journal.sessions", { workspace: workspace.id, limit: 10 });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].state, "ended");
  assert.equal(sessions[0].counts.prompts, 1);
  const { episodes } = await rpc("journal.episodes", { workspace: workspace.id, limit: 10 });
  assert.equal(episodes.length, 1);
  assert.equal(episodes[0].session, sessions[0].id);
  // A longer first line ends after a whole word with a sign (section 3.1).
  const { title } = episodes[0];
  const kept = title.slice(0, -1);
  assert.ok(title.length <= 80 && title.endsWith("…"), title);
  assert.ok(prompt.detail.text.startsWith(`${kept} `), title);
  const next = prompt.detail.text.slice(kept.length + 1).split(/\s/)[0];
  assert.ok(`${kept} ${next}…`.length > 80, `one more word fits: ${title}`);
  assert.equal(episodes[0].state, "done");
  // The chained note of that session is an assumption of the same episode.
  const { decisions } = await rpc("journal.decisions", { workspace: workspace.id });
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].key, "below-absolute-zero");
  assert.deepEqual([decisions[0].session, decisions[0].episode], [sessions[0].id, episodes[0].id]);
  assert.equal(decisions[0].actor, "cursor");
});
