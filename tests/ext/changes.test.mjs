// Integration tests of Changes and MCP read tools through the real binary
// (docs/extension.md sections 13.9 CH6 and 10.7 M12), with synthetic hooks in a temporary git repo.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import {
  allEvents,
  binary,
  cleanup,
  ensureHost,
  hook,
  makeRepo,
  record,
  SANDBOX,
  serve,
  waitFor,
} from "./support/index.mjs";
import { strictClient } from "./support/mcp-schema.mjs";

ensureHost();

const SESSION = "c0c0c0c0-1111-2222-3333-444455556666";

async function edit(root, cwd, path, text, session = SESSION) {
  const input = { file_path: path, content: text };
  const pre = hook(session, "PreToolUse", cwd, { tool_name: "Write", tool_input: input });
  assert.equal((await record(root, pre, { phase: "pre" })).code, 0);
  writeFileSync(path, text);
  const post = hook(session, "PostToolUse", cwd, {
    tool_name: "Write",
    tool_input: input,
    tool_response: {},
  });
  assert.equal((await record(root, post)).code, 0);
}

test("CH6: changes.list and changes.file answer through the real host; texts above 2 MiB are null", async (t) => {
  const clean = cleanup(t);
  const root = clean.dir(mkdtempSync(join(SANDBOX.home, "lemon-changes-root-")));
  const fixture = makeRepo();
  clean.dir(fixture.dir);
  const { repo } = fixture;
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);

  const hello = await rpc("hello");
  assert.ok(hello.methods.includes("changes.list"));
  assert.ok(hello.methods.includes("changes.file"));

  const workspace = await rpc("journal.open", { root: repo });
  const a = join(repo, "src/a.txt");
  const big = join(repo, "src/big.txt");
  const bigText = "0123456789abcdef\n".repeat(140_000);
  assert.ok(bigText.length > 2 * 1024 * 1024);
  const prompt = hook(SESSION, "UserPromptSubmit", repo, { prompt: "Change two files" });
  assert.equal((await record(root, prompt)).code, 0);
  await edit(root, repo, a, "alpha one\nbeta TWO\ngamma three\ndelta four\n");
  await edit(root, repo, big, bigText);
  assert.equal(
    (await record(root, hook(SESSION, "Stop", repo, { last_assistant_message: "Done." }))).code,
    0,
  );

  const edits = await waitFor(
    async () => {
      const events = (await allEvents(host.client, workspace.id)).filter((e) => e.kind === "edit");
      return events.length >= 2 ? events : null;
    },
    { label: "two edits" },
  );
  const episode = edits[0].episode;
  const session = edits[0].session;

  const list = await rpc("changes.list", { workspace: workspace.id, scope: { episode } });
  assert.deepEqual(
    list.files.map((f) => f.path),
    ["src/a.txt", "src/big.txt"],
  );
  const [fa, fb] = list.files;
  assert.equal(fa.status, "modified");
  assert.deepEqual([fa.added, fa.removed], [2, 1]);
  assert.equal(fb.status, "added");
  assert.equal(fa.confidence.level, "exact");
  assert.equal(fa.revertable, true);
  assert.equal(fa.edits[0].instruction, "Change two files");
  assert.equal(list.totals.files, 2);

  const bySession = await rpc("changes.list", { workspace: workspace.id, scope: { session } });
  assert.deepEqual(
    bySession.files.map((f) => f.path),
    ["src/a.txt", "src/big.txt"],
  );
  const since = await rpc("changes.list", { workspace: workspace.id, scope: { since: 0 } });
  assert.equal(since.files.length, 2);
  const paths = await rpc("changes.list", {
    workspace: workspace.id,
    scope: { paths: ["src/a.txt"] },
  });
  assert.deepEqual(
    paths.files.map((f) => f.path),
    ["src/a.txt"],
  );

  const small = await rpc("changes.file", {
    workspace: workspace.id,
    scope: { episode },
    path: "src/a.txt",
  });
  assert.equal(small.baseText, "alpha one\nbeta two\ngamma three\n");
  assert.equal(small.headText, "alpha one\nbeta TWO\ngamma three\ndelta four\n");
  const huge = await rpc("changes.file", {
    workspace: workspace.id,
    scope: { episode },
    path: "src/big.txt",
  });
  assert.equal(huge.headText, null);

  await assert.rejects(
    rpc("changes.file", { workspace: workspace.id, scope: { episode }, path: "nope.txt" }),
    /not|found/i,
  );
  await assert.rejects(
    rpc("changes.list", { workspace: workspace.id, scope: { episode }, extra: 1 }),
    /not valid/,
  );
  await assert.rejects(rpc("changes.list", { workspace: workspace.id, scope: {} }));
});

/** Starts `lemonade-host mcp` speaking newline-delimited JSON-RPC, as an agent does. */
function startMcp(root, cwd) {
  const child = spawn(binary, ["mcp", "--root", root], {
    cwd,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
  });
  const pending = new Map();
  let nextId = 1;
  let stderr = "";
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
  child.stdin.on("error", () => {});
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id !== undefined && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      entry.resolve(message);
    }
  });
  const send = (m) => child.stdin.write(JSON.stringify(m) + "\n");
  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`No answer to ${method}. stderr: ${stderr}`));
      }, 30_000);
      pending.set(id, { resolve, timer });
      send({ jsonrpc: "2.0", id, method, params });
    });
  const fits = strictClient(request);
  return {
    async initialize() {
      await request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "claude-code", version: "1.0.0" },
      });
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
    },
    async call(name, args) {
      const answer = await request("tools/call", { name, arguments: args });
      assert.equal(answer.error, undefined, JSON.stringify(answer));
      assert.ok(!answer.result.isError, `${name}: ${JSON.stringify(answer.result)}`);
      await fits(name, answer.result);
      return answer.result.structuredContent;
    },
    async close() {
      if (child.exitCode !== null || child.signalCode) return;
      const done = once(child, "close");
      const timer = setTimeout(() => child.kill(), 3000);
      child.stdin.end();
      await done;
      clearTimeout(timer);
    },
  };
}

test("M12: why_line, recent_changes, get_decisions, get_code_flow and impact_of match direct host RPCs", async (t) => {
  const clean = cleanup(t);
  const root = clean.dir(mkdtempSync(join(SANDBOX.home, "lemon-m12-root-")));
  const fixture = makeRepo({
    "package.json": JSON.stringify({ name: "m12-app", bin: { app: "src/cli.ts" } }),
    "src/limits.ts": "export function checkLimit(n: number): boolean {\n  return n > 100;\n}\n",
    "src/add.ts":
      'import { checkLimit } from "./limits";\nexport function addExpense(n: number) {\n  return checkLimit(n);\n}\n',
    "src/cli.ts":
      'import { addExpense } from "./add";\nexport function main() {\n  return addExpense(42);\n}\n',
  });
  clean.dir(fixture.dir);
  const { repo } = fixture;
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);

  const workspace = await rpc("journal.open", { root: repo });

  // Record a synthetic prompt, an edit to src/limits.ts, and a decision.
  const m12Session = "m12-session-1111-2222-3333-444455556666";
  assert.equal(
    (
      await record(
        root,
        hook(m12Session, "UserPromptSubmit", repo, { prompt: "Adjust monthly limit threshold" }),
      )
    ).code,
    0,
  );
  const updatedLimits =
    "export function checkLimit(n: number): boolean {\n  const cap = 200;\n  return n > cap;\n}\n";
  await edit(root, repo, join(repo, "src/limits.ts"), updatedLimits, m12Session);
  assert.equal(
    (
      await record(
        root,
        hook(m12Session, "Stop", repo, { last_assistant_message: "Raised the cap to 200." }),
      )
    ).code,
    0,
  );
  await rpc("journal.decide", {
    workspace: workspace.id,
    change: "chg-m12-dec-1",
    action: "create",
    key: "monthly cap",
    value: "200",
    rationale: "Default budget threshold.",
    paths: ["src/limits.ts"],
  });

  await waitFor(async () => (await rpc("journal.status", {})).spoolPending === 0, {
    label: "the spool to drain",
  });
  await waitFor(
    async () => (await allEvents(host.client, workspace.id)).find((e) => e.kind === "edit"),
    { label: "m12 edit event" },
  );

  const mcp = startMcp(root, repo);
  try {
    await mcp.initialize();

    // 1. why_line vs journal.blame
    const mcpWhy = await mcp.call("why_line", { path: "src/limits.ts", line: 2 });
    const rpcBlame = await rpc("journal.blame", {
      workspace: workspace.id,
      tree: "",
      path: "src/limits.ts",
      text: updatedLimits,
    });
    const blamedLine = rpcBlame.ranges.find((r) => r.start <= 2 && 2 <= r.end);
    assert.ok(blamedLine, JSON.stringify(rpcBlame));
    const rpcEp = await rpc("journal.episode", {
      workspace: workspace.id,
      id: blamedLine.episode,
    });
    assert.equal(mcpWhy.known, rpcBlame.known);
    assert.equal(mcpWhy.unattributed, blamedLine.unattributed);
    assert.equal(mcpWhy.actor, blamedLine.actor);
    assert.equal(mcpWhy.at, blamedLine.at);
    assert.deepEqual(mcpWhy.episode, {
      number: rpcEp.episode.number,
      title: rpcEp.episode.title,
    });
    assert.equal(mcpWhy.message, "Raised the cap to 200.");

    // 2. recent_changes vs changes.list
    const mcpChanges = await mcp.call("recent_changes", { path: "src/limits.ts", limit: 10 });
    const rpcChanges = await rpc("changes.list", {
      workspace: workspace.id,
      scope: { paths: ["src/limits.ts"] },
    });
    assert.equal(mcpChanges.changes.length, rpcChanges.files.length);
    assert.equal(mcpChanges.changes[0].path, rpcChanges.files[0].path);
    assert.equal(mcpChanges.changes[0].added, rpcChanges.files[0].added);
    assert.equal(mcpChanges.changes[0].removed, rpcChanges.files[0].removed);
    assert.equal(mcpChanges.changes[0].confidence, rpcChanges.files[0].confidence.level);
    assert.equal(mcpChanges.changes[0].verification, rpcChanges.files[0].verification.now);
    assert.equal(mcpChanges.changes[0].actor, rpcChanges.files[0].edits[0].actor);

    // 3. get_decisions vs journal.decisions
    const mcpDecisions = await mcp.call("get_decisions", { include: "all" });
    const rpcDecisions = await rpc("journal.decisions", { workspace: workspace.id });
    assert.deepEqual(
      mcpDecisions.decisions.map((d) => ({
        id: d.id,
        key: d.key,
        value: d.value,
        status: d.status,
        actor: d.actor,
        paths: d.paths,
      })),
      rpcDecisions.decisions
        .slice()
        .sort((a, b) => b.id - a.id)
        .map((d) => ({
          id: d.id,
          key: d.key,
          value: d.value,
          status: d.status,
          actor: d.actor,
          paths: d.paths,
        })),
    );

    // 4. get_code_flow vs flow.graph
    const mcpFlow = await mcp.call("get_code_flow", { level: "file" });
    const rpcFlow = await rpc("flow.graph", {
      workspace: workspace.id,
      folder: repo,
      level: "file",
    });
    assert.deepEqual(
      mcpFlow.nodes.map((n) => n.path).sort(),
      rpcFlow.nodes.map((n) => n.path).sort(),
    );
    assert.deepEqual(
      mcpFlow.edges.map((e) => `${e.from}->${e.to}`).sort(),
      rpcFlow.edges.map((e) => `${e.from}->${e.to}`).sort(),
    );
    assert.deepEqual(mcpFlow.entryPoints, rpcFlow.entries);

    // 5. impact_of vs flow.impact
    const mcpImpact = await mcp.call("impact_of", {
      paths: ["src/limits.ts"],
      symbols: ["checkLimit"],
      depth: 3,
    });
    const rpcImpact = await rpc("flow.impact", {
      workspace: workspace.id,
      folder: repo,
      paths: ["src/limits.ts"],
      symbols: ["checkLimit"],
      depth: 3,
    });
    assert.deepEqual(mcpImpact, rpcImpact);
  } finally {
    await mcp.close();
  }
});
