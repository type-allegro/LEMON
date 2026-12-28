// What the requests of the agents' hooks leave in the store (docs/desktop.md sections 7.1 to 7.13),
// with each real payload of tests/app/payloads and the real host.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { atEnd, Client, appHost, attachWindow, ensureHost, makeRepo } from "./support.mjs";

ensureHost();

const CONVERSATION = "0a1b2c3d-0000-4000-8000-000000000001";
const payloads = (agent, event) =>
  JSON.parse(readFileSync(new URL(`./payloads/${agent}.json`, import.meta.url), "utf8")).filter(
    (one) => one.event === event,
  );

/** The host of a window with a project whose conversations called LEMON. */
async function start(t, { attach = true } = {}) {
  const host = await appHost(t);
  const { dir, repo } = makeRepo();
  host.clean.dir(dir);
  const { id } = await host.client.rpc("journal.open", { root: repo });
  const db = new DatabaseSync(join(host.root, "journal.sqlite"));
  atEnd(t, () => db.close());
  db.exec("PRAGMA busy_timeout=5000");
  // What `call.open` stores of a call.
  for (const agent of ["claude-code", "codex", "cursor"])
    db.prepare(
      `INSERT INTO called(agent, conversation, workspace, cwd, called, times, seq)
       VALUES (?, ?, ?, ?, 5, 1, 1)`,
    ).run(agent, CONVERSATION, id, repo);
  const window = attach ? await attachWindow(t, host.root) : null;
  /** A hook program: one connection that asks and then waits. */
  const hook = (agent = "claude-code") => {
    const client = new Client(host.root);
    t.after(() => client.close());
    return {
      client,
      ask: (payload) =>
        client.rpc("approval.request", {
          agent,
          conversation: CONVERSATION,
          payload: { ...payload, cwd: repo },
          process: null,
        }),
      wait: (id, timeoutMs = 1000) => client.rpc("approval.wait", { ids: [id], timeoutMs }),
    };
  };
  return { ...host, repo, workspace: id, db, window, hook };
}

const rows = (host) =>
  host.db.prepare("SELECT kind, agent, place, subagent, how, ended_by FROM asks ORDER BY n").all();

test("each request of Claude Code is kept as what it is", async (t) => {
  const host = await start(t);
  const kinds = {
    "a command": "tool",
    "a command of a subagent": "tool",
    "a new file": "tool",
    "an edit": "tool",
    "a plan to start": "plan",
    questions: "question",
    "a web search": "tool",
    "a tool of an MCP server": null,
  };
  const asked = payloads("claude-code", "PermissionRequest");
  assert.deepEqual(asked.map((one) => one.about).sort(), Object.keys(kinds).sort());
  for (const { about, payload } of asked) {
    const before = rows(host).length;
    const answer = await host.hook().ask(payload);
    if (kinds[about] === null) {
      // The tool is LEMON's own.
      assert.equal(answer.decided.decision, "allow");
      assert.equal(rows(host).length, before);
      continue;
    }
    assert.equal(answer.decided, null, about);
    const row = rows(host).at(-1);
    assert.deepEqual(
      { ...row },
      {
        kind: kinds[about],
        agent: "claude-code",
        place: "both",
        subagent: payload.agent_type ?? null,
        how: null,
        ended_by: null,
      },
      about,
    );
  }
});

test("Codex asks in the window first and Cursor only for a risk", async (t) => {
  const host = await start(t);
  const [command] = payloads("codex", "PermissionRequest");
  const { approval } = await host.hook("codex").ask(command.payload);
  assert.equal(approval.detail.command, command.payload.tool_input.command);
  const [touch] = payloads("cursor", "beforeShellExecution");
  assert.deepEqual(await host.hook("cursor").ask(touch.payload), { leave: true });
  const risky = { ...touch.payload, command: "git push --force origin main" };
  assert.equal((await host.hook("cursor").ask(risky)).approval.tool, "cursor");
  assert.deepEqual(
    rows(host).map((row) => [row.agent, row.place]),
    [
      ["codex", "window"],
      ["cursor", "both"],
    ],
  );
});

test("a rule of the person answers without a card, for every agent", async (t) => {
  const host = await start(t);
  const command = {
    hook_event_name: "PermissionRequest",
    tool_name: "Bash",
    tool_input: { command: "npm run lint" },
  };
  const { approval } = await host.hook().ask(command);
  await host.window.client.rpc("approval.decide", {
    approval: approval.id,
    decision: "allowAlways",
    rule: {
      match: { commandPrefix: approval.detail.words },
      agent: "*",
      session: null,
      risk: [],
    },
    change: "always-1",
  });
  const next = await host.hook("codex").ask(command);
  assert.equal(next.decided.decision, "allow");
  assert.deepEqual(
    rows(host).map((row) => [row.how, row.ended_by]),
    [
      ["allowed", "window"],
      ["allowed", "rule"],
    ],
  );
});
