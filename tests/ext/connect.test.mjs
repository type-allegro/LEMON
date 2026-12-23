// Integration tests of Connect and Disconnect (docs/extension.md section 4.15: CN9).
// The compiled extension code writes the files of Claude Code, Codex and Cursor into a temporary
// home; the registered command line starts the real `lemon-host mcp`; Disconnect puts every file
// back byte for byte. Synthetic data only. The real home folder is never read or written.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  SANDBOX,
  binary,
  ensureHost,
  extensionCode,
  removeTree,
  scratch,
} from "./support/index.mjs";

ensureHost();
// On Windows the host only accepts a root inside USERPROFILE, which the support module points at
// a temporary folder: the roots of these tests are made there.
process.env.LEMON_TEST_TEMP = SANDBOX.home;
extensionCode();
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const load = createRequire(join(repo, "extension", "out", "src", "index.js"));
const { connectTool, disconnectTool } = load("./connect/run.js");

const TOOLS = ["claude-code", "codex", "cursor"];

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Every folder and file below `dir` with the hash of the bytes. */
function snapshot(dir) {
  const out = new Map();
  const walk = (path) => {
    for (const name of readdirSync(path).sort()) {
      const full = join(path, name);
      const key = relative(dir, full).split("\\").join("/");
      if (lstatSync(full).isDirectory()) {
        out.set(key + "/", "dir");
        walk(full);
      } else out.set(key, sha(readFileSync(full)));
    }
  };
  walk(dir);
  return out;
}

function put(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Files that people already have: comments where the file allows them, CRLF, a BOM, other servers and hooks. */
function seed(home, ws) {
  put(
    join(home, ".claude.json"),
    '{\r\n  "numStartups": 12,\r\n  "projects": {\r\n    "/elsewhere": { "mcpServers": { "other": { "command": "x" } } }\r\n  }\r\n}\r\n',
  );
  put(
    join(ws, ".claude", "settings.local.json"),
    '{\n    // my settings\n    "permissions": { "allow": ["Bash(ls:*)"] },\n    "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "echo mine" }] }] }\n}\n',
  );
  put(
    join(home, ".codex", "config.toml"),
    'model = "gpt-x"\r\n\r\n[mcp_servers.other]\r\ncommand = "other"\r\n\r\n[projects."/p"]\r\ntrust_level = "trusted"\r\n',
  );
  put(
    join(home, ".codex", "hooks.json"),
    '\ufeff{ "hooks": { "SessionStart": [ { "hooks": [ { "type": "command", "command": "mine" } ] } ] } }',
  );
  put(
    join(home, ".cursor", "mcp.json"),
    '{\n  "mcpServers": {\n    "other": { "command": "x", "args": [] }\n  }\n}\n',
  );
  put(
    join(home, ".cursor", "hooks.json"),
    '{ "version": 1, "hooks": { "stop": [ { "command": "mine" } ] } }\n',
  );
  put(
    join(home, ".cursor", "cli-config.json"),
    '{\n  "permissions": {\n    "allow": ["Shell(ls)"],\n    "deny": []\n  }\n}\n',
  );
  put(join(ws, ".git", "info", "exclude"), "# mine\n*.log\n");
}

/** A temporary home, workspace and LEMON root, with the host binary where Connect says it lives. */
function setup(t, { seeded }) {
  const base = scratch("cn9");
  const home = join(base, "home");
  const ws = join(base, "work space");
  const root = join(base, "root");
  mkdirSync(join(ws, ".git", "info"), { recursive: true });
  mkdirSync(join(root, "bin"), { recursive: true });
  mkdirSync(home, { recursive: true });
  copyFileSync(
    binary,
    join(root, "bin", process.platform === "win32" ? "lemon-host.exe" : "lemon-host"),
  );
  if (seeded) seed(home, ws);
  t.after(() => removeTree(base));
  return {
    home,
    ws,
    root,
    plan: () => ({ root, home, env: {}, platform: process.platform, workspace: ws }),
    snapshot: () =>
      new Map(
        [...snapshot(home)]
          .map(([k, v]) => [`home/${k}`, v])
          .concat([...snapshot(ws)].map(([k, v]) => [`ws/${k}`, v])),
      ),
  };
}

/** The command line each tool was given for the MCP server. */
function registered(tool, s) {
  if (tool === "claude-code") {
    const json = JSON.parse(
      readFileSync(join(s.home, ".claude.json"), "utf8").replace(/^\ufeff/, ""),
    );
    const key = Object.keys(json.projects).find(
      (k) =>
        k.toLowerCase() === s.ws.toLowerCase().split("\\").join("/") ||
        k.toLowerCase() === s.ws.toLowerCase(),
    );
    assert.ok(key, `no project entry for ${s.ws} in ${Object.keys(json.projects)}`);
    return json.projects[key].mcpServers.lemon;
  }
  if (tool === "cursor") {
    const text = readFileSync(join(s.home, ".cursor", "mcp.json"), "utf8");
    return JSON.parse(text).mcpServers.lemon;
  }
  const toml = readFileSync(join(s.home, ".codex", "config.toml"), "utf8");
  const table = toml.slice(toml.indexOf("[mcp_servers.lemon]"));
  const next = table.indexOf("\n[", 1);
  const body = next < 0 ? table : table.slice(0, next);
  return {
    command: JSON.parse(/^command = (".*")\s*$/m.exec(body)[1]),
    args: JSON.parse(/^args = (\[.*\])\s*$/m.exec(body)[1]),
  };
}

/** Starts that command line, sends initialize and tools/list, and returns the names it lists. */
async function listTools(entry) {
  const child = spawn(entry.command, entry.args, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
  });
  child.stdin.on("error", () => {});
  const answers = new Map();
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    answers.set(message.id, message);
    waiting.get(message.id)?.(message);
  });
  const ask = (id, method, params) =>
    new Promise((resolveAnswer, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answer to ${method}`)), 20_000);
      waiting.set(id, (m) => (clearTimeout(timer), resolveAnswer(m)));
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  try {
    const init = await ask(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "cn9", version: "1" },
    });
    assert.equal(init.result.serverInfo.name, "lemon");
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
    );
    const list = await ask(2, "tools/list", {});
    return list.result.tools.map((tool) => tool.name);
  } finally {
    const done = once(child, "close");
    const timer = setTimeout(() => child.kill(), 3000);
    child.stdin.end();
    await done;
    clearTimeout(timer);
  }
}

const NINE = [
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

for (const seeded of [true, false]) {
  for (const tool of TOOLS) {
    test(
      `CN9: ${tool} ${seeded ? "with existing files" : "in an empty home"}: the registered command lists nine tools, Disconnect restores every byte`,
      { timeout: 90_000 },
      async (t) => {
        const s = setup(t, { seeded });
        const before = s.snapshot();
        const done = await connectTool(tool, s.plan());
        assert.equal(done.ok, true, JSON.stringify(done));
        assert.notDeepEqual(s.snapshot(), before, "Connect changed nothing");
        assert.deepEqual(await listTools(registered(tool, s)), NINE);
        // A second Connect changes nothing, and still lists nine tools.
        const mid = s.snapshot();
        const again = await connectTool(tool, s.plan());
        assert.equal(again.ok, true);
        assert.deepEqual(s.snapshot(), mid);
        const out = await disconnectTool(tool, s.plan());
        assert.equal(out.failed, undefined);
        assert.deepEqual(out.notes, []);
        assert.deepEqual(s.snapshot(), before);
      },
    );
  }
}

test(
  "CN9: all three tools connected together are disconnected in any order, byte for byte",
  { timeout: 120_000 },
  async (t) => {
    const s = setup(t, { seeded: true });
    const before = s.snapshot();
    for (const tool of TOOLS) assert.equal((await connectTool(tool, s.plan())).ok, true, tool);
    for (const tool of TOOLS) assert.deepEqual(await listTools(registered(tool, s)), NINE, tool);
    for (const tool of ["cursor", "claude-code", "codex"]) await disconnectTool(tool, s.plan());
    assert.deepEqual(s.snapshot(), before);
  },
);
