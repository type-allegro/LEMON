// A message, a pause, a stop and going on from the window for a conversation that was called
// (docs/inside.md section 3), with the real host, the real hook program and the stand-in agents. What
// `Call.reach` says before is compared with what the engine then does.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { standInAgents } from "../ext/support/standin.mjs";
import { start } from "./day.mjs";
import { cleanup, ensureHost, runHook, waitFor } from "./support.mjs";

ensureHost();

const CLAUDE = "claude-code";
const PAUSED = "Paused in LEMON. Wait: the person will resume this session.";
const STOPPED = "Stopped in LEMON. Stop working and end your turn now.";
const NO_HOOKS = "LEMON's hooks have not run in this conversation.";
/** How `reach` stands where nothing holds and nothing is refused. */
const by = (name, send, hold = null) => ({ by: name, send, why: null, hold });
const TOUCH = [
  { approve: { tool: "Bash", input: { command: "touch made.txt" } } },
  { run: "touch made.txt" },
];

/** A project with a window, and the stand-in agents that LEMON goes on with. */
async function begin(t) {
  const agents = standInAgents();
  const at = await start(t, { "src/a.txt": "one\n" }, { env: agents.env });
  cleanup(t).dir(agents.dir);
  const own = {
    HOME: at.home,
    USERPROFILE: at.home,
    CODEX_HOME: undefined,
    CLAUDE_CONFIG_DIR: undefined,
  };
  at.agents = agents;
  at.state = () => at.client.rpc("app.state", { project: at.project });
  at.call = async (one) => (await at.state()).calls.find(({ id }) => id === one.id);
  at.reach = async (one) => (await at.call(one)).reach;
  /** Waits until `reach` says this. */
  at.reaches = async (one, reach) => {
    let last;
    const same = async () => {
      last = await at.reach(one);
      return isDeepStrictEqual(last, reach);
    };
    await waitFor(same, { timeout: 15_000, label: "the reach" }).catch(() => {});
    assert.deepEqual(last, reach);
  };
  at.is = (one, state) =>
    waitFor(
      async () => {
        const call = await at.call(one);
        return call.state === state && call;
      },
      { timeout: 15_000, label: `${one.id} ${state}` },
    );
  let changes = 0;
  at.change = () => `words-${(changes += 1)}`;
  /** A command of the window for the session of a conversation. */
  at.asks = async (method, one, more) => {
    const { session } = await at.call(one);
    return at.client.rpc(method, { session, ...more, change: at.change() });
  };
  const hook = async (one, name, more) => {
    const cursor = one.agent === "cursor";
    const payload = {
      session_id: one.conversation,
      ...(cursor && {
        conversation_id: one.conversation,
        workspace_roots: [at.repo],
        cursor_version: "2026.12.15",
      }),
      hook_event_name: name,
      cwd: at.repo,
      ...more,
    };
    const done = await runHook(at.root, one.agent, payload, { env: own });
    assert.deepEqual([done.code, done.stderr], [0, ""]);
    return done.json;
  };
  at.hook = hook;
  /** The hook before a tool call, as the agent runs it. Answers why it is denied, else null. */
  at.tool = async (one) => {
    const cursor = one.agent === "cursor";
    const answer = await hook(one, cursor ? "preToolUse" : "PreToolUse", {
      tool_name: cursor ? "Shell" : "Bash",
      tool_input: { command: "ls" },
      tool_use_id: at.change(),
    });
    if (cursor) return answer.permission === "deny" ? answer.agent_message : null;
    if (answer === null) return null;
    const { hookEventName, permissionDecision, ...rest } = answer.hookSpecificOutput;
    assert.deepEqual([hookEventName, permissionDecision], ["PreToolUse", "deny"]);
    return rest.permissionDecisionReason;
  };
  /** The words LEMON gave to the agents it started, one entry for each message. */
  at.given = () =>
    agents
      .log()
      .filter(({ kind }) => kind === "in")
      .map(({ data }) => (typeof data === "string" ? JSON.parse(data) : data))
      .map((line) => {
        if (line.type === "user") return line.message.content;
        return ["turn/start", "turn/steer"].includes(line.method) ? line.params.input : null;
      })
      .filter((parts) => parts !== null)
      .map((parts) =>
        typeof parts === "string" ? parts : parts.map(({ text }) => text ?? "").join(""),
      );
  at.started = () =>
    agents
      .log()
      .filter(
        ({ kind, data }) => kind === "argv" && data.some((a) => ["-p", "app-server"].includes(a)),
      )
      .map(({ data }) => data);
  at.open = async () => (await at.state()).requests.filter(({ state }) => state === "open");
  /** A conversation that called, with a turn that is over. */
  at.rests = async (agent, conversation) => {
    const one = await at.talk(agent, conversation);
    await one.asked("Work on the lists");
    await one.done();
    await at.is(one, "idle");
    return one;
  };
  /** One of Claude Code or Codex with a turn that runs. */
  at.works = async (agent, conversation) => {
    const one = await at.talk(agent, conversation);
    await one.asked("Work on the lists");
    await at.is(one, "working");
    return one;
  };
  return at;
}

for (const [agent, name, conversation] of [
  [CLAUDE, "claude", "0a1b2c3d-0000-4000-8000-000000000101"],
  ["codex", "codex", "0a1b2c3d-0000-4000-8000-000000000102"],
])
  test(`${agent} at rest: a message goes on with the conversation in LEMON`, async (t) => {
    const at = await begin(t);
    at.agents.scenario(name, [{ expect: "user" }, ...TOUCH, { result: "Made it." }]);
    const one = await at.rests(agent, conversation);
    const before = await at.call(one);
    assert.deepEqual(before.reach, by("none", "takes"));
    const { delivered } = await at.asks("session.send", one, { text: "Now make the file." });
    assert.equal(delivered, "resumed");
    const [request] = await waitFor(async () => {
      const open = await at.open();
      return open.length > 0 && open;
    });
    assert.deepEqual(
      [request.call, request.where, request.via],
      [one.id, "window", "approval"],
      "nobody else can answer it",
    );
    const { calls, running } = await at.state();
    assert.equal(calls.length, 1, "it is the same conversation");
    const [after] = calls;
    assert.deepEqual(
      [after.id, after.origin, after.session, after.state, after.ended],
      [before.id, "called", before.session, "waiting", null],
    );
    assert.deepEqual(after.reach, by("lemon", "now"));
    assert.equal(running, 1, "LEMON runs its agent");
    assert.deepEqual(at.given(), ["Now make the file."]);
    if (agent === CLAUDE) {
      const [argv] = at.started();
      assert.equal(argv[argv.indexOf("--resume") + 1], conversation);
    }
    await at.client.rpc("approval.decide", {
      approval: request.id,
      decision: "allow",
      change: at.change(),
    });
    await at.is(one, "idle");
    assert.ok(existsSync(join(at.repo, "made.txt")));
    assert.equal((await at.state()).running, 0);
    const { events } = await at.client.rpc("app.events", {
      project: at.project,
      kinds: ["prompt"],
    });
    const words = events.find(({ text }) => text.text === "Now make the file.");
    assert.equal(words.call, one.id);
  });

for (const [agent, name, conversation] of [
  [CLAUDE, "claude", "0a1b2c3d-0000-4000-8000-000000000111"],
  ["codex", "codex", "0a1b2c3d-0000-4000-8000-000000000112"],
])
  test(`${agent} at work: a message is kept until the turn has ended`, async (t) => {
    const at = await begin(t);
    at.agents.scenario(name, [{ expect: "user" }, { result: "Used tabs." }]);
    const one = await at.works(agent, conversation);
    assert.deepEqual(await at.reach(one), by("none", "turn"));
    const sent = await at.asks("session.send", one, { text: "Use tabs." });
    assert.equal(sent.delivered, "control");
    await at.asks("session.send", one, { text: "And no blanks." });
    // A command that is refused takes nothing of it away.
    await assert.rejects(at.asks("session.pause", one), { message: NO_HOOKS });
    if (agent === CLAUDE) assert.equal(await at.tool(one), null, "no tool call takes it");
    await delay(1500);
    assert.deepEqual(at.started(), [], "the turn goes on in the terminal");
    assert.deepEqual((await at.reach(one)).send, "turn");
    await one.done();
    await waitFor(() => at.given().length > 0, { timeout: 15_000, label: "the words" });
    await at.is(one, "idle");
    assert.deepEqual(at.given(), ["Use tabs.\n\nAnd no blanks."], "both, and only once");
    assert.equal(at.started().length, 1);
    await at.reaches(one, by("lemon", "now"));
    assert.equal((await at.call(one)).ended, null);
  });

test("Claude Code: a pause holds at the next tool call until Continue", async (t) => {
  const at = await begin(t);
  const one = await at.works(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000121");
  assert.equal(await at.tool(one), null);
  await at.reaches(one, by("hooks", "turn"));
  await at.asks("session.pause", one);
  assert.deepEqual(await at.reach(one), by("hooks", "turn", "pause"));
  assert.equal(await at.tool(one), PAUSED);
  assert.equal(await at.tool(one), PAUSED, "each of them");
  await at.asks("session.continue", one);
  assert.deepEqual(await at.reach(one), by("hooks", "turn"));
  assert.equal(await at.tool(one), null);
  assert.equal((await at.call(one)).state, "working", "its turn went on underneath");
});

test("Claude Code: a stop holds until the turn has ended", async (t) => {
  const at = await begin(t);
  const one = await at.works(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000122");
  await at.tool(one);
  await at.asks("session.stop", one);
  await at.reaches(one, by("hooks", "turn", "stop"));
  assert.equal(await at.tool(one), STOPPED);
  await one.done();
  await at.reaches(one, by("hooks", "takes"));
  assert.equal((await at.call(one)).ended, null, "the conversation stays open");
  await one.asked("Now the prices");
  assert.equal(await at.tool(one), null, "the next turn is free");
});

test("Continue of an agent that ended its turn meanwhile starts nothing", async (t) => {
  const at = await begin(t);
  const one = await at.works(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000123");
  await at.tool(one);
  await at.asks("session.pause", one);
  await one.done();
  await at.is(one, "idle");
  assert.deepEqual(await at.reach(one), by("hooks", "takes", "pause"), "the pause goes on");
  await at.asks("session.continue", one);
  const call = await at.call(one);
  assert.deepEqual([call.state, call.reach], ["idle", by("hooks", "takes")]);
  assert.deepEqual(at.started(), []);
});

test("Continue with words: the hold goes, and the words reach the agent as a message does", async (t) => {
  const at = await begin(t);
  at.agents.scenario("claude", [{ expect: "user" }, { result: "Used tabs." }]);
  const works = await at.works(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000124");
  await at.tool(works);
  await at.asks("session.pause", works);
  await at.asks("session.continue", works, { text: "Go on with tabs." });
  assert.deepEqual(await at.reach(works), by("hooks", "turn"));
  assert.equal(await at.tool(works), null);
  assert.deepEqual(at.given(), [], "its turn runs");
  await works.done();
  await waitFor(() => at.given().length > 0, { timeout: 15_000, label: "the words" });
  assert.deepEqual(at.given(), ["Go on with tabs."]);
  await at.reaches(works, by("lemon", "now"));

  const rests = await at.works(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000125");
  await at.tool(rests);
  await at.asks("session.pause", rests);
  await rests.done();
  await at.is(rests, "idle");
  await at.asks("session.continue", rests, { text: "Now with blanks." });
  await waitFor(() => at.given().length > 1, { timeout: 15_000, label: "the words" });
  assert.deepEqual(at.given()[1], "Now with blanks.");
  await at.reaches(rests, by("lemon", "now"));
});

test("a message to a paused conversation lets it go on", async (t) => {
  const at = await begin(t);
  at.agents.scenario("claude", [{ expect: "user" }, { result: "Used tabs." }]);
  const one = await at.works(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000126");
  await at.tool(one);
  await at.asks("session.pause", one);
  const { delivered } = await at.asks("session.send", one, { text: "Use tabs." });
  assert.equal(delivered, "continued");
  assert.deepEqual(await at.reach(one), by("hooks", "turn"));
  assert.equal(await at.tool(one), null);
  await one.done();
  await waitFor(() => at.given().length > 0, { timeout: 15_000, label: "the words" });
  assert.deepEqual(at.given(), ["Use tabs."]);
});

test("a message that waits survives Pause and Continue without words", async (t) => {
  const at = await begin(t);
  at.agents.scenario("claude", [{ expect: "user" }, { result: "Used tabs." }]);
  const one = await at.works(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000127");
  await at.tool(one);
  await at.asks("session.send", one, { text: "Use tabs." });
  await at.asks("session.pause", one);
  await one.done();
  await at.is(one, "idle");
  await delay(1000);
  assert.deepEqual(at.given(), [], "a paused conversation waits with it");
  await at.asks("session.continue", one);
  await waitFor(() => at.given().length > 0, { timeout: 15_000, label: "the words" });
  assert.deepEqual(at.given(), ["Use tabs."]);
});

test("a message that waits is the next instruction after Stop", async (t) => {
  const at = await begin(t);
  at.agents.scenario("claude", [{ expect: "user" }, { result: "Used tabs." }]);
  const one = await at.works(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000128");
  await at.tool(one);
  await at.asks("session.send", one, { text: "Use tabs." });
  await at.asks("session.stop", one);
  assert.equal(await at.tool(one), STOPPED);
  await one.done();
  await waitFor(() => at.given().length > 0, { timeout: 15_000, label: "the words" });
  assert.deepEqual(at.given(), ["Use tabs."]);
});

test("no hook before a tool call ran: neither Pause nor Stop, and the engine says why", async (t) => {
  const at = await begin(t);
  for (const [agent, conversation] of [
    [CLAUDE, "0a1b2c3d-0000-4000-8000-000000000131"],
    ["codex", "0a1b2c3d-0000-4000-8000-000000000132"],
  ]) {
    const one = await at.works(agent, conversation);
    assert.deepEqual(await at.reach(one), by("none", "turn"));
    for (const method of ["session.pause", "session.stop", "session.interrupt"])
      await assert.rejects(at.asks(method, one), { message: NO_HOOKS }, `${agent} ${method}`);
    assert.deepEqual(await at.reach(one), by("none", "turn"));
  }
});

test("Cursor takes no message, and a pause and a stop hold at its hooks", async (t) => {
  const at = await begin(t);
  const one = {
    agent: "cursor",
    conversation: "0a1b2c3d-0000-4000-8000-000000000141",
    id: "cursor/0a1b2c3d-0000-4000-8000-000000000141",
  };
  await at.hook(one, "beforeSubmitPrompt", {
    generation_id: "g-1",
    model: "composer-2.5",
    prompt: "/lemon app Work on the lists",
    attachments: [],
    transcript_path: null,
  });
  const call = await waitFor(() => at.call(one));
  const refused = await at.asks("session.send", one, { text: "Use tabs." }).catch((error) => error);
  assert.equal(refused.message, "Cursor takes messages in its own chat.");
  const never = (hold) => ({ by: "hooks", send: "never", why: call.reach.why, hold });
  assert.deepEqual(call.reach, never(null));
  assert.deepEqual(
    [call.reach.why.code, call.reach.why.text],
    ["session.refused.cursor", refused.message],
  );
  await waitFor(async () => (await at.call(one)).state === "working");
  await at.asks("session.pause", one);
  assert.deepEqual(await at.reach(one), never("pause"));
  assert.equal(await at.tool(one), PAUSED);
  await assert.rejects(at.asks("session.continue", one, { text: "Use tabs." }), {
    message: refused.message,
  });
  assert.deepEqual(await at.reach(one), never("pause"), "nothing was lost unseen");
  await at.asks("session.continue", one);
  assert.equal(await at.tool(one), null);
  await at.asks("session.stop", one);
  assert.equal(await at.tool(one), STOPPED);
  await at.hook(one, "stop", { status: "completed", loop_count: 0 });
  await at.reaches(one, never(null));
});

for (const [agent, name, conversation] of [
  [CLAUDE, "claude", "0a1b2c3d-0000-4000-8000-000000000151"],
  ["codex", "codex", "0a1b2c3d-0000-4000-8000-000000000152"],
])
  test(`${agent} that ended goes on in LEMON, stops there and goes on again`, async (t) => {
    const at = await begin(t);
    at.agents.scenario(name, [
      ...[{ expect: "user" }, { result: "On it." }],
      ...[{ expect: "user" }, { result: "Used tabs." }],
    ]);
    const one = await at.rests(agent, conversation);
    await at.hook(one, "SessionEnd", { reason: "prompt_input_exit" });
    const over = await at.is(one, "ended");
    assert.deepEqual([over.ended.how, over.reach], ["closed", by("none", "takes")]);
    await at.asks("session.resume", one);
    await waitFor(() => at.given().length === 1);
    const on = await at.is(one, "idle");
    assert.deepEqual(
      [on.id, on.origin, on.session, on.ended, on.reach],
      [over.id, "called", over.session, null, by("lemon", "now")],
    );
    await at.asks("session.send", one, { text: "Use tabs." });
    await waitFor(() => at.given().length === 2);
    assert.equal(at.given()[1], "Use tabs.");
    await at.is(one, "idle");
    await at.asks("session.stop", one);
    const stopped = await at.is(one, "ended");
    assert.equal(stopped.ended.how, "closed", "no terminal has it");
    // LEMON runs no agent in it any more.
    await at.reaches(one, by("none", "takes"));
    await at.asks("session.resume", one);
    const again = await at.is(one, "idle");
    assert.deepEqual([again.ended, again.reach], [null, by("lemon", "now")]);
  });

test("LEMON's own agent pauses, takes words and stops", async (t) => {
  const at = await begin(t);
  at.agents.scenario("claude", [
    ...[{ expect: "user" }, { result: "Used tabs." }],
    ...[{ expect: "user" }, { sleep: 60_000 }],
  ]);
  const one = await at.rests(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000161");
  await at.asks("session.send", one, { text: "Use tabs." });
  await waitFor(() => at.given().length === 1);
  await at.is(one, "idle");
  await at.asks("session.pause", one);
  assert.deepEqual(await at.reach(one), by("lemon", "now", "pause"));
  await at.asks("session.continue", one, { text: "Now the prices." });
  await waitFor(() => at.given().length === 2);
  assert.equal(at.given()[1], "Now the prices.");
  await at.is(one, "working");
  assert.deepEqual(await at.reach(one), by("lemon", "now"));
  await at.asks("session.stop", one);
  // Its terminal still has the conversation, which is that one's again.
  await at.is(one, "idle");
  await at.reaches(one, by("none", "takes"));
  assert.equal((await at.call(one)).ended, null);
});

test("what happens in the old terminal takes nothing from the conversation in LEMON", async (t) => {
  const at = await begin(t);
  at.agents.scenario("claude", [{ expect: "user" }, ...TOUCH, { result: "Made it." }]);
  const one = await at.rests(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000171");
  await at.asks("session.send", one, { text: "Now make the file." });
  await waitFor(async () => (await at.open()).length === 1);
  await at.hook(one, "SessionEnd", { reason: "prompt_input_exit" });
  await delay(2500);
  const { calls, requests, running } = await at.state();
  assert.deepEqual([calls[0].state, calls[0].ended], ["waiting", null]);
  assert.deepEqual(
    requests.map(({ state }) => state),
    ["open"],
  );
  assert.equal(running, 1);
  await assert.rejects(at.client.rpc("call.forget", { call: one.id, change: at.change() }), {
    message: "LEMON is running this conversation. Stop it first.",
  });
  assert.deepEqual(await at.client.rpc("app.stop", { change: at.change() }), { stopped: 1 });
  await at.is(one, "ended");
  await at.client.rpc("call.forget", { call: one.id, change: at.change() });
  assert.deepEqual((await at.state()).calls, []);
});

/** The live files: one for each agent process that is in a called conversation. */
const live = (at) =>
  readdirSync(join(at.root, "calls/live")).filter((file) => file.endsWith(".json"));

test("after LEMON's agent the conversation is the terminal's again, which still has it", async (t) => {
  const at = await begin(t);
  at.agents.scenario("claude", [{ expect: "user" }, { result: "Used tabs." }]);
  const one = await at.rests(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000181");
  await at.asks("session.send", one, { text: "Use tabs." });
  await waitFor(() => at.given().length === 1);
  await at.is(one, "idle");
  await at.asks("session.stop", one);
  assert.equal(live(at).length, 1, "the terminal is open");
  await at.reaches(one, by("none", "takes"));
  const { seq, calls } = await at.state();
  assert.deepEqual([calls[0].state, calls[0].ended], ["idle", null]);
  await delay(3000);
  assert.equal((await at.state()).seq, seq, "nothing is written while nothing happens");
  // What the person writes there is followed as before, and so is its end.
  await one.asked("Now the prices");
  await at.is(one, "working");
  assert.equal(await at.tool(one), null);
  await at.reaches(one, by("hooks", "turn"));
  await one.done();
  await at.is(one, "idle");
  await at.reaches(one, by("hooks", "takes"));
  await at.hook(one, "SessionEnd", { reason: "prompt_input_exit" });
  assert.equal((await at.is(one, "ended")).ended.how, "closed");
});

test("a conversation that LEMON went on with is opened again in a terminal", async (t) => {
  const at = await begin(t);
  at.agents.scenario("claude", [{ expect: "user" }, { result: "Used tabs." }]);
  const one = await at.rests(CLAUDE, "0a1b2c3d-0000-4000-8000-000000000182");
  await at.hook(one, "SessionEnd", { reason: "prompt_input_exit" });
  await at.is(one, "ended");
  await at.asks("session.send", one, { text: "Use tabs." });
  await waitFor(() => at.given().length === 1);
  await at.is(one, "idle");
  await at.asks("session.stop", one);
  await at.is(one, "ended");
  await at.hook(one, "SessionStart", { source: "resume" });
  const on = await at.is(one, "idle");
  assert.deepEqual([on.ended, on.reach], [null, by("none", "takes")]);
  await one.asked("Now the prices");
  await at.is(one, "working");
  await at.reaches(one, by("none", "turn"));
  await one.done();
  await at.is(one, "idle");
});

test("LEMON's own agent runs the person's hooks, and each request is asked once", async (t) => {
  const at = await begin(t);
  at.agents.scenario("codex", [{ expect: "user" }, ...TOUCH, { result: "Made it." }]);
  const one = await at.rests("codex", "0a1b2c3d-0000-4000-8000-000000000191");
  await at.asks("session.send", one, { text: "Now make the file." });
  await waitFor(async () => (await at.open()).length === 1);
  const answer = await at.hook(one, "PermissionRequest", {
    turn_id: "turn",
    tool_name: "Bash",
    tool_input: { command: "touch made.txt" },
    permission_mode: "default",
  });
  assert.equal(answer, null, "the hook leaves it to LEMON's own connection");
  assert.deepEqual(
    (await at.open()).map(({ where }) => where),
    ["window"],
  );
});

test("work that was started in the app takes a message at once", async (t) => {
  const at = await begin(t);
  at.agents.scenario("claude", [{ expect: "user" }, { result: "Done." }]);
  await at.client.rpc("session.start", {
    workspace: at.project,
    tool: CLAUDE,
    mode: "direct",
    prompt: "Work on the lists",
    change: at.change(),
  });
  const [call] = await waitFor(async () => {
    const { calls } = await at.state();
    return calls.length === 1 && calls[0].state === "idle" && calls;
  });
  assert.deepEqual([call.origin, call.reach], ["app", by("lemon", "now")]);
});
