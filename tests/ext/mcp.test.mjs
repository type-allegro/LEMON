// Integration tests of the MCP server through the real binary (docs/extension.md section 10.7: M1 to M11, M19 to M21 and M23).
// Each test starts `lemonade-host mcp` as an agent would and speaks newline-delimited JSON-RPC to it.
// Synthetic data only; every host and server started here is stopped in the cleanup of its test.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import {
  SANDBOX,
  allEvents,
  binary,
  ensureHost,
  git,
  hook,
  makeRepo,
  record,
  removeTree,
  scratch,
  serve,
  waitFor,
} from "./support/index.mjs";
import { strictClient, validate } from "./support/mcp-schema.mjs";

ensureHost();
// On Windows the host only accepts a root inside USERPROFILE, which the support module points at
// a temporary folder: the roots and workspaces of these tests are made there.
process.env.LEMON_TEST_TEMP = SANDBOX.home;

const FIXTURE = join("host", "tests", "journal", "fixtures", "lemon-mcp-probe-server.jsonl");

/** Starts a program as the child of a process of its own. */
const BESIDE = `require("node:child_process")
  .spawn(process.argv[1], process.argv.slice(2), { stdio: "inherit", windowsHide: true })
  .on("exit", (code) => process.exit(code ?? 1));`;

/**
 * A running `lemonade-host mcp`, as an agent sees it. `beside`: another process than this one, which
 * runs the hooks, starts it. `folders`: the URIs the client answers `roots/list` with, or
 * `"silent"` for one that offers them and never answers; without it the client offers none.
 */
function startServer(
  root,
  { cwd, args = [], env = {}, bin = binary, beside = false, folders } = {},
) {
  const line = ["mcp", "--root", root, ...args];
  const [program, all] = beside ? [process.execPath, ["-e", BESIDE, bin, ...line]] : [bin, line];
  const child = spawn(program, all, {
    cwd,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off", ...env },
  });
  const pending = new Map();
  const notifications = [];
  const asked = [];
  const lines = [];
  let nextId = 1;
  let stderr = "";
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
  child.stdin.on("error", () => {});
  createInterface({ input: child.stdout }).on("line", (line) => {
    lines.push(line);
    const message = JSON.parse(line);
    if (message.id !== undefined && message.method !== undefined) {
      asked.push(message.method);
      if (!Array.isArray(folders)) return;
      const roots = folders.map((uri) => ({ uri, name: "folder" }));
      server.send({ jsonrpc: "2.0", id: message.id, result: { roots } });
    } else if (message.id !== undefined && pending.has(message.id)) {
      const call = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(call.timer);
      call.resolve(message);
    } else notifications.push(message);
  });
  const server = {
    child,
    notifications,
    /** The methods of the requests the server sent. */
    asked,
    lines,
    get stderr() {
      return stderr;
    },
    send: (message) => child.stdin.write(JSON.stringify(message) + "\n"),
    /** Sends a request and resolves with the whole JSON-RPC answer. */
    request(method, params = {}, { id = nextId++, timeout = 60_000 } = {}) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`No answer to ${method} within ${timeout} ms. stderr: ${stderr}`));
        }, timeout);
        pending.set(id, { resolve, timer });
        server.send({ jsonrpc: "2.0", id, method, params });
      });
    },
    async initialize(name = "claude-code", version = "2025-11-25") {
      const answer = await server.request("initialize", {
        protocolVersion: version,
        capabilities: folders ? { roots: { listChanged: false } } : {},
        clientInfo: { name, version: "1.0.0" },
      });
      server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      return answer;
    },
    /** tools/call: the result object of the answer. */
    async call(name, args, meta, options) {
      const params = { name, arguments: args };
      if (meta) params._meta = meta;
      const answer = await server.request("tools/call", params, options);
      assert.equal(answer.error, undefined, JSON.stringify(answer));
      await fits(name, answer.result);
      return answer.result;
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
  const fits = strictClient(server.request);
  return server;
}

/**
 * What a test starts, stopped in the reverse order: the servers first (a process whose working
 * folder is the workspace keeps Windows from deleting it), then the hosts, then the folders.
 */
function lifecycle(t) {
  const undo = [];
  t.after(async () => {
    for (const fn of undo.reverse()) await Promise.resolve(fn()).catch(() => undefined);
  });
  const later = (fn) => (undo.push(fn), undefined);
  return {
    later,
    dir(dir) {
      later(() => removeTree(dir));
      return dir;
    },
    /** A git workspace; git writes its objects read-only and Windows will not delete those. */
    workspace() {
      const made = makeRepo();
      later(() => {
        const walk = (path) => {
          if (lstatSync(path).isDirectory())
            for (const name of readdirSync(path)) walk(join(path, name));
          else chmodSync(path, 0o666);
        };
        walk(made.dir);
        removeTree(made.dir);
      });
      return made;
    },
    host(host) {
      later(() => host.stop());
      return host;
    },
    server(root, options) {
      const server = startServer(root, options);
      later(() => server.close());
      return server;
    },
  };
}

/** A fresh root with a host serving it, a git workspace and a server whose working folder it is. */
async function rig(t, { host = true } = {}) {
  const life = lifecycle(t);
  const root = life.dir(scratch("mcp"));
  const { repo } = life.workspace();
  const running = host ? life.host(await serve(root)) : null;
  const mcp = life.server(root, { cwd: repo });
  return { root, repo, host: running, mcp, life };
}

/** Allows the one pending approval once it shows in approval.list, unless `asked` is answered first. */
async function decidePending(client, change, asked) {
  let answered = false;
  asked.then(
    () => (answered = true),
    () => (answered = true),
  );
  const deadline = Date.now() + 10_000;
  for (;;) {
    if (answered) return;
    const { approvals } = await client.rpc("approval.list", { state: "pending" });
    if (approvals.length > 0) {
      await client.rpc("approval.decide", {
        approval: approvals[0].id,
        decision: "allow",
        change: `${change}-${approvals[0].id}`,
      });
      return;
    }
    if (Date.now() > deadline) throw new Error("No pending approval within 10 s");
    await new Promise((done) => setTimeout(done, 50));
  }
}

const journal = (root) => new DatabaseSync(join(root, "journal.sqlite"), { readOnly: true });
const rows = (root, sql) => {
  const db = journal(root);
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
};

/** Every object schema in the tree says additionalProperties: false (section 10.2). */
function closed(schema, path = "$") {
  const bad = [];
  const walk = (s, p) => {
    if (!s || typeof s !== "object") return;
    if (s.type === "object" && s.properties && s.additionalProperties !== false) bad.push(p);
    for (const [k, v] of Object.entries(s.properties ?? {})) walk(v, `${p}.${k}`);
    if (s.items) walk(s.items, `${p}[]`);
    for (const option of s.anyOf ?? []) walk(option, p);
  };
  walk(schema, path);
  return bad;
}

const TOOLS = [
  "report_step",
  "note_assumption",
  "ask_decision",
  "get_decisions",
  "get_code_flow",
  "why_line",
  "recent_changes",
  "impact_of",
  "request_approval",
];

// ----------------------------------------------------------------------------------------------
test("M1: server/discover answers -32601 Method not found", async (t) => {
  const { mcp } = await rig(t, { host: false });
  const answer = await mcp.request("server/discover", {
    _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
  });
  assert.deepEqual(answer.error, { code: -32601, message: "Method not found" });
  // The server still works afterwards, and any other unknown request fails the same way.
  const unknown = await mcp.request("resources/list");
  assert.equal(unknown.error.code, -32601);
  assert.deepEqual((await mcp.request("ping")).result, {});
  assert.equal(mcp.stderr.includes(process.env.USERPROFILE ?? "\u0000"), false);
});

test("M2: initialize echoes a known protocol version and falls back to 2025-11-25", async (t) => {
  const { mcp } = await rig(t, { host: false });
  const known = await mcp.initialize("claude-code", "2025-11-25");
  assert.equal(known.result.protocolVersion, "2025-11-25");
  assert.deepEqual(known.result.capabilities, { tools: { listChanged: false } });
  assert.equal(known.result.serverInfo.name, "lemonade");
  assert.equal(known.result.serverInfo.title, "LEMON");
  assert.ok(known.result.instructions.length > 20);
  assert.equal(known.result.instructions.includes("\n\n"), false, "the first paragraph only");
  const older = await mcp.initialize("claude-code", "2025-03-26");
  assert.equal(older.result.protocolVersion, "2025-03-26");
  const future = await mcp.initialize("claude-code", "2099-01-01");
  assert.equal(future.result.protocolVersion, "2025-11-25");
});

test("M3: tools/list has the nine tools and their schemas validate examples and reject unknown properties", async (t) => {
  const { mcp } = await rig(t);
  await mcp.initialize();
  const { tools } = (await mcp.request("tools/list")).result;
  assert.deepEqual(
    tools.map((tool) => tool.name),
    TOOLS,
  );
  const by = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  for (const tool of tools) {
    assert.ok(tool.title && tool.description, tool.name);
    assert.equal(tool.inputSchema.type, "object", tool.name);
    assert.deepEqual(closed(tool.inputSchema), [], `${tool.name} inputSchema`);
    if (tool.name === "request_approval") assert.equal(tool.outputSchema, undefined);
    else {
      assert.equal(tool.outputSchema.type, "object", tool.name);
      assert.deepEqual(closed(tool.outputSchema), [], `${tool.name} outputSchema`);
    }
  }
  assert.equal(
    by.request_approval.description,
    "Used by Claude Code's --permission-prompt-tool. Never call it yourself.",
  );

  const valid = {
    report_step: [
      {
        kind: "plan",
        text: "Two parts",
        items: [{ text: "a", status: "pending" }],
        status: "pending",
        files: ["a.ts"],
      },
      { kind: "done", text: "x" },
    ],
    note_assumption: [
      { key: "port", value: "8080", why: "default", paths: ["a.ts"] },
      { key: "k", value: "v" },
    ],
    ask_decision: [
      {
        question: "Which?",
        options: [{ label: "A", value: "a" }],
        default: "a",
        why: "w",
        key: "k",
      },
      { question: "Which?" },
    ],
    get_decisions: [{}, { include: "all", paths: ["src"] }],
    get_code_flow: [{}, { path: "src", level: "file", direction: "out", depth: 3 }],
    why_line: [
      { path: "src/a.txt", line: 2 },
      { path: "src/a.txt", line: 1, text: "x" },
    ],
    recent_changes: [{}, { limit: 50, path: "src", sinceMs: 0 }],
    impact_of: [{ paths: ["a"] }, { paths: ["a"], symbols: ["f"], depth: 5 }],
    request_approval: [
      { tool_name: "Bash", input: { command: "ls" }, tool_use_id: "t" },
      { tool_name: "Bash", input: {} },
    ],
  };
  const invalid = {
    report_step: [
      { kind: "bogus", text: "x" },
      { kind: "plan" },
      { kind: "plan", text: "" },
      { kind: "plan", text: "x".repeat(2001) },
    ],
    note_assumption: [{ key: "k" }, { key: "", value: "v" }],
    ask_decision: [{}, { question: "q", options: Array(7).fill({ label: "a", value: "" }) }],
    get_decisions: [{ include: "none" }],
    get_code_flow: [{ level: "package" }, { depth: 4 }],
    why_line: [{ path: "a" }, { path: "a", line: 0 }],
    recent_changes: [{ limit: 0 }, { limit: 51 }],
    impact_of: [{}, { paths: [] }, { paths: ["a"], depth: 6 }],
    request_approval: [{ tool_name: "Bash" }, { input: {} }],
  };
  for (const name of TOOLS) {
    for (const example of valid[name]) {
      assert.deepEqual(
        validate(by[name].inputSchema, example),
        [],
        `${name} ${JSON.stringify(example)}`,
      );
      assert.notDeepEqual(
        validate(by[name].inputSchema, { ...example, unknown: 1 }),
        [],
        `${name} accepts an unknown property`,
      );
    }
    for (const example of invalid[name]) {
      assert.notDeepEqual(
        validate(by[name].inputSchema, example),
        [],
        `${name} accepts ${JSON.stringify(example)}`,
      );
    }
  }

  // What the tools really return fits their outputSchema, and every result carries both forms.
  const outputs = {
    report_step: await mcp.call("report_step", { kind: "next", text: "Write the tests" }),
    note_assumption: await mcp.call("note_assumption", { key: "m3", value: "1" }),
    get_decisions: await mcp.call("get_decisions", { include: "all" }),
    get_code_flow: await mcp.call("get_code_flow", {}),
    recent_changes: await mcp.call("recent_changes", {}),
    why_line: await mcp.call("why_line", { path: "src/a.txt", line: 1 }),
  };
  for (const [name, result] of Object.entries(outputs)) {
    // The code map, the changes and the blame come from other parts of the host (slices S9, S12,
    // S13); until they exist these answer one sentence, and only their errors are checked.
    if (result.isError && ["get_code_flow", "recent_changes", "why_line"].includes(name)) {
      assert.equal(result.content[0].text.includes("\n"), false, name);
      continue;
    }
    assert.ok(!result.isError, `${name}: ${JSON.stringify(result)}`);
    assert.equal(typeof result.content[0].text, "string");
    assert.deepEqual(validate(by[name].outputSchema, result.structuredContent), [], name);
  }
  assert.equal(outputs.report_step.content[0].text, "Noted for LEMON: next");
  assert.equal(outputs.note_assumption.content[0].text, "Noted for LEMON: m3 = 1");
});

test("M4: the recorded Claude Code sequence gets the recorded report_step answers and the steps are stored", async (t) => {
  const { mcp, root, host } = await rig(t);
  const recorded = readFileSync(FIXTURE, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const inputs = recorded.filter((entry) => entry.dir === "in").map((entry) => entry.msg);
  const outputs = new Map(
    recorded.filter((entry) => entry.dir === "out").map((entry) => [entry.msg.id, entry.msg]),
  );
  const steps = [];
  for (const message of inputs) {
    const isApproval =
      message.method === "tools/call" && message.params.name === "request_approval";
    // The permission prompt tool belongs to the approval slice; here it only has to answer.
    if (message.id === undefined) {
      mcp.send(message);
      continue;
    }
    const asked = mcp.request(message.method, message.params, { id: message.id });
    // The permission prompt waits for a person since slice S4 (section 8.2): a second client
    // decides it, as the window would.
    if (isApproval) await decidePending(host.client, "m4-allow", asked);
    const answer = await asked;
    if (message.method === "server/discover") assert.equal(answer.error.code, -32601);
    if (message.method === "initialize") assert.equal(answer.result.serverInfo.name, "lemonade");
    if (message.method === "tools/list") assert.equal(answer.result.tools.length, 9);
    if (isApproval) {
      const decision = JSON.parse(answer.result.content[0].text);
      assert.ok(["allow", "deny"].includes(decision.behavior));
    }
    if (message.method === "tools/call" && message.params.name === "report_step") {
      assert.equal(answer.result.content[0].text, outputs.get(message.id).result.content[0].text);
      steps.push(message.params.arguments);
    }
  }
  assert.deepEqual(
    steps.map((s) => s.kind),
    ["plan", "verify"],
  );
  assert.equal(outputs.size > 0, true);
  const stored = rows(root, "SELECT kind, text, provenance, source FROM steps ORDER BY id");
  assert.deepEqual(
    stored.map((row) => ({ ...row })),
    steps.map((s) => ({ kind: s.kind, text: s.text, provenance: "claim", source: "report_step" })),
  );
});

test("M5: report_step with an invalid kind answers isError with one sentence and stores nothing", async (t) => {
  const { mcp, root } = await rig(t);
  await mcp.initialize();
  const bad = await mcp.call("report_step", { kind: "bogus", text: "x" });
  assert.equal(bad.isError, true);
  assert.equal(bad.content.length, 1);
  assert.match(bad.content[0].text, /^report_step: `kind` must be one of/);
  assert.equal(bad.content[0].text.includes("\n"), false);
  const extra = await mcp.call("report_step", { kind: "done", text: "x", nope: 1 });
  assert.equal(extra.isError, true);
  assert.match(extra.content[0].text, /nope/);
  const empty = await mcp.call("report_step", { kind: "done", text: "" });
  assert.equal(empty.isError, true);
  // A valid step after them is the only one there is. Its answer also says that the journal is open:
  // the file exists a moment before its tables do.
  const valid = await mcp.call("report_step", { kind: "done", text: "The only one" });
  assert.notEqual(valid.isError, true);
  assert.deepEqual(
    rows(root, "SELECT text FROM steps").map((row) => row.text),
    ["The only one"],
  );
});

test("M6: note_assumption twice with the same key and value stores one assumption and answers duplicate", async (t) => {
  const { mcp, root } = await rig(t);
  await mcp.initialize();
  const args = { key: "port", value: "8080", why: "the default" };
  const first = await mcp.call("note_assumption", args);
  const second = await mcp.call("note_assumption", args);
  assert.equal(first.structuredContent.status, "assumption");
  assert.equal(second.structuredContent.status, "duplicate");
  assert.equal(first.structuredContent.decision, second.structuredContent.decision);
  assert.equal(rows(root, "SELECT COUNT(*) AS n FROM decisions WHERE status='assumption'")[0].n, 1);
});

test("M7: ask_decision is answered by a second client and the key becomes a decided Decision", async (t) => {
  const { mcp, host, root } = await rig(t);
  await mcp.initialize();
  const asking = mcp.call("ask_decision", {
    question: "Which port?",
    key: "port",
    options: [
      { label: "8080", value: "8080" },
      { label: "9090", value: "9090" },
    ],
  });
  const pending = await waitFor(
    async () => (await host.client.rpc("question.list", { state: "pending" })).questions[0],
    { label: "the pending question" },
  );
  assert.equal(pending.question, "Which port?");
  await host.client.rpc("question.answer", { question: pending.id, option: 1, change: "m7" });
  const result = await asking;
  assert.equal(result.structuredContent.answered, true);
  assert.equal(result.structuredContent.answer, "9090");
  assert.equal(result.structuredContent.option, 1);
  assert.equal(result.structuredContent.reason, "answered");
  assert.equal(result.content[0].text, "The person answered: 9090");
  const decided = rows(
    root,
    "SELECT id, actor, value FROM decisions WHERE key='port' AND status='decided'",
  );
  assert.equal(decided.length, 1);
  assert.equal(decided[0].actor, "person");
  assert.equal(decided[0].value, "9090");
  assert.equal(result.structuredContent.decision, decided[0].id);
});

test("M8: notifications/cancelled ends the pending question", async (t) => {
  const { mcp, host } = await rig(t);
  await mcp.initialize();
  const id = 900;
  const asking = mcp.request(
    "tools/call",
    { name: "ask_decision", arguments: { question: "Continue?" } },
    { id },
  );
  const pending = await waitFor(
    async () => (await host.client.rpc("question.list", { state: "pending" })).questions[0],
    { label: "the pending question" },
  );
  mcp.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
  await waitFor(
    async () =>
      (await host.client.rpc("question.list", { state: "cancelled" })).questions.length === 1,
    { label: "the cancelled question" },
  );
  const listed = (await host.client.rpc("question.list", { state: "cancelled" })).questions;
  assert.equal(listed[0].id, pending.id);
  // The cancelled request gets no answer that matters; the server stays usable.
  void asking.catch(() => undefined);
  assert.deepEqual((await mcp.request("ping")).result, {});
});

test(
  "M9: a pending ask_decision sends notifications/progress at 10 s and 20 s",
  { timeout: 90_000 },
  async (t) => {
    const { mcp, host } = await rig(t);
    await mcp.initialize();
    const started = Date.now();
    const asking = mcp.request(
      "tools/call",
      {
        name: "ask_decision",
        arguments: { question: "Wait for me?" },
        _meta: { progressToken: "p9" },
      },
      { id: 901, timeout: 80_000 },
    );
    const pending = await waitFor(
      async () => (await host.client.rpc("question.list", { state: "pending" })).questions[0],
      { label: "the pending question" },
    );
    const seen = [];
    const lastAt = (n) => Date.now() - started >= n;
    while (!lastAt(25_000)) {
      await delay(250);
      for (const note of mcp.notifications) {
        if (note.method === "notifications/progress" && !seen.includes(note)) {
          seen.push(note);
          seen[seen.length - 1].at = Date.now() - started;
        }
      }
    }
    const progress = mcp.notifications.filter((n) => n.method === "notifications/progress");
    assert.ok(progress.length >= 2, `${progress.length} progress notifications in 25 s`);
    assert.ok(progress.every((n) => n.params.progressToken === "p9"));
    assert.ok(seen[0].at >= 9_500 && seen[0].at < 12_500, `first at ${seen[0].at} ms`);
    assert.ok(seen[1].at >= 19_500 && seen[1].at < 22_500, `second at ${seen[1].at} ms`);
    assert.ok(progress[1].params.progress > progress[0].params.progress);
    // The person answers at last.
    await host.client.rpc("question.answer", { question: pending.id, answer: "yes", change: "m9" });
    const result = (await asking).result;
    assert.equal(result.structuredContent.answered, true);
  },
);

test(
  "M10: with no host and a root where serve cannot start, the calls queue, answer no-host or deny",
  { timeout: 120_000 },
  async (t) => {
    const life = lifecycle(t);
    const root = life.dir(scratch("mcp-nohost"));
    // A file where the host wants its folder of local sockets: serve exits at once (and the root is
    // read-only for the host in this sense), while the spool folder stays writable.
    writeFileSync(join(root, "local"), "not a folder");
    const { repo } = life.workspace();
    const mcp = life.server(root, { cwd: repo });
    await mcp.initialize();
    const [step, assumption, ask, decisions, approval] = await Promise.all([
      mcp.call("report_step", { kind: "plan", text: "Offline plan" }),
      mcp.call("note_assumption", { key: "offline", value: "yes" }),
      mcp.call("ask_decision", { question: "Anyone there?" }),
      mcp.call("get_decisions", {}),
      mcp.call("request_approval", {
        tool_name: "Bash",
        input: { command: "ls" },
        tool_use_id: "toolu_x",
      }),
    ]);
    assert.deepEqual(step.structuredContent, { recorded: false, step: null, queued: true });
    assert.equal(assumption.structuredContent.status, "queued");
    assert.equal(assumption.structuredContent.decision, null);
    assert.equal(ask.structuredContent.answered, false);
    assert.equal(ask.structuredContent.reason, "no-host");
    assert.equal(decisions.isError, true);
    assert.equal(decisions.content[0].text, "LEMON is not running on this computer.");
    const deny = JSON.parse(approval.content[0].text);
    assert.deepEqual(deny, {
      behavior: "deny",
      message:
        "LEMON is not running, so nobody can approve this. Open the LEMON app, or end this session.",
    });
    const spool = readdirSync(join(root, "spool")).filter((name) => name.endsWith(".json"));
    assert.equal(spool.length, 2);
    const documents = spool.map((name) =>
      JSON.parse(readFileSync(join(root, "spool", name), "utf8")),
    );
    for (const doc of documents) {
      assert.equal(doc.v, 1);
      assert.equal(doc.source, "mcp");
      assert.equal(doc.cwd.length > 0, true);
    }
    assert.deepEqual(documents.map((d) => d.payload.tool).sort(), [
      "note_assumption",
      "report_step",
    ]);
    assert.equal(
      readdirSync(join(root, "spool")).some((name) => name.endsWith(".tmp")),
      false,
    );
  },
);

test(
  "M11: with the host stopped the server starts serve and answers within 5 s",
  { timeout: 60_000 },
  async (t) => {
    const life = lifecycle(t);
    const root = life.dir(scratch("mcp-stopped"));
    const { repo } = life.workspace();
    // The host ran once and was stopped: its files stay, nothing listens.
    const first = await serve(root);
    await first.stop();
    // The server starts this host detached: stop it so that no process stays behind.
    life.later(async () => {
      try {
        execFileSync(binary, ["stop", "--root", root], { stdio: "ignore", timeout: 15_000 });
      } catch {
        // Already gone.
      }
      await delay(500);
    });
    const mcp = life.server(root, { cwd: repo });
    await mcp.initialize();
    const started = Date.now();
    const result = await mcp.call("report_step", { kind: "next", text: "Started the host myself" });
    const took = Date.now() - started;
    assert.ok(took < 5_000, `answered after ${took} ms`);
    assert.equal(result.structuredContent.recorded, true);
    assert.equal(result.structuredContent.queued, false);
    assert.equal(
      rows(root, "SELECT COUNT(*) AS n FROM steps WHERE text='Started the host myself'")[0].n,
      1,
    );
  },
);

test(
  "M19: an answer that comes after Cursor's limit is in get_decisions, with its question",
  { timeout: 120_000 },
  async (t) => {
    const { mcp, host, root, repo, life } = await rig(t);
    // Another session's server: the answer is not its own.
    const other = life.server(root, { cwd: repo });
    await Promise.all([mcp.initialize("cursor"), other.initialize("claude-code")]);
    const text = "Which port should the service use?";
    const askedAt = Date.now();
    const asked = await mcp.call("ask_decision", { question: text }, undefined, {
      timeout: 80_000,
    });
    assert.equal(asked.structuredContent.answered, false);
    assert.equal(asked.structuredContent.reason, "timeout");
    assert.match(asked.content[0].text, /Call get_decisions/);
    assert.match(asked.content[0].text, /the question and the answer are in its list of answers/);
    const before = await mcp.call("get_decisions", {});
    assert.deepEqual(before.structuredContent.questions, [], "nothing is answered yet");
    // Nobody waits for the call any more, and the question still stands.
    const [pending] = (await host.client.rpc("question.list", { state: "pending" })).questions;
    assert.equal(pending.question, text);
    // It says when it was asked, not when somebody looked: the waiting time counts from there.
    assert.ok(Math.abs(pending.asked - askedAt) < 10_000, `asked ${pending.asked - askedAt} ms`);
    await delay(2_000);
    const at = Date.now();
    await host.client.rpc("question.answer", {
      question: pending.id,
      answer: "Port 9090, the proxy expects it",
      change: "m19",
    });
    const after = await mcp.call("get_decisions", {});
    assert.equal(after.structuredContent.questions.length, 1, JSON.stringify(after));
    const [answer] = after.structuredContent.questions;
    assert.equal(answer.question, text);
    assert.equal(answer.answer, "Port 9090, the proxy expects it");
    assert.ok(Math.abs(answer.at - at) < 10_000, `answered at ${answer.at}, not ${at}`);
    assert.ok(after.content[0].text.includes(text), after.content[0].text);
    assert.ok(after.content[0].text.includes("Port 9090, the proxy expects it"));
    const schema = (await mcp.request("tools/list")).result.tools.find(
      (tool) => tool.name === "get_decisions",
    ).outputSchema;
    assert.deepEqual(validate(schema, after.structuredContent), []);
    const others = await other.call("get_decisions", {});
    assert.deepEqual(others.structuredContent.questions ?? [], []);
  },
);

/** The person's home folder, with what a home folder holds: many folders and files. */
function largeHome(dir) {
  for (let folder = 0; folder < 60; folder++) {
    const path = join(dir, "Documents", `folder-${folder}`);
    mkdirSync(path, { recursive: true });
    for (let file = 0; file < 40; file++)
      writeFileSync(join(path, `note-${file}.ts`), `export const note${file} = ${folder};\n`);
  }
  return dir;
}

const READS = {
  impact_of: { paths: ["src/limits.ts"], symbols: ["checkLimit"], depth: 3 },
  get_code_flow: { level: "file" },
  recent_changes: { limit: 20 },
  why_line: { path: "src/limits.ts", line: 1 },
  get_decisions: { include: "all" },
};
const AGENTS = [
  {
    source: "claude-code",
    client: "claude-code",
    start: (repo) => hook("home-claude", "SessionStart", repo, { source: "startup" }),
  },
  {
    source: "codex",
    client: "codex-mcp-client",
    start: (repo) => hook("home-codex", "SessionStart", repo, { source: "startup" }),
  },
  {
    source: "cursor",
    client: "cursor-vscode",
    start: (repo) => ({
      hook_event_name: "sessionStart",
      session_id: "home-cursor",
      conversation_id: "home-cursor",
      cursor_version: "3.35.4",
      workspace_roots: [repo],
    }),
  },
];

for (const agent of AGENTS)
  test(`M20: a server of ${agent.source} that was started in the home folder answers for the session's project`, async (t) => {
    const life = lifecycle(t);
    const home = life.dir(largeHome(scratch("mcp-home")));
    const env = { HOME: home, USERPROFILE: home };
    const root = join(home, "lemon");
    mkdirSync(root, { mode: 0o700 });
    const made = makeRepo({
      "src/limits.ts": "export function checkLimit(n: number): boolean {\n  return n > 100;\n}\n",
      "src/add.ts":
        'import { checkLimit } from "./limits";\nexport function addExpense(n: number) {\n  return checkLimit(n);\n}\n',
    });
    life.dir(made.dir);
    const { repo } = made;
    const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    Object.assign(process.env, env);
    life.later(() => Object.assign(process.env, before));
    const host = life.host(await serve(root));
    // An edit of the project, then the hooks of the session that calls.
    const file = join(repo, "src", "limits.ts");
    const edit = {
      tool_name: "Write",
      tool_use_id: "toolu_home_edit",
      tool_input: {
        file_path: file,
        content: "export const checkLimit = (n: number) => n > 200;\n",
      },
    };
    await record(root, hook("home-edit", "UserPromptSubmit", repo, { prompt: "Raise the limit" }));
    writeFileSync(file, edit.tool_input.content);
    await record(
      root,
      hook("home-edit", "PostToolUse", repo, { ...edit, tool_response: { filePath: file } }),
    );
    await record(root, agent.start(repo), { source: agent.source });
    const inHome = life.server(root, { cwd: home, env });
    await inHome.initialize(agent.client);
    const answers = {};
    for (const [tool, args] of Object.entries(READS)) {
      const started = Date.now();
      answers[tool] = await inHome.call(tool, args);
      const took = Date.now() - started;
      assert.ok(!answers[tool].isError, `${tool}: ${answers[tool].content[0].text}`);
      assert.ok(took < 10_000, `${tool} took ${took} ms`);
    }
    // The same tools, asked from the project itself, say the same.
    const inRepo = life.server(root, { cwd: repo, env });
    await inRepo.initialize(agent.client);
    for (const [tool, args] of Object.entries(READS))
      assert.deepEqual(
        answers[tool].structuredContent,
        (await inRepo.call(tool, args)).structuredContent,
        tool,
      );
    assert.ok(JSON.stringify(answers.impact_of.structuredContent).includes("src/add.ts"));
    assert.ok(JSON.stringify(answers.get_code_flow.structuredContent).includes("src/limits.ts"));
    assert.equal(answers.recent_changes.structuredContent.changes[0]?.path, "src/limits.ts");
    // What it writes goes to the session of the project too, and the home folder never became one.
    const step = await inHome.call("report_step", { kind: "next", text: "From the home folder" });
    assert.equal(step.structuredContent.recorded, true);
    const { workspaces } = await host.client.rpc("journal.workspaces", {});
    assert.deepEqual(
      workspaces.map((workspace) => workspace.root),
      [repo],
    );
  });

test("M21: with no session and no project the tools say so, and no workspace is made of a home folder", async (t) => {
  const life = lifecycle(t);
  const home = life.dir(largeHome(scratch("mcp-nowhere")));
  const env = { HOME: home, USERPROFILE: home };
  const root = join(home, "lemon");
  mkdirSync(root, { mode: 0o700 });
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  Object.assign(process.env, env);
  life.later(() => Object.assign(process.env, before));
  const host = life.host(await serve(root));
  const sentence =
    /^LEMON does not know which project this conversation works in\. Connect this agent in the settings of LEMON/;
  const refuses = async (cwd, client) => {
    const mcp = life.server(root, { cwd, env });
    await mcp.initialize(client);
    const calls = {
      ...READS,
      report_step: { kind: "next", text: "Nowhere" },
      note_assumption: { key: "port", value: "8080" },
      ask_decision: { question: "Where am I?" },
    };
    for (const [tool, args] of Object.entries(calls)) {
      const started = Date.now();
      const result = await mcp.call(tool, args);
      assert.equal(result.isError, true, `${tool}: ${JSON.stringify(result).slice(0, 300)}`);
      assert.match(result.content[0].text, sentence, tool);
      assert.ok(Date.now() - started < 5_000, `${tool} took ${Date.now() - started} ms`);
    }
  };
  await refuses(home, "cursor-vscode");
  await refuses(join(home, "Documents"), "claude-code");
  assert.deepEqual((await host.client.rpc("journal.workspaces", {})).workspaces, []);
  // An older version opened the home folder as a workspace: it is no project now either.
  await host.client.rpc("journal.open", { root: home });
  await refuses(home, "cursor-vscode");
  await refuses(join(home, "Documents"), "codex-mcp-client");
  assert.equal(rows(root, "SELECT COUNT(*) AS n FROM sessions")[0].n, 0);
});

// The Cursor app starts the server in the home folder, beside the process that runs the hooks: only
// the folder its window has open says which project a call is about.
test("M23: a server that Cursor's app starts in the home folder works in the folder its window has open", async (t) => {
  const life = lifecycle(t);
  const home = life.dir(realpathSync(scratch("mcp-window")));
  const env = { HOME: home, USERPROFILE: home };
  const root = join(home, "lemon");
  mkdirSync(root, { mode: 0o700 });
  const made = makeRepo({
    "src/limits.ts": "export function checkLimit(n: number): boolean {\n  return n > 100;\n}\n",
    "src/add.ts":
      'import { checkLimit } from "./limits";\nexport function addExpense(n: number) {\n  return checkLimit(n);\n}\n',
  });
  life.dir(made.dir);
  // A URI escapes the space and the letters.
  const repo = join(made.dir, "내 앱");
  renameSync(made.repo, repo);
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  Object.assign(process.env, env);
  life.later(() => Object.assign(process.env, before));
  const host = life.host(await serve(root));
  const chat = { conversation_id: "window", cursor_version: "3.35.4", workspace_roots: [repo] };
  await record(
    root,
    { ...chat, hook_event_name: "beforeSubmitPrompt", prompt: "Raise the limit" },
    { source: "cursor" },
  );
  // The app names a folder by its path alone, where the protocol asks for a `file:` URI (Cursor
  // 3.35.4, real session of 2026-12-23).
  const window = { cwd: home, env, beside: true, folders: [repo] };
  const mcp = life.server(root, window);
  await mcp.initialize("cursor-vscode");
  const byUri = life.server(root, { ...window, folders: [pathToFileURL(repo).href] });
  await byUri.initialize("cursor-vscode");
  const step = await mcp.call("report_step", {
    kind: "plan",
    text: "Raise the limit to 200",
    items: [{ text: "Edit src/limits.ts" }],
  });
  assert.equal(step.structuredContent?.recorded, true, step.content[0].text);
  const inRepo = life.server(root, { cwd: repo, env, folders: window.folders });
  await inRepo.initialize("cursor-vscode");
  for (const [tool, args] of Object.entries(READS)) {
    const expected = (await inRepo.call(tool, args)).structuredContent;
    for (const server of [mcp, byUri]) {
      const answer = await server.call(tool, args);
      assert.ok(!answer.isError, `${tool}: ${answer.content[0].text}`);
      assert.deepEqual(answer.structuredContent, expected, tool);
    }
  }
  for (const { asked } of [mcp, byUri])
    assert.deepEqual(asked, ["roots/list"], "the client is asked once");
  assert.deepEqual(inRepo.asked, [], "a server that was started in the project asks for nothing");
  // The plan belongs to the chat, the only session, and the project is the only workspace.
  const { sessions } = await host.client.rpc("session.list", {});
  assert.deepEqual(
    sessions.map((session) => session.agentSession),
    ["window"],
  );
  assert.deepEqual(
    rows(root, "SELECT session FROM steps WHERE source='report_step'").map((row) => row.session),
    [sessions[0].id],
  );
  const { workspaces } = await host.client.rpc("journal.workspaces", {});
  assert.deepEqual(
    workspaces.map((workspace) => workspace.root),
    [repo],
  );
  // A window that names no folder of this computer leaves the call without a project.
  for (const folders of [
    ["vscode-remote://ssh-remote%2Bdesktop/home/person/app"],
    [join(made.dir, "closed long ago"), pathToFileURL(join(made.dir, "gone")).href, "src"],
    [],
    "silent",
  ]) {
    const other = life.server(root, { ...window, folders });
    await other.initialize("cursor-vscode");
    for (const tool of ["get_decisions", "report_step"]) {
      const args = tool === "report_step" ? { kind: "next", text: "Nowhere" } : {};
      const started = Date.now();
      const answer = await other.call(tool, args);
      assert.equal(answer.isError, true, `${folders}: ${answer.content[0].text}`);
      assert.match(answer.content[0].text, /^LEMON does not know which project/, `${folders}`);
      assert.ok(Date.now() - started < 5_000, `${folders}: ${Date.now() - started} ms`);
    }
    assert.deepEqual(other.asked, ["roots/list"], `${folders}`);
  }
});

// A request names its file from the tree of the session that asks (section 8.5, A26), here with the
// tree the host stores itself for a session that works in a worktree git made.
test("A26: a request from an isolated Run's worktree and from a linked one names its file from there", async (t) => {
  const { root, repo, host, life } = await rig(t);
  for (const [name, tree] of [
    // The layout of a Run's worktree, in a folder of the test: the host clears its own
    // `worktrees` of what belongs to no Run.
    ["run", join(life.dir(scratch("mcp-run")), "worktrees", "cr-86087e81defe4d04", "b")],
    ["linked", join(life.dir(scratch("mcp-wt")), "feature")],
  ]) {
    git(repo, "worktree", "add", "-q", "-b", `lemon-${name}`, tree);
    const cwd = realpathSync(tree);
    const file = join(cwd, "src", "a.txt");
    await record(root, hook(`tree-${name}`, "UserPromptSubmit", cwd, { prompt: "Edit it" }));
    const session = await waitFor(
      async () =>
        (await host.client.rpc("session.list", {})).sessions.find(
          (item) => item.agentSession === `tree-${name}`,
        ),
      { label: "the session of the worktree" },
    );
    assert.notEqual(session.tree, "", "the host stored the worktree as the session's tree");
    const server = life.server(root, { cwd, args: ["--session", String(session.id)] });
    await server.initialize("claude-code");
    const answer = server.call("request_approval", {
      tool_name: "Edit",
      tool_use_id: `toolu_tree_${name}`,
      input: { file_path: file, old_string: "beta two\n", new_string: "beta 2\nbeta 3\n" },
    });
    const asked = await waitFor(
      async () => (await host.client.rpc("approval.list", { state: "pending" })).approvals[0],
      { label: "the request" },
    );
    assert.equal(asked.title.text, "Edit src/a.txt (+2 \u22121)");
    assert.equal(asked.detail.files[0].path, "src/a.txt");
    assert.match(asked.detail.diff, /^--- a\/src\/a\.txt\n\+\+\+ b\/src\/a\.txt\n/);
    await host.client.rpc("approval.decide", {
      approval: asked.id,
      decision: "allow",
      change: `tree-${name}`,
    });
    assert.equal(JSON.parse((await answer).content[0].text).behavior, "allow");
    const events = await allEvents(host.client, asked.workspace);
    const said = events.filter(
      (e) => e.detail.kind === "approval" && e.detail.approval === asked.id,
    );
    assert.deepEqual(
      said.map((e) => e.summary),
      ["Edit src/a.txt (+2 \u22121)", "Approved: Edit src/a.txt (+2 \u22121)"],
    );
  }
});
