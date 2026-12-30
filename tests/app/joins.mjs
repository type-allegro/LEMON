// Helpers of joins.test.mjs: conversations of the three agents with the real hook and the real host,
// each agent in a process of its own, as every terminal of a person has one (docs/desktop.md section
// 5.2). Synthetic data only; no agent program and no model.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { sent } from "./stand-in-host.mjs";
import { appHost, atEnd, binary, cleanup, makeRepo, scratch } from "./support.mjs";

export const AGENTS = ["claude-code", "codex", "cursor"];
/** What each agent sends for a call, and when a conversation begins and ends. */
const CALL = {
  "claude-code": "UserPromptExpansion",
  codex: "UserPromptSubmit",
  cursor: "beforeSubmitPrompt",
};
export const START = {
  "claude-code": "SessionStart",
  codex: "SessionStart",
  cursor: "sessionStart",
};
export const END = { "claude-code": "SessionEnd", codex: "SessionEnd", cursor: "sessionEnd" };

/**
 * Stands in for the process of an agent: it runs a hook for each line it is given, and the MCP server
 * from the first message to it on. What both print comes back line by line.
 */
const PROCESS = `
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const binary = process.argv[1];
const say = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
let server;
createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, agent, payload, env, mcp } = JSON.parse(line);
    if (mcp) {
      if (!server) {
        server = spawn(binary, ["mcp"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
        createInterface({ input: server.stdout }).on("line", (text) => say({ mcp: JSON.parse(text) }));
      }
      server.stdin.write(JSON.stringify(mcp) + "\\n");
      return;
    }
    const hook = spawn(binary, ["hook", agent], { env: { ...process.env, ...env }, windowsHide: true });
    const out = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"])
      hook[name].setEncoding("utf8").on("data", (text) => (out[name] += text));
    hook.on("close", (code) => say({ id, code, ...out }));
    hook.stdin.end(JSON.stringify(payload));
  })
  .on("close", () => server?.stdin.end());`;

/** A data folder with a repository and a program in the place of the window, and no host yet. */
export function desk(t) {
  const clean = cleanup(t);
  const base = clean.dir(scratch("joins"));
  const root = join(base, "data 데이터");
  mkdirSync(root, { mode: 0o700 });
  const made = makeRepo();
  clean.dir(made.dir);
  const started = join(base, "started");
  const program = join(base, "app.cjs");
  writeFileSync(
    program,
    `require("node:fs").appendFileSync(${JSON.stringify(started)}, "started\\n");`,
  );
  const app = { v: 1, program: process.execPath, args: [program], version: "0.0.0", at: 1 };
  writeFileSync(join(root, "app.json"), JSON.stringify(app));
  return {
    clean,
    root,
    repo: made.repo,
    worktree: made.worktree,
    /** Another repository, which nobody called from. */
    another() {
      const other = makeRepo();
      clean.dir(other.dir);
      return other.repo;
    },
    host: () => appHost(t, { root, clean }),
    /** How often a hook started the program of the window. */
    starts: () =>
      existsSync(started) ? readFileSync(started, "utf8").trim().split("\n").length : 0,
    agent: (name) => agentOf(t, root, name),
    file: (agent, conversation) => {
      const path = join(root, "calls", agent, conversation + ".json");
      return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
    },
    rows(table) {
      const db = new DatabaseSync(join(root, "journal.sqlite"), { timeout: 5000 });
      try {
        return db.prepare(`SELECT * FROM ${table}`).all();
      } finally {
        db.close();
      }
    },
  };
}

/** An agent in a process of its own. */
function agentOf(t, root, name) {
  const env = {
    ...process.env,
    LEMON_EXTERNAL_PROVIDERS: "off",
    LEMONADE_ROOT: root,
    LEMONADE_SESSION: undefined,
    DISPLAY: ":99",
  };
  const child = spawn(process.execPath, ["-e", PROCESS, binary], {
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = new Map();
  let next = 1;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const { mcp, ...hook } = JSON.parse(line);
    const id = mcp ? `mcp-${mcp.id}` : hook.id;
    pending.get(id)?.(mcp ?? hook);
    pending.delete(id);
  });
  const ask = (id, message) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No answer to ${id}`)), 30_000);
      pending.set(id, (answer) => (clearTimeout(timer), resolve(answer)));
      child.stdin.write(JSON.stringify(message) + "\n");
    });
  /** Runs one hook. `given` is the text it gives the agent, null for none. */
  const hook = async (event, conversation, cwd, { about, env: more, ...change } = {}) => {
    const sample = sent(name, event, {}, about);
    const payload = {
      ...sample,
      session_id: conversation,
      transcript_path: null,
      ...(name === "cursor" && { conversation_id: conversation, workspace_roots: [cwd] }),
      ...("cwd" in sample && { cwd }),
      ...change,
    };
    const id = next++;
    const done = await ask(id, { id, agent: name, payload, env: more });
    const json = done.stdout.trim() ? JSON.parse(done.stdout) : null;
    return { ...done, json, given: json?.hookSpecificOutput?.additionalContext ?? null };
  };
  const mcp = (method, params) => {
    const id = next++;
    return ask(`mcp-${id}`, { mcp: { jsonrpc: "2.0", id, method, params } });
  };
  const end = async () => {
    if (child.exitCode !== null || child.signalCode) return;
    const gone = once(child, "close");
    child.stdin.end();
    await gone;
  };
  atEnd(t, end);
  return {
    name,
    hook,
    end,
    call: (conversation, cwd) => hook(CALL[name], conversation, cwd),
    start: (conversation, cwd, about = "") => hook(START[name], conversation, cwd, { about }),
    /** The names of LEMON's tools in this agent. The first question starts its MCP server. */
    async tools() {
      const { result } = await mcp("tools/list", {});
      return result.tools.map((tool) => tool.name);
    },
    async connect(client) {
      const clientInfo = { name: client, version: "1.0.0" };
      await mcp("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo });
      child.stdin.write(
        JSON.stringify({ mcp: { jsonrpc: "2.0", method: "notifications/initialized" } }) + "\n",
      );
    },
    async use(tool, input = {}, meta = undefined) {
      const { result } = await mcp("tools/call", { name: tool, arguments: input, _meta: meta });
      return result.content[0].text;
    },
  };
}

export const listOf = async (client) => (await client.rpc("call.list")).calls;
export const findIn = async (client, conversation) =>
  (await listOf(client)).find((call) => call.conversation === conversation);
export const projectsOf = async (client) => (await client.rpc("app.state")).projects;
