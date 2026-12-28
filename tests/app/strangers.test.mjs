// The host of a window keeps nothing of a conversation that did not call LEMON, whatever speaks of it
// (docs/desktop.md section 6.8): its telemetry and its calls of LEMON's tools. With the real host.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { appHost, attachWindow, cleanup, ensureHost, makeRepo } from "./support.mjs";

ensureHost();

const stored = (root) => {
  const db = new DatabaseSync(join(root, "journal.sqlite"), { timeout: 5000 });
  try {
    const count = (table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
    return Object.fromEntries(
      ["workspaces", "sessions", "events", "decisions", "steps"].map((name) => [name, count(name)]),
    );
  } finally {
    db.close();
  }
};
const NOTHING = { workspaces: 0, sessions: 0, events: 0, decisions: 0, steps: 0 };

test("telemetry of a conversation that did not call is taken and kept nowhere", async (t) => {
  const { root } = await appHost(t);
  const { client } = await attachWindow(t, root);
  const { otlp } = await client.rpc("journal.status", {});
  const token = readFileSync(join(root, "otlp.token"), "utf8").trim();
  const text = (key, value) => ({ key, value: { stringValue: value } });
  const record = {
    timeUnixNano: String(BigInt(Date.now()) * 1_000_000n),
    body: { stringValue: "claude_code.user_prompt" },
    attributes: [
      text("event.name", "user_prompt"),
      text("session.id", "5d9f0c1e-0000-4000-8000-0000000000aa"),
      text("prompt", "Nobody should read this."),
    ],
  };
  const reply = await fetch(`http://127.0.0.1:${otlp.port}/v1/logs`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      resourceLogs: [
        {
          resource: { attributes: [text("service.name", "claude-code")] },
          scopeLogs: [{ scope: { name: "test" }, logRecords: [record] }],
        },
      ],
    }),
  });
  assert.equal(reply.status, 200, "the agent sends on as if it were read");
  assert.deepEqual(stored(root), NOTHING);
});

test("a call of a tool from a conversation nobody knows is refused and opens no project", async (t) => {
  const { root } = await appHost(t);
  const { client } = await attachWindow(t, root);
  const { dir, repo } = makeRepo();
  cleanup(t).dir(dir);
  const who = { name: "claude-code", version: "2.1.358" };
  const note = { key: "month", value: "A month starts on the 1st." };
  const link = { ancestry: [], cwd: repo, client: who };
  const call = { tool: "note_assumption", arguments: note, client: who, link };
  await assert.rejects(client.rpc("mcp.call", call), /LEMON is not open for this conversation/);
  // The server of an agent writes a document when no host answers, and the next host reads it.
  const left = { tool: "note_assumption", arguments: note, client: who, link };
  const spool = { v: 1, source: "mcp", phase: "post", at: Date.now(), cwd: repo, payload: left };
  const read = client.rpc("journal.record", { source: "mcp", payload: spool });
  await assert.rejects(read, /LEMON is not open for this conversation/);
  assert.deepEqual(stored(root), NOTHING);
});
