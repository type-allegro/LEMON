// The whole way of a call and of a request (docs/desktop.md chapters 5 and 7) with the real hook
// program and the real host. hook.test.mjs plays the host and requests.test.mjs plays the hook; here
// only the agent and the clicks in the window are played, with the payloads the agents really send.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  appHost,
  attachWindow,
  cleanup,
  ensureHost,
  makeRepo,
  runHook,
  scratch,
  startHook,
  waitFor,
} from "./support.mjs";

ensureHost();

const payloads = (agent, event) =>
  JSON.parse(readFileSync(new URL(`./payloads/${agent}.json`, import.meta.url), "utf8")).filter(
    (one) => one.event === event,
  );
const CALL = {
  "claude-code": "UserPromptExpansion",
  codex: "UserPromptSubmit",
  cursor: "beforeSubmitPrompt",
};
const END = { "claude-code": "SessionEnd", codex: "SessionEnd", cursor: "sessionEnd" };
const idOf = (payload) => payload.conversation_id ?? payload.session_id;

/** A host with its window and a project, and the agent's hooks with a home folder of their own. */
async function start(t) {
  const clean = cleanup(t);
  const home = clean.dir(scratch("home"));
  // In the home folder: on Windows LEMON takes no other place (docs/remote.md, decision 1).
  const host = await appHost(t, { clean, root: join(home, "data") });
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  const window = await attachWindow(t, host.root);
  const env = {
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: undefined,
    CLAUDE_CONFIG_DIR: undefined,
  };
  /** The payload as the agent would send it from the project. */
  const here = (payload) => ({
    ...payload,
    cwd: repo,
    ...(payload.workspace_roots && { workspace_roots: [repo] }),
    ...(payload.transcript_path && { transcript_path: join(home, "transcript.jsonl") }),
  });
  let changes = 0;
  const at = {
    ...host,
    window,
    repo,
    home,
    hook: (agent, payload) => runHook(host.root, agent, here(payload), { env }),
    begin: (agent, payload, after) => startHook(host.root, agent, here(payload), { env, after }),
    state: () => at.window.client.rpc("app.state"),
    /** What the click on a button of the card sends. */
    decide: (request, decision, more = {}) =>
      at.window.client.rpc("approval.decide", {
        approval: request.id,
        decision,
        ...more,
        change: `click-${(changes += 1)}`,
      }),
  };
  /** The card of the request that waits. */
  at.card = () =>
    waitFor(async () => (await at.state()).requests.find(({ state }) => state === "open"), {
      label: "a card",
    });
  at.call = async (agent) => {
    const [{ payload }] = payloads(agent, CALL[agent]);
    const done = await at.hook(agent, payload);
    assert.deepEqual([done.code, done.stderr], [0, ""], agent);
    const { calls } = await at.state();
    const id = `${agent}/${idOf(payload)}`;
    assert.ok(
      calls.some((call) => call.id === id && call.ended === null),
      `${id} is in the window`,
    );
    return { id, conversation: idOf(payload) };
  };
  return at;
}

const decisionOf = ({ code, stderr, json }) => {
  assert.deepEqual([code, stderr], [0, ""]);
  return json.hookSpecificOutput.decision;
};

test("every request of Claude Code is a card, and the answer in the window reaches it", async (t) => {
  const at = await start(t);
  const { conversation, id } = await at.call("claude-code");
  const kinds = { ExitPlanMode: "plan", AskUserQuestion: "question" };
  for (const { about, payload } of payloads("claude-code", "PermissionRequest")) {
    const sent = { ...payload, session_id: conversation };
    if (payload.tool_name.startsWith("mcp__lemonade__")) {
      const own = decisionOf(await at.hook("claude-code", sent));
      assert.equal(own.behavior, "allow", "LEMON's own tool needs nobody");
      assert.deepEqual(
        (await at.state()).requests.filter(({ state }) => state === "open"),
        [],
      );
      continue;
    }
    for (const decision of ["allow", "deny"]) {
      const hook = at.begin("claude-code", sent);
      const card = await at.card();
      assert.equal(card.kind, kinds[payload.tool_name] ?? "tool", about);
      assert.deepEqual([card.call, card.where, card.via], [id, "both", "approval"], about);
      const question = card.kind === "question" && decision === "allow";
      const answers = {
        "Which color?": "Blue",
        "Which size?": "아주 작게",
        "Which extras?": ["Lid", "Box"],
      };
      await at.decide(card, decision, {
        ...(question && { answers }),
        ...(decision === "deny" && { reason: "나중에" }),
      });
      const answer = decisionOf(await hook.done);
      if (decision === "deny") {
        assert.equal(answer.behavior, "deny", about);
        assert.match(answer.message, /나중에/, about);
        assert.deepEqual(Object.keys(answer).sort(), ["behavior", "message"]);
        continue;
      }
      const said = { ...answers, "Which extras?": "Lid, Box" };
      const back = question || payload.tool_name === "ExitPlanMode";
      const input = question ? { ...payload.tool_input, answers: said } : payload.tool_input;
      assert.deepEqual(answer, { behavior: "allow", ...(back && { updatedInput: input }) }, about);
    }
  }
});

test("a command of Codex waits for the window, and the terminal gets it on request", async (t) => {
  const at = await start(t);
  const { conversation } = await at.call("codex");
  const [{ payload }] = payloads("codex", "PermissionRequest");
  const sent = { ...payload, session_id: conversation };
  const answers = {
    allow: { behavior: "allow" },
    deny: { behavior: "deny", message: "The person denied this in the LEMON window." },
    terminal: null,
  };
  for (const [decision, expected] of Object.entries(answers)) {
    const hook = at.begin("codex", sent);
    const card = await at.card();
    assert.equal(card.where, "window");
    await at.decide(card, decision);
    const done = await hook.done;
    if (expected) assert.deepEqual(decisionOf(done), expected);
    else assert.deepEqual([done.code, done.stdout], [0, ""], "Codex asks in the terminal now");
  }
});

test("a risky command of Cursor can be stopped in the window", async (t) => {
  const at = await start(t);
  const { conversation } = await at.call("cursor");
  const [{ payload }] = payloads("cursor", "beforeShellExecution");
  const plain = await at.hook("cursor", { ...payload, conversation_id: conversation });
  assert.deepEqual([plain.code, plain.stdout], [0, ""], "Cursor's own rules ask");
  const risky = {
    ...payload,
    conversation_id: conversation,
    command: "git push --force origin main",
  };
  const hook = at.begin("cursor", risky);
  await at.decide(await at.card(), "deny", { reason: "Not today" });
  const { json } = await hook.done;
  assert.equal(json.permission, "deny");
  assert.match(json.agent_message, /Not today/);
});

test("what the window closes, the agent asks itself, and the end of a conversation is told", async (t) => {
  const at = await start(t);
  for (const agent of ["claude-code", "codex"]) {
    const { conversation } = await at.call(agent);
    const [{ payload }] = payloads(agent, "PermissionRequest");
    const hook = at.begin(agent, { ...payload, session_id: conversation });
    await at.card();
    await at.window.close();
    const done = await hook.done;
    assert.deepEqual([done.code, done.stdout], [0, ""], agent);
    at.window = await attachWindow(t, at.root);
  }
  for (const agent of Object.keys(END)) {
    const { id, conversation } = await at.call(agent);
    const [{ payload }] = payloads(agent, END[agent]);
    const own = payload.conversation_id ? "conversation_id" : "session_id";
    assert.equal((await at.hook(agent, { ...payload, [own]: conversation })).code, 0);
    const { calls } = await at.state();
    assert.ok(calls.find((call) => call.id === id).ended, `${id} ended`);
  }
});

/** The lines an agent wrote, of the conversation `id` in `repo` and written until now. */
function transcript(name, id, repo) {
  const text = readFileSync(new URL(`./transcripts/${name}.jsonl`, import.meta.url), "utf8");
  const lines = text.trim().split("\n");
  const all = lines.map((line) => JSON.parse(line));
  const own = all.find((line) => line.sessionId)?.sessionId ?? all[0].payload.id;
  const cwd = all.find((line) => line.cwd)?.cwd ?? all[0].payload.cwd;
  const times = all.flatMap(({ timestamp }) => (timestamp ? [Date.parse(timestamp)] : []));
  const later = Date.now() - times.at(-1);
  return lines.map((line, i) => {
    const moved = line.replaceAll(own, id).replaceAll(JSON.stringify(cwd), JSON.stringify(repo));
    if (!all[i].timestamp) return moved;
    const timestamp = new Date(Date.parse(all[i].timestamp) + later).toISOString();
    return JSON.stringify({ ...JSON.parse(moved), timestamp });
  });
}

test("a conversation works until its turn ends, and then waits for the person", async (t) => {
  const at = await start(t);
  const file = join(at.home, "transcript.jsonl");
  const ends = {
    "claude-allowed-in-terminal": ["claude-code", (line) => line.includes('"end_turn"')],
    "codex-hook-allow-and-deny": ["codex", (line) => line.includes('"task_complete"')],
  };
  for (const [name, [agent, isEnd]] of Object.entries(ends)) {
    const [{ payload }] = payloads(agent, CALL[agent]);
    const lines = transcript(name, idOf(payload), at.repo);
    const end = lines.findIndex(isEnd);
    const write = (some) => appendFileSync(file, some.map((line) => line + "\n").join(""));
    writeFileSync(file, "");
    write(lines.slice(0, end));
    const { id } = await at.call(agent);
    const is = (state) =>
      waitFor(async () => (await at.state()).calls.find((call) => call.id === id).state === state, {
        label: `${name}: ${state}`,
      });
    await is("working");
    write(lines.slice(end));
    await is("idle");
  }
});

test("an end that is heard after the next start ends nothing", async (t) => {
  const at = await start(t);
  for (const agent of ["cursor", "codex"]) {
    const { id, conversation } = await at.call(agent);
    const own = agent === "cursor" ? "conversation_id" : "session_id";
    const sent = (event) => ({ ...payloads(agent, event)[0].payload, [own]: conversation });
    const ended = async () => (await at.state()).calls.find((call) => call.id === id).ended;
    // Cursor starts the next hook before the last one is over.
    let send;
    const end = at.begin(agent, sent(END[agent]), new Promise((resolve) => (send = resolve)));
    await delay(500);
    const begin = await at.hook(agent, sent(agent === "cursor" ? "sessionStart" : "SessionStart"));
    assert.equal(begin.code, 0);
    send();
    assert.equal((await end.done).code, 0);
    assert.equal(await ended(), null, `${id} goes on`);
    // The same end, heard in its order.
    assert.equal((await at.hook(agent, sent(END[agent]))).code, 0);
    assert.ok(await ended(), `${id} ended`);
  }
});

/** The conversation of a called Claude Code whose transcript the test writes. */
async function written(at) {
  const file = join(at.home, "transcript.jsonl");
  writeFileSync(file, "");
  const { id, conversation } = await at.call("claude-code");
  let count = 0;
  const say = (type, more) => {
    const line = {
      type,
      uuid: `line-${(count += 1)}`,
      sessionId: conversation,
      cwd: at.repo,
      version: "2.1.358",
      timestamp: new Date().toISOString(),
      ...more,
    };
    appendFileSync(file, JSON.stringify(line) + "\n");
  };
  const lines = {
    asks: (call, name, input) =>
      say("assistant", {
        message: {
          id: `msg_${count}`,
          role: "assistant",
          content: [{ type: "tool_use", id: call, name, input }],
        },
      }),
    allowed: (call, name, input) => say("call-started", { toolUseId: call, name, input }),
    refused: (call) =>
      say("user", {
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: call,
              is_error: true,
              content:
                "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.",
            },
          ],
        },
        toolUseResult: "User rejected tool use",
        toolDenialKind: "user-rejected",
        toolDenialBeforeRun: true,
        toolDenialByPerson: true,
      }),
  };
  return { id, conversation, lines };
}

const asking = (conversation, tool, input, more) => ({
  ...payloads("claude-code", "PermissionRequest")[0].payload,
  session_id: conversation,
  tool_name: tool,
  tool_input: input,
  ...more,
});
/** The request that names `word`, once it ended. */
const over = (at, word) =>
  waitFor(
    async () => {
      const { requests } = await at.state();
      return requests.find((one) => one.ended && JSON.stringify(one.detail).includes(word));
    },
    { interval: 20, label: `the end of ${word}` },
  );

test("an answer in the terminal closes its request also when the host hears of it later", async (t) => {
  const at = await start(t);
  const { conversation, lines } = await written(at);
  for (const [call, answer, how, said] of [
    ["toolu_1", "allowed", "allowed", "Allowed in Claude Code"],
    ["toolu_2", "refused", "denied", "Denied in Claude Code"],
  ]) {
    const input = { command: `make ${call}` };
    lines.asks(call, "Bash", input);
    let send;
    const held = new Promise((resolve) => (send = resolve));
    const hook = at.begin("claude-code", asking(conversation, "Bash", input), held);
    await delay(400);
    lines[answer](call, "Bash", input);
    // The host reads the line before it hears of the request.
    await delay(400);
    send();
    const { ended } = await over(at, input.command);
    assert.deepEqual([ended.how, ended.by, ended.text.text], [how, "terminal", said]);
    const done = await hook.done;
    assert.deepEqual([done.code, done.stdout], [0, ""], "the hook says nothing");
  }
});

test("a tool that only Claude Code can allow waits there, and its hook does not", async (t) => {
  const at = await start(t);
  const { id, conversation, lines } = await written(at);
  const tool = "mcp__docs__publish";
  for (const [call, answer, how, said] of [
    ["toolu_1", "allowed", "allowed", "Allowed in Claude Code"],
    ["toolu_2", "refused", "denied", "Denied in Claude Code"],
  ]) {
    const input = { page: `Release ${call}` };
    lines.asks(call, tool, input);
    const only = asking(conversation, tool, input, { permission_suggestions: [] });
    const hook = at.begin("claude-code", only);
    // One that waits would do so until the test is over.
    const waits = setTimeout(() => hook.child.kill(), 5000);
    const done = await hook.done;
    clearTimeout(waits);
    assert.deepEqual([done.code, done.stdout], [0, ""]);
    const card = await at.card();
    assert.deepEqual([card.call, card.where, card.can], [id, "terminal", []]);
    await assert.rejects(at.decide(card, "allow"), /This request is in Claude Code now/);
    lines[answer](call, tool, input);
    const { ended } = await over(at, input.page);
    assert.deepEqual([ended.how, ended.by, ended.text.text], [how, "terminal", said]);
  }
  // A server whose tool can be allowed from here waits for the window.
  const offer = [
    {
      type: "addRules",
      rules: [{ toolName: tool }],
      behavior: "allow",
      destination: "localSettings",
    },
  ];
  const input = { page: "Notes" };
  const other = asking(conversation, tool, input, { permission_suggestions: offer });
  const hook = at.begin("claude-code", other);
  const card = await at.card();
  assert.equal(card.where, "both");
  await at.decide(card, "allow");
  assert.equal(decisionOf(await hook.done).behavior, "allow");
});
