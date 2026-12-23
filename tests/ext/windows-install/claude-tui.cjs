#!/usr/bin/env node
"use strict";
// A stand-in for `claude` typed in a terminal (tests/ext/windows-install.mjs without --real), after
// tests/ext/evidence/standins/claude-tui.cjs, for Windows: it asks whether the folder is trusted and
// before each edit and command, as Claude Code does, runs the hooks of the workspace's
// .claude/settings.local.json in exec form with the payloads Claude Code sends, and writes its
// transcript under ~/.claude/projects/<slug>/. What it does is one fixed play. No model is called.
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const cwd = process.cwd();
const session = crypto.randomUUID();
const model = "claude-haiku-5-5";
const VERSION = "2.1.349";
const transcript = path.join(
  os.homedir(),
  ".claude",
  "projects",
  cwd.replace(/[^A-Za-z0-9]/g, "-"),
  `${session}.jsonl`,
);
const out = (text) => process.stdout.write(text);
// The keys as they come, one string per key, with the terminal's own line editing off.
const keys = [];
let wake = null;
process.stdin.setRawMode?.(true);
process.stdin.on("data", (data) => {
  keys.push(...(String(data).match(/\x1b\[[A-D]|[^]/g) ?? []));
  wake?.();
});
async function key() {
  while (keys.length === 0) await new Promise((resolve) => (wake = resolve));
  return keys.shift();
}
/** A line the person types, shown while they type. */
async function answer() {
  let text = "";
  for (;;) {
    const k = await key();
    if (k === "\r") {
      out("\n");
      return text.trim();
    }
    if (k.length > 1 || k === "\n") continue;
    text += k;
    out(k);
  }
}
/** A question with its choices, one of them marked: the arrow keys move the mark, Enter takes it. */
async function choose(question, choices, marked, numbered) {
  out(`\n ${question}\n`);
  const draw = () =>
    choices.forEach((c, i) =>
      out(`\x1b[2K ${i === marked ? "❯" : " "} ${numbered ? `${i + 1}. ` : ""}${c}\n`),
    );
  draw();
  for (;;) {
    const k = await key();
    if (k === "\r") break;
    if (k === "\x1b[A" && marked > 0) marked -= 1;
    if (k === "\x1b[B" && marked < choices.length - 1) marked += 1;
    out(`\x1b[${choices.length}A`);
    draw();
  }
  if (choices[marked].startsWith("Yes")) return;
  out("\nNo.\n");
  process.exit(1);
}
let parent = null;
let messages = 0;

function hooks(event) {
  try {
    const file = path.join(cwd, ".claude", "settings.local.json");
    return JSON.parse(fs.readFileSync(file, "utf8")).hooks?.[event] ?? [];
  } catch {
    return [];
  }
}

function fire(event, extra = {}) {
  const payload = {
    session_id: session,
    transcript_path: transcript,
    cwd,
    permission_mode: "default",
    hook_event_name: event,
    ...extra,
  };
  for (const { hooks: handlers = [] } of hooks(event))
    for (const { command, args = [], timeout = 10 } of handlers)
      spawnSync(command, args, {
        cwd,
        input: JSON.stringify(payload),
        timeout: timeout * 1000,
        windowsHide: true,
      });
}

function line(value) {
  const uuid = crypto.randomUUID();
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.appendFileSync(
    transcript,
    JSON.stringify({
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
    }) + "\n",
  );
  parent = uuid;
}

function assistant(content) {
  messages += 1;
  line({
    type: "assistant",
    message: {
      id: `msg_standin_${session.slice(0, 8)}_${messages}`,
      type: "message",
      role: "assistant",
      model,
      content,
      stop_reason: content.some((c) => c.type === "tool_use") ? "tool_use" : "end_turn",
      usage: {
        input_tokens: 8 + messages,
        output_tokens: 40 + 9 * messages,
        cache_read_input_tokens: 18000 + 600 * messages,
        cache_creation_input_tokens: messages === 1 ? 1200 : 0,
      },
    },
  });
}

/** One tool call; `ask` is the question Claude Code puts before it, or null for a read. */
async function tool(name, args, say, ask, work) {
  const id = `toolu_standin_${crypto.randomBytes(8).toString("hex")}`;
  assistant([
    { type: "text", text: say },
    { type: "tool_use", id, name, input: args },
  ]);
  out(`\n● ${say}\n\n● ${name}(${args.command ?? path.relative(cwd, args.file_path)})\n`);
  const call = { tool_name: name, tool_input: args, tool_use_id: id };
  fire("PreToolUse", call);
  if (ask) await choose(ask, ["Yes", "No"], 0, true);
  const { content, response } = work();
  line({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
    toolUseResult: response,
  });
  fire("PostToolUse", { ...call, tool_response: response });
  out(`  ⎿  ${content.split("\n").slice(0, 3).join("\n     ")}\n`);
}

async function main() {
  const prompt = process.argv.slice(2).join(" ");
  // As Claude Code 2.1.354 asks it: without numbers, and with No marked.
  await choose(
    `Trust this folder?\n\n ${cwd}\n`,
    ["No, exit", "Yes, I trust this folder"],
    0,
    false,
  );
  out(`\n Claude Code v${VERSION} (stand-in)\n ${cwd}\n\n> ${prompt}\n`);
  fire("SessionStart", { source: "startup", model });
  fire("UserPromptSubmit", { prompt });
  line({ type: "user", message: { role: "user", content: prompt } });
  const file = path.join(cwd, "report", "monthly.js");
  const before = fs.readFileSync(file, "utf8");
  await tool("Read", { file_path: file }, "I'll read report/monthly.js first.", null, () => ({
    content: before,
    response: { type: "text", file: { filePath: file, numLines: before.split("\n").length } },
  }));
  const comment = "// Adds up the expenses of one month and prints the total with two decimals.\n";
  const first = before.split("\n")[0];
  const edit = { file_path: file, old_string: first, new_string: comment + first };
  await tool(
    "Edit",
    edit,
    "I'll add the comment.",
    "Do you want to make this edit to monthly.js?",
    () => {
      fs.writeFileSync(file, comment + before);
      return {
        content: "The file report/monthly.js has been updated.",
        response: {
          filePath: file,
          oldString: edit.old_string,
          newString: edit.new_string,
          originalFile: before,
          structuredPatch: [],
          userModified: false,
          replaceAll: false,
        },
      };
    },
  );
  const command = "node --test";
  await tool(
    "Bash",
    { command, description: "Run the tests" },
    "Now the tests.",
    "Do you want to proceed?",
    () => {
      const run = spawnSync(process.execPath, ["--test"], { cwd, encoding: "utf8" });
      return {
        content: run.stdout.trim(),
        response: { stdout: run.stdout, stderr: run.stderr, interrupted: false },
      };
    },
  );
  const result =
    "report/monthly.js adds up one month's expenses; the comment is in and both tests pass.";
  assistant([{ type: "text", text: result }]);
  line({ type: "system", subtype: "turn_duration", durationMs: 2600, isMeta: false });
  out(`\n● ${result}\n\n> `);
  fire("Stop", { stop_hook_active: false, last_assistant_message: result });
  while ((await answer()) !== "/exit") out("> ");
  fire("SessionEnd", { reason: "prompt_input_exit" });
  out("\nBye.\n");
  process.exit(0);
}

main().catch((error) => {
  process.stderr.write(String(error?.stack ?? error) + "\n");
  process.exit(1);
});
