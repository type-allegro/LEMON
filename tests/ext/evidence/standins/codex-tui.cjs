#!/usr/bin/env node
"use strict";
// A stand-in for `codex` started by a person (tests/ext/evidence.mjs, stand-in mode):
//   codex [--no-daemon] "<prompt>"   the TUI in the VS Code terminal; without --no-daemon it serves
//                                    the shared app-server daemon on
//                                    $CODEX_HOME/app-server-control/app-server-control.sock
//                                    (WebSocket over the Unix socket, section 11.6) with the thread
//   codex exec "<prompt>"            a non-interactive run
// Both write the rollout $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread>.jsonl in the
// format of codex-cli 0.177.4 (section 11.3), call the lemon MCP server of config.toml, and run the
// hooks of $CODEX_HOME/hooks.json once the person trusted them: at its start it asks about the folder
// and the new hooks, and /hooks lists them, t trusts all, as codex-cli 0.177.4 does (section 19.4;
// the stand-in keeps the trust in $CODEX_HOME/standin-hooks-trusted). An option the real one does not
// know ends it. What it does is the play the driver chose for the prompt (hooks.cjs).
// Synthetic: no model is called and nothing leaves the machine.
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const readline = require("node:readline");
const { execSync } = require("node:child_process");
const {
  readJson,
  runHandler,
  appendLine,
  sleep,
  play,
  Mcp,
  resultText,
  codexMcp,
  options,
  askKey,
} = require("./hooks.cjs");
const { T, fill } = require("./codex-templates.cjs");

const argv = process.argv.slice(2);
const execMode = argv[0] === "exec";
const daemon = !execMode && !argv.includes("--no-daemon");
const cwd = process.cwd();
const home = process.env.HOME ?? "";
const codexHome = process.env.CODEX_HOME || path.join(home, ".codex");
const trustFile = path.join(codexHome, "standin-hooks-trusted");
const VERSION = "0.177.4";
const model = "gpt-6.3-astra";
const thread = crypto.randomUUID();
const now = new Date();
const pad = (n) => String(n).padStart(2, "0");
const rollout = path.join(
  codexHome,
  "sessions",
  String(now.getFullYear()),
  pad(now.getMonth() + 1),
  pad(now.getDate()),
  `rollout-${now.toISOString().slice(0, 19).replace(/:/g, "-")}-${thread}.jsonl`,
);
const out = (text) => process.stdout.write(text);
let ordinal = 0;
let turn = null;
let turnStarted = 0;
let mcp = null;
const clients = new Set();
const subscribed = new Set();
let requestId = 0;
const waitingAnswers = new Map();
const steers = [];
let interrupted = false;
let idleResolve = null;

// ------------------------------------------------------------------------------ rollout

function line(type, payload) {
  appendLine(rollout, { timestamp: new Date().toISOString(), ordinal: ordinal++, type, payload });
}

function completed(item) {
  line("event_msg", { type: "item_completed", thread_id: thread, turn_id: turn, item });
}

// ------------------------------------------------------------------------------- hooks

function trusted() {
  return fs.existsSync(trustFile);
}

function fire(event, extra = {}) {
  if (!trusted()) return [];
  const doc = readJson(path.join(codexHome, "hooks.json"));
  const outputs = [];
  for (const entry of doc?.hooks?.[event] ?? []) {
    for (const handler of entry.hooks ?? []) {
      outputs.push(
        runHandler(
          handler,
          {
            session_id: thread,
            turn_id: turn,
            transcript_path: rollout,
            cwd,
            hook_event_name: event,
            model,
            permission_mode: "default",
            ...extra,
          },
          cwd,
        ),
      );
    }
  }
  return outputs;
}

function denied(outputs) {
  return outputs.some((o) => {
    try {
      return JSON.parse(o)?.hookSpecificOutput?.permissionDecision === "deny";
    } catch {
      return false;
    }
  });
}

// ------------------------------------------------------------------------------ daemon

function accept(key) {
  return crypto
    .createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
}

function frame(text) {
  const body = Buffer.from(text, "utf8");
  const head =
    body.length < 126
      ? Buffer.from([0x81, body.length])
      : body.length < 65536
        ? Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
        : (() => {
            const b = Buffer.alloc(10);
            b[0] = 0x81;
            b[1] = 127;
            b.writeBigUInt64BE(BigInt(body.length), 2);
            return b;
          })();
  return Buffer.concat([head, body]);
}

function send(socket, value) {
  try {
    socket.write(frame(JSON.stringify(value)));
  } catch {
    // The client went away.
  }
}

/** A notification to every client that resumed the thread (thread/status/changed: to all). */
function notify(value, all = false) {
  for (const socket of all ? clients : subscribed) send(socket, value);
}

const ms = () => Date.now();
const stamp = () => Math.floor(Date.now() / 1000);

function threadValues(id) {
  return { id, thread, cwd, model, s: stamp(), path: rollout, ms: ms() };
}

function onMessage(socket, message) {
  if (message.id !== undefined && message.method === undefined) {
    const waiting = waitingAnswers.get(message.id);
    if (waiting) {
      waitingAnswers.delete(message.id);
      waiting(message.result ?? {});
    }
    return;
  }
  const { id, method, params = {} } = message;
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      send(
        socket,
        fill(T.X_INIT, {
          id,
          agent: `codex-tui/${VERSION} (linux) (${params.clientInfo?.name ?? "client"}; ${params.clientInfo?.version ?? "0"})`,
          codex_home: codexHome,
        }),
      );
      return;
    case "thread/loaded/list":
      send(socket, { id, result: { data: [thread], nextCursor: null } });
      return;
    case "thread/resume":
      if (params.threadId !== thread) {
        send(socket, {
          id,
          error: { code: -32600, message: `no rollout found for thread id ${params.threadId}` },
        });
        return;
      }
      send(socket, fill(T.X_THREAD, threadValues(id)));
      subscribed.add(socket);
      out("\n  (a client attached to this thread through the daemon)\n");
      return;
    case "turn/steer":
    case "turn/start": {
      const text = (params.input ?? []).map((p) => p.text ?? "").join("\n");
      if (method === "turn/steer" && turn) {
        send(socket, fill(T.X_STEER, { id, turn }));
        steers.push(text);
      } else {
        send(socket, fill(T.X_TURN, { id, turn: turn ?? crypto.randomUUID() }));
        steers.push(text);
        idleResolve?.(text);
      }
      return;
    }
    case "turn/interrupt":
      interrupted = true;
      send(socket, fill(T.X_INTERRUPT, { id }));
      return;
    case "account/read":
      send(socket, {
        id,
        result: { account: { type: "chatgpt", planType: "plus" }, requiresOpenaiAuth: false },
      });
      return;
    default:
      send(socket, { id, result: {} });
  }
}

function serve() {
  const dir = path.join(codexHome, "app-server-control");
  fs.mkdirSync(dir, { recursive: true });
  const socketPath = path.join(dir, "app-server-control.sock");
  try {
    fs.unlinkSync(socketPath);
  } catch {
    // None yet.
  }
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let open = false;
    clients.add(socket);
    socket.on("close", () => {
      clients.delete(socket);
      subscribed.delete(socket);
    });
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!open) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        const head = buffer.subarray(0, end).toString("latin1");
        buffer = buffer.subarray(end + 4);
        const key = /sec-websocket-key:\s*(\S+)/i.exec(head)?.[1] ?? "";
        socket.write(
          `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept(key)}\r\n\r\n`,
        );
        open = true;
      }
      for (;;) {
        if (buffer.length < 2) return;
        const op = buffer[0] & 15;
        let len = buffer[1] & 127;
        let at = 2;
        if (len === 126) {
          if (buffer.length < 4) return;
          len = buffer.readUInt16BE(2);
          at = 4;
        } else if (len === 127) {
          if (buffer.length < 10) return;
          len = Number(buffer.readBigUInt64BE(2));
          at = 10;
        }
        const masked = (buffer[1] & 128) !== 0;
        const mask = masked ? buffer.subarray(at, at + 4) : null;
        if (masked) at += 4;
        if (buffer.length < at + len) return;
        const body = Buffer.from(buffer.subarray(at, at + len));
        buffer = buffer.subarray(at + len);
        if (mask) for (let i = 0; i < body.length; i += 1) body[i] ^= mask[i % 4];
        if (op === 9) socket.write(Buffer.concat([Buffer.from([0x8a, body.length]), body]));
        else if (op === 8) socket.end();
        else if (op === 1) {
          try {
            onMessage(socket, JSON.parse(body.toString("utf8")));
          } catch {
            // Not JSON.
          }
        }
      }
    });
  });
  server.listen(socketPath);
  return () => {
    server.close();
    for (const socket of clients) socket.destroy();
    try {
      fs.unlinkSync(socketPath);
    } catch {
      // Gone.
    }
  };
}

/** A server request to the attached clients; resolves with the first answer. */
function ask(template, values) {
  const id = requestId++;
  return new Promise((resolve) => {
    waitingAnswers.set(id, (answer) => {
      notify(fill(T.X_RESOLVED, { thread, id, ms: ms() }), true);
      resolve(answer);
    });
    notify(fill(template, { ...values, id }));
  });
}

// ------------------------------------------------------------------------------- turns

function beginTurn(prompt) {
  turn = crypto.randomUUID();
  turnStarted = Date.now();
  interrupted = false;
  line("turn_context", {
    turn_id: turn,
    root_turn_id: turn,
    cwd,
    model,
    approval_policy: "untrusted",
  });
  line("event_msg", {
    type: "task_started",
    turn_id: turn,
    root_turn_id: turn,
    started_at: stamp(),
  });
  notify(fill(T.X_ACTIVE, { thread, ms: ms() }), true);
  notify(fill(T.X_TURN_STARTED, { thread, turn, s: stamp(), ms: ms() }));
  userMessage(prompt);
  fire("UserPromptSubmit", { prompt });
}

function userMessage(text) {
  const item = crypto.randomUUID();
  completed({ type: "UserMessage", id: item, content: [{ type: "text", text }] });
  notify(fill(T.X_USER_STARTED, { item, text, thread, turn, ms: ms() }));
  notify(fill(T.X_USER_COMPLETED, { item, text, thread, turn, ms: ms() }));
}

function agentMessage(text, phase) {
  const item = `msg_${crypto.randomBytes(12).toString("hex")}`;
  completed({ type: "AgentMessage", id: item, content: [{ type: "output_text", text }], phase });
  notify(fill(T.X_AGENT, { item, text, phase, thread, turn, ms: ms(), tokens: 12 }));
  out(`• ${text}\n`);
}

let used = 0;
function usage() {
  used += 1;
  const total = {
    input_tokens: 14000 + 900 * used,
    cached_input_tokens: 6000 * used,
    cache_write_input_tokens: 0,
    output_tokens: 40 * used,
    reasoning_output_tokens: 12 * used,
    total_tokens: 14040 + 940 * used,
  };
  line("event_msg", {
    type: "token_count",
    info: { total_token_usage: total, last_token_usage: total, model_context_window: 258400 },
  });
  notify(fill(T.X_USAGE, { thread, turn, ms: ms() }));
}

function endTurn(status) {
  line("event_msg", { type: "task_complete", turn_id: turn });
  notify(
    fill(T.X_TURN_COMPLETED, {
      thread,
      turn,
      items: [],
      view: "notLoaded",
      status,
      s: stamp(),
      duration: Date.now() - turnStarted,
      ms: ms(),
    }),
  );
  notify(
    {
      method: "thread/status/changed",
      params: { threadId: thread, status: { type: "idle" } },
      emittedAtMs: ms(),
    },
    true,
  );
  turn = null;
}

function diffOf(before, after) {
  const a = before === null ? [] : before.split("\n");
  const b = after.split("\n");
  return (
    `@@ -1,${a.length} +1,${b.length} @@\n` +
    a.map((l) => "-" + l).join("\n") +
    (a.length ? "\n" : "") +
    b.map((l) => "+" + l).join("\n") +
    "\n"
  );
}

async function fileChange(rel, text) {
  const file = path.join(cwd, rel);
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const item = `call_${crypto.randomBytes(8).toString("hex")}`;
  const patch = `*** Begin Patch\n*** ${before === null ? "Add" : "Update"} File: ${rel}\n${text
    .split("\n")
    .map((l) => "+" + l)
    .join("\n")}\n*** End Patch\n`;
  const changes = [
    {
      path: file,
      kind: { type: before === null ? "add" : "update", move_path: null },
      diff: diffOf(before, text),
    },
  ];
  if (
    denied(
      fire("PreToolUse", {
        tool_name: "apply_patch",
        tool_input: { command: patch },
        tool_use_id: item,
      }),
    )
  )
    return;
  notify(fill(T.X_FILE_STARTED, { item, changes, thread, turn, ms: ms() }));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  completed({
    type: "FileChange",
    id: item,
    status: "completed",
    changes: {
      [file]:
        before === null
          ? { type: "add", content: text }
          : { type: "update", unified_diff: diffOf(before, text) },
    },
  });
  notify(fill(T.X_FILE_COMPLETED, { item, changes, status: "completed", thread, turn, ms: ms() }));
  fire("PostToolUse", {
    tool_name: "apply_patch",
    tool_input: { command: patch },
    tool_response: "Success. Updated the following files:\nM " + rel,
    tool_use_id: item,
  });
  out(`• Edited ${rel}\n`);
}

async function command(cmd, approve) {
  const item = `exec-${crypto.randomUUID()}`;
  const actions = [{ type: "unknown", command: cmd }];
  const values = { item, command: cmd, cwd, actions, thread, turn, ms: ms() };
  if (
    denied(
      fire("PreToolUse", { tool_name: "Bash", tool_input: { command: cmd }, tool_use_id: item }),
    )
  )
    return;
  notify(fill(T.X_CMD_STARTED, values));
  if (approve) {
    out(`  ? asks to run: ${cmd}\n`);
    notify(fill(T.X_WAITING, { thread, ms: ms() }), true);
    const answer = await ask(T.X_CMD_APPROVAL, {
      ...values,
      amendment: null,
      decisions: ["accept", "acceptForSession", "decline", "cancel"],
    });
    notify(fill(T.X_ACTIVE, { thread, ms: ms() }), true);
    if (!/^accept/.test(String(answer.decision ?? ""))) {
      completed({
        type: "CommandExecution",
        id: item,
        command: ["/bin/bash", "-lc", cmd],
        status: "declined",
      });
      notify(fill(T.X_CMD_DECLINED, values));
      out(`  ✗ declined: ${cmd}\n`);
      return;
    }
  }
  const started = Date.now();
  let output = "";
  let exit = 0;
  try {
    output = execSync(cmd, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    output = String(error.stdout ?? "") + String(error.stderr ?? "");
    exit = error.status ?? 1;
  }
  const took = Date.now() - started;
  completed({
    type: "CommandExecution",
    id: item,
    command: ["/bin/bash", "-lc", cmd],
    status: exit === 0 ? "completed" : "failed",
    exit_code: exit,
    aggregated_output: output,
    duration: { secs: Math.floor(took / 1000), nanos: (took % 1000) * 1e6 },
  });
  notify(
    fill(T.X_CMD_COMPLETED, {
      ...values,
      pid: String(process.pid),
      status: exit === 0 ? "completed" : "failed",
      output,
      exit,
      duration: took,
    }),
  );
  fire("PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: cmd },
    tool_response: output,
    tool_use_id: item,
  });
  out(`• Ran ${cmd} (exit ${exit})\n`);
}

async function mcpCall(tool, args) {
  if (!mcp) {
    const server = codexMcp(path.join(codexHome, "config.toml"));
    if (!server) return;
    mcp = new Mcp(server, "codex-mcp-client", cwd);
    await mcp.start(VERSION);
  }
  const item = `call_${crypto.randomBytes(8).toString("hex")}`;
  const started = {
    type: "mcpToolCall",
    id: item,
    server: "lemon",
    tool,
    arguments: args,
    status: "inProgress",
    result: null,
    error: null,
  };
  notify({
    method: "item/started",
    params: { item: started, threadId: thread, turnId: turn, startedAtMs: ms() },
    emittedAtMs: ms(),
  });
  const result = await mcp.call(tool, args);
  const done = {
    ...started,
    status: "completed",
    result: { content: result.content ?? [], structuredContent: result.structuredContent ?? null },
  };
  completed({
    type: "McpToolCall",
    id: item,
    server: "lemon",
    tool,
    arguments: args,
    status: "completed",
  });
  notify({
    method: "item/completed",
    params: { item: done, threadId: thread, turnId: turn, completedAtMs: ms() },
    emittedAtMs: ms(),
  });
  out(`• lemon.${tool}: ${resultText(result).split("\n")[0]}\n`);
}

async function act(step) {
  if (interrupted) return;
  if (step.text) agentMessage(step.text, "commentary");
  else if (step.write) await fileChange(step.write.path, step.write.text);
  else if (step.edit) {
    const before = fs.readFileSync(path.join(cwd, step.edit.path), "utf8");
    await fileChange(step.edit.path, before.replace(step.edit.find, step.edit.replace));
  } else if (step.bash) await command(step.bash, step.approve === true);
  else if (step.mcp) await mcpCall(step.mcp.tool, step.mcp.arguments);
  else if (step.sleep) await sleep(step.sleep);
  else if (step.attached) {
    const end = Date.now() + step.attached;
    while (subscribed.size === 0 && Date.now() < end) await sleep(200);
  } else if (step.steer) {
    const end = Date.now() + step.steer;
    while (steers.length === 0 && Date.now() < end && !interrupted) await sleep(200);
    const text = steers.shift();
    if (text !== undefined) {
      userMessage(text);
      out(`> (steered) ${text}\n`);
    }
  } else if (step.result) {
    agentMessage(step.result, "final_answer");
    usage();
    fire("Stop", { stop_hook_active: false, last_assistant_message: step.result });
  }
  if (step.text || step.bash || step.write || step.edit) usage();
}

/** The hooks of hooks.json, whatever their event. */
function hookCount() {
  const doc = readJson(path.join(codexHome, "hooks.json"));
  return Object.values(doc?.hooks ?? {})
    .flat()
    .flatMap((entry) => entry.hooks ?? []).length;
}

/**
 * The two questions codex-cli 0.177.4 asks before its first screen: the folder's trust, kept in
 * config.toml, and what to do about hooks it has not run before.
 */
async function startupQuestions() {
  const config = path.join(codexHome, "config.toml");
  const known = fs.existsSync(config) ? fs.readFileSync(config, "utf8") : "";
  if (!known.includes(`[projects."${cwd}"]`)) {
    await askKey(
      `\n  Folder access\n  ${cwd}\n\n  Trust this folder?\n  Your trust decision will be saved.\n\n› 1. Trust and continue\n  2. Back to Agent Command Center\n\n  enter continue · esc back · ^c quit\n`,
      ["\r"],
    );
    const text = fs.existsSync(config) ? fs.readFileSync(config, "utf8") : "";
    const gap = text === "" || text.endsWith("\n") ? "" : "\n";
    fs.writeFileSync(
      config,
      `${text}${gap}${text ? "\n" : ""}[projects."${cwd}"]\ntrust_level = "trusted"\n`,
    );
  }
  const count = hookCount();
  if (count > 0 && !trusted()) {
    const key = await askKey(
      `\n  Hooks need review\n  ${count} hooks are new or changed.\n  Hooks can run outside the sandbox after you trust them.\n\n› 1. Review hooks\n  2. Trust all and continue\n  3. Continue without trusting (hooks won't run)\n\n  enter confirm · esc skip\n`,
      ["2", "3", "\u001b"],
    );
    if (key === "2") trustHooks();
  }
}

function trustHooks() {
  fs.writeFileSync(trustFile, new Date().toISOString() + "\n");
}

/** /hooks: the list of hooks; t trusts all of them, Escape closes it. */
async function hooksList() {
  const review = trusted() ? 0 : hookCount();
  const key = await askKey(
    `\n  Hooks\n  Lifecycle hooks from config and enabled plugins.\n${review ? `  ⚠ ${review} hooks need review before they can run.\n\n  t trust all · enter review · esc close\n` : "\n  enter details · esc close\n"}`,
    review ? ["t", "\u001b"] : ["\u001b"],
  );
  if (key !== "t") return;
  trustHooks();
  await askKey("\n  enter details · esc close\n", ["\u001b"]);
}

async function main() {
  const words = options(argv, {
    values: [
      "-m",
      "--model",
      "-c",
      "--config",
      "-s",
      "--sandbox",
      ...(execMode ? [] : ["-a", "--ask-for-approval"]),
    ],
    plain: execMode ? [] : ["--no-daemon"],
  });
  if (execMode) words.shift();
  let prompt = words.join(" ");
  if (!execMode) await startupQuestions();
  const stop = daemon ? serve() : () => undefined;
  if (!execMode)
    out(
      `\u001b[1m>_ OpenAI Codex\u001b[0m (v${VERSION}, stand-in for the evidence run)\n\n  directory: ${cwd}\n  hooks: ${trusted() ? "trusted" : "not trusted yet (type /hooks)"}\n\n`,
    );
  line("session_meta", {
    id: thread,
    session_id: thread,
    timestamp: new Date().toISOString(),
    cwd,
    runtime_workspace_roots: [cwd],
    originator: execMode ? "codex_exec" : "codex-tui",
    cli_version: VERSION,
    source: execMode ? "exec" : "cli",
    model_provider: "openai",
    // Codex writes the instructions of the session into this line: it is longer than 8 KiB.
    base_instructions: { text: "Synthetic instructions of the stand-in. ".repeat(500) },
  });
  line("event_msg", {
    type: "thread_settings_applied",
    thread_id: thread,
    thread_settings: { model, model_provider_id: "openai" },
  });
  fire("SessionStart", { source: "startup" });
  const input = execMode ? null : readline.createInterface({ input: process.stdin });
  const lines = input?.[Symbol.asyncIterator]();
  // The line that is waited for: a turn from the daemon does not take it away.
  let typed = null;
  for (;;) {
    if (!prompt && lines) {
      out("› ");
      typed ??= lines.next();
      const next = await Promise.race([
        typed,
        new Promise((resolve) => (idleResolve = (text) => resolve({ value: text, steered: true }))),
      ]);
      idleResolve = null;
      if (!next.steered) typed = null;
      if (next.done) break;
      // Keys pressed in the hooks list lie before the line in the terminal's buffer.
      prompt = String(next.value ?? "")
        .replace(/^.*\u001b/s, "")
        .trim();
      if (next.steered) steers.length = 0;
      if (prompt === "/exit") break;
      if (prompt === "/hooks") {
        await hooksList();
        prompt = "";
        continue;
      }
      if (!prompt) continue;
    }
    if (!prompt) break;
    if (!execMode) out(`› ${prompt}\n\n`);
    beginTurn(prompt);
    for (const step of play("codex-tui", prompt)) await act(step);
    endTurn(interrupted ? "interrupted" : "completed");
    prompt = "";
    if (execMode) break;
  }
  fire("SessionEnd", { reason: "exit" });
  mcp?.close();
  stop();
  input?.close();
  if (!execMode) out("\nBye.\n");
  process.exit(0);
}

main().catch((error) => {
  process.stderr.write(String(error && error.stack ? error.stack : error) + "\n");
  process.exit(1);
});
