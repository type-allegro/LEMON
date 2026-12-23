#!/usr/bin/env node
"use strict";
// A stand-in for `claude` started by a person (tests/ext/evidence.mjs, stand-in mode): interactive
// in the VS Code terminal, or `claude -p "<prompt>"` without stream-json (a print-mode run, as one
// made before Connect). It runs the hooks of ~/.claude/settings.json and the workspace's
// .claude/settings.json and settings.local.json with the payloads Claude Code 2.1.355 sends, calls
// the lemon MCP server that ~/.claude.json names for the folder (with claudecode/toolUseId), and
// writes its transcript under ~/.claude/projects/<slug>/<session>.jsonl with what no hook carries:
// the narration before each tool call, the model and the token usage of each message. What it does
// is the play the driver chose for the prompt (hooks.cjs). Interactive, it ends on /exit.
// A sub-agent has two forms. `task`: it works within the turn, and its lines are sidechain lines of
// the session's transcript, as in the transcripts of older versions. `agent`: it works in the
// background, as 2.1.355 starts every one (seen on 2026-12-22): the turn ends without its answer,
// its lines stand in <session>/subagents/agent-<id>.jsonl, its hooks carry agent_id, and
// `agentEnds` brings the prompt that Claude Code then writes itself.
// Synthetic: no model is called.
const crypto = require("node:crypto");
const fs = require("node:fs");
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
  options,
  askKey,
} = require("./hooks.cjs");

const argv = process.argv.slice(2);
const print = argv.includes("-p") || argv.includes("--print");
const cwd = process.cwd();
const home = process.env.HOME ?? "";
const config = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
const claudeJson = process.env.CLAUDE_CONFIG_DIR
  ? path.join(config, ".claude.json")
  : path.join(home, ".claude.json");
/** The value of an option given as two words, or null. */
const given = (name) => (argv.includes(name) ? (argv[argv.indexOf(name) + 1] ?? null) : null);
// --resume goes on with the conversation of that ID in the same transcript, as the real one does.
const resumed = given("--resume");
const session = resumed ?? crypto.randomUUID();
const transcript = path.join(
  config,
  "projects",
  cwd.replace(/[^A-Za-z0-9]/g, "-"),
  `${session}.jsonl`,
);
const model = given("--model") ?? "claude-sonnet-5-6";
const VERSION = "2.1.355";
const out = (text) => process.stdout.write(text);
let parent = null;
let mcp = null;
/** The sub-agent that works in the background, or null. */
let background = null;
/** The ID of the prompt the hooks and the transcript belong to. */
let promptId = crypto.randomUUID();

function hooks() {
  const all = {};
  for (const file of [
    path.join(config, "settings.json"),
    path.join(cwd, ".claude", "settings.json"),
    path.join(cwd, ".claude", "settings.local.json"),
  ]) {
    for (const [event, entries] of Object.entries(readJson(file)?.hooks ?? {}))
      (all[event] ??= []).push(...entries);
  }
  return all;
}

function fire(event, extra = {}, tool) {
  const payload = {
    session_id: session,
    transcript_path: transcript,
    cwd,
    prompt_id: promptId,
    permission_mode: "acceptEdits",
    hook_event_name: event,
    ...extra,
  };
  const outputs = [];
  for (const entry of hooks()[event] ?? []) {
    if (
      tool &&
      entry.matcher &&
      entry.matcher !== "*" &&
      !new RegExp(`^(${entry.matcher})$`).test(tool)
    )
      continue;
    for (const handler of entry.hooks ?? []) outputs.push(runHandler(handler, payload, cwd));
  }
  return outputs;
}

function line(value, file = transcript) {
  const uuid = crypto.randomUUID();
  appendLine(file, {
    parentUuid: parent,
    isSidechain: false,
    userType: "external",
    cwd,
    sessionId: session,
    version: VERSION,
    gitBranch: "main",
    uuid,
    timestamp: new Date().toISOString(),
    ...value,
  });
  parent = uuid;
}

// Message IDs go on after those of the resumed conversation.
let messages = fs.existsSync(transcript)
  ? fs.readFileSync(transcript, "utf8").split('"type":"assistant"').length - 1
  : 0;
function assistant(content) {
  messages += 1;
  const usage = {
    input_tokens: 8 + messages,
    output_tokens: 40 + 9 * messages,
    cache_read_input_tokens: 18000 + 600 * messages,
    cache_creation_input_tokens: messages === 1 ? 1200 : 0,
  };
  line({
    type: "assistant",
    message: {
      id: `msg_standin_${session.slice(0, 8)}_${messages}`,
      type: "message",
      role: "assistant",
      model,
      content,
      stop_reason: content.some((c) => c.type === "tool_use") ? "tool_use" : "end_turn",
      usage,
    },
  });
}

function denied(outputs) {
  return outputs.some((o) => {
    try {
      const v = JSON.parse(o);
      return v?.hookSpecificOutput?.permissionDecision === "deny" || v?.decision === "block";
    } catch {
      return false;
    }
  });
}

function lemonMcp() {
  if (mcp) return mcp;
  const doc = readJson(claudeJson);
  const server = doc?.projects?.[cwd]?.mcpServers?.lemon ?? doc?.mcpServers?.lemon;
  if (!server) return null;
  mcp = new Mcp(server, "claude-code", cwd);
  return mcp;
}

/** One tool call: the narration and tool_use, PreToolUse, the work, the result, PostToolUse. */
async function tool(name, input, narration, work) {
  const id = `toolu_standin_${crypto.randomBytes(8).toString("hex")}`;
  assistant([
    ...(narration ? [{ type: "text", text: narration }] : []),
    { type: "tool_use", id, name, input },
  ]);
  out(
    `⏺ ${name}(${input.file_path ? path.relative(cwd, input.file_path) : (input.command ?? input.question ?? input.kind ?? "")})\n`,
  );
  if (denied(fire("PreToolUse", { tool_name: name, tool_input: input, tool_use_id: id }, name))) {
    line({
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: id, content: "Denied by a hook", is_error: true },
        ],
      },
    });
    out("  ⎿ denied by a hook\n");
    return null;
  }
  let response;
  try {
    response = await work(id);
  } catch (error) {
    // A command that failed: Claude Code tells it with a hook of its own and an error result.
    if (typeof error.failure !== "string") throw error;
    line({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content: error.failure, is_error: true }],
      },
      toolUseResult: `Error: ${error.failure}`,
    });
    out(`  ⎿ ${error.failure.split("\n")[0]}\n`);
    fire(
      "PostToolUseFailure",
      { tool_name: name, tool_input: input, tool_use_id: id, error: error.failure },
      name,
    );
    return null;
  }
  line({
    type: "user",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          content:
            typeof response === "string" ? response : JSON.stringify(response).slice(0, 4000),
        },
      ],
    },
    toolUseResult: response,
  });
  fire(
    "PostToolUse",
    { tool_name: name, tool_input: input, tool_response: response, tool_use_id: id },
    name,
  );
  return response;
}

/**
 * The Agent call: it answers at once that the sub-agent was launched, which then runs its command
 * in the background while the turn goes on.
 */
async function startAgent({ description, type, prompt, run, answer }, say) {
  const id = `a${crypto.randomBytes(8).toString("hex")}`;
  let call = null;
  await tool("Agent", { description, subagent_type: type, prompt }, say, async (toolUse) => {
    call = toolUse;
    return { isAsync: true, status: "async_launched", agentId: id, description, prompt };
  });
  const file = path.join(transcript.replace(/\.jsonl$/, ""), "subagents", `agent-${id}.jsonl`);
  const names = { agent_id: id, agent_type: type };
  // Its lines follow one another in its own file, beside those of the session.
  let last = null;
  const side = (type, message) => {
    const main = parent;
    parent = last;
    line({ type, isSidechain: true, agentId: id, message }, file);
    last = parent;
    parent = main;
  };
  const says = (n, content) =>
    side("assistant", {
      id: `msg_standin_${id}_${n}`,
      type: "message",
      role: "assistant",
      model,
      content,
      stop_reason: content[0].type === "tool_use" ? "tool_use" : "end_turn",
      usage: {
        input_tokens: 3,
        output_tokens: 21,
        cache_read_input_tokens: 9000,
        cache_creation_input_tokens: 0,
      },
    });
  const bash = `toolu_standin_${crypto.randomBytes(8).toString("hex")}`;
  const input = { command: run, description: "Look at the file" };
  const used = { ...names, tool_name: "Bash", tool_input: input, tool_use_id: bash };
  const began = Date.now();
  fire("SubagentStart", names);
  side("user", { role: "user", content: prompt });
  says(1, [{ type: "tool_use", id: bash, name: "Bash", input }]);
  fire("PreToolUse", used, "Bash");
  const task = { id, type: "subagent", status: "running", description, agent_type: type };
  background = { task, names, file, call, run, answer, bash, used, began, side, says };
}

/**
 * The sub-agent's command and the sub-agent end; then Claude Code writes the prompt that tells of
 * it, and the steps after this one are the turn that answers it.
 */
async function endAgent() {
  const { task, names, file, call, run, answer, bash, used, began, side, says } = background;
  const stdout = execSync(run, { cwd, encoding: "utf8" });
  side("user", {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: bash, content: stdout }],
  });
  const response = { stdout, stderr: "", interrupted: false };
  const took = Date.now() - began;
  fire("PostToolUse", { ...used, tool_response: response, duration_ms: took }, "Bash");
  says(2, [{ type: "text", text: answer }]);
  fire("SubagentStop", {
    ...names,
    stop_hook_active: false,
    agent_transcript_path: file,
    last_assistant_message: answer,
    background_tasks: [task],
    session_crons: [],
  });
  background = null;
  const note = [
    "<task-notification>",
    `<task-id>${names.agent_id}</task-id>`,
    `<tool-use-id>${call}</tool-use-id>`,
    "<status>completed</status>",
    `<summary>Agent "${task.description}" finished</summary>`,
    `<result>${answer}</result>`,
    "</task-notification>",
  ].join("\n");
  prompted(note, { kind: "task-notification", producer: "session-task" }, "system");
}

/** A prompt as the hooks and the transcript tell it: typed by the person, or by Claude Code itself. */
function prompted(text, origin, promptSource) {
  promptId = crypto.randomUUID();
  fire("UserPromptSubmit", { prompt: text });
  const message = { role: "user", content: text };
  line({ type: "user", promptId, message, origin, promptSource });
}

async function act(step) {
  const say = step.say ?? null;
  if (step.text) {
    assistant([{ type: "text", text: step.text }]);
    out(`⏺ ${step.text}\n`);
  } else if (step.read) {
    const file = path.join(cwd, step.read);
    await tool("Read", { file_path: file }, say, async () => ({
      type: "text",
      file: { filePath: file, numLines: fs.readFileSync(file, "utf8").split("\n").length },
    }));
  } else if (step.edit) {
    const file = path.join(cwd, step.edit.path);
    const before = fs.readFileSync(file, "utf8");
    const input = { file_path: file, old_string: step.edit.find, new_string: step.edit.replace };
    await tool("Edit", input, say, async () => {
      fs.writeFileSync(file, before.replace(step.edit.find, step.edit.replace));
      // As Claude Code answers an Edit: with the whole original file.
      return {
        filePath: file,
        oldString: input.old_string,
        newString: input.new_string,
        originalFile: before,
        structuredPatch: [],
        userModified: false,
        replaceAll: false,
      };
    });
  } else if (step.write) {
    const file = path.join(cwd, step.write.path);
    const input = { file_path: file, content: step.write.text };
    await tool("Write", input, say, async () => {
      // As Claude Code answers a Write: an update with the whole original file when the file
      // existed, a create (originalFile null) when it did not.
      const original = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, step.write.text);
      return {
        type: original === null ? "create" : "update",
        filePath: file,
        content: step.write.text,
        structuredPatch: [],
        originalFile: original,
        userModified: false,
      };
    });
  } else if (step.bash) {
    await tool("Bash", { command: step.bash, description: "Run a command" }, say, async () => {
      try {
        return {
          stdout: execSync(step.bash, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
          stderr: "",
          interrupted: false,
        };
      } catch (error) {
        const text = [error.stdout, error.stderr].map((t) => String(t ?? "")).join("");
        throw Object.assign(error, { failure: `Exit code ${error.status ?? 1}\n${text}` });
      }
    });
  } else if (step.mcp) {
    const server = lemonMcp();
    const name = `mcp__lemon__${step.mcp.tool}`;
    await tool(name, step.mcp.arguments, say, async (id) => {
      if (!server) return "The lemon MCP server is not configured.";
      if (!server.started) server.started = await server.start(VERSION);
      const result = await server.call(step.mcp.tool, step.mcp.arguments, {
        "claudecode/toolUseId": id,
      });
      out(`  ⎿ ${resultText(result).split("\n")[0]}\n`);
      return result.content ?? [];
    });
  } else if (step.task) {
    // A subagent: its own messages are sidechain lines of the transcript, which no hook carries.
    const input = {
      description: step.task.description,
      subagent_type: step.task.type,
      prompt: step.task.prompt,
    };
    await tool("Task", input, say, async () => {
      const agentId = crypto.randomBytes(4).toString("hex");
      const call = `toolu_standin_${crypto.randomBytes(8).toString("hex")}`;
      const main = parent;
      const side = (type, message) => line({ type, isSidechain: true, agentId, message });
      const found = execSync(step.task.run, { cwd, encoding: "utf8" });
      side("assistant", {
        id: `msg_standin_${agentId}`,
        type: "message",
        role: "assistant",
        model,
        content: [
          {
            type: "tool_use",
            id: call,
            name: "Bash",
            input: { command: step.task.run, description: "Look at the file" },
          },
        ],
        usage: {
          input_tokens: 3,
          output_tokens: 21,
          cache_read_input_tokens: 9000,
          cache_creation_input_tokens: 0,
        },
      });
      side("user", {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: call, content: found }],
      });
      parent = main;
      await sleep(1500);
      return step.task.answer;
    });
  } else if (step.agent) {
    await startAgent(step.agent, say);
  } else if (step.agentEnds) {
    await endAgent();
  } else if (step.sleep) {
    await sleep(step.sleep);
  } else if (step.result) {
    assistant([{ type: "text", text: step.result }]);
    out(`\n⏺ ${step.result}\n\n`);
    fire("Stop", {
      stop_hook_active: false,
      last_assistant_message: step.result,
      background_tasks: background ? [background.task] : [],
      session_crons: [],
    });
    line({
      type: "system",
      subtype: "turn_duration",
      durationMs: 2600,
      ...(background ? { pendingBackgroundAgentCount: 1 } : {}),
      isMeta: false,
    });
  }
}

/**
 * The trust question of a folder Claude Code has not seen, as 2.1.354 asks it: "No, exit" is marked,
 * Down moves the mark, Enter takes it. A Yes is kept in .claude.json, as the real one keeps it.
 */
async function trustFolder() {
  if (readJson(claudeJson)?.projects?.[cwd]?.hasTrustDialogAccepted) return;
  const show = (yes) =>
    `\n Trust this folder?\n ${cwd}\n Files here can run code without asking.\n${yes ? "  " : " ❯"} No, exit\n${yes ? " ❯" : "  "} Yes, I trust this folder\n enter to confirm · esc to cancel\n`;
  let yes = false;
  while ((await askKey(show(yes), ["\u001b[B", "\r"])) !== "\r") yes = true;
  if (!yes) process.exit(1);
  // Read again: Connect may have written the file while the question was open.
  const doc = readJson(claudeJson) ?? {};
  doc.projects ??= {};
  doc.projects[cwd] = { ...doc.projects[cwd], hasTrustDialogAccepted: true };
  fs.writeFileSync(claudeJson, JSON.stringify(doc, null, 2) + "\n");
}

async function main() {
  const words = options(argv, {
    values: ["--permission-mode", "--model", "--resume"],
    plain: ["-p", "--print"],
  });
  if (!print) await trustFolder();
  if (!print)
    out(
      `\u001b[1m✻ Claude Code\u001b[0m ${VERSION} (stand-in for the evidence run)\n\n  cwd: ${cwd}\n\n`,
    );
  fire("SessionStart", { source: resumed ? "resume" : "startup", model });
  const input = print ? null : readline.createInterface({ input: process.stdin });
  const lines = input?.[Symbol.asyncIterator]();
  let prompt = words.join(" ");
  if (!prompt && lines) {
    out("> ");
    prompt = String((await lines.next()).value ?? "").trim();
  }
  // One turn per prompt: the hooks, the transcript and the play the driver chose for it.
  const turn = async (text) => {
    if (!print) out(`> ${text}\n\n`);
    prompted(text, { kind: "human" }, "typed");
    for (const step of play("claude-tui", text)) await act(step);
  };
  await turn(prompt);
  line({ type: "ai-title", title: prompt.slice(0, 60) });
  if (lines) {
    out("> ");
    for (;;) {
      const next = await lines.next();
      const text = String(next.value ?? "").trim();
      if (next.done || text === "/exit") break;
      if (text) {
        await turn(text);
        out("> ");
      }
    }
    input.close();
  }
  fire("SessionEnd", { reason: print ? "other" : "prompt_input_exit" });
  mcp?.close();
  if (!print) out("\nBye.\n");
  process.exit(0);
}

main().catch((error) => {
  process.stderr.write(String(error && error.stack ? error.stack : error) + "\n");
  process.exit(1);
});
