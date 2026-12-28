// Integration tests of the lemon command (docs/extension.md section 21.4: O1 to O4 and O15).
// The real host binary is copied as `lemon`, the way the extension installs it (section 2.2), and
// every command runs as a child process. Synthetic data only; no model, no network.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "../host.mjs";
import { LOOPBACK, freePorts } from "../remote/tools.mjs";
import {
  SANDBOX,
  binary,
  cleanup,
  ensureHost,
  makeRepo,
  serve,
  waitFor,
} from "./support/index.mjs";

ensureHost();

const EXE = process.platform === "win32" ? "lemonade.exe" : "lemonade";

// A cursor-agent -p --output-format stream-json run in the shape EX4 recorded (docs/extension.md
// section 17.2), sanitized: the folder is /work and the person is person@example.invalid. It has
// no real run behind it. Korean text makes the bytes more than ASCII.
const SESSION_ID = "c0ffee00-1111-4222-8333-444455556666";
const STREAM_LINES = [
  {
    type: "system",
    subtype: "init",
    apiKeySource: "login",
    cwd: "/work",
    session_id: SESSION_ID,
    model: "Auto",
    permissionMode: "default",
  },
  {
    type: "user",
    message: {
      role: "user",
      content: [
        { type: "text", text: "Add a kelvin helper to /work/src/temp.ts. 켈빈 변환도 넣어 줘." },
      ],
    },
    session_id: SESSION_ID,
  },
  {
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "I will read the file first." }],
    },
    session_id: SESSION_ID,
  },
  {
    type: "tool_call",
    subtype: "started",
    call_id: "call_1",
    tool_call: { readToolCall: { args: { path: "/work/src/temp.ts" } } },
    session_id: SESSION_ID,
  },
  {
    type: "tool_call",
    subtype: "completed",
    call_id: "call_1",
    tool_call: {
      readToolCall: { args: { path: "/work/src/temp.ts" }, result: { success: { totalLines: 3 } } },
    },
    session_id: SESSION_ID,
  },
  {
    type: "assistant",
    message: {
      role: "assistant",
      content: [
        {
          type: "text",
          text: "Done: toKelvin(c) returns c + 273.15 — author person@example.invalid.",
        },
      ],
    },
    session_id: SESSION_ID,
  },
  {
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 8123,
    duration_api_ms: 8123,
    result: "Done: toKelvin(c) returns c + 273.15",
    session_id: SESSION_ID,
    request_id: "req-0001",
    usage: {
      inputTokens: 1523,
      outputTokens: 212,
      cacheReadTokens: 4096,
      cacheWriteTokens: 128,
      reasoningTokens: 17,
    },
  },
].map((line) => JSON.stringify(line));
const STREAM = Buffer.from(`${STREAM_LINES.join("\n")}\n`, "utf8");

/**
 * A folder for a host root. On Windows the host accepts a root only inside the user profile
 * folder, which the support module points at the sandbox home, so the roots live there.
 */
const folder = (label) => mkdtempSync(join(SANDBOX.home, `${label}-`));

/** A host root, its `bin/lemonade`, a repository, and the way to run the command and stop the host. */
async function rig(t, { serveHost = true } = {}) {
  const clean = cleanup(t);
  const dir = clean.dir(folder("cli"));
  const fixture = makeRepo();
  clean.dir(fixture.dir);
  const root = join(dir, "root");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const exe = join(bin, EXE);
  copyFileSync(binary, exe);
  chmodSync(exe, 0o755);
  const host = serveHost ? clean.host(await serve(root)) : null;
  if (!serveHost) clean.host({ stop: () => shutdown(root) });
  const lemon = (args, options = {}) => run(exe, [...args, "--root", root], options, fixture.repo);
  return { root, exe, repo: fixture.repo, host, lemon, dir, clean };
}

/** Ends a host that the command started, and waits until its journal is free. */
async function shutdown(root) {
  const client = new Client(root);
  try {
    await client.rpc("shutdown");
  } catch {
    // No host runs.
  }
  await client.close();
  await delay(300);
}

/** Runs a command; resolves with its exit code, stdout as bytes and as text, and stderr. */
function run(exe, args, { cwd, input, env } = {}, defaultCwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd: cwd ?? defaultCwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off", ...env },
    });
    const out = [];
    let err = "";
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.stdin.on("error", () => {});
    child.once("error", reject);
    child.once("close", (code) => {
      const bytes = Buffer.concat(out);
      resolve({ code, bytes, out: bytes.toString("utf8"), err });
    });
    child.stdin.end(input);
  });
}

const json = (result) => JSON.parse(result.out);

function sql(root, query) {
  const db = new DatabaseSync(join(root, "journal.sqlite"), { readOnly: true });
  try {
    return db.prepare(query).all();
  } finally {
    db.close();
  }
}

test("O1: each command with --json answers in its documented shape", async (t) => {
  const { lemon, repo, host, root } = await rig(t);
  writeFileSync(join(repo, "src", "a.txt"), "alpha one\nbeta two\ngamma three\n");

  const status = await lemon(["status", "--json"]);
  assert.equal(status.code, 0, status.err);
  assert.equal(status.out.trim().split("\n").length, 1);
  const shown = json(status);
  assert.equal(shown.journal.schema, 3);
  assert.deepEqual(shown.host.links, []);
  assert.ok("otlp" in shown.journal);
  const text = await lemon(["status"]);
  assert.equal(text.code, 0);
  assert.match(text.out, /LEMON host is running\./);

  const logged = await lemon([
    "log",
    "--kind",
    "message",
    "--summary",
    "Read the file",
    "--tool",
    "my-agent",
    "--session",
    "s1",
    "--json",
  ]);
  assert.equal(logged.code, 0, logged.err);
  assert.deepEqual(Object.keys(json(logged)).sort(), ["episode", "session", "stored"]);
  assert.equal(json(logged).stored, 1);

  const noted = await lemon([
    "note",
    "--key",
    "port",
    "--value",
    "8080",
    "--why",
    "the default",
    "--paths",
    "src/a.txt",
    "--tool",
    "my-agent",
    "--session",
    "s1",
    "--json",
  ]);
  assert.equal(noted.code, 0, noted.err);
  assert.equal(json(noted).stored, 1);
  const again = await lemon([
    "note",
    "--key",
    "port",
    "--value",
    "8080",
    "--tool",
    "my-agent",
    "--session",
    "s1",
    "--json",
  ]);
  assert.equal(json(again).stored, 0);

  const sessions = json(await lemon(["sessions", "--json"]));
  assert.equal(sessions.sessions.length, 1);
  assert.equal(sessions.sessions[0].actor, "other");
  const id = sessions.sessions[0].id;

  const events = (await lemon(["events", "--json"])).out
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    events.map((e) => e.kind),
    ["message", "decision"],
  );
  assert.ok(events.every((e, i) => i === 0 || e.seq > events[i - 1].seq));
  const after = (await lemon(["events", "--json", "--after", String(events[0].seq)])).out
    .trim()
    .split("\n");
  assert.equal(after.length, 1);
  assert.equal(JSON.parse(after[0]).kind, "decision");
  const table = await lemon(["events"]);
  assert.match(table.out, /message\s+Read the file/);

  const check = await lemon(["events", "--check"]);
  assert.equal(check.out.trim(), "EVENTS 2 GAPS 0 DUPLICATES 0");
  assert.deepEqual(json(await lemon(["events", "--check", "--json"])), {
    events: 2,
    gaps: 0,
    duplicates: 0,
  });

  const decisions = json(await lemon(["decisions", "--json"]));
  assert.equal(decisions.decisions.length, 1);
  assert.equal(decisions.decisions[0].key, "port");
  assert.equal(decisions.decisions[0].status, "assumption");
  assert.match((await lemon(["decisions"])).out, /assumption\s+port = 8080/);

  const why = await lemon(["why", "src/a.txt:1", "--json"]);
  assert.equal(why.code, 0, why.err);
  for (const key of [
    "known",
    "unattributed",
    "actor",
    "episode",
    "at",
    "confidence",
    "prompt",
    "message",
    "steps",
    "decisions",
  ]) {
    assert.ok(key in json(why), key);
  }
  assert.equal((await lemon(["why", "src/a.txt:1"])).code, 0);

  const flow = json(await lemon(["flow", "--json", "--level", "file"]));
  assert.equal(flow.level, "file");
  assert.ok(Array.isArray(flow.nodes) && Array.isArray(flow.edges));
  assert.equal((await lemon(["flow"])).code, 0);

  const exported = json(await lemon(["sessions", "export", String(id)]));
  for (const key of ["session", "episodes", "events", "decisions", "steps", "approvals", "usage"]) {
    assert.ok(key in exported, key);
  }
  assert.equal(exported.session.id, id);
  assert.equal(exported.events.length, 2);

  // The variables of the receiver, or the sentence that it does not listen (a machine may
  // reserve every port from 4318 to 4327).
  const env = await lemon(["otlp-env"]);
  if (env.code === 0) {
    assert.match(env.out, /^OTEL_EXPORTER_OTLP_ENDPOINT=http:\/\/127\.0\.0\.1:\d+$/m);
    assert.match(env.out, /^OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer [0-9a-f]{64}$/m);
  } else {
    assert.equal(env.code, 1);
    assert.equal(env.err.trim(), "The LEMON host does not listen for OTLP.");
  }
  // The host that served all of this is the one of the root.
  assert.equal((await host.client.rpc("journal.status")).schema, 3);
  assert.ok(sql(root, "SELECT COUNT(*) AS n FROM events")[0].n >= 2);
});

test("O1: a refusal is one sentence with exit 1, bad arguments exit 2", async (t) => {
  const { lemon, repo } = await rig(t);
  const missing = join(repo, "nope");

  const plain = await lemon(["sessions", "--workspace", missing]);
  assert.equal(plain.code, 1);
  assert.equal(plain.out, "");
  assert.equal(plain.err.trim(), "That folder does not exist.");
  const asJson = await lemon(["sessions", "--workspace", missing, "--json"]);
  assert.equal(asJson.code, 1);
  assert.deepEqual(json(asJson), { error: "That folder does not exist." });
  assert.equal(asJson.err, "");
  assert.equal((await lemon(["sessions", "export", "999999"])).code, 1);

  for (const args of [
    [],
    ["bogus"],
    ["status", "--nope"],
    ["status", "extra"],
    ["events", "--after", "x"],
    ["events", "--follow", "--check"],
    ["log", "--kind", "nope", "--summary", "x"],
    ["log", "--kind", "message"],
    ["log", "--kind", "message", "--summary", "x", "--detail", "[1]"],
    ["log", "--kind", "edit", "--summary", "x"],
    ["step", "--kind", "plan"],
    ["note", "--key", "k"],
    ["why", "no-line"],
    ["why", "a.txt:0"],
    ["flow", "--level", "cluster"],
    ["sessions", "export"],
  ]) {
    const bad = await lemon(args);
    assert.equal(bad.code, 2, `${args.join(" ")}: ${bad.err}`);
    assert.equal(bad.out, "");
    assert.equal(bad.err.trim().split("\n").length, 1, bad.err);
  }
  // The same in --json: the sentence is the error.
  const bad = await lemon(["bogus", "--json"]);
  assert.equal(bad.code, 2);
  assert.equal(typeof json(bad).error, "string");
  // A refusal of the host keeps its sentence (a step kind that does not exist).
  const kind = await lemon(["step", "--kind", "invented", "--text", "x", "--json"]);
  assert.equal(kind.code, 1);
  assert.equal(typeof json(kind).error, "string");
  assert.equal((await lemon(["--help"])).code, 0);
});

test("B27: lemonade log refuses a detail key and a value that LEMON does not read, with exit 2", async (t) => {
  const { lemon, root } = await rig(t);
  const log = (detail, ...more) =>
    lemon(["log", "--kind", "command", "--summary", "npm test", "--detail", detail, ...more]);
  const key = (given) =>
    `LEMON does not read "${given}" in the detail of a command event. ` +
    "It reads: command, exitCode, failed, output, durationMs.";
  const cases = [
    ['{"exit":1,"output":"1 failing"}', key("exit")],
    ['{"exit_code":1}', key("exit_code")],
    ['{"exitCode":"1"}', 'In the detail of a command event, "exitCode" must be a whole number.'],
    ['{"failed":1}', 'In the detail of a command event, "failed" must be true or false.'],
    [
      '{"durationMs":-1}',
      'In the detail of a command event, "durationMs" must be a whole number of milliseconds, 0 or more.',
    ],
  ];
  for (const [detail, sentence] of cases) {
    const [plain, asJson] = [await log(detail), await log(detail, "--json")];
    assert.equal(plain.code, 2, `${detail}: ${plain.err}`);
    assert.equal(plain.err.trim(), sentence);
    assert.equal(plain.out, "");
    assert.equal(asJson.code, 2, detail);
    assert.deepEqual(json(asJson), { error: sentence });
    assert.equal(asJson.err, "");
  }
  assert.deepEqual(
    sql(root, "SELECT COUNT(*) AS n FROM events").map((r) => r.n),
    [0],
  );
  assert.deepEqual(
    sql(root, "SELECT COUNT(*) AS n FROM sessions").map((r) => r.n),
    [0],
  );
  // Without a result the command is recorded, and no reader of the command line calls it passed.
  assert.equal((await log('{"output":"1 failing"}')).code, 0);
  const said = await lemon(["events", "--json"]);
  assert.match(said.out, /npm test ran, its result was not told|"exitCode":null/);
  const [session] = json(await lemon(["sessions", "--json"])).sessions;
  assert.deepEqual(session.verification, { state: "none", checks: [] });
  assert.doesNotMatch((await lemon(["sessions"])).out, /passed/);
});

test("B27: the contract, lemonade log --help and the README of the SDK list the keys the host reads", async (t) => {
  const { lemon } = await rig(t);
  const kinds = ["message", "command", "tool", "step", "prompt", "edit"];
  // What the host reads, in its own words: it names the keys when it refuses one.
  const host = {};
  for (const kind of kinds) {
    const args = ["log", "--kind", kind, "--summary", "x", "--detail", '{"no-such-key":1}'];
    const refusal = await lemon(kind === "edit" ? [...args, "--file", "a.txt"] : args);
    assert.equal(refusal.code, 2, `${kind}: ${refusal.err}`);
    const keys = /It reads: (.+)\.$/m.exec(refusal.err.trim());
    if (!keys) assert.match(refusal.err, /It reads no key there\./);
    host[kind] = keys ? keys[1].split(", ") : [];
  }
  assert.ok(host.command.includes("exitCode") && host.edit.length === 0, JSON.stringify(host));

  const repo = join(import.meta.dirname, "..", "..");
  const table = (file) => {
    const text = readFileSync(join(repo, file), "utf8");
    const lines = text.split(/\r?\n/);
    const from = lines.findIndex((line) => /^\| Kind +\| Key +\| Value +\|$/.test(line));
    assert.ok(from >= 0, `${file} has no table of the keys`);
    const found = {};
    let kind = "";
    for (const line of lines.slice(from + 2)) {
      if (!line.startsWith("|")) break;
      const [, first, key] = line.split("|").map((cell) => cell.trim());
      if (first) kind = first.replaceAll("`", "");
      found[kind] ??= [];
      if (key.startsWith("`")) found[kind].push(key.replaceAll("`", ""));
    }
    return found;
  };
  assert.deepEqual(table("docs/extension.md"), host, "docs/extension.md section 21.1");
  assert.deepEqual(table("sdk/README.md"), host, "sdk/README.md");

  const help = (await lemon(["log", "--help"])).out.split(/\r?\n/);
  const from = help.findIndex((line) => line.startsWith("What --detail may hold"));
  const listed = {};
  let kind = "";
  for (const line of help.slice(from + 2)) {
    if (!line) break;
    const [, first, key] = /^ {2}(\w*) +(\S+)/.exec(line);
    if (first) kind = first;
    listed[kind] ??= [];
    if (key !== "nothing:") listed[kind].push(key);
  }
  assert.deepEqual(listed, host, "lemonade log --help");
});

test("O2: events --follow prints events within 2 seconds of their recording", async (t) => {
  const { lemon, exe, root, repo, clean } = await rig(t);
  const first = await lemon([
    "log",
    "--kind",
    "message",
    "--summary",
    "first event",
    "--tool",
    "my-agent",
    "--session",
    "s1",
  ]);
  assert.equal(first.code, 0, first.err);

  const follow = spawn(
    exe,
    ["events", "--follow", "--after", "0", "--json", "--root", root, "--workspace", repo],
    {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
    },
  );
  // Stopped before the host and the folders (cleanup stops the last registered first): on Windows
  // a running program and the folders it uses cannot be removed.
  const followed = once(follow, "exit");
  clean.host({
    stop: async () => {
      if (follow.exitCode === null && !follow.signalCode) follow.kill();
      await followed;
    },
  });
  const seen = new Map();
  createInterface({ input: follow.stdout }).on("line", (line) => {
    const event = JSON.parse(line);
    seen.set(event.summary, Date.now());
  });
  // The events that exist are printed first; then the process waits for more.
  await waitFor(() => seen.has("first event"), { label: "the first event" });

  for (const summary of ["second event", "third event"]) {
    const logged = await lemon([
      "log",
      "--kind",
      "command",
      "--summary",
      summary,
      "--tool",
      "my-agent",
      "--session",
      "s1",
    ]);
    assert.equal(logged.code, 0, logged.err);
    const done = Date.now();
    await waitFor(() => seen.has(summary), { timeout: 2000, interval: 10, label: summary });
    assert.ok(seen.get(summary) - done < 2000, `${summary} took ${seen.get(summary) - done} ms`);
  }
  assert.equal(follow.exitCode, null, "the follower keeps running");
});

test("O2: events --follow ends with exit 5 when its host goes away and starts no host of its own", async (t) => {
  const { lemon, exe, root, repo, host, clean } = await rig(t);
  const first = await lemon([
    "log",
    "--kind",
    "message",
    "--summary",
    "first event",
    "--tool",
    "my-agent",
    "--session",
    "s1",
  ]);
  assert.equal(first.code, 0, first.err);
  const follow = spawn(
    exe,
    ["events", "--follow", "--after", "0", "--json", "--root", root, "--workspace", repo],
    {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
    },
  );
  const ended = new Promise((resolve) =>
    follow.once("exit", (code, signal) => resolve({ code, signal })),
  );
  clean.host({
    stop: async () => {
      if (follow.exitCode === null && !follow.signalCode) follow.kill();
      await ended;
    },
  });
  let err = "";
  follow.stderr.on("data", (chunk) => (err += chunk));
  const seen = new Set();
  createInterface({ input: follow.stdout }).on("line", (line) =>
    seen.add(JSON.parse(line).summary),
  );
  // The host has answered the follower: it waits for events now.
  await waitFor(() => seen.has("first event"), { label: "the first event" });

  await host.stop();
  const end = await Promise.race([ended, delay(20_000, null, { ref: false })]);
  assert.ok(end, "the follower ended within 20 s of its host");
  assert.deepEqual(end, { code: 5, signal: null }, err);
  // Nothing answers on the root: the follower did not start a host from bin.
  const probe = new Client(root);
  await assert.rejects(probe.rpc("hello"));
  await probe.close();
});

test("O3: lemonade log and lemonade step make an other session of the tool with its episode and step", async (t) => {
  const { lemon, root, host, repo } = await rig(t);
  const run1 = await lemon([
    "log",
    "--kind",
    "prompt",
    "--summary",
    "Add a kelvin helper",
    "--tool",
    "my-agent",
    "--session",
    "s1",
  ]);
  assert.equal(run1.code, 0, run1.err);
  const run2 = await lemon([
    "log",
    "--kind",
    "command",
    "--summary",
    "ran the tests",
    "--detail",
    '{"command":"npm test","exitCode":0}',
    "--tool",
    "my-agent",
    "--session",
    "s1",
  ]);
  assert.equal(run2.code, 0, run2.err);
  const run3 = await lemon([
    "step",
    "--kind",
    "plan",
    "--text",
    "Plan: write the helper, then test it",
    "--tool",
    "my-agent",
    "--session",
    "s1",
  ]);
  assert.equal(run3.code, 0, run3.err);
  const other = await lemon([
    "log",
    "--kind",
    "message",
    "--summary",
    "from another tool",
    "--tool",
    "second-agent",
    "--session",
    "x9",
  ]);
  assert.equal(other.code, 0, other.err);

  const sessions = sql(root, "SELECT id, actor, tool, agent_session FROM sessions ORDER BY id");
  assert.deepEqual(
    sessions.map((s) => [s.actor, s.tool, s.agent_session]),
    [
      ["other", "my-agent", "s1"],
      ["other", "second-agent", "x9"],
    ],
  );
  // Section 3.1: the tool of an other session is the label it was sent with, in journal.sessions
  // and in lemonade sessions --json, not "other".
  const workspace = (await host.client.rpc("journal.open", { root: repo })).id;
  const listed = (await host.client.rpc("journal.sessions", { workspace, limit: 10 })).sessions;
  const labels = (list) =>
    list.map((s) => [s.id, s.actor, s.tool, s.agentSession]).sort((a, b) => a[0] - b[0]);
  const expected = sessions.map((s) => [s.id, s.actor, s.tool, s.agent_session]);
  assert.deepEqual(labels(listed), expected);
  const shown = await lemon(["sessions", "--json"]);
  assert.equal(shown.code, 0, shown.err);
  assert.deepEqual(labels(json(shown).sessions), expected);
  const episodes = sql(
    root,
    `SELECT id, instruction FROM episodes WHERE session = ${sessions[0].id}`,
  );
  assert.equal(episodes.length, 1);
  assert.notEqual(episodes[0].instruction, null);
  const events = sql(
    root,
    `SELECT kind, summary, episode FROM events WHERE session = ${sessions[0].id} ORDER BY id`,
  );
  assert.deepEqual(
    events.map((e) => e.kind),
    ["prompt", "command"],
  );
  assert.ok(events.every((e) => e.episode === episodes[0].id));
  const steps = sql(
    root,
    `SELECT kind, text, provenance, episode FROM steps WHERE session = ${sessions[0].id} ORDER BY id`,
  );
  // The check the logged command ran is a fact (section 9.4: "`<check> passed`"); the step the
  // sender gave is a claim. Both belong to the episode.
  assert.deepEqual(
    steps.map((s) => [s.kind, s.provenance, s.text]),
    [
      ["verify", "fact", "npm test passed"],
      ["plan", "claim", "Plan: write the helper, then test it"],
    ],
  );
  assert.ok(steps.every((s) => s.episode === episodes[0].id));
});

test("O19: lemonade sessions names a session by its tool and the whole name the tool chose", async (t) => {
  const { lemon } = await rig(t);
  const uuid = "0199f3a1-7c2e-7d41-9a10-6f2b8c1d0e01";
  for (const session of [["--session", "nightly-1"], ["--session", uuid], []]) {
    const done = await lemon([
      ...["log", "--kind", "command", "--summary", "npm test", "--tool", "budget-bot"],
      ...session,
    ]);
    assert.equal(done.code, 0, done.err);
  }
  const listed = await lemon(["sessions"]);
  assert.equal(listed.code, 0, listed.err);
  assert.match(listed.out, /other\/budget-bot +budget-bot nightly-1: npm test$/m);
  assert.match(listed.out, /other\/budget-bot +budget-bot: npm test$/m);
  assert.match(listed.out, /other\/budget-bot +budget-bot: npm test \(cli-\d{4}-\d\d-\d\d\)$/m);
});

test("O4: with no host running, lemonade status starts one and prints the status", async (t) => {
  const { lemon, root } = await rig(t, { serveHost: false });
  // Nothing answers on this root yet.
  const probe = new Client(root);
  await assert.rejects(probe.rpc("hello"));
  await probe.close();

  const status = await lemon(["status", "--json"]);
  assert.equal(status.code, 0, status.err);
  assert.equal(json(status).journal.schema, 3);
  // The host now runs and answers anyone.
  const client = new Client(root);
  try {
    assert.equal((await client.rpc("hello")).protocol, 1);
  } finally {
    await client.close();
  }
  // A second command uses it.
  assert.equal((await lemon(["status"])).code, 0);
});

test("O4: when no host can be started, the exit code is 5", async (t) => {
  const clean = cleanup(t);
  const dir = clean.dir(folder("cli-nohost"));
  const exe = join(dir, EXE);
  copyFileSync(binary, exe);
  chmodSync(exe, 0o755);
  // A file where the folder of the data should be: `serve` cannot use it.
  const blocked = join(dir, "not-a-folder");
  writeFileSync(blocked, "x");
  const started = Date.now();
  const failed = await run(exe, ["status", "--root", blocked], {}, dir);
  assert.equal(failed.code, 5, failed.err);
  const begins = `No LEMON host could be started in ${blocked}: `;
  assert.ok(failed.err.startsWith(begins), failed.err);
  assert.ok(failed.err.trim().length > begins.length + 5, "the reason of the host");
  assert.ok(Date.now() - started < 15_000);
  const asJson = await run(exe, ["status", "--json", "--root", blocked], {}, dir);
  assert.equal(asJson.code, 5);
  assert.deepEqual(json(asJson), { error: failed.err.trim() });
});

test("O4: when a host refuses its folder, lemon says the reason and the remedy", async (t) => {
  const clean = cleanup(t);
  const dir = clean.dir(folder("cli-refused"));
  const exe = join(dir, EXE);
  copyFileSync(binary, exe);
  chmodSync(exe, 0o755);
  let root;
  let reason;
  if (process.platform === "win32") {
    // Refused before anything is created.
    root = `${process.env.SystemDrive ?? "C:"}\\lemon-outside-${process.pid}`;
    reason = "On Windows, keep LEMON data inside your user profile folder";
  } else {
    root = join(dir, "open");
    mkdirSync(root);
    chmodSync(root, 0o755);
    reason = "Choose a new private LEMON folder or restrict its permissions to 0700";
  }
  const failed = await run(exe, ["status", "--root", root], {}, dir);
  assert.equal(failed.code, 5, failed.err);
  assert.equal(failed.err.trim(), `No LEMON host could be started in ${root}: ${reason}.`);
});

async function usageOf(host, repo) {
  const workspace = (await host.client.rpc("journal.open", { root: repo })).id;
  const sessions = (await host.client.rpc("journal.sessions", { workspace, limit: 50 })).sessions;
  const cursor = sessions.filter((s) => s.actor === "cursor");
  assert.equal(cursor.length, 1);
  const shown = await host.client.rpc("usage.show", { workspace, session: cursor[0].id });
  return { usage: shown.usage, session: cursor[0], workspace };
}

test("O15: a recorded cursor-agent stream through lemonade cursor-stream comes out byte for byte and its usage is recorded", async (t) => {
  const { lemon, repo, host } = await rig(t);
  const piped = await lemon(["cursor-stream", "--workspace", repo], { input: STREAM });
  assert.equal(piped.code, 0, piped.err);
  assert.equal(piped.err, "");
  assert.ok(piped.bytes.equals(STREAM), "stdout equals stdin");

  const { usage, session } = await usageOf(host, repo);
  assert.equal(session.agentSession, SESSION_ID);
  assert.equal(usage.input, 1523);
  assert.equal(usage.output, 212);
  assert.equal(usage.cacheRead, 4096);
  assert.equal(usage.cacheWrite, 128);
  assert.equal(usage.reasoning, 17);
  assert.equal(usage.billing, "subscription");
  assert.equal(usage.reported, true);

  // Without the last newline, with CRLF line ends, and with another cut of the same bytes: the
  // output is the input, and the same run is counted once.
  const noNewline = STREAM.subarray(0, STREAM.length - 1);
  const crlf = Buffer.from(STREAM.toString("utf8").replaceAll("\n", "\r\n"), "utf8");
  for (const input of [noNewline, crlf]) {
    const again = await lemon(["cursor-stream", "--workspace", repo], { input });
    assert.equal(again.code, 0, again.err);
    assert.ok(again.bytes.equals(input), "stdout equals stdin");
  }
  assert.equal((await usageOf(host, repo)).usage.input, 1523);
});

test("O15: input that is not a stream passes through whole, and a stream without a result records nothing", async (t) => {
  const { lemon, repo, host } = await rig(t);
  const noise = Buffer.concat([
    Buffer.from('not json\n{"type":"result"}\n\n'),
    Buffer.from([0xff, 0xfe, 0x00, 0x0a]),
    Buffer.from(`${STREAM_LINES.slice(0, 3).join("\n")}\n`),
    Buffer.alloc(300_000, 0x61),
  ]);
  const piped = await lemon(["cursor-stream", "--workspace", repo], { input: noise });
  assert.equal(piped.code, 0, piped.err);
  assert.ok(piped.bytes.equals(noise));
  const workspace = (await host.client.rpc("journal.open", { root: repo })).id;
  const sessions = (await host.client.rpc("journal.sessions", { workspace, limit: 50 })).sessions;
  assert.deepEqual(sessions, []);
  const empty = await lemon(["cursor-stream", "--workspace", repo], { input: Buffer.alloc(0) });
  assert.equal(empty.code, 0);
  assert.equal(empty.bytes.length, 0);
});

const HOST_EXE = process.platform === "win32" ? "lemonade-host.exe" : "lemonade-host";

/** A repository of two TypeScript modules: `src/index.ts`, the entry, uses `src/math.ts`. */
function writeSources(repo) {
  writeFileSync(join(repo, "package.json"), '{"name":"demo","main":"src/index.ts"}');
  writeFileSync(
    join(repo, "src", "index.ts"),
    'import { add } from "./math";\nexport const run = () => add(1, 2);\n',
  );
  writeFileSync(
    join(repo, "src", "math.ts"),
    "export const add = (a: number, b: number) => a + b;\n",
  );
}

test("B27 S9: the first lemonade flow of a folder waits for the read and never shows it empty", async (t) => {
  for (const args of [
    ["flow", "--level", "file"],
    ["flow", "--level", "file", "--json"],
  ]) {
    const { lemon, repo } = await rig(t);
    writeSources(repo);
    const first = await lemon(args);
    assert.equal(first.code, 0, first.err);
    // Nothing is said on stderr where nobody watches.
    assert.equal(first.err, "");
    if (args.includes("--json")) {
      const graph = json(first);
      assert.ok(graph.read > 0);
      assert.ok(graph.nodes.some((node) => node.path === "src/math.ts"));
    } else {
      assert.match(first.out, /src\/math\.ts/);
    }
  }
});

test("B27 S9: past --wait, lemonade flow says that LEMON still reads and exits 3", async (t) => {
  // The first flow.graph of a folder starts the read and answers before it ends.
  for (const args of [
    ["flow", "--wait", "0"],
    ["flow", "--wait", "0", "--json"],
    ["flow", "src/math.ts", "--wait", "0"],
  ]) {
    const { lemon, repo } = await rig(t);
    writeSources(repo);
    const early = await lemon(args);
    assert.equal(early.code, 3, `${args.join(" ")}: ${early.out}${early.err}`);
    const sentence = args.includes("--json") ? json(early).error : early.err.trim();
    assert.match(sentence, /^LEMON is still reading this folder after 0 s/);
    if (args.includes("--json")) assert.deepEqual(Object.keys(json(early)), ["error"]);
    else assert.equal(early.out, "");
    // The read goes on in the host: the next command has it.
    const later = await lemon(["flow", "--level", "file"]);
    assert.equal(later.code, 0, later.err);
    assert.match(later.out, /src\/math\.ts/);
    // Once read, no wait is needed.
    assert.equal((await lemon(["flow", "--wait", "0"])).code, 0);
  }
  const { lemon } = await rig(t);
  for (const wait of ["x", "-1", "3601"]) {
    assert.equal((await lemon(["flow", "--wait", wait])).code, 2, wait);
  }
});

test("B27 N2: lemonade flow <path> prints text, and JSON only with --json", async (t) => {
  const { lemon, repo } = await rig(t);
  writeSources(repo);
  const shown = await lemon(["flow", "src/math.ts"]);
  assert.equal(shown.code, 0, shown.err);
  assert.throws(() => JSON.parse(shown.out), shown.out);
  assert.match(shown.out, /^src\/math\.ts {2}\(file, ts, 1 line\)$/m);
  assert.match(shown.out, /^Used by:\n {2}src\/index\.ts$/m);
  assert.match(shown.out, /^A change here reaches:\n {2}src\/index\.ts$/m);
  const entry = await lemon(["flow", "src/index.ts"]);
  assert.match(entry.out, /^Entry point: main in package\.json$/m);
  assert.match(entry.out, /^Uses:\n {2}src\/math\.ts$/m);
  const data = await lemon(["flow", "src/math.ts", "--json"]);
  assert.equal(data.code, 0, data.err);
  assert.equal(json(data).node.path, "src/math.ts");
  assert.deepEqual(json(data).importers, ["f:src/index.ts"]);
});

test("B27 N2: every command explains itself with --help and -h", async (t) => {
  const { lemon, root } = await rig(t, { serveHost: false });
  const commands = [
    "status",
    "sessions",
    "sessions export",
    "events",
    "log",
    "step",
    "note",
    "why",
    "decisions",
    "flow",
    "cursor-stream",
    "otlp-env",
    "open",
    "plan",
  ];
  for (const command of commands) {
    for (const flag of ["--help", "-h"]) {
      const help = await lemon([...command.split(" "), flag], { input: "not to be read\n" });
      assert.equal(help.code, 0, `${command} ${flag}: ${help.err}`);
      assert.equal(help.err, "");
      assert.ok(
        help.out.startsWith(`Usage: lemonade ${command}`),
        `${command} ${flag}: ${help.out}`,
      );
      assert.match(help.out, new RegExp(`^Example: .*lemonade ${command}`, "m"), command);
      assert.doesNotMatch(help.out, /not to be read/);
    }
  }
  // Help also where the rest of the line is not yet right.
  const half = await lemon(["log", "--kind", "--help"]);
  assert.equal(half.code, 0, half.err);
  assert.match(half.out, /^Usage: lemonade log /);
  const top = await lemon(["-h"]);
  assert.equal(top.code, 0, top.err);
  assert.match(top.out, /^Usage: lemonade <command>/);
  // None of it asked a host.
  assert.equal(existsSync(join(root, "journal.sqlite")), false);
});

test("B27 N2: the session the command names by itself is of the person's local day", async (t) => {
  const { lemon } = await rig(t);
  // A zone whose day is not the UTC day now. Windows takes the zone of the system, not TZ.
  const ahead = new Date().getUTCHours() >= 12;
  const hours = ahead ? 14 : -12;
  const windows = process.platform === "win32";
  const env = windows ? {} : { TZ: ahead ? "<+14>-14" : "<-12>12" };
  const today = () => {
    const offset = windows ? -new Date().getTimezoneOffset() * 60_000 : hours * 3_600_000;
    return `cli-${new Date(Date.now() + offset).toISOString().slice(0, 10)}`;
  };
  const before = today();
  const logged = await lemon(["log", "--kind", "message", "--summary", "today"], { env });
  assert.equal(logged.code, 0, logged.err);
  const after = today();
  const [session] = json(await lemon(["sessions", "--json"])).sessions;
  assert.ok([before, after].includes(session.agentSession), `${session.agentSession} ${before}`);
});

/** Records `count` events of one session through the host, 100 at a call. */
async function ingest(host, repo, session, count) {
  for (let from = 0; from < count; from += 100) {
    const events = Array.from({ length: Math.min(100, count - from) }, (_, i) => ({
      kind: "message",
      summary: `${session} ${from + i}`,
    }));
    await host.client.rpc("journal.ingest", {
      workspace: repo,
      tool: "my-agent",
      session,
      events,
      change: `${session}-${from}`,
    });
  }
}

test("B06 N4: events --check compares every session and every event of each", async (t) => {
  const { lemon, repo, host, root } = await rig(t);
  // The oldest of 502 sessions, and the newest, which has more than 5000 events.
  await ingest(host, repo, "oldest", 1);
  for (let i = 0; i < 500; i++) await ingest(host, repo, `s${i}`, 1);
  await ingest(host, repo, "big", 5100);
  // An event of each that the journal gives its session but not the workspace's stream: a gap.
  const db = new DatabaseSync(join(root, "journal.sqlite"), {
    enableForeignKeyConstraints: false,
  });
  try {
    const lost = db.prepare(
      `UPDATE events SET workspace = 'lost' WHERE id = (SELECT MIN(e.id) FROM events e
         JOIN sessions s ON s.id = e.session WHERE s.agent_session = ?)`,
    );
    assert.equal(lost.run("oldest").changes, 1);
    assert.equal(lost.run("big").changes, 1);
  } finally {
    db.close();
  }
  const check = await lemon(["events", "--check", "--json"]);
  assert.equal(check.code, 0, check.err);
  assert.deepEqual(json(check), { events: 5599, gaps: 2, duplicates: 0 });
});

/** Two paired roots on loopback, with the command beside them; neither host runs yet. */
async function pairedRoots(t) {
  const clean = cleanup(t);
  const dir = clean.dir(folder("cli-pair"));
  const fixture = makeRepo();
  clean.dir(fixture.dir);
  const [laptop, desktop] = ["laptop", "desktop"].map((name) => join(dir, name));
  const exe = join(dir, EXE);
  copyFileSync(binary, exe);
  chmodSync(exe, 0o755);
  const pair = (root, ...args) =>
    JSON.parse(
      execFileSync(binary, ["pair", ...args, "--root", root, "--json"], { encoding: "utf8" }),
    );
  const [port] = await freePorts(1);
  const code = pair(laptop, "code", "--address", LOOPBACK, "--port", String(port));
  const accepted = pair(desktop, "add", "--name", "laptop", "--code", code.code);
  pair(laptop, "add", "--name", "desktop", "--code", accepted.code);
  return { clean, dir, fixture, laptop, desktop, exe, port };
}

/** Whether another process listens on the port of a pair. */
const isTaken = (port) =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(true));
    probe.listen(port, LOOPBACK, () => probe.close(() => resolve(false)));
  });

test("B06: a command waits for its turn while a window of this computer waits for desktop", async (t) => {
  const { clean, dir, fixture, laptop, desktop, exe, port } = await pairedRoots(t);
  const before = await serve(desktop);
  await ingest(before, fixture.repo, "on-desktop", 1);
  await before.stop();
  // What a LEMON window keeps running while desktop is away.
  const window = spawn(binary, ["client", "--root", laptop, "--host", "desktop"], {
    windowsHide: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  t.after(() => window.kill());
  await waitFor(() => isTaken(port), {
    timeout: 10_000,
    interval: 100,
    label: "the window's port",
  });
  const args = ["sessions", "--host", "desktop", "--json", "--root", laptop];
  let ended = false;
  const asked = run(exe, [...args, "--workspace", fixture.repo], {}, dir).finally(
    () => (ended = true),
  );
  await delay(2000);
  assert.equal(ended, false, "the command waits");
  window.kill();
  clean.host(await serve(desktop));
  clean.host({ stop: () => shutdown(laptop) });
  const listed = await asked;
  assert.equal(listed.code, 0, listed.out + listed.err);
  assert.deepEqual(
    json(listed).sessions.map((session) => session.agentSession),
    ["on-desktop"],
  );
});

test("B06: a command whose turn does not come says who waits; a foreign address fails at once", async (t) => {
  const { clean, dir, fixture, laptop, exe, port } = await pairedRoots(t);
  clean.host({ stop: () => shutdown(laptop) });
  const args = ["sessions", "--host", "desktop", "--root", laptop, "--workspace", fixture.repo];
  const holder = createServer();
  await new Promise((resolve) => holder.listen(port, LOOPBACK, resolve));
  t.after(() => holder.close());
  const begun = Date.now();
  const late = await run(exe, args, {}, dir);
  assert.equal(late.code, 1);
  assert.equal(
    late.err.trim(),
    "Another LEMON window or command on this computer is waiting for desktop. " +
      "Try again when it is connected.",
  );
  assert.ok(Date.now() - begun >= 20_000, "it waited for its turn");
  // This computer has lost the address of the pair, as when a VPN is off: no turn to wait for.
  const hosts = join(laptop, "hosts");
  const [name] = readdirSync(hosts).filter((file) => file.endsWith(".json"));
  const profile = JSON.parse(readFileSync(join(hosts, name), "utf8"));
  writeFileSync(join(hosts, name), JSON.stringify({ ...profile, client: "10.254.253.252" }));
  const from = Date.now();
  const away = await run(exe, args, {}, dir);
  assert.equal(away.code, 1);
  assert.equal(away.err.trim(), "The listen address is not on this computer");
  assert.ok(Date.now() - from < 10_000, "it does not wait");
});

test("B06 N4: events --check of a paired host goes through its rate limit", async (t) => {
  const { clean, dir, fixture, laptop, desktop, exe } = await pairedRoots(t);
  const host = clean.host(await serve(desktop));
  // Stopped before desktop (cleanup stops the last registered first).
  clean.host({ stop: () => shutdown(laptop) });
  // More sessions than a remote channel takes calls at once (40, then 20 a second).
  for (let i = 0; i < 150; i++) await ingest(host, fixture.repo, `s${i}`, 1);
  const args = ["events", "--check", "--host", "desktop", "--root", laptop];
  let check;
  // desktop dials the laptop every few seconds: the first call may come before the link.
  await waitFor(
    async () => {
      check = await run(exe, [...args, "--workspace", fixture.repo], {}, dir);
      return !/not reachable|did not answer|offline|not connected/i.test(check.err);
    },
    { timeout: 30_000, interval: 500, label: "the link to desktop" },
  );
  assert.equal(check.code, 0, check.err);
  assert.equal(check.out.trim(), "EVENTS 150 GAPS 0 DUPLICATES 0");
});

test("demo 14: the installed command asks the host of its own folder when nothing names one", async (t) => {
  const clean = cleanup(t);
  const dir = clean.dir(folder("cli-own"));
  const fixture = makeRepo();
  clean.dir(fixture.dir);
  // <root>/bin as the extension installs it.
  const root = join(dir, "root");
  mkdirSync(root, { mode: 0o700 });
  mkdirSync(join(root, "bin"));
  for (const name of [EXE, HOST_EXE]) {
    copyFileSync(binary, join(root, "bin", name));
    chmodSync(join(root, "bin", name), 0o755);
  }
  const exe = join(root, "bin", EXE);
  const host = clean.host(await serve(root));
  await ingest(host, fixture.repo, "seen-in-the-window", 1);
  // A terminal of the person: no LEMONADE_ROOT. The default folders are empty ones of this test.
  const home = join(dir, "home");
  const none = {
    LEMONADE_ROOT: "",
    HOME: home,
    XDG_DATA_HOME: join(home, "data"),
    LOCALAPPDATA: join(home, "local"),
  };
  const defaults = [
    join(home, "data", "lemonade"),
    join(home, "local", "lemonade"),
    join(home, "Library", "Application Support", "lemonade"),
  ];
  // A host the command should not have started ends with the test.
  clean.host({ stop: async () => Promise.all(defaults.filter(existsSync).map(shutdown)) });
  const listed = await run(exe, ["sessions", "--json"], { env: none }, fixture.repo);
  assert.equal(listed.code, 0, listed.err);
  assert.deepEqual(
    json(listed).sessions.map((s) => s.agentSession),
    ["seen-in-the-window"],
  );
  assert.deepEqual(defaults.filter(existsSync), []);
  // LEMONADE_ROOT names another root and wins over the command's own place.
  const other = join(dir, "other");
  clean.host({ stop: () => shutdown(other) });
  const elsewhere = await run(
    exe,
    ["sessions", "--json"],
    { env: { ...none, LEMONADE_ROOT: other } },
    fixture.repo,
  );
  assert.equal(elsewhere.code, 0, elsewhere.err);
  assert.deepEqual(json(elsewhere).sessions, []);
});
