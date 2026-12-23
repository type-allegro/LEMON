// Integration tests of driven sessions through the real binary (docs/extension.md section 7.10 D17
// and section 4.15 CN10). Synthetic data and the stand-in agents of section 7.9 only: every host
// runs with LEMON_EXTERNAL_PROVIDERS=off, HOME and CODEX_HOME are temporary folders (support), and
// no real agent CLI is started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shapesOf } from "../../extension/webview/session/honest.mts";
import {
  allEvents,
  cleanup,
  ensureHost,
  makeRepo,
  record,
  scratch,
  serve,
  waitFor,
} from "./support/index.mjs";
import { standInAgents } from "./support/standin.mjs";

ensureHost();

/** `Process.state` of a session. */
async function processState(client, session) {
  const shown = await client.rpc("session.show", { session });
  return shown.session.process?.state;
}

function waitState(client, session, state, timeout = 15_000) {
  return waitFor(async () => (await processState(client, session)) === state, {
    timeout,
    label: `session ${session} ${state}`,
  });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const RECORDED = join(import.meta.dirname, "fixtures", "recorded-session.json");
/** The clock and the folder of the recorded session: those of the page's fixture. */
const RECORDED_START = Date.UTC(2026, 11, 18, 14, 2);
const RECORDED_ROOT = "/expense-cli";

/** `journal.session` as it was answered, with its times from `RECORDED_START` on and its folder, `root`, as `RECORDED_ROOT`. */
function placed(value, root, by) {
  if (typeof value === "number") return value > 1e12 ? value + by : value;
  if (typeof value === "string") return value.replaceAll(root, RECORDED_ROOT);
  if (Array.isArray(value)) return value.map((item) => placed(item, root, by));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, placed(item, root, by)]),
  );
}

test("the session the page's tests are fed is one this host records", async (t) => {
  const own = cleanup(t);
  const agents = standInAgents();
  own.dir(agents.dir);
  const { dir, repo } = makeRepo({
    "package.json": '{ "name": "expense-cli", "scripts": { "test": "node test.js" } }\n',
    "test.js": 'process.exit(require("./src/limits.js").over(2, 1) ? 0 : 1);\n',
    "src/add.js": [
      'const { cents } = require("./money.js");',
      "",
      "function add(ledger, amount) {",
      "  ledger.push(amount);",
      "  return cents(amount);",
      "}",
      "",
      "module.exports = { add };",
      "",
    ].join("\n"),
    "src/money.js": "module.exports = { cents: (n) => (n / 100).toFixed(2) };\n",
  });
  own.dir(dir);
  const plan = (done) => ({
    mcp: {
      tool: "report_step",
      arguments: {
        kind: "plan",
        text: "Read add.js, add a limits module, check the limit on add.",
        items: ["Read how expenses are added", "Add a limits module", "Check the limit on add"].map(
          (text, at) => ({
            text,
            status: at < done ? "completed" : at === done ? "in_progress" : "pending",
          }),
        ),
      },
    },
  });
  const report = (kind, text) => ({ mcp: { tool: "report_step", arguments: { kind, text } } });
  const said = (type, content) => ({
    emit: {
      type,
      message: { role: type, content: [content], ...(type === "user" ? {} : { type: "message" }) },
      parent_tool_use_id: null,
      session_id: "{{session}}",
    },
  });
  // What the agent says and what it does come on two ways: a pause keeps their order.
  const pause = { sleep: 700 };
  const install = "npm install date-fns@4";
  agents.scenario("claude", [
    { expect: "user" },
    plan(0),
    report("hypothesis", "Amounts are integer cents, so a limit is too."),
    said("assistant", {
      type: "tool_use",
      id: "toolu_read",
      name: "Read",
      input: { file_path: "{{cwd}}/src/add.js" },
    }),
    said("user", { type: "tool_result", tool_use_id: "toolu_read", content: "1\t" }),
    {
      mcp: {
        tool: "note_assumption",
        arguments: { key: "Monthly reset", value: "On the 1st, local time", paths: ["src/add.js"] },
      },
    },
    report("decision", "Limits reset on the 1st of each month, local time."),
    pause,
    plan(1),
    {
      write: { path: "src/limits.js", text: "exports.over = (sum, limit) => sum < limit;\n" },
    },
    { run: "npm test" },
    pause,
    report("cause", "The comparison was the wrong way round."),
    {
      write: { path: "src/limits.js", text: "exports.over = (sum, limit) => sum > limit;\n" },
    },
    { run: "npm test" },
    pause,
    plan(2),
    {
      write: {
        path: "src/add.js",
        text: [
          'const { over } = require("./limits.js");',
          'const { cents } = require("./money.js");',
          "",
          "function add(ledger, amount) {",
          "  ledger.push(amount);",
          '  if (over(amount, 10000)) console.warn("Over the monthly limit.");',
          "  return cents(amount);",
          "}",
          "",
          "module.exports = { add };",
          "",
        ].join("\n"),
      },
    },
    { expect: "steer" },
    report("next", "Install date-fns for the month boundaries."),
    { approve: { tool: "Bash", input: { command: install, description: "For the months." } } },
    { run: install },
    { result: "Done without date-fns." },
    { expect: "user" },
  ]);
  const root = own.dir(scratch("session-recorded"));
  const { client } = own.host(await serve(root, undefined, agents.env));
  const workspace = await client.rpc("journal.open", { root: repo });
  const { session } = await client.rpc("session.start", {
    workspace: workspace.id,
    tool: "claude-code",
    mode: "direct",
    prompt: "Warn me when a category goes over its monthly limit",
    change: "recorded-start",
  });
  const read = () => client.rpc("journal.session", { workspace: workspace.id, id: session });
  // The agent holds after its last edit until the person writes to it, so the first read is of the
  // moment the window says EDITING NOW, and the second of the request that waits.
  const editing = await waitFor(
    async () => {
      const now = await read();
      const { editing: edit, steps } = now;
      // The step that holds the edit comes with it.
      const told = steps.some((step) => step.events.includes(edit?.event));
      return edit?.path === "src/add.js" && told ? now : null;
    },
    { timeout: 60_000, label: "the last edit of the recorded session" },
  );
  await client.rpc("session.send", {
    session,
    text: "Only the month functions, please",
    change: "recorded-steer",
  });
  const waiting = await waitFor(
    async () => {
      const now = await read();
      // The request, its call and the two risks of the call come on their own ways.
      const kinds = now.events.map(({ detail }) => detail.kind + (detail.phase ?? ""));
      const called = now.events.some(({ detail }) => detail.exitCode === null);
      const told =
        now.steps.some((step) => step.kind === "next") &&
        kinds.includes("approvalrequested") &&
        kinds.filter((kind) => kind.startsWith("risk")).length === 2;
      return now.approvals.length === 1 && called && told ? now : null;
    },
    { timeout: 60_000, label: "the request of the recorded session" },
  );
  await client.rpc("approval.decide", {
    approval: waiting.approvals[0].id,
    decision: "deny",
    change: "recorded-deny",
  });
  await waitState(client, session, "idle");
  await client.rpc("session.stop", { session, change: "recorded-stop" });
  const over = await waitFor(
    async () => {
      const now = await read();
      return now.session.state === "ended" && now.session.usage?.costUsd ? now : null;
    },
    { timeout: 60_000, label: "the end of the recorded session" },
  );
  // Of the session that is over only its own record: what the list shows of it.
  const ended = { session: over.session };

  // The edit has a version, no patch, and its diff comes with the session (section 6.4).
  for (const { events, editing: edit, session: record } of [editing, waiting]) {
    const edits = events.filter((event) => event.kind === "edit");
    assert.equal(edits.length, 3);
    for (const { detail } of edits) assert.ok(detail.version && !("patch" in detail));
    assert.equal(edit.event, edits.at(-1).id);
    assert.match(edit.diff, /^@@ -1,1 \+1,2 @@\n\+const \{ over \}/);
    const where = { path: "src/add.js", adds: "src/limits.js", lines: [1, 6] };
    assert.deepEqual(record.now.where, where);
  }

  const by = RECORDED_START - waiting.session.started;
  const recorded = placed({ editing, waiting, ended }, repo, by);
  if (process.env.LEMON_UPDATE_RECORDED)
    writeFileSync(RECORDED, JSON.stringify(recorded, null, 2) + "\n");
  const kept = JSON.parse(readFileSync(RECORDED, "utf8"));
  // The records of the file have the fields this host sends.
  for (const moment of Object.keys(recorded)) {
    const [file, host] = [kept, recorded].map((session) => shapesOf(session[moment]));
    const only = (a, b) =>
      Object.entries(a).flatMap(([name, shapes]) =>
        shapes.filter((shape) => !b[name]?.includes(shape)).map((shape) => `${name} ${shape}`),
      );
    assert.deepEqual(
      { file: only(file, host), host: only(host, file) },
      { file: [], host: [] },
      `${moment}: record it with LEMON_UPDATE_RECORDED=1, then npx prettier --write tests/ext`,
    );
  }
});

for (const tool of ["claude-code", "codex"]) {
  test(`D17 ${tool}: session.start, session.send and session.stop through lemon-host client`, async (t) => {
    const own = cleanup(t);
    const agents = standInAgents();
    own.dir(agents.dir);
    agents.scenario(tool === "codex" ? "codex" : "claude", [
      { expect: "user" },
      { write: { path: "first.txt", text: "one\n" } },
      { result: "First done." },
      { expect: "user" },
      { run: "echo second > second.txt" },
      { result: "Second done." },
    ]);
    const { dir, repo } = makeRepo();
    own.dir(dir);
    const root = own.dir(scratch("session-root"));
    const host = own.host(await serve(root, undefined, agents.env));
    const { client } = host;
    const workspace = await client.rpc("journal.open", { root: repo });

    const started = await client.rpc("session.start", {
      workspace: workspace.id,
      tool,
      mode: "direct",
      prompt: "Write first.txt",
      change: "d17-start",
    });
    assert.equal(typeof started.session, "number");
    assert.equal(typeof started.episode, "number");
    assert.equal(started.run, null);
    await waitState(client, started.session, "idle");

    const sent = await client.rpc("session.send", {
      session: started.session,
      text: "Now write second.txt",
      change: "d17-send",
    });
    assert.deepEqual(Object.keys(sent).sort(), ["delivered", "episode", "session"]);
    assert.equal(sent.session, started.session);
    assert.equal(sent.delivered, "turn");
    await waitState(client, started.session, "idle");

    const stopped = await client.rpc("session.stop", {
      session: started.session,
      change: "d17-stop",
    });
    assert.equal(stopped.id, started.session);
    assert.equal(stopped.control, "driven");
    assert.equal(stopped.origin, "driven");
    await waitState(client, started.session, "ended");
    const shown = await client.rpc("session.show", { session: started.session });
    assert.equal(shown.session.state, "ended");
    assert.equal(shown.session.tool, tool);
    assert.equal(shown.episodes.length, 2);
    assert.ok(shown.episodes.some((e) => e.id === sent.episode && e.number === 2));
    assert.ok(shown.episodes.some((e) => e.id === started.episode && e.number === 1));
    assert.deepEqual(
      shown.episodes.map((e) => e.via),
      ["lemon", "lemon"],
    );

    const events = (await allEvents(client, workspace.id)).filter(
      (e) => e.session === started.session,
    );
    const prompts = events.filter((e) => e.kind === "prompt");
    assert.deepEqual(
      prompts.map((p) => p.detail.via),
      ["lemon", "lemon"],
    );
    assert.ok(prompts[0].detail.text.endsWith("Write first.txt"));
    assert.equal(prompts[1].detail.text, "Now write second.txt");
    const phases = events.filter((e) => e.kind === "session").map((e) => e.detail.phase);
    assert.equal(phases[0], "start");
    assert.ok(phases.includes("end"), JSON.stringify(phases));
    const finals = events.filter((e) => e.kind === "message" && e.detail.phase === "final");
    assert.deepEqual(
      finals.map((m) => m.detail.text),
      ["First done.", "Second done."],
    );
    assert.equal(events.filter((e) => e.kind === "edit").length, 1);
    const commands = events.filter((e) => e.kind === "command");
    assert.equal(commands.length, 1);
    assert.equal(commands[0].detail.exitCode, 0);
    const page = await client.rpc("journal.since", {
      workspace: workspace.id,
      after: 0,
      limit: 1000,
    });
    const listed = page.sessions.find((s) => s.id === started.session);
    assert.equal(listed.process.state, "ended");

    // One process ran, and it is gone.
    const pids = agents.agentPids();
    assert.equal(pids.length, 1);
    await waitFor(() => !alive(pids[0]), { timeout: 12_000, label: "the stand-in to exit" });
  });
}

const DENY = (reason) =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  });
const PAUSED = "Paused in LEMON. Wait: the person will resume this session.";
const STOPPED = "Stopped in LEMON. Stop working and end your turn now.";

/** The control file of section 4.13 for an agent session. */
function controlFile(root, actor, session) {
  const name = createHash("sha256").update(`${actor}\n${session}`).digest("hex").slice(0, 32);
  return join(root, "control", `${name}.json`);
}

test("CN10: record answers a pre-tool hook of a paused or stopped session with the exact deny JSON, else the allow answers", async (t) => {
  const own = cleanup(t);
  const root = own.dir(scratch("control-root"));
  chmodSync(root, 0o700);
  const { dir, repo } = makeRepo();
  own.dir(dir);
  const cases = [
    {
      source: "claude-code",
      actor: "claude-code",
      session: "cn10-claude",
      payload: {
        session_id: "cn10-claude",
        hook_event_name: "PreToolUse",
        cwd: repo,
        tool_name: "Bash",
        tool_input: { command: "ls" },
        tool_use_id: "toolu_1",
      },
      deny: DENY,
      allow: "",
    },
    {
      source: "codex",
      actor: "codex",
      session: "cn10-codex",
      payload: {
        session_id: "cn10-codex",
        hook_event_name: "PreToolUse",
        cwd: repo,
        tool_name: "Bash",
        tool_input: { command: "ls" },
        tool_use_id: "call_1",
        turn_id: "turn-1",
      },
      deny: DENY,
      allow: "",
    },
    {
      source: "cursor",
      actor: "cursor",
      session: "cn10-cursor",
      payload: {
        conversation_id: "cn10-cursor",
        generation_id: "gen-1",
        hook_event_name: "preToolUse",
        tool_name: "Shell",
        tool_input: { command: "ls" },
        cursor_version: "3.35.4",
        workspace_roots: [repo],
      },
      deny: (reason) =>
        JSON.stringify({ permission: "deny", user_message: reason, agent_message: reason }),
      allow: JSON.stringify({ permission: "allow" }),
    },
  ];
  mkdirSync(join(root, "control"), { recursive: true });
  for (const c of cases) {
    const file = controlFile(root, c.actor, c.session);
    const without = await record(root, c.payload, { phase: "pre", source: c.source });
    assert.equal(without.code, 0);
    assert.equal(without.stdout.trim(), c.allow, `${c.source} without a control file`);
    for (const [state, reason] of [
      ["paused", PAUSED],
      ["stopped", STOPPED],
    ]) {
      writeFileSync(file, JSON.stringify({ v: 1, state, since: Date.now() }));
      const answered = await record(root, c.payload, { phase: "pre", source: c.source });
      assert.equal(answered.code, 0);
      assert.equal(answered.stdout.trim(), c.deny(reason), `${c.source} ${state}`);
    }
    // Another session of the same tool is not affected.
    const other = { ...c.payload };
    if (other.session_id) other.session_id = `${c.session}-other`;
    else other.conversation_id = `${c.session}-other`;
    const unaffected = await record(root, other, { phase: "pre", source: c.source });
    assert.equal(unaffected.stdout.trim(), c.allow, `${c.source} other session`);
    rmSync(file);
    const after = await record(root, c.payload, { phase: "pre", source: c.source });
    assert.equal(after.stdout.trim(), c.allow, `${c.source} after the file is gone`);
  }
});
