// What Connect registers with the agents (docs/desktop.md chapter 4), run as they run it: the lines are
// taken from the settings files it wrote, only the agents are played, and no line and no variable
// names the data folder, which has spaces and Korean letters in its path.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { createConnect } from "../../desktop/connect/index.ts";
import { agentScript, standIn } from "../connect/standin.ts";
import {
  appHost,
  attachWindow,
  binary,
  cleanup,
  ensureHost,
  makeRepo,
  scratch,
  waitFor,
} from "./support.mjs";

ensureHost();

const SIX = [
  "get_plan",
  "set_plan",
  "report_progress",
  "ask_decision",
  "note_assumption",
  "report_step",
];
const READING = ["get_decisions", "get_code_flow", "why_line", "recent_changes", "impact_of"];
const TEXTS = join(import.meta.dirname, "..", "..", "texts");
/** What the stand-ins for the agents' programs say to Connect: they are installed. */
const VERSIONS = {
  claude: "2.1.358 (Claude Code)\n",
  codex: "codex-cli 0.180.0\n",
  "cursor-agent": "2026.12.15-99da7c2\n",
};

/** What each agent calls the moment of the call, and where its entries stand. */
const AGENTS = {
  "claude-code": {
    call: "UserPromptExpansion",
    hooks: ".claude/settings.json",
    server: ({ json }) => json(".claude.json").mcpServers.lemonade,
    tools: [],
  },
  codex: {
    call: "UserPromptSubmit",
    hooks: ".codex/hooks.json",
    server({ text }) {
      const table = text(".codex/config.toml").split("[mcp_servers.lemonade]")[1];
      const value = (key) => JSON.parse(new RegExp(`^${key} = (.+)$`, "m").exec(table)[1]);
      return { command: value("command"), args: value("args") };
    },
    tools: SIX,
  },
  cursor: {
    call: "beforeSubmitPrompt",
    hooks: ".cursor/hooks.json",
    server: ({ json }) => json(".cursor/mcp.json").mcpServers.lemonade,
    tools: SIX,
  },
};

/** The process of an agent: it starts the server and runs the hooks it is told to. */
const PROCESS = `
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { command, args } = JSON.parse(process.argv[1]);
const windows = process.platform === "win32" && process.env.SystemRoot;
const lines = (input, each) => createInterface({ input }).on("line", each);
const say = (what) => process.stdout.write(JSON.stringify(what) + "\\n");
const server = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
lines(server.stdout, (line) => say({ server: JSON.parse(line) }));
lines(server.stderr, (line) => say({ wrong: line }));
server.on("exit", (code) => say({ ended: code }));
lines(process.stdin, (line) => {
  const { server: message, hook, payload } = JSON.parse(line);
  if (message) return server.stdin.write(JSON.stringify(message) + "\\n");
  // Claude Code gives a program and its arguments, the others a line for the shell. On Windows that
  // is PowerShell, for which Codex has a line of its own.
  const command = windows ? (hook.commandWindows ?? hook.command) : hook.command;
  const run = hook.args
    ? spawn(hook.command, hook.args, { windowsHide: true })
    : windows
      ? spawn(windows + "\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true })
      : spawn(command, { shell: true });
  const out = { stdout: "", stderr: "" };
  for (const name of ["stdout", "stderr"])
    run[name].setEncoding("utf8").on("data", (data) => (out[name] += data));
  run.on("close", (code) => say({ hook: { code, ...out } }));
  run.stdin.end(JSON.stringify(payload));
}).on("close", () => server.stdin.end());`;

/** An agent with the entries of Connect. */
function start(t, server, env, cwd) {
  const child = spawn(process.execPath, ["-e", PROCESS, JSON.stringify(server)], {
    cwd,
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  t.after(() => void child.kill());
  const send = (what) => child.stdin.write(JSON.stringify(what) + "\n");
  const agent = { changes: 0, wrong: [], tools: null };
  const answers = new Map();
  let hook;
  const request = (method, params = {}) =>
    new Promise((done) => {
      const id = answers.size + 1;
      answers.set(id, done);
      send({ server: { jsonrpc: "2.0", id, method, params } });
    });
  const list = async () => {
    const { result } = await request("tools/list");
    agent.tools = result.tools.map(({ name }) => name);
  };
  createInterface({ input: child.stdout }).on("line", (line) => {
    const said = JSON.parse(line);
    if (said.hook) return hook(said.hook);
    if (said.wrong ?? said.ended !== undefined) return agent.wrong.push(said.wrong ?? "it ended");
    const { id, method } = said.server;
    if (id !== undefined) return answers.get(id)(said.server);
    if (method !== "notifications/tools/list_changed") return;
    agent.changes += 1;
    void list();
  });
  return Object.assign(agent, {
    request,
    async begin(name) {
      const clientInfo = { name, version: "1.0.0" };
      const hello = { protocolVersion: "2025-11-25", capabilities: {}, clientInfo };
      const { result } = await request("initialize", hello);
      send({ server: { jsonrpc: "2.0", method: "notifications/initialized" } });
      await list();
      return result;
    },
    hook: (entry, payload) =>
      new Promise((done) => {
        hook = done;
        send({ hook: entry, payload });
      }),
  });
}

test("every line that Connect registers works, wherever the data folder is", async (t) => {
  const clean = cleanup(t);
  const base = clean.dir(scratch("connected 연결 "));
  // In the home folder: on Windows LEMON takes no other place (docs/remote.md, decision 1).
  const home = join(base, "집 home");
  const root = join(home, "data 자료", "lemonade");
  // As the window leaves it at each start (sections 3.1 and 5.6).
  const program = join(root, "bin", basename(binary));
  mkdirSync(dirname(program), { recursive: true, mode: 0o700 });
  copyFileSync(binary, program);
  writeFileSync(join(root, "app.json"), JSON.stringify({ v: 1, program: "lemonade-app" }));
  await appHost(t, { root, clean });
  const window = await attachWindow(t, root);
  const { dir, repo } = makeRepo();
  clean.dir(dir);

  const programs = join(base, "programs");
  mkdirSync(programs);
  for (const [name, out] of Object.entries(VERSIONS))
    standIn(programs, name, agentScript(name, { "--version": { out } }));
  // Without PATHEXT PowerShell takes a program for a document: it opens it and does not wait.
  const { SystemRoot, ComSpec, PATHEXT } = process.env;
  const env = { HOME: home, USERPROFILE: home, PATH: programs, SystemRoot, ComSpec, PATHEXT };
  const connect = createConnect({ root, texts: TEXTS, home, env, proc: null, usual: [] });
  const { failed } = await connect.connect(Object.keys(AGENTS));
  assert.deepEqual(failed, []);
  const text = (path) => readFileSync(join(home, ...path.split("/")), "utf8");
  const files = { text, json: (path) => JSON.parse(text(path)) };

  for (const [name, of] of Object.entries(AGENTS)) {
    await t.test(name, async (t) => {
      const agent = start(t, of.server(files), env, repo);
      const { serverInfo } = await agent.begin(name);
      assert.equal(serverInfo.name, "lemonade");
      assert.deepEqual([agent.tools, agent.wrong], [of.tools, []]);

      const [entry] = files.json(of.hooks).hooks[of.call];
      const payloads = JSON.parse(
        readFileSync(new URL(`./payloads/${name}.json`, import.meta.url), "utf8"),
      );
      const { payload } = payloads.find(({ event }) => event === of.call);
      const done = await agent.hook(entry.hooks?.[0] ?? entry, {
        ...payload,
        cwd: repo,
        ...(payload.workspace_roots && { workspace_roots: [repo] }),
        ...(payload.transcript_path && { transcript_path: join(home, `${name}.jsonl`) }),
      });
      assert.deepEqual([done.code, done.stderr], [0, ""]);

      const { calls, projects } = await window.client.rpc("app.state");
      const call = calls.find((one) => one.agent === name);
      assert.equal(projects.find(({ id }) => id === call?.project)?.root, repo);
      if (name === "claude-code") {
        await waitFor(() => agent.tools.length > 0, { label: "the tools" });
        assert.deepEqual([agent.changes, agent.tools], [1, [...SIX, ...READING]]);
        const { additionalContext } = JSON.parse(done.stdout).hookSpecificOutput;
        assert.match(additionalContext, /^The LEMON window is open and shows this conversation/);
        assert.doesNotMatch(additionalContext, /did not switch on/, "it can report with the tools");
        const { result } = await agent.request("tools/call", { name: "get_plan", arguments: {} });
        assert.match(result.content[0].text, /no plan yet/);
      }
      assert.deepEqual(agent.wrong, []);
    });
  }
});
