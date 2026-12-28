// The hooks as the agents start them on Windows (docs/desktop.md sections 4.4 to 4.6): the lines are
// those Connect writes, Claude Code runs a program with arguments, Codex and Cursor give one line to
// a shell. Every path has a space and Korean letters, and the program finds its data folder by itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { PAYLOADS, sent, standInHost } from "../app/stand-in-host.mjs";
import { place } from "../connect/support.mjs";
import { ONLY_WINDOWS, binary, ensureHost, runAlone } from "./support.mjs";

if (!ONLY_WINDOWS) ensureHost();

const TOOLS = ["claude-code", "codex", "cursor"];
const WHY = 'The person denied this and wrote in the LEMON window: "나중에 😀 – ü"';
const EVENTS = { "claude-code": "PermissionRequest", codex: "PermissionRequest" };
const request = (agent, more) => sent(agent, EVENTS[agent] ?? "beforeShellExecution", more);
const idOf = (payload) => payload.conversation_id ?? payload.session_id;
const denied = {
  "approval.request": { result: { approval: { id: "a-1" }, decided: null } },
  "approval.wait": {
    result: { decided: [{ approval: "a-1", decision: "deny", message: WHY }], leave: [] },
  },
};

/** A home folder whose agents are connected, with the program where Connect says it is. */
async function connected(t) {
  const at = place(t);
  for (const folder of [".claude", ".codex", ".cursor"])
    mkdirSync(at.at(folder), { recursive: true });
  const { failed } = await at.face().connect(TOOLS);
  assert.deepEqual(failed, []);
  mkdirSync(dirname(at.program), { recursive: true });
  copyFileSync(binary, at.program);
  // The window starts its host from this file before any agent starts a hook. The first start of a
  // new program takes a second: the virus scanner reads it.
  spawnSync(at.program, ["hook"], { windowsHide: true, stdio: "ignore" });
  const codex = at.json(at.at(".codex", "hooks.json")).hooks.PermissionRequest[0].hooks[0];
  return {
    ...at,
    root: at.root,
    claude: at.json(at.at(".claude", "settings.json")).hooks.PermissionRequest[0].hooks[0],
    codex,
    cursor: at.json(at.at(".cursor", "hooks.json")).hooks.beforeShellExecution[0],
    /** Makes the conversation of a payload one that called LEMON. */
    call(agent, payload) {
      const folder = join(at.root, "calls", agent);
      mkdirSync(folder, { recursive: true });
      const conversation = idOf(payload);
      const call = {
        v: 1,
        agent,
        conversation,
        cwd: payload.cwd ?? at.home,
        transcript: null,
        config: null,
        process: null,
        called: 1000,
        times: 1,
        by: "hook",
      };
      writeFileSync(join(folder, `${conversation}.json`), JSON.stringify(call));
    },
  };
}

/** Whether a program is on this computer: PowerShell 7 is not part of Windows. */
const has = (program) =>
  spawnSync("where.exe", ["/q", program], { windowsHide: true }).status === 0;
/** The shell of Claude Code, which comes with git: `<git>/bin/bash.exe`. */
const gitBash = () => {
  const said = spawnSync("git", ["--exec-path"], { windowsHide: true, encoding: "utf8" });
  // `<git>/mingw64/libexec/git-core`
  return resolve(said.stdout.trim(), "..", "..", "..", "bin", "bash.exe");
};
const powershell = (program) => (line) => [
  program,
  ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", line],
];
const cmd = (before) => (line) => ["cmd.exe", ["/d", "/s", "/c", `"${before}${line}"`], true];

/** Every way in which an agent starts the hook here: a name, the agent, the program and arguments. */
function ways({ claude, codex, cursor }) {
  const all = [
    ["Claude Code without a shell", "claude-code", [claude.command, claude.args]],
    ["Codex through cmd.exe", "codex", cmd("")(codex.command)],
    ["Codex through PowerShell", "codex", powershell("powershell.exe")(codex.commandWindows)],
    ["Cursor through PowerShell", "cursor", powershell("powershell.exe")(cursor.command)],
  ];
  // The code page of the console is the person's, and says nothing about these bytes.
  for (const page of [437, 949, 1252, 65001])
    all.push([
      `Codex through cmd.exe with code page ${page}`,
      "codex",
      cmd(`chcp ${page} >nul & `)(codex.command),
    ]);
  if (has("pwsh.exe"))
    all.push(
      ["Codex through PowerShell 7", "codex", powershell("pwsh.exe")(codex.commandWindows)],
      ["Cursor through PowerShell 7", "cursor", powershell("pwsh.exe")(cursor.command)],
    );
  return all;
}

/**
 * The agent: it starts each program of its list as its first line says it, and prints what came back.
 * Its children have no window, and share its console when it has one.
 */
const AGENT = `import { spawn } from "node:child_process";
import { once } from "node:events";
let text = "";
for await (const part of process.stdin.setEncoding("utf8")) text += part;
const done = [];
for (const { start: [program, args, verbatim = false], input } of JSON.parse(text)) {
  const child = spawn(program, args, { windowsHide: true, windowsVerbatimArguments: verbatim });
  const parts = { out: [], err: [] };
  child.stdout.on("data", (data) => parts.out.push(data));
  child.stderr.on("data", (data) => parts.err.push(data));
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  const [code] = await once(child, "close");
  const [out, err] = [parts.out, parts.err].map((all) => Buffer.concat(all).toString("base64"));
  done.push({ code, out, err });
}
process.stdout.write(JSON.stringify(done));
`;

/** Runs a list of them in one agent, without a console when it is `alone`. */
async function runAll(at, list, { alone, cwd = at.home }) {
  const file = join(at.base, "agent.mjs");
  writeFileSync(file, AGENT);
  const env = {
    LEMONADE_ROOT: undefined,
    // The data folder has to lie in the profile (docs/remote.md, decision 1).
    HOME: at.base,
    USERPROFILE: at.base,
    CODEX_HOME: undefined,
    CLAUDE_CONFIG_DIR: undefined,
  };
  const all = list.map(({ start, payload, text }) => ({
    start,
    input: text ?? JSON.stringify(payload),
  }));
  const options = { env, cwd, input: JSON.stringify(all), detached: alone };
  const agent = await runAlone(process.execPath, [file], options);
  assert.equal(agent.code, 0, agent.stderr);
  const done = JSON.parse(agent.stdout).map(({ code, out, err }) => ({
    code,
    out: Buffer.from(out, "base64"),
    err: Buffer.from(err, "base64").toString("utf8"),
  }));
  return { pid: agent.pid, done };
}

for (const alone of [false, true])
  test(
    `an answer reaches an agent with ${alone ? "no" : "a hidden"} console letter for letter`,
    { skip: ONLY_WINDOWS },
    async (t) => {
      const at = await connected(t);
      for (const agent of TOOLS) at.call(agent, request(agent));
      const host = await standInHost(t, at.root, denied);
      const command = 'echo "내 폴더 😀 ü" > "C:\\내 폴더\\a b.txt"';
      const list = ways(at).map(([name, agent, start]) => {
        const more = agent === "cursor" ? { command } : { tool_input: { command } };
        return {
          name,
          agent,
          start,
          payload: request(agent, { cwd: "C:\\내 폴더\\프로젝트", ...more }),
        };
      });
      const { pid, done } = await runAll(at, list, { alone });
      const asked = host.asked("approval.request");
      assert.equal(asked.length, list.length);
      for (const [i, { name, agent, payload }] of list.entries()) {
        const { code, out, err } = done[i];
        assert.deepEqual([code, err], [0, ""], name);
        const text = out.toString("utf8");
        assert.ok(Buffer.from(text, "utf8").equals(out), `${name}: it is UTF-8`);
        assert.equal(text[0], "{", `${name}: ${text.slice(0, 40)}`);
        const answer = JSON.parse(text);
        const why = answer.agent_message ?? answer.hookSpecificOutput?.decision.message;
        assert.equal(why, WHY, name);
        const { process: agentProcess, at: _began, ...params } = asked[i];
        assert.deepEqual(params, { agent, conversation: idOf(payload), payload }, name);
        assert.equal(agentProcess.pid, pid, `${name}: the agent, and not a shell`);
      }
    },
  );

test(
  "a hook of a conversation that did not call says nothing",
  { skip: ONLY_WINDOWS },
  async (t) => {
    const at = await connected(t);
    const list = ways(at).flatMap(([name, agent, start]) =>
      PAYLOADS[agent]
        .filter(({ event }) => event !== "UserPromptExpansion")
        .slice(0, 3)
        .map(({ event, payload }) => ({
          name: `${name}, ${event}`,
          start,
          payload: payload.prompt ? { ...payload, prompt: "내 폴더를 읽어 줘" } : payload,
        })),
    );
    const { done } = await runAll(at, list, { alone: false });
    for (const [i, { name }] of list.entries())
      assert.deepEqual(
        [done[i].code, done[i].out.toString("utf8"), done[i].err],
        [0, "", ""],
        name,
      );
  },
);

const PLAN = {
  title: "날짜를 읽는 '방법' 😀 – ü",
  features: [{ name: '내 폴더 $(x) `y` "z"', steps: [{ name: "'@ 다음 줄", size: 2 }] }],
};

test(
  "the plan reaches LEMON letter for letter from the shell of each agent",
  { skip: ONLY_WINDOWS },
  async (t) => {
    const at = await connected(t);
    copyFileSync(binary, join(dirname(at.program), "lemonade.exe"));
    const project = { id: "p-1", name: "work", folder: "C:\\work", missing: false };
    const host = await standInHost(t, at.root, {
      "call.open": { result: { project, window: true, plan: null } },
      "mcp.call": { result: { text: "The plan is in the window." } },
    });
    const { claude, codex } = at;
    const hooks = [
      { start: [claude.command, claude.args], payload: sent("claude-code", "UserPromptExpansion") },
      { start: cmd("")(codex.command), payload: sent("codex", "UserPromptSubmit") },
    ];
    const told = (await runAll(at, hooks, { alone: true })).done.map(
      ({ out }) => JSON.parse(out.toString("utf8")).hookSpecificOutput.additionalContext,
    );
    /** The command as the text names it to the agent. */
    const command = (text, before) => {
      const [line] = new RegExp(`${before}"[^"\`]+" plan get\\|set\\|report[^\`]+`).exec(text);
      return line.replace("get|set|report", "set");
    };
    const json = JSON.stringify(PLAN, null, 2);
    const [begin] = /\$OutputEncoding[^`]+@'/.exec(told[1]);
    const piped = `${begin}\n${json}\n'@ | ${command(told[1], "& ")}`;
    const list = [
      { name: "Codex in Windows PowerShell", start: powershell("powershell.exe")(piped) },
      {
        name: "Claude Code in Git Bash",
        start: [gitBash(), ["-c", `${command(told[0], "")} <<'JSON'\n${json}\nJSON`]],
      },
    ];
    if (has("pwsh.exe"))
      list.push({ name: "Codex in PowerShell 7", start: powershell("pwsh.exe")(piped) });
    const all = list.map((one) => ({ ...one, text: "" }));
    for (const alone of [false, true]) {
      const { done } = await runAll(at, all, { alone });
      const asked = host.asked("mcp.call").slice(-list.length);
      for (const [i, { name }] of list.entries()) {
        assert.deepEqual([done[i].code, done[i].err], [0, ""], name);
        assert.deepEqual(asked[i].arguments, PLAN, name);
      }
    }
  },
);
