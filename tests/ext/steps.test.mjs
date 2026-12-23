// Integration tests of interpretation steps through the real binary (docs/extension.md section 9.5:
// I15, and the three provenances of I12 end to end). Each test starts a real `lemon-host serve`
// and, where an agent is needed, `lemon-host mcp` as an agent would, speaking newline-delimited
// JSON-RPC to it. Synthetic data only; HOME and CODEX_HOME are temporary folders (support), and
// every process started here is stopped in the cleanup of its test.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import {
  binary,
  cleanup,
  ensureHost,
  hook,
  makeRepo,
  record,
  scratch,
  SANDBOX,
  serve,
  waitFor,
} from "./support/index.mjs";
import { strictClient } from "./support/mcp-schema.mjs";

ensureHost();
process.env.LEMON_TEST_TEMP = SANDBOX.home;

const SESSION = "steps-session-0001";

/** A running `lemon-host mcp`, as an agent sees it. */
function startServer(root, cwd) {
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
    const call = pending.get(message.id);
    if (call) {
      pending.delete(message.id);
      clearTimeout(call.timer);
      call.resolve(message);
    }
  });
  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  const request = (method, params = {}, timeout = 60_000) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`No answer to ${method} within ${timeout} ms. stderr: ${stderr}`));
      }, timeout);
      pending.set(id, { resolve, timer });
      send({ jsonrpc: "2.0", id, method, params });
    });
  const fits = strictClient(request);
  return {
    async initialize() {
      const answer = await request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "claude-code", version: "1.0.0" },
      });
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      return answer;
    },
    async call(name, args) {
      const answer = await request("tools/call", { name, arguments: args });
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
}

/** Every step of a workspace through journal.since, page by page. */
async function allSteps(client, workspace) {
  const found = new Map();
  let after = 0;
  for (;;) {
    const page = await client.rpc("journal.since", { workspace, after, limit: 1000 });
    for (const step of page.steps) found.set(step.id, step);
    if (page.last === after) return [...found.values()];
    after = page.last;
  }
}

/** Waits until the host has ingested the hook documents: a session of Claude Code with its prompt. */
async function sessionIngested(client, workspace) {
  await waitFor(
    async () => {
      const page = await client.rpc("journal.since", { workspace, after: 0, limit: 1000 });
      return (
        page.sessions.some((s) => s.tool === "claude-code") &&
        page.events.some((e) => e.kind === "prompt")
      );
    },
    { label: "the hook documents to be ingested" },
  );
}

async function rig(t) {
  const own = cleanup(t);
  const root = own.dir(scratch("steps-root"));
  const { dir, repo } = makeRepo({ "src/budget/a.ts": "a\n", "src/budget/b.ts": "b\n" });
  own.dir(dir);
  const host = own.host(await serve(root));
  const workspace = await host.client.rpc("journal.open", { root: repo });
  return { own, root, repo, host, client: host.client, ws: workspace.id };
}

test("I17: report_step names the plan items it did not find and those the plan holds", async (t) => {
  const { own, root, repo, client, ws } = await rig(t);
  await record(root, hook(SESSION, "SessionStart", repo, { source: "startup" }));
  await record(root, hook(SESSION, "UserPromptSubmit", repo, { prompt: "Read the storage" }));
  await sessionIngested(client, ws);
  const mcp = startServer(root, repo);
  own.host({ stop: () => mcp.close() });
  await mcp.initialize();

  const items = [{ text: "Read storage" }, { text: "Run the tests" }];
  const plan = await mcp.call("report_step", { kind: "plan", text: "Two parts", items });
  assert.deepEqual(Object.keys(plan.structuredContent).sort(), ["queued", "recorded", "step"]);
  assert.equal(plan.content[0].text, "Noted for LEMON: plan");
  const next = await mcp.call("report_step", {
    kind: "verify",
    text: "Storage is read",
    items: [
      { text: "read storage", status: "completed" },
      { text: "Run tests", status: "in_progress" },
    ],
  });
  assert.equal(next.isError, undefined);
  assert.equal(next.structuredContent.recorded, true);
  assert.deepEqual(next.structuredContent.notFound, ["Run tests"]);
  assert.deepEqual(next.structuredContent.plan, ["Read storage", "Run the tests"]);
  assert.equal(
    next.content[0].text,
    "Noted for LEMON: verify. Not in your plan: Run tests. The plan holds: Read storage, Run the tests.",
  );
  // The item it did find is updated, and the other one is as it was.
  const { sessions } = await client.rpc("journal.since", { workspace: ws, after: 0, limit: 1000 });
  assert.deepEqual(
    sessions[0].plan.map((item) => [item.text, item.status]),
    [
      ["Read storage", "completed"],
      ["Run the tests", "pending"],
    ],
  );
});

test("I15: report_step calls through lemon-host mcp are steps of provenance claim in journal.since", async (t) => {
  const { own, root, repo, client, ws } = await rig(t);
  await record(root, hook(SESSION, "SessionStart", repo, { source: "startup" }));
  await record(root, hook(SESSION, "UserPromptSubmit", repo, { prompt: "Add the budget limits" }));
  await sessionIngested(client, ws);
  const mcp = startServer(root, repo);
  own.host({ stop: () => mcp.close() });
  await mcp.initialize();

  const plan = await mcp.call("report_step", {
    kind: "plan",
    text: "Read storage, add a limits module, run the tests.",
    items: [
      { text: "Read storage", status: "in_progress" },
      { text: "Add a limits module", status: "pending" },
      { text: "Run the tests", status: "pending" },
    ],
  });
  assert.equal(plan.isError, undefined);
  await mcp.call("report_step", {
    kind: "next",
    text: "Storage is read",
    items: [{ text: "Read storage", status: "completed" }],
  });
  await mcp.call("report_step", { kind: "hypothesis", text: "Limits are probably cents." });
  await mcp.call("report_step", { kind: "verify", text: "The limit tests pass." });
  await mcp.call("report_step", { kind: "done", text: "Limits are in." });

  const steps = await waitFor(
    async () => {
      const found = await allSteps(client, ws);
      return found.length >= 5 ? found : null;
    },
    { label: "five report_step steps in journal.since" },
  );
  steps.sort((a, b) => a.id - b.id);
  assert.deepEqual(
    steps.map((s) => s.kind),
    ["plan", "next", "hypothesis", "verify", "done"],
  );
  for (const step of steps) {
    assert.equal(step.source, "report_step");
    assert.equal(step.provenance, "claim");
    assert.equal(step.kindBy, "agent");
    assert.equal(typeof step.seq, "number");
    assert.equal(step.session, steps[0].session);
    assert.equal(step.textCode, null);
  }
  assert.equal(steps[0].text, "Read storage, add a limits module, run the tests.");
  assert.deepEqual(
    steps[0].items.map((i) => [i.text, i.status, i.source]),
    [
      ["Read storage", "in_progress", "report_step"],
      ["Add a limits module", "pending", "report_step"],
      ["Run the tests", "pending", "report_step"],
    ],
  );
  // The session's plan is the items of the plan with the status update applied.
  const page = await client.rpc("journal.since", { workspace: ws, after: 0, limit: 1000 });
  const session = page.sessions.find((s) => s.id === steps[0].session);
  assert.deepEqual(
    session.plan.map((i) => [i.text, i.status]),
    [
      ["Read storage", "completed"],
      ["Add a limits module", "pending"],
      ["Run the tests", "pending"],
    ],
  );
  // journal.session and journal.episode return the same steps: those of the one instruction.
  const shown = await client.rpc("journal.session", { workspace: ws, id: steps[0].session });
  assert.deepEqual(
    shown.steps.map((s) => s.id),
    steps.map((s) => s.id),
  );
  assert.deepEqual(
    shown.episodes.map((e) => e.id),
    [steps[0].episode],
  );
  const episode = await client.rpc("journal.episode", { workspace: ws, id: steps[0].episode });
  assert.deepEqual([episode.episode.id, episode.session.id], [steps[0].episode, steps[0].session]);
  assert.deepEqual(
    episode.steps.map((s) => s.id),
    steps.map((s) => s.id),
  );
});

test("I12 end to end: claims, inferences and facts of one session keep their provenance", async (t) => {
  const { own, root, repo, client, ws } = await rig(t);
  const hooked = (name, extra) => record(root, hook(SESSION, name, repo, extra));
  await hooked("SessionStart", { source: "startup" });
  await hooked("UserPromptSubmit", { prompt: "Find where the limits are read" });
  await sessionIngested(client, ws);
  const mcp = startServer(root, repo);
  own.host({ stop: () => mcp.close() });
  await mcp.initialize();
  await mcp.call("report_step", { kind: "next", text: "Start with the budget folder." });
  for (const file of ["a.ts", "b.ts", "a.ts"]) {
    await hooked("PostToolUse", {
      tool_name: "Read",
      tool_input: { file_path: join(repo, "src", "budget", file) },
      tool_response: {},
    });
  }
  await hooked("PostToolUseFailure", {
    tool_name: "Bash",
    tool_input: { command: "npm test" },
    error: "Exit code 1\n2 of 43 tests failed",
  });
  const found = await waitFor(
    async () => {
      const steps = await allSteps(client, ws);
      const seen = new Set(steps.map((s) => s.provenance));
      return seen.size === 3 ? steps : null;
    },
    { label: "steps of three provenances" },
  );
  const by = (provenance) => found.filter((s) => s.provenance === provenance);
  assert.equal(by("claim")[0].text, "Start with the budget folder.");
  assert.equal(by("inference")[0].source, "rule:investigating");
  assert.equal(by("inference")[0].text, "Looking through src/budget (2 files)");
  assert.equal(by("inference")[0].textCode.code, "steps.investigating");
  assert.equal(by("fact")[0].text, "npm test failed (exit 1)");
  assert.equal(by("fact")[0].source, "event");
  // Reporting more steps and more events changes none of the stored provenances.
  await mcp.call("report_step", { kind: "done", text: "Found it in budget/a.ts." });
  await hooked("Stop", { last_assistant_message: "Found it." });
  const later = await waitFor(
    async () => {
      const steps = await allSteps(client, ws);
      return steps.some((s) => s.kind === "done") ? steps : null;
    },
    { label: "the done step" },
  );
  for (const step of found) {
    const now = later.find((s) => s.id === step.id);
    assert.equal(now.provenance, step.provenance, `step ${step.id}`);
    assert.equal(now.kind, step.kind);
  }
  // An event belongs to the newest step of its episode stored before it.
  const page = await client.rpc("journal.since", { workspace: ws, after: 0, limit: 1000 });
  const claim = by("claim")[0];
  const reads = page.events.filter((e) => e.kind === "read");
  assert.equal(reads.length, 3);
  for (const read of reads) assert.equal(read.step, claim.id);
});

test("I16 data path: the documents of the VS Code suite, sent with journal.record, give steps of three provenances and the plan", async (t) => {
  const { repo, client, ws } = await rig(t);
  const base = Date.now() - 60_000;
  const hookDoc = (name, at, extra = {}) => ({
    v: 1,
    source: "claude-code",
    phase: "post",
    at,
    cwd: repo,
    pid: 0,
    payload: { session_id: SESSION, hook_event_name: name, cwd: repo, ...extra },
    files: [],
  });
  const reportDoc = (at, args) => ({
    v: 1,
    source: "mcp",
    phase: "post",
    at,
    cwd: repo,
    pid: 0,
    payload: {
      tool: "report_step",
      arguments: args,
      client: { name: "claude-code", version: "1.0.0" },
      link: { cwd: repo, ancestry: [], client: { name: "claude-code", version: "1.0.0" } },
    },
    files: [],
  });
  const put = (source, payload) => client.rpc("journal.record", { source, payload });
  await put("claude-code", hookDoc("SessionStart", base, { source: "startup" }));
  await put("claude-code", hookDoc("UserPromptSubmit", base + 1000, { prompt: "Find limits" }));
  await put(
    "mcp",
    reportDoc(base + 2000, {
      kind: "plan",
      text: "Read the budget folder, then add the limit.",
      items: [
        { text: "Read the budget folder", status: "in_progress" },
        { text: "Add the limit", status: "pending" },
      ],
    }),
  );
  await put(
    "mcp",
    reportDoc(base + 3000, {
      kind: "next",
      text: "Budget folder read",
      items: [{ text: "Read the budget folder", status: "completed" }],
    }),
  );
  for (const [i, file] of ["a.ts", "b.ts", "c.ts"].entries()) {
    await put(
      "claude-code",
      hookDoc("PostToolUse", base + 4000 + i * 100, {
        tool_name: "Read",
        tool_input: { file_path: join(repo, "src", "budget", file) },
        tool_response: {},
      }),
    );
  }
  await put(
    "claude-code",
    hookDoc("PostToolUseFailure", base + 5000, {
      tool_name: "Bash",
      tool_input: { command: "npm test" },
      error: "Exit code 1\n2 of 43 tests failed",
    }),
  );
  const page = await client.rpc("journal.since", { workspace: ws, after: 0, limit: 1000 });
  const of = (provenance) => page.steps.filter((s) => s.provenance === provenance);
  assert.deepEqual(
    of("claim").map((s) => [s.kind, s.source]),
    [
      ["plan", "report_step"],
      ["next", "report_step"],
    ],
  );
  assert.equal(of("inference")[0].source, "rule:investigating");
  assert.equal(of("inference")[0].textCode.code, "steps.investigating");
  assert.equal(of("fact")[0].text, "npm test failed (exit 1)");
  const session = page.sessions.find((s) => s.id === of("claim")[0].session);
  assert.deepEqual(
    session.plan.map((i) => [i.text, i.status]),
    [
      ["Read the budget folder", "completed"],
      ["Add the limit", "pending"],
    ],
  );
  const shown = await client.rpc("journal.session", { workspace: ws, id: session.id });
  assert.deepEqual(
    shown.steps.map((s) => s.id).sort((a, b) => a - b),
    page.steps.map((s) => s.id).sort((a, b) => a - b),
  );
});
