// The MCP server in the app: tools only in a conversation that called LEMON (docs/desktop.md sections
// 8.5 and 8.6). The real program runs below a stand-in for the agent's process. Synthetic data only;
// no model, no network and no agent program.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  atEnd,
  Client,
  appHost,
  attachWindow,
  binary,
  ensureHost,
  hook,
  makeRepo,
  record,
  scratch,
  waitFor,
} from "./support.mjs";

ensureHost();

const SIX = [
  "get_plan",
  "set_plan",
  "report_progress",
  "ask_decision",
  "note_assumption",
  "report_step",
];
const READING = ["get_decisions", "get_code_flow", "impact_of", "why_line", "recent_changes"];
const NOT_CALLED = "LEMON is not open for this conversation, so nothing was recorded.";
const PLAN = {
  title: "Export dates",
  features: [
    {
      name: "Dates",
      steps: [
        { id: "read", name: "Read dates", size: 1 },
        { id: "write", name: "Write dates", size: 3, after: ["read"] },
      ],
    },
  ],
};

/**
 * Stands in for the process of an agent: it runs one hook, whose record names this process as the
 * host names it, and then the MCP server, which it gives its own input and output.
 */
const AGENT = `
const { spawn, spawnSync } = require("node:child_process");
const [binary, root, hooks] = process.argv.slice(1);
const input = JSON.stringify({ session_id: "s", hook_event_name: "SessionStart", cwd: hooks });
const record = ["record", "--root", hooks, "--source", "claude-code", "--phase", "post"];
spawnSync(binary, record, { input, windowsHide: true });
spawn(binary, ["mcp", "--root", root], { stdio: "inherit", windowsHide: true })
  .on("exit", (code) => process.exit(code ?? 1));`;

/** A data folder of the app with a host, a window and a project, and what a call leaves there. */
async function app(t) {
  const { root, clean, client, ...host } = await appHost(t);
  const window = await attachWindow(t, root);
  // The window writes it at each start (section 5.6).
  writeFileSync(join(root, "app.json"), JSON.stringify({ v: 1, program: "lemonade-app" }));
  const { repo, dir } = makeRepo();
  clean.dir(dir);
  const workspace = (await client.rpc("journal.open", { root: repo })).id;
  /** The conversation calls LEMON: its call file, and what the host keeps of it. */
  const call = (agent, conversation) => {
    const folder = join(root, "calls", agent);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = { v: 1, agent, conversation, cwd: repo, called: Date.now(), times: 1 };
    writeFileSync(join(folder, `${conversation}.json`), JSON.stringify(file));
    const db = new DatabaseSync(join(root, "journal.sqlite"));
    db.exec("PRAGMA busy_timeout=10000");
    db.prepare(
      `INSERT OR REPLACE INTO called(agent, conversation, workspace, cwd, called, times, seq)
       VALUES (?, ?, ?, ?, ?, 1, 1)`,
    ).run(agent, conversation, workspace, repo, file.called);
    db.close();
  };
  return { ...host, root, clean, client, window, repo, workspace, call };
}

/** An agent of the name `client` with its MCP server. */
async function agent(t, root, client, cwd) {
  const hooks = scratch("hooks");
  const child = spawn(process.execPath, ["-e", AGENT, binary, root, hooks], {
    cwd,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
  });
  const pending = new Map();
  const changes = [];
  let nextId = 1;
  child.stdin.on("error", () => {});
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id !== undefined) pending.get(message.id)?.(message);
    else if (message.method === "notifications/tools/list_changed") changes.push(message);
  });
  const send = (message) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`No answer to ${method}`)), 30_000);
      pending.set(id, (message) => (clearTimeout(timer), resolve(message)));
      send({ id, method, params });
    });
  const end = async () => {
    if (child.exitCode !== null || child.signalCode) return;
    const done = once(child, "close");
    child.stdin.end();
    await done;
  };
  atEnd(t, end);
  const unknown = await request("server/discover");
  const answer = await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: client, version: "1.0.0" },
  });
  send({ method: "notifications/initialized" });
  // The hook ran before the server started, so its record is there.
  const [file] = readdirSync(join(hooks, "spool"));
  const { ancestry } = JSON.parse(readFileSync(join(hooks, "spool", file), "utf8"));
  const { start } = ancestry.find((process) => process.pid === child.pid);
  const live = join(root, "calls", "live", `${child.pid}-${start}`);
  return {
    unknown,
    capabilities: answer.result.capabilities,
    instructions: answer.result.instructions,
    changes,
    end,
    ready: () => existsSync(`${live}.ready`),
    /** What the hooks write when the process enters a called conversation, and leaves it. */
    enter(conversation) {
      mkdirSync(join(root, "calls", "live"), { recursive: true, mode: 0o700 });
      const now = { v: 1, agent: "claude-code", conversation };
      writeFileSync(`${live}.json`, JSON.stringify(now));
    },
    leave() {
      for (const ending of ["json", "ready"]) rmSync(`${live}.${ending}`, { force: true });
    },
    tools: async () => (await request("tools/list")).result.tools.map((tool) => tool.name),
    async say(name, args = {}, meta = undefined) {
      const { result } = await request("tools/call", { name, arguments: args, _meta: meta });
      return { text: result.content[0].text, error: result.isError === true };
    },
  };
}

test("Claude Code has the tools while its process is in a called conversation", async (t) => {
  const { root, client, repo, workspace, call } = await app(t);
  const claude = await agent(t, root, "claude-code", repo);
  assert.equal(claude.unknown.error.code, -32601, "before initialize");
  assert.equal(claude.capabilities.tools.listChanged, true);
  assert.equal(claude.instructions, undefined);
  assert.deepEqual(await claude.tools(), []);
  assert.deepEqual(await claude.say("get_plan"), { text: NOT_CALLED, error: false });
  assert.equal(claude.ready(), false);

  // Called.
  call("claude-code", "a");
  claude.enter("a");
  await waitFor(() => claude.ready(), { label: "the tools to be there" });
  assert.equal(claude.changes.length, 1);
  const names = await claude.tools();
  assert.deepEqual(names.slice(0, 6), SIX);
  assert.deepEqual(names.slice(6).sort(), [...READING].sort());
  assert.equal(
    (await claude.say("set_plan", PLAN)).text,
    'Stored the plan "Export dates": 1 feature, 2 steps. The plan is at 0%.',
  );
  const done = { changes: [{ op: "done", step: "read" }] };
  assert.equal(
    (await claude.say("report_progress", done)).text,
    "Stored: done read. The plan is at 25%.",
  );
  const plan = await client.rpc("plan.show", { workspace });
  assert.deepEqual(plan.steps[0].owners, ["claude-code/a"]);
  assert.equal(plan.percent.value, 25);
  assert.match((await claude.say("get_decisions")).text, /no decisions/);
  assert.equal((await claude.say("report_step", { kind: "plan", text: "x" })).error, true);

  // `/clear`: the new conversation did not call.
  claude.leave();
  await waitFor(() => claude.changes.length === 2, { label: "the tools to go" });
  assert.deepEqual(await claude.tools(), []);
  assert.equal((await claude.say("report_progress", done)).text, NOT_CALLED);

  // Called again, from the conversation after it.
  call("claude-code", "b");
  claude.enter("b");
  await waitFor(() => claude.ready(), { label: "the tools to be there again" });
  assert.equal(claude.changes.length, 3);
  assert.equal((await claude.tools()).length, 11);
  assert.match((await claude.say("get_plan")).text, /^Plan "Export dates" \(active\): 25%/);
  const start = { changes: [{ op: "start", step: "write" }] };
  assert.equal((await claude.say("report_progress", start)).error, false);
  const after = await client.rpc("plan.show", { workspace });
  assert.deepEqual(after.steps[1].owners, ["claude-code/b"]);

  await claude.end();
  assert.equal(claude.ready(), false, "the tools end with the server");
});

test("Codex lists six tools always and is served in the threads that called", async (t) => {
  const { root, client, repo, workspace, call } = await app(t);
  const codex = await agent(t, root, "codex-mcp-client", repo);
  assert.equal(codex.capabilities.tools.listChanged, false);
  assert.deepEqual(await codex.tools(), SIX);
  const thread = { threadId: "019b-1" };
  for (const name of SIX) {
    assert.deepEqual(await codex.say(name, {}, thread), { text: NOT_CALLED, error: false }, name);
  }
  assert.equal((await codex.say("set_plan", PLAN)).text, NOT_CALLED, "no thread is named");
  assert.equal(await client.rpc("plan.show", { workspace }), null);
  assert.deepEqual((await client.rpc("journal.sessions", { workspace, limit: 10 })).sessions, []);

  call("codex", "019b-1");
  assert.match((await codex.say("set_plan", PLAN, thread)).text, /^Stored the plan/);
  assert.equal((await codex.say("get_plan", {}, { threadId: "019b-2" })).text, NOT_CALLED);
  const wrong = { changes: [{ op: "start", step: "reed" }] };
  const refused = await codex.say("report_progress", wrong, thread);
  assert.equal(refused.error, true);
  assert.match(refused.text, /^Change 1 \(start\): .*read/);
  const noted = await codex.say("note_assumption", { key: "limit", value: "10" }, thread);
  assert.deepEqual(noted, { text: "Noted for LEMON: limit = 10", error: false });
});

test("Cursor is served when its only running conversation of the project called", async (t) => {
  const { root, client, repo, workspace, call } = await app(t);
  const cursor = await agent(t, root, "cursor-agent", repo);
  assert.deepEqual(await cursor.tools(), SIX);
  assert.equal((await cursor.say("get_plan")).text, NOT_CALLED);
  assert.deepEqual((await client.rpc("journal.sessions", { workspace, limit: 10 })).sessions, []);
  call("cursor", "c-1");
  const prompt = {
    conversation_id: "c-1",
    generation_id: "g-1",
    hook_event_name: "beforeSubmitPrompt",
    cursor_version: "2026.12.15",
    workspace_roots: [repo],
    prompt: "Export the dates",
  };
  assert.equal((await record(root, prompt, { source: "cursor" })).code, 0);
  assert.match((await cursor.say("set_plan", PLAN)).text, /^Stored the plan/);
  const plan = await client.rpc("plan.show", { workspace });
  assert.equal(plan.steps[0].by.conversation, "cursor/c-1");
});

test("a plan that is asked about with nobody to ask stays proposed", async (t) => {
  const { root, client, repo, workspace, call, window } = await app(t);
  // Nobody can be asked: the window is gone, and its host stays for 10 s.
  await window.close();
  call("codex", "019b-1");
  const codex = await agent(t, root, "codex", repo);
  const thread = { threadId: "019b-1" };
  const { text, error } = await codex.say("set_plan", { ...PLAN, ask: true }, thread);
  assert.equal(error, false);
  assert.match(text, /No LEMON window is open to ask in\. Ask the person in the conversation/);
  assert.equal((await client.rpc("plan.show", { workspace })).state, "proposed");
  const start = { changes: [{ op: "start", step: "read" }] };
  await codex.say("report_progress", start, thread);
  assert.equal((await client.rpc("plan.show", { workspace })).state, "active");
});

test("without a host the tools say that no window is open and start none", async (t) => {
  const { root, repo, call, process: host, client } = await app(t);
  call("claude-code", "a");
  const claude = await agent(t, root, "claude-code", repo);
  claude.enter("a");
  await waitFor(() => claude.ready(), { label: "the tools to be there" });
  const gone = once(host, "exit");
  await client.rpc("shutdown").catch(() => undefined);
  await gone;
  const said = await claude.say("report_progress", { changes: [{ op: "start", step: "read" }] });
  assert.deepEqual(said, {
    text: "No LEMON window is open, so nothing was recorded. The task goes on as usual.",
    error: false,
  });
  const ask = await claude.say("set_plan", { ...PLAN, ask: true });
  assert.match(ask.text, /was not stored and nobody was asked/);
  await delay(500);
  const again = new Client(root);
  t.after(() => again.close());
  await assert.rejects(again.rpc("hello"));
});

test("a data folder of the engine alone serves every conversation with its nine tools", async (t) => {
  const root = join(scratch("engine"), "data");
  const claude = await agent(t, root, "claude-code", makeRepo().repo);
  assert.equal(claude.capabilities.tools.listChanged, false);
  assert.match(claude.instructions, /follows your work in LEMON/);
  const names = await claude.tools();
  assert.equal(names.length, 9);
  assert.ok(names.includes("request_approval") && !names.includes("get_plan"));
});
