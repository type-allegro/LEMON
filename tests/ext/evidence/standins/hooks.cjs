"use strict";
// What the terminal stand-ins of tests/ext/evidence.mjs share (stand-in mode only): running the
// hooks an agent is configured with, exactly as the agent runs them (exec form `command` + `args`,
// or a shell command) with the payload on stdin; a stdio MCP client for the lemon server the
// agent's MCP configuration names; and the play the driver chose for a prompt. Synthetic only: no
// model is called and nothing leaves the machine.
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Stops as the real program does on an option it does not know: the evidence runner once passed
 * codex exec --full-auto, which codex-cli 0.177.4 refuses, and no stand-in noticed. `values` are the
 * options that take a value, `plain` those that do not. Returns the words that are no option.
 */
function options(argv, { values, plain }) {
  const words = [];
  for (let i = 0; i < argv.length; i += 1) {
    const [name] = argv[i].split("=");
    if (!argv[i].startsWith("-")) words.push(argv[i]);
    else if (values.includes(name)) i += argv[i].includes("=") ? 0 : 1;
    else if (!plain.includes(name)) {
      process.stderr.write(`error: unexpected argument '${name}' found\n`);
      process.exit(2);
    }
  }
  return words;
}

/**
 * Shows a question and waits for one of the keys, as a full-screen program reads them (no Enter
 * needed). Resolves with the key.
 */
function askKey(text, keys) {
  process.stdout.write(text);
  return new Promise((resolve) => {
    const input = process.stdin;
    const raw = (on) => input.isTTY && input.setRawMode(on);
    const read = (chunk) => {
      const seen = String(chunk);
      const key = keys.find((k) => seen.includes(k));
      if (!key) return;
      input.off("data", read);
      // A line reader on the same input goes on reading.
      if (input.listenerCount("data") === 0) input.pause();
      raw(false);
      resolve(key);
    };
    raw(true);
    input.on("data", read);
    input.resume();
  });
}

/** Runs one hook handler; returns what it printed. */
function runHandler(handler, payload, cwd) {
  const input = JSON.stringify(payload);
  const options = {
    cwd,
    input,
    encoding: "utf8",
    timeout: (handler.timeout ?? 30) * 1000,
    env: process.env,
  };
  const run = Array.isArray(handler.args)
    ? spawnSync(handler.command, handler.args, options)
    : spawnSync("sh", ["-c", handler.command], options);
  return (run.stdout ?? "").trim();
}

/** Appends a line to a JSONL file, creating its folder. */
function appendLine(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(value) + "\n");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The play for a prompt: `<LEMON_EVIDENCE_PLAYS>/<name>.json` (written by the driver before it
 * types the command) is { plays: [{ match, actions }] }; the first play whose `match` occurs in the
 * prompt is played. The folder is the stand-in folder next to this file's copy.
 */
function play(name, prompt) {
  const file = path.join(__dirname, "..", "standin-scenarios", `${name}.json`);
  const doc = readJson(file);
  const found = (doc?.plays ?? []).find((p) => String(prompt).includes(p.match));
  return found?.actions ?? [{ text: "Nothing to do." }, { result: "Done." }];
}

/** A newline-delimited JSON-RPC client of a stdio MCP server (section 10.1). */
class Mcp {
  constructor({ command, args = [], env = {} }, clientName, cwd) {
    this.child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.next = 1;
    this.waiting = new Map();
    this.buffer = "";
    this.clientName = clientName;
    this.child.stdout.on("data", (chunk) => {
      this.buffer += chunk.toString("utf8");
      let at;
      while ((at = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + 1);
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id !== undefined && this.waiting.has(message.id)) {
          this.waiting.get(message.id)(message);
          this.waiting.delete(message.id);
        }
      }
    });
  }

  request(method, params) {
    const id = this.next++;
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return new Promise((resolve) => this.waiting.set(id, resolve));
  }

  notify(method, params) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  async start(version) {
    const answer = await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: this.clientName, version },
    });
    this.notify("notifications/initialized", {});
    return answer;
  }

  /** tools/call; resolves with the result (ask_decision waits for the person's answer). */
  async call(name, args, meta = {}) {
    const answer = await this.request("tools/call", {
      name,
      arguments: args,
      _meta: { progressToken: this.next, ...meta },
    });
    return (
      answer.result ?? {
        content: [{ type: "text", text: answer.error?.message ?? "error" }],
        isError: true,
      }
    );
  }

  close() {
    try {
      this.child.stdin.end();
      this.child.kill();
    } catch {
      // Already gone.
    }
  }
}

/** The text of an MCP result. */
function resultText(result) {
  return (result?.content ?? []).map((c) => c.text ?? "").join("\n");
}

/** The [mcp_servers.lemon] table of a Codex config.toml: command, args and env (strings only). */
function codexMcp(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const out = {};
  let table = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^\[(.+)\]$/.exec(line);
    if (head) {
      table = head[1].replace(/"/g, "");
      continue;
    }
    const kv = /^([A-Za-z0-9_.]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    if (table === "mcp_servers.lemon") {
      if (kv[1] === "command") out.command = JSON.parse(kv[2]);
      if (kv[1] === "args") out.args = JSON.parse(kv[2]);
    } else if (table === "mcp_servers.lemon.env") {
      (out.env ??= {})[kv[1]] = JSON.parse(kv[2]);
    }
  }
  return out.command ? out : null;
}

module.exports = {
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
};
