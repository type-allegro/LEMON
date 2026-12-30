// A project that was called once connects its later conversations by itself (docs/desktop.md section
// 5.2): the real hook and the real host, with stand-ins for the agents and for the window.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AGENTS, END, START, desk, findIn, listOf, projectsOf } from "./joins.mjs";
import { SANDBOX, attachWindow, ensureHost, waitFor } from "./support.mjs";

ensureHost();

/** A hook in the middle of a conversation, of each agent, and what tells its samples apart. */
const MIDDLE = {
  "claude-code": ["UserPromptSubmit", "PermissionRequest", "Interrupt"],
  codex: ["UserPromptSubmit", "PostToolUse", "Interrupt"],
  cursor: ["beforeSubmitPrompt", "preToolUse", "afterAgentResponse", "stop"],
};
/** What makes no call of a sample of a prompt. */
const PROMPT = { prompt: "Add the tests of the parser" };
/** What the agent of a conversation that joined is told first. */
const JOINED = /^This conversation joined LEMON by itself/;

/** A desk with a host, a window and a project that was called from one conversation. */
async function called(t, agent = "claude-code") {
  const at = desk(t);
  const { client, ...host } = await at.host();
  const window = await attachWindow(t, at.root);
  const first = at.agent(agent);
  await first.call("first", at.repo);
  await waitFor(() => findIn(client, "first"), { label: "the call" });
  return { ...at, client, stopHost: host.stop, window, first };
}

for (const agent of AGENTS)
  test(`the next conversation of a called project joins at its first hook: ${agent}`, async (t) => {
    const at = await called(t, agent);
    const [project] = await projectsOf(at.client);
    assert.equal(project.joins, true, "from its first call on");
    const before = Date.now();
    const next = at.agent(agent);
    const start = await next.start("second", at.repo);
    assert.equal(start.code, 0);
    assert.equal(start.stderr, "");
    const file = at.file(agent, "second");
    assert.ok(file, "it has a call file");
    assert.ok(file.joined, "which says that the project wrote it");
    assert.equal(file.times, 0, "nobody called there");
    assert.ok(file.called >= before);
    const call = await waitFor(() => findIn(at.client, "second"), { label: "the conversation" });
    assert.equal(call.project, project.id);
    assert.ok(Number.isInteger(call.session), "with the records of a session");
    assert.equal(at.file(agent, "first").joined, undefined, "a call stays a call");
    assert.equal((await projectsOf(at.client))[0].called, project.called, "nobody called");
    assert.equal(at.starts(), 0);
  });

for (const agent of AGENTS)
  test(`any hook can be the first one: ${agent}`, async (t) => {
    const at = await called(t, agent);
    for (const event of [...MIDDLE[agent], END[agent]]) {
      const conversation = `by-${event}`;
      const more = /[pP]rompt/.test(event) ? PROMPT : {};
      const cards = event === "PermissionRequest" ? answerNext(at.client) : null;
      const done = await at.agent(agent).hook(event, conversation, at.repo, more);
      await cards;
      assert.equal(done.code, 0, event);
      assert.ok(at.file(agent, conversation)?.joined, event);
      // What the hook told is recorded too. The hook of Cursor does not wait until it is.
      const isThere = (call) => call && (event !== END[agent] || call.state === "ended");
      await waitFor(async () => isThere(await findIn(at.client, conversation)), { label: event });
    }
  });

/** The person allows the next request that waits. */
async function answerNext(client) {
  const [card] = await waitFor(
    async () => {
      const { approvals } = await client.rpc("approval.list", { state: "pending" });
      return approvals.length > 0 && approvals;
    },
    { label: "the request" },
  );
  const change = `allow-${card.id}`;
  await client.rpc("approval.decide", { approval: card.id, decision: "allow", change });
}

test("a request of a conversation that joined is answered in the window", async (t) => {
  const at = await called(t);
  const next = at.agent("claude-code");
  await next.start("second", at.repo);
  const answered = answerNext(at.client);
  const request = await next.hook("PermissionRequest", "second", at.repo, { about: "a command" });
  await answered;
  assert.equal(request.json.hookSpecificOutput.decision.behavior, "allow");
});

test("a conversation of a linked worktree and one of a subfolder join", async (t) => {
  const at = await called(t);
  const sub = join(at.repo, "src", "deep");
  mkdirSync(sub, { recursive: true });
  const worktree = at.worktree();
  for (const agent of AGENTS)
    for (const [name, cwd] of [
      ["worktree", worktree],
      ["subfolder", sub],
    ]) {
      const conversation = `${agent}-${name}`;
      await at.agent(agent).start(conversation, cwd);
      assert.ok(at.file(agent, conversation)?.joined, conversation);
    }
  const calls = await waitFor(
    async () => {
      const list = await listOf(at.client);
      return list.length === 7 && list;
    },
    { label: "all of them" },
  );
  assert.equal(new Set(calls.map((call) => call.project)).size, 1, "one project");
  assert.equal((await projectsOf(at.client)).length, 1);
});

test("after /clear the new conversation goes on with the tools and the plan", async (t) => {
  const at = await called(t);
  const { first } = at;
  await first.connect("claude-code");
  const text = await first.use("set_plan", {
    title: "Parser",
    features: [{ name: "Parser", steps: [{ id: "read", name: "Read a line", size: 1 }] }],
  });
  assert.match(text, /Parser|plan/);
  await first.hook(END["claude-code"], "first", at.repo, { about: "/clear" });
  const start = await first.start("second", at.repo, "after /clear");
  assert.ok(at.file("claude-code", "second")?.joined);
  assert.match(start.given, JOINED, "its agent is told once");
  assert.match(start.given, /Read a line/, "with the plan of the project");
  await waitFor(async () => (await first.tools()).includes("get_plan"), { label: "the tools" });
  assert.match(await first.use("get_plan"), /Read a line/);
  const [old, next] = await Promise.all([findIn(at.client, "first"), findIn(at.client, "second")]);
  assert.equal(old.state, "ended");
  assert.equal(old.ended.how, "cleared");
  assert.ok(next.called > old.ended.at, "the notice of the end goes when it began");
  assert.equal(next.project, old.project);
});

test("the agent is told at the first event that takes text, once", async (t) => {
  const at = await called(t);
  const claude = at.agent("claude-code");
  const interrupted = await claude.hook("Interrupt", "claude", at.repo);
  assert.equal(interrupted.stdout, "");
  assert.equal(at.file("claude-code", "claude").joined, "untold", "followed without the text");
  const start = await claude.start("claude", at.repo, "after /compact");
  assert.match(start.given, JOINED);
  assert.match(start.given, /The window is open/);
  assert.equal(at.file("claude-code", "claude").joined, "told");
  const again = await claude.start("claude", at.repo, "after /compact");
  assert.match(again.given, /because the conversation was compacted/, "as in every conversation");
  assert.equal((await claude.start("claude", at.repo)).given, null);

  const prompted = at.agent("codex");
  await prompted.hook("Interrupt", "prompted", at.repo);
  const prompt = await prompted.hook("UserPromptSubmit", "prompted", at.repo, PROMPT);
  assert.match(prompt.given, JOINED);
  assert.equal(prompt.json.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.ok(Buffer.byteLength(prompt.given) <= 10_000);
  const codex = at.agent("codex");
  assert.match((await codex.start("codex", at.repo)).given, JOINED);
  for (const conversation of ["codex", "prompted"]) {
    const next = await codex.hook("UserPromptSubmit", conversation, at.repo, PROMPT);
    assert.equal(next.stdout, "", conversation);
  }

  const cursor = at.agent("cursor");
  for (const event of [START.cursor, "beforeSubmitPrompt"])
    assert.equal((await cursor.hook(event, "cursor", at.repo, PROMPT)).given, null, event);
});

test("a call in a conversation that joined is a call", async (t) => {
  const at = await called(t);
  const next = at.agent("claude-code");
  await next.start("second", at.repo);
  const joined = at.file("claude-code", "second");
  const { given } = await next.call("second", at.repo);
  assert.match(given, /The LEMON window is open and shows this conversation/);
  const file = at.file("claude-code", "second");
  assert.equal(file.joined, undefined);
  assert.equal(file.times, 1);
  assert.ok(file.called > joined.called);
  await waitFor(async () => (await projectsOf(at.client))[0].called === file.called, {
    label: "the project was called",
  });
});

test("with the switch off none joins, and what joined stays", async (t) => {
  const at = await called(t);
  const [{ id: project }] = await projectsOf(at.client);
  await at.agent("claude-code").start("second", at.repo);
  const turn = (joins, change) => at.client.rpc("app.joins", { project, joins, change });
  await turn(false, "off");
  assert.equal((await projectsOf(at.client))[0].joins, false);
  for (const agent of AGENTS) {
    const next = at.agent(agent);
    const start = await next.start("third", at.repo);
    assert.equal(start.stdout, "", agent);
    assert.equal(at.file(agent, "third"), null, agent);
  }
  assert.equal((await listOf(at.client)).length, 2, "the second one stays");
  assert.ok(at.file("claude-code", "second"));

  const one = at.agent("claude-code");
  await one.call("called", at.repo);
  await waitFor(() => findIn(at.client, "called"), { label: "the call" });
  assert.equal((await projectsOf(at.client))[0].joins, false, "a call turns nothing on");

  await turn(true, "on");
  await at.agent("claude-code").start("fourth", at.repo);
  assert.ok(at.file("claude-code", "fourth")?.joined);
});

test("a project that was never called records nothing", async (t) => {
  const at = await called(t);
  const other = at.another();
  const before = readdirSync(join(at.root, "calls"), { recursive: true }).sort();
  for (const agent of AGENTS) {
    const next = at.agent(agent);
    for (const event of [START[agent], ...MIDDLE[agent], END[agent]]) {
      const done = await next.hook(event, "elsewhere", other, PROMPT);
      assert.deepEqual([done.code, done.stdout, done.stderr], [0, "", ""], event);
    }
  }
  assert.deepEqual(readdirSync(join(at.root, "calls"), { recursive: true }).sort(), before);
  assert.equal((await listOf(at.client)).length, 1);
  assert.equal((await projectsOf(at.client)).length, 1);
  assert.equal(at.rows("sessions").length, 1);

  // A folder that was only opened in the window was not called either.
  const { project } = await at.client.rpc("app.open", { root: other, change: "open" });
  const opened = (await projectsOf(at.client)).find(({ id }) => id === project);
  assert.equal(opened.joins, false);
  await at.agent("claude-code").start("opened", other);
  assert.equal(at.file("claude-code", "opened"), null);
});

test("a conversation that was removed stays out until it is called", async (t) => {
  const at = await called(t);
  const next = at.agent("claude-code");
  await next.start("second", at.repo);
  await waitFor(() => findIn(at.client, "second"), { label: "the conversation" });
  const remove = (call, change) => at.client.rpc("call.forget", { call, change });
  await remove("claude-code/second", "one");
  await remove("claude-code/first", "two");
  assert.equal(at.file("claude-code", "second"), null);
  for (const [who, conversation] of [
    [next, "second"],
    [at.first, "first"],
  ]) {
    const prompt = await who.hook("UserPromptSubmit", conversation, at.repo, PROMPT);
    assert.equal(prompt.stdout, "");
    assert.equal((await who.start(conversation, at.repo, "after /resume")).stdout, "");
    assert.equal(at.file("claude-code", conversation), null, conversation);
  }
  await at.agent("claude-code").start("third", at.repo);
  assert.ok(at.file("claude-code", "third")?.joined, "the project joins as before");

  await next.call("second", at.repo);
  await waitFor(() => findIn(at.client, "second"), { label: "the call" });
  assert.equal(at.file("claude-code", "second").joined, undefined);
});

test("no app starts, and a host that starts later has the conversation", async (t) => {
  const at = await called(t);
  await at.window.close();
  const alone = at.agent("codex");
  await alone.start("no-window", at.repo);
  await at.client.close();
  await at.stopHost();

  const next = at.agent("claude-code");
  const start = await next.start("second", at.repo);
  assert.match(start.given, JOINED, "told without a host too");
  assert.match(start.given, /The window is closed now/);
  await next.hook("UserPromptSubmit", "second", at.repo, PROMPT);
  await at.agent("cursor").start("third", at.repo);
  assert.equal(at.starts(), 0);

  const later = await at.host();
  const calls = await waitFor(
    async () => {
      const list = await listOf(later.client);
      return list.length === 4 && list;
    },
    { label: "all of them" },
  );
  assert.ok(calls.every((call) => call.session !== null));
  assert.equal(new Set(calls.map((call) => call.project)).size, 1);
});

test("what happened before the first hook is read from the transcript", async (t) => {
  const at = await called(t);
  const folder = join(SANDBOX.home, ".claude", "projects", at.repo.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true });
  const transcript = join(folder, "early.jsonl");
  const line = (n, type, content) =>
    JSON.stringify({
      type,
      uuid: `early-${n}`,
      sessionId: "early",
      cwd: at.repo,
      version: "2.1.358",
      timestamp: new Date(Date.now() - 60_000 + n * 1000).toISOString(),
      message: { role: type, id: `msg_${n}`, model: "claude-opus-5-6", content },
    }) + "\n";
  writeFileSync(transcript, line(1, "user", "Read the synthetic file"));
  appendFileSync(transcript, line(2, "assistant", [{ type: "text", text: "It is read" }]));
  await at.agent("claude-code").hook("UserPromptSubmit", "early", at.repo, {
    ...PROMPT,
    transcript_path: transcript,
  });
  const project = (await projectsOf(at.client))[0].id;
  await waitFor(
    async () => {
      const { events } = await at.client.rpc("app.events", { project });
      return events.some((event) => JSON.stringify(event).includes("Read the synthetic file"));
    },
    { label: "the turn before the hook" },
  );
});

test("an agent that LEMON started and a hook of another agent's program do not join", async (t) => {
  const at = await called(t);
  const own = at.agent("claude-code");
  const env = { LEMONADE_SESSION: "7" };
  assert.equal((await own.hook("SessionStart", "own", at.repo, { env })).stdout, "");
  assert.equal(at.file("claude-code", "own"), null, "its session is shown as LEMON's own work");

  // Cursor runs the hooks of Claude Code as well, with its own members beside theirs.
  const cursor = { cursor_version: "3.1.0", workspace_roots: [at.repo] };
  await at.agent("claude-code").hook("SessionStart", "twice", at.repo, cursor);
  assert.equal(at.file("claude-code", "twice"), null, "Cursor's own hook follows it");
  await at.agent("claude-code").hook("SessionStart", "usual", at.repo);
  assert.ok(at.file("claude-code", "usual")?.joined, "and every other one joins");
});

test("records that were emptied end the joining", async (t) => {
  const at = await called(t);
  const [{ id: project }] = await projectsOf(at.client);
  assert.ok(existsSync(join(at.root, "calls", "joins.json")));
  await at.client.rpc("app.empty", { project, change: "empty" });
  await at.agent("claude-code").start("second", at.repo);
  assert.equal(at.file("claude-code", "second"), null);
  assert.ok(!existsSync(join(at.root, "calls", "joins.json")), "nothing is left to look at");
});
