#!/usr/bin/env node
"use strict";
// A stand-in for `cursor-agent` 2026.12.15 started by a person (tests/ext/evidence.mjs, stand-in
// mode): `cursor-agent -p [--force] [--disable-auto-update] "<prompt>"` runs one turn and exits; without -p it runs the turn,
// then reads more prompts until /exit. It behaves as section 4.6 verified the real agent: it runs the
// handlers of the user file ~/.cursor/hooks.json and of a project .cursor/hooks.json with Cursor's
// payloads, sends no beforeSubmitPrompt, afterAgentResponse or stop, writes its transcript to
// ~/.cursor/projects/<slug>/agent-transcripts/<id>/<id>.jsonl, and calls the lemon MCP server of
// ~/.cursor/mcp.json as client "cursor-agent" only when ~/.cursor/cli-config.json allows
// "Mcp(lemon:*)" in print mode (EX7). What it does is the play the driver chose (hooks.cjs).
// Synthetic: no model is called and nothing leaves the machine.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { execSync } = require("node:child_process");
const { readJson, runHandler, appendLine, sleep, play, Mcp, resultText } = require("./hooks.cjs");

const VERSION = "2026.12.15-stand-in";
const argv = process.argv.slice(2);
const print = argv.includes("-p") || argv.includes("--print");
const cwd = process.cwd();
const home = process.env.HOME ?? "";
const cursorDir = path.join(home, ".cursor");
const id = crypto.randomUUID();
const slug = cwd.replace(/[^A-Za-z0-9]/g, "-").replace(/^-+/, "");
const transcript = path.join(cursorDir, "projects", slug, "agent-transcripts", id, `${id}.jsonl`);
const model = "composer-2.5";
const out = (text) => process.stdout.write(text);
let mcp = null;

function handlers(event) {
  const files = [path.join(cursorDir, "hooks.json"), path.join(cwd, ".cursor", "hooks.json")];
  return files.flatMap((file) => readJson(file)?.hooks?.[event] ?? []);
}

function fire(event, extra = {}) {
  const payload = {
    conversation_id: id,
    generation_id: id,
    model,
    ...extra,
    session_id: id,
    hook_event_name: event,
    cursor_version: VERSION,
    workspace_roots: [cwd],
    user_email: "person@example.invalid",
    transcript_path: transcript,
  };
  return handlers(event).map((handler) => runHandler(handler, payload, cwd));
}

function deniedBy(outputs) {
  return outputs.some((o) => {
    try {
      return JSON.parse(o)?.permission === "deny";
    } catch {
      return false;
    }
  });
}

function assistant(content) {
  appendLine(transcript, { role: "assistant", message: { content } });
}

async function tool(name, input, run) {
  const use = crypto.randomUUID();
  assistant([{ type: "tool_use", name, input }]);
  if (
    deniedBy(fire("preToolUse", { tool_name: name, tool_input: input, tool_use_id: use, cwd: "" }))
  ) {
    out(`  ✗ ${name} was denied\n`);
    return;
  }
  const started = Date.now();
  const done = await run();
  const duration = Date.now() - started;
  if (done.failed) {
    fire("postToolUseFailure", {
      tool_name: name,
      tool_input: input,
      error_message: done.error,
      failure_type: "error",
      duration,
      tool_use_id: use,
      is_interrupt: false,
      cwd: "",
    });
  } else {
    if (done.edits) fire("afterFileEdit", { file_path: done.file, edits: done.edits });
    fire("postToolUse", {
      tool_name: name,
      tool_input: input,
      tool_output: JSON.stringify(done.output ?? {}),
      duration,
      tool_use_id: use,
      cwd: "",
    });
  }
}

async function act(step) {
  if (step.text) {
    assistant([{ type: "text", text: step.text }]);
    out(`${step.text}\n`);
  } else if (step.read) {
    const file = path.join(cwd, step.read);
    await tool("Read", { path: file }, async () => ({
      output: { file_path: file, content_length: fs.statSync(file).size },
    }));
  } else if (step.edit) {
    const file = path.join(cwd, step.edit.path);
    await tool(
      "StrReplace",
      { path: file, old_string: step.edit.find, new_string: step.edit.replace },
      async () => {
        fs.writeFileSync(
          file,
          fs.readFileSync(file, "utf8").replace(step.edit.find, step.edit.replace),
        );
        return {
          file,
          edits: [{ old_string: step.edit.find, new_string: step.edit.replace }],
          output: {},
        };
      },
    );
    out(`  Edited ${step.edit.path}\n`);
  } else if (step.write) {
    const file = path.join(cwd, step.write.path);
    await tool("Write", { path: file, contents: step.write.text }, async () => {
      const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, step.write.text);
      return { file, edits: [{ old_string: before, new_string: step.write.text }], output: {} };
    });
    out(`  Wrote ${step.write.path}\n`);
  } else if (step.bash) {
    await tool("Shell", { command: step.bash, cwd: "", timeout: 30000 }, async () => {
      try {
        const output = execSync(step.bash, {
          cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
        return { output: { output, exitCode: 0 } };
      } catch (error) {
        return { failed: true, error: String(error.stdout ?? "") + String(error.stderr ?? "") };
      }
    });
    out(`  $ ${step.bash}\n`);
  } else if (step.mcp) {
    const allowed = (
      readJson(path.join(cursorDir, "cli-config.json"))?.permissions?.allow ?? []
    ).includes("Mcp(lemon:*)");
    const server = readJson(path.join(cursorDir, "mcp.json"))?.mcpServers?.lemon;
    if (!server) return;
    if (print && !allowed) {
      assistant([{ type: "text", text: `The call to lemon ${step.mcp.tool} was rejected.` }]);
      out(`  ✗ MCP lemon.${step.mcp.tool} rejected (no Mcp(lemon:*) permission)\n`);
      return;
    }
    if (!mcp) {
      mcp = new Mcp(server, "cursor-agent", cwd);
      await mcp.start(VERSION);
    }
    await tool(`MCP:${step.mcp.tool}`, step.mcp.arguments, async () => {
      const result = await mcp.call(step.mcp.tool, step.mcp.arguments);
      out(`  lemon.${step.mcp.tool}: ${resultText(result).split("\n")[0]}\n`);
      return { output: { result: resultText(result) } };
    });
  } else if (step.sleep) await sleep(step.sleep);
  else if (step.result) {
    assistant([{ type: "text", text: step.result }]);
    out(`\n${step.result}\n`);
  }
}

async function turn(prompt) {
  const at = new Date().toUTCString();
  appendLine(transcript, {
    role: "user",
    message: {
      content: [
        {
          type: "text",
          text: `<timestamp>${at}</timestamp>\n<user_query>\n${prompt}\n</user_query>`,
        },
      ],
    },
  });
  for (const step of play("cursor-agent", prompt)) await act(step);
  appendLine(transcript, { type: "turn_ended" });
}

async function main() {
  const words = argv.filter(
    (a, i) => !a.startsWith("-") && !["--model", "--output-format", "-m"].includes(argv[i - 1]),
  );
  const prompt = words.join(" ");
  fire("sessionStart", { is_background_agent: false });
  if (!print) out(`Cursor Agent (${VERSION}, stand-in for the evidence run)\n  ${cwd}\n\n`);
  if (prompt) await turn(prompt);
  if (!print) {
    const input = readline.createInterface({ input: process.stdin });
    out("→ ");
    for await (const line of input) {
      const text = line.trim();
      if (text === "/exit" || text === "/quit") break;
      if (text) await turn(text);
      out("→ ");
    }
    input.close();
  }
  fire("sessionEnd", {
    reason: print ? "completed" : "user_close",
    duration_ms: 1000,
    is_background_agent: false,
    final_status: "completed",
  });
  mcp?.close();
  process.exit(0);
}

main().catch((error) => {
  process.stderr.write(String(error && error.stack ? error.stack : error) + "\n");
  process.exit(1);
});
