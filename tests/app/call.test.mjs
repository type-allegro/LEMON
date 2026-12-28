// The hook of a call, `lemonade open` and the start of the window's program (docs/desktop.md chapter
// 5), with a host that plays a script. Synthetic data only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { PAYLOADS, sent, standInHost } from "./stand-in-host.mjs";
import {
  binary,
  cleanup,
  ensureHost,
  git,
  lemonadeOf,
  makeRepo,
  scratch,
  startHook,
  waitFor,
} from "./support.mjs";

ensureHost();

const LINUX = process.platform === "linux";
const UNIX = process.platform !== "win32";
const AGENTS = ["claude-code", "codex", "cursor"];
const CALLS = { "claude-code": "UserPromptExpansion", codex: "UserPromptSubmit" };
const CLAUDE = PAYLOADS["claude-code"][0].payload.session_id;
const CODEX = PAYLOADS.codex[0].payload.session_id;
const CURSOR = PAYLOADS.cursor[0].payload.conversation_id;
const text = (name) =>
  readFileSync(new URL("../../texts/" + name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const GUIDE = text("guide.md");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Folders of their own for one test, with spaces and Korean letters in every path. */
function desk(t) {
  const clean = cleanup(t);
  const base = join(realpathSync(clean.dir(scratch("call"))), "자리 a b");
  const at = {
    clean,
    base,
    // In the home folder: on Windows LEMON takes no other place (docs/remote.md, decision 1).
    root: join(base, "home 집", "data 데이터"),
    home: join(base, "home 집"),
    // There too: the search for a repository ends at the home folder, wherever the tests are.
    cwd: join(base, "home 집", "work 작업"),
  };
  for (const folder of [at.home, at.cwd]) mkdirSync(folder, { recursive: true });
  at.env = {
    HOME: at.home,
    USERPROFILE: at.home,
    CODEX_HOME: undefined,
    CLAUDE_CONFIG_DIR: undefined,
    DISPLAY: ":99",
    WAYLAND_DISPLAY: undefined,
    SSH_CONNECTION: undefined,
    SSH_CLIENT: undefined,
    SSH_TTY: undefined,
  };
  at.start = (agent, payload, env) => {
    const hook = startHook(at.root, agent, payload, { env: { ...at.env, ...env } });
    // A letter of several bytes can come in two pieces.
    hook.child.stdout.setEncoding("utf8");
    return hook;
  };
  at.hook = (...args) => at.start(...args).done;
  at.call = (agent, conversation) => json(join(at.root, "calls", agent, conversation + ".json"));
  return at;
}

const calling = (agent, change) => sent(agent, CALLS[agent] ?? "beforeSubmitPrompt", change);
/** What the hook gives the agent, whatever the event is called. */
const given = (done) => done.json?.hookSpecificOutput?.additionalContext ?? null;

const PROJECT = { id: "p-1", name: "work", folder: "/work/cli", missing: false };
const step = (id, over = {}) => ({
  id,
  feature: "f1",
  name: "Step " + id,
  size: 2,
  after: [],
  state: "todo",
  now: null,
  share: null,
  tasks: [],
  owners: [],
  started: null,
  ended: null,
  order: 1,
  by: { kind: "claim", conversation: null, at: 1 },
  reason: null,
  part: 0,
  ...over,
});
const plan = (steps, over = {}) => ({
  id: "plan-1",
  workspace: "p-1",
  number: 1,
  title: "A tool that reads dates",
  state: "active",
  from: "reported",
  features: [{ id: "f1", name: "Dates", after: [], order: 1, percent: 40 }],
  steps,
  percent: { value: 40, done: 2, total: 5, estimate: false, was: null },
  created: 1,
  updated: 1,
  seq: 1,
  ...over,
});
const opened = (over = {}) => ({ result: { project: PROJECT, window: true, plan: null, ...over } });

/** Does what the MCP server of a called conversation does: `.ready` beside the live file. */
function switchToolsOn(t, at) {
  const folder = join(at.root, "calls", "live");
  const timer = setInterval(() => {
    for (const name of existsSync(folder) ? readdirSync(folder) : [])
      if (name.endsWith(".json")) writeFileSync(join(folder, name.replace(".json", ".ready")), "1");
  }, 5);
  t.after(() => clearInterval(timer));
}

/** The program in the place of the window: it writes down how it was started, one line per start. */
function placeApp(at, { stay = 600, code = 0 } = {}) {
  const file = join(at.base, "app 앱.mjs");
  const out = join(at.base, "started.jsonl");
  writeFileSync(
    file,
    `import { appendFileSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
const files = [];
if (process.platform === "linux")
  for (const fd of readdirSync("/proc/self/fd"))
    try { files.push([Number(fd), readlinkSync("/proc/self/fd/" + fd)]); } catch {}
const stat = process.platform === "linux" ? readFileSync("/proc/self/stat", "utf8") : ") S 0 0 0";
const session = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[3]);
appendFileSync(${JSON.stringify(out)}, JSON.stringify({
  args: process.argv.slice(2), env: process.env, cwd: process.cwd(), pid: process.pid, session, files,
}) + "\\n");
setTimeout(() => process.exit(${code}), ${stay});
`,
  );
  mkdirSync(at.root, { recursive: true, mode: 0o700 });
  const app = { v: 1, program: process.execPath, args: [file, "--quiet"], version: "0.0.0", at: 1 };
  writeFileSync(join(at.root, "app.json"), JSON.stringify(app));
  at.starts = () =>
    existsSync(out)
      ? readFileSync(out, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];
  return app;
}

const LINES = {
  gone: "The LEMON app is not installed any more, so no window opened. The person can install it again. The task goes on as usual.",
  screen:
    "This session has no screen, so the LEMON window cannot open here. The task goes on as usual.",
};
const failed = /^The LEMON window could not be started: [^\n]{4,80}\. The task goes on as usual\.$/;

// ---- the call ----------------------------------------------------------------------------------

test("a call writes its files, tells the host and gives the agent the text", async (t) => {
  for (const agent of AGENTS) {
    const at = desk(t);
    const steps = [
      step("read-dates", { state: "done", size: 3 }),
      step("export", { state: "doing", owners: ["codex/c-900000000"] }),
    ];
    const host = await standInHost(t, at.root, { "call.open": opened({ plan: plan(steps) }) });
    switchToolsOn(t, at);
    const before = Date.now();
    const done = await at.hook(agent, calling(agent, { cwd: at.cwd, workspace_roots: [at.cwd] }), {
      CLAUDE_CONFIG_DIR: join(at.home, "claude 2"),
      CODEX_HOME: join(at.home, "codex 2"),
    });
    assert.equal(done.code, 0);
    assert.equal(done.stderr, "");

    const conversation = { "claude-code": CLAUDE, codex: CODEX, cursor: CURSOR }[agent];
    const call = at.call(agent, conversation);
    const { process: agentProcess, called, ...rest } = call;
    assert.deepEqual(rest, {
      v: 1,
      agent,
      conversation,
      cwd: at.cwd,
      transcript: calling(agent).transcript_path,
      config:
        { "claude-code": join(at.home, "claude 2"), codex: join(at.home, "codex 2") }[agent] ??
        null,
      times: 1,
      by: "hook",
    });
    assert.ok(called >= before && called <= Date.now());
    assert.equal(agentProcess.pid, process.pid, "the process that started the hook");
    assert.deepEqual(
      json(join(at.root, "calls", "live", `${agentProcess.pid}-${agentProcess.start}.json`)),
      { v: 1, agent, conversation },
    );
    assert.deepEqual(host.asked("call.open"), [{ call }]);
    assert.equal(host.heard.filter((h) => h.event === "open").length, 1, "one connection");

    if (agent === "cursor") {
      assert.deepEqual(done.json, { continue: true });
      continue;
    }
    assert.equal(done.json.hookSpecificOutput.hookEventName, CALLS[agent]);
    const words = given(done);
    assert.match(words.split("\n")[0], /^The LEMON window is open and shows this conversation/);
    assert.ok(words.includes(GUIDE.trim()), "the guide is whole");
    assert.match(words, /MCP server `lemonade`/);
    assert.match(words, /A tool that reads dates/);
    assert.match(words, /^ {2}read-dates \[3\] done: Step read-dates$/m);
    assert.match(words, /^ {2}export \[2\] doing by codex\/c-900000: Step export$/m);
    const command = `${lemonadeOf(at.root, agent)} plan`;
    assert.equal(
      words.includes(command),
      agent === "codex",
      "Codex cannot be known, so it gets both",
    );
    if (agent === "codex") assert.ok(words.includes(`--conversation codex/${CODEX}`));
  }
});

test("a second call counts, and keeps what the first one knew", async (t) => {
  const at = desk(t);
  await standInHost(t, at.root, { "call.open": opened() });
  switchToolsOn(t, at);
  await at.hook("claude-code", calling("claude-code"));
  const first = at.call("claude-code", CLAUDE);
  await at.hook("claude-code", calling("claude-code", { transcript_path: undefined }));
  const second = at.call("claude-code", CLAUDE);
  assert.equal(second.times, 2);
  assert.ok(second.called >= first.called);
  assert.equal(second.transcript, first.transcript);
});

test("the words that call, in every place and form, and those that only look like it", async (t) => {
  const at = desk(t);
  const host = await standInHost(t, at.root, { "call.open": opened() });
  const claude = (name, args) => calling("claude-code", { command_name: name, command_args: args });
  const codex = (prompt) => calling("codex", { prompt });
  const cursor = (prompt) => calling("cursor", { prompt });
  const cases = [
    ["claude-code", claude("lemon", "app"), true],
    ["claude-code", claude("lemon", "APP read the dates"), true],
    ["claude-code", claude("lemon", "  App\nread the dates"), true],
    ["claude-code", claude("lemon", "vscode"), false],
    ["claude-code", claude("lemon", "apple"), false],
    ["claude-code", claude("lemon", "open the app"), false],
    ["claude-code", claude("lemonade", "app"), false],
    ["claude-code", claude("other:lemon", "app"), false],
    ["codex", codex("$lemon app"), true],
    ["codex", codex("$lemon App 날짜를 읽어줘"), true],
    ["codex", codex("Read the dates.\n\n$lemon app\nThen stop."), true],
    ["codex", codex("[$lemon](/home/a b/.codex/skills/lemon/SKILL.md) app go"), true],
    ["codex", codex("first [$lemon](skills/(x)/lemon/SKILL.md)  app"), true],
    ["codex", codex("$lemon vscode, then $lemon app"), true],
    ["codex", codex("$lemonade app"), false],
    ["codex", codex("[$lemonade](x) app"), false],
    ["codex", codex("costs$lemon app"), false],
    ["codex", codex("`$lemon app` is a command"), false],
    ["codex", codex("$lemon vscode"), false],
    ["codex", codex("$lemon application"), false],
    ["codex", codex("/lemon app"), false],
    ["cursor", cursor("/lemon app"), true],
    ["cursor", cursor("please /lemon APP and go on"), true],
    ["cursor", cursor("/lemonapp"), false],
    ["cursor", cursor("src/lemon app"), false],
    ["cursor", cursor("/lemon/app"), false],
    ["cursor", cursor("/lemon"), false],
  ];
  for (const [agent, payload, calls] of cases) {
    const what = JSON.stringify(
      payload.prompt && agent !== "claude-code" ? payload.prompt : payload.command_args,
    );
    const before = host.asked("call.open").length;
    rmSync(join(at.root, "calls"), { recursive: true, force: true });
    const done = await at.hook(agent, payload);
    assert.equal(done.code, 0, what);
    assert.equal(host.asked("call.open").length - before, calls ? 1 : 0, `${agent} ${what}`);
    assert.equal(existsSync(join(at.root, "calls")), calls, `${agent} ${what}`);
    if (!calls) assert.equal(done.stdout, "", what);
  }
});

test("the word alone calls only where the skill is a text of the app", async (t) => {
  for (const agent of AGENTS) {
    const at = desk(t);
    const host = await standInHost(t, at.root, { "call.open": opened() });
    const folder = { "claude-code": ".claude", codex: ".codex", cursor: ".cursor" }[agent];
    const skill = join(at.home, folder, "skills", "lemon", "SKILL.md");
    const alone =
      agent === "claude-code"
        ? calling(agent, { command_args: "" })
        : calling(agent, { prompt: agent === "codex" ? "$lemon" : "/lemon" });
    const ours =
      agent === "cursor"
        ? text("skill-cursor.md").replace("{guide}", () => GUIDE)
        : text("skill.md");
    await at.hook(agent, alone);
    assert.equal(host.asked("call.open").length, 0, "no skill file");
    mkdirSync(dirname(skill), { recursive: true });
    writeFileSync(skill, ours + "\n");
    await at.hook(agent, alone);
    assert.equal(host.asked("call.open").length, 0, "the skill of somebody else");
    writeFileSync(skill, ours);
    await at.hook(agent, alone);
    assert.equal(host.asked("call.open").length, 1, "the skill of the app");
  }
});

test("the text stays below 10,000 characters, for Codex bytes, whatever the plan is", async (t) => {
  const at = desk(t);
  const steps = Array.from({ length: 400 }, (_, i) =>
    step("step-" + i, { name: "가나다 🙂 ".repeat(40) }),
  );
  await standInHost(t, at.root, { "call.open": opened({ plan: plan(steps) }) });
  for (const agent of ["claude-code", "codex"]) {
    const words = given(await at.hook(agent, calling(agent)));
    const length = agent === "codex" ? Buffer.byteLength(words) : words.length;
    assert.ok(length <= 10_000, `${agent}: ${length}`);
    assert.ok(length > 8_000, `${agent} uses the room: ${length}`);
    assert.ok(words.includes(GUIDE.trim()));
    assert.match(words, /^ {2}step-0 \[2\] todo: 가나다/m);
    assert.match(words, /Not shown: [0-9]+ steps/);
  }
});

test("tools that do not switch on are said in one line with the command", async (t) => {
  const at = desk(t);
  await standInHost(t, at.root, { "call.open": opened() });
  const done = await at.hook("claude-code", calling("claude-code"));
  const command = `${lemonadeOf(at.root, "claude-code")} plan get|set|report --conversation claude-code/${CLAUDE}`;
  assert.ok(given(done).includes(command), given(done));
  assert.ok(done.ms > 480 && done.ms < 1500, `it waits 500 ms for the tools: ${done.ms}`);
});

test("a payload with unknown members, one of 5 MB and one that is cut off", async (t) => {
  const at = desk(t);
  const host = await standInHost(t, at.root, { "call.open": opened() });
  const more = { command_args: "app", later: { member: [1, { deep: null }] } };
  assert.ok(given(await at.hook("claude-code", calling("claude-code", more))));
  const long = calling("codex", { prompt: "$lemon app " + "가".repeat(1_700_000) });
  assert.ok(given(await at.hook("codex", long)));
  assert.equal(host.asked("call.open").length, 2);
  const cut = JSON.stringify(calling("codex")).slice(0, -40);
  for (const raw of [cut, "", "null", "[]", "{", "$lemon app"]) {
    const done = await at.hook("codex", raw);
    assert.deepEqual([done.code, done.stdout], [0, ""], raw.slice(0, 20));
  }
  assert.equal(host.asked("call.open").length, 2);
});

// ---- the start of the app ----------------------------------------------------------------------

/** One name of every kind an agent passes on and the app must not get (5.6). */
const DIRTY = {
  ELECTRON_RUN_AS_NODE: "1",
  NODE_OPTIONS: "--no-warnings",
  NODE_ENV: "test",
  npm_config_cache: "/x",
  VSCODE_PID: "1",
  CURSOR_TRACE_ID: "1",
  CLAUDECODE: "1",
  CLAUDE_CODE_MESSAGING_TOKEN: "synthetic",
  CODEX_SANDBOX: "1",
  ORCA_TERMINAL: "1",
  LEMON_ROOT: "/the/extension",
  AI_AGENT: "1",
  APPIMAGE: "/x.AppImage",
  APPDIR: "/x",
  SNAP: "/snap/x",
  SNAP_NAME: "x",
  LD_LIBRARY_PATH: "/x",
  LD_PRELOAD: "",
  GIT_ASKPASS: "/x",
  GIT_EDITOR: "true",
  GIT_TERMINAL_PROMPT: "0",
  XDG_ACTIVATION_TOKEN: "x",
  DESKTOP_STARTUP_ID: "x",
};

test("without a window the app starts with the call, detached and with a clean environment", async (t) => {
  const at = desk(t);
  placeApp(at);
  switchToolsOn(t, at);
  mkdirSync(join(at.home, ".claude"));
  const marker = join(at.base, "a file the agent has open");
  writeFileSync(marker, "x");
  const open = openSync(marker, "r");
  const started = performance.now();
  const child = spawn(binary, ["hook", "claude-code"], {
    cwd: at.cwd,
    stdio: ["pipe", "pipe", "pipe", open],
    env: {
      ...process.env,
      ...at.env,
      ...DIRTY,
      LEMONADE_ROOT: at.root,
      LEMONADE_TEST: "stays",
      KEPT: "값",
    },
  });
  let out = "";
  child.stdout.on("data", (data) => (out += data));
  child.stdin.end(JSON.stringify(calling("claude-code")));
  const [code] = await once(child, "close");
  const ms = performance.now() - started;
  assert.equal(code, 0);
  assert.ok(ms < 1000, `the hook waited ${ms} ms for a program that runs 600 ms`);
  assert.ok(JSON.parse(out).hookSpecificOutput.additionalContext.includes(GUIDE.trim()));

  await waitFor(() => at.starts().length, { label: "the program" });
  const [start] = at.starts();
  const { called } = at.call("claude-code", CLAUDE);
  assert.deepEqual(start.args, ["--quiet", "--call", `claude-code/${CLAUDE}@${called}`]);
  assert.equal(realpathSync(start.cwd), realpathSync(at.home));
  for (const name of Object.keys(DIRTY)) assert.equal(start.env[name], undefined, name);
  assert.equal(start.env.LEMONADE_TEST, "stays");
  assert.equal(start.env.LEMONADE_ROOT, at.root);
  assert.equal(start.env.KEPT, "값");
  assert.equal(start.env.DISPLAY, ":99");
  // On Windows it may be written `Path`, as PowerShell has it.
  const path = Object.keys(start.env).find((name) => name.toUpperCase() === "PATH");
  assert.equal(start.env[path], process.env.PATH);
  if (LINUX) {
    assert.equal(start.session, start.pid, "a session of its own");
    for (const [fd, target] of start.files) {
      if (fd <= 2) assert.equal(target, "/dev/null", `file ${fd}`);
      assert.notEqual(target, marker, "no inherited file");
    }
  }
});

test("a host without a window leads to a start, and a window that is open to none", async (t) => {
  const at = desk(t);
  placeApp(at);
  switchToolsOn(t, at);
  const closed = await standInHost(t, at.root, {
    "call.open": [opened({ window: false, plan: plan([step("read-dates")]) }), opened()],
  });
  const first = await at.hook("claude-code", calling("claude-code"));
  await waitFor(() => at.starts().length === 1, { label: "the program" });
  assert.match(given(first), /^ {2}read-dates \[/m, "the host answered with the plan all the same");
  // A window that is open counts, also from a session without a screen.
  const second = await at.hook("claude-code", calling("claude-code"), { DISPLAY: undefined });
  assert.ok(given(second).includes(GUIDE.trim()));
  assert.equal(closed.asked("call.open").length, 2);
  assert.equal(at.starts().length, 1);
});

test("the three cases without a window give their one line and nothing else", async (t) => {
  for (const agent of ["claude-code", "codex"]) {
    const at = desk(t);
    const say = async (env) => given(await at.hook(agent, calling(agent), env));
    assert.equal(await say(), LINES.gone, "no app.json");
    const app = placeApp(at);
    const place = (change) =>
      writeFileSync(join(at.root, "app.json"), JSON.stringify({ ...app, ...change }));
    place({ program: join(at.base, "gone") });
    assert.equal(await say(), LINES.gone);
    place({});
    if (LINUX) {
      assert.equal(await say({ DISPLAY: undefined }), LINES.screen);
      assert.equal(await say({ DISPLAY: "" }), LINES.screen);
    }
    assert.equal(at.starts().length, 0);
    placeApp(at, { stay: 0, code: 3 });
    assert.match(await say(), failed);
    const plain = join(at.base, UNIX ? "no program" : "no program.exe");
    writeFileSync(plain, "x");
    place({ program: plain });
    assert.match(await say(), failed);
    chmodSync(plain, 0o755);
    // The begin of a program, and no more of it.
    writeFileSync(plain, UNIX ? Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0]) : "MZ\0\0");
    assert.match(await say(), failed);
    writeFileSync(join(at.root, "app.json"), "{");
    assert.match(await say(), failed);
    // Whatever happened, the conversation is a called one from now on.
    assert.ok(at.call(agent, agent === "codex" ? CODEX : CLAUDE).times >= 5);
  }
  const at = desk(t);
  assert.deepEqual((await at.hook("cursor", calling("cursor"))).json, { continue: true });
});

test("two calls at the same moment, and two while the app starts", async (t) => {
  const at = desk(t);
  placeApp(at);
  switchToolsOn(t, at);
  const both = await Promise.all([
    at.hook("claude-code", calling("claude-code")),
    at.hook("claude-code", calling("claude-code")),
    at.hook("codex", calling("codex")),
  ]);
  for (const done of both) assert.ok(given(done).includes(GUIDE.trim()));
  assert.ok(at.call("claude-code", CLAUDE).times >= 1);
  assert.equal(at.call("codex", CODEX).times, 1);
  await waitFor(() => at.starts().length === 3, { label: "every call to reach the program" });
  const named = at.starts().map((start) => start.args.at(-1).split("@")[0]);
  assert.deepEqual(named.sort(), [
    "claude-code/" + CLAUDE,
    "claude-code/" + CLAUDE,
    "codex/" + CODEX,
  ]);
  for (const agent of ["claude-code", "codex", "live"])
    for (const name of readdirSync(join(at.root, "calls", agent)))
      assert.doesNotMatch(name, /tmp/, "no temporary file stays");
});

// ---- a host that does not answer ---------------------------------------------------------------

test("a host that is stopped, silent, dying or talking nonsense never holds a call up", async (t) => {
  const cases = {
    "stopped before": { stop: true, most: 500 },
    deaf: { script: { deaf: true }, most: 500 },
    "silent after hello": { script: { "call.open": { never: true } }, most: 1000 },
    "gone after hello": { script: { "call.open": { close: true } }, most: 500 },
    "too late": { script: { "call.open": { ...opened(), after: 2000 } }, most: 1000 },
    nonsense: { script: { "call.open": { raw: "{}" } }, most: 500 },
    "no JSON": { script: { "call.open": { raw: "Good morning" } }, most: 500 },
    "no frame": { script: { "call.open": { garbage: 40_000 } }, most: 500 },
    "no hello": { script: { hello: { raw: "[1]" } }, most: 500 },
    refused: { script: {}, most: 500 },
  };
  for (const [name, { stop, script = {}, most }] of Object.entries(cases)) {
    const at = desk(t);
    placeApp(at);
    switchToolsOn(t, at);
    const host = await standInHost(t, at.root, script);
    if (stop) await host.pause();
    const done = await at.hook("claude-code", calling("claude-code"));
    assert.ok(given(done).includes(GUIDE.trim()), name);
    // 400 ms more than the contract, for a busy computer.
    assert.ok(done.ms < most + 400, `${name}: ${done.ms} ms`);
    await waitFor(() => at.starts().length === 1, { label: name });
    await host.kill();
  }
});

// ---- the rule of Cursor ------------------------------------------------------------------------

const RULE = ".cursor/rules/lemonade.mdc";
const ruleText = text("rule-cursor.mdc").replace("{guide}", () => GUIDE);
const noteOf = (at, rule) =>
  join(at.root, "connect", "cursor", "rules", sha(rule).slice(0, 16) + ".json");

test("the first call of Cursor writes the rule, its line for git and a note of both", async (t) => {
  const at = desk(t);
  await standInHost(t, at.root, { "call.open": opened() });
  const { repo, worktree } = makeRepo();
  t.after(() => rmSync(dirname(repo), { recursive: true, force: true }));
  const exclude = join(repo, ".git", "info", "exclude");
  writeFileSync(exclude, "*.log");
  const say = (folder) => at.hook("cursor", calling("cursor", { workspace_roots: [folder] }));
  await say(repo);
  const rule = join(repo, RULE);
  assert.equal(readFileSync(rule, "utf8"), ruleText);
  assert.equal(readFileSync(exclude, "utf8"), `*.log\n/${RULE}\n`);
  assert.equal(git(repo, "status", "--porcelain"), "");
  // `was`: the last line of the exclude file had no end.
  const note = { path: rule, sha256: sha(ruleText), exclude, line: "/" + RULE, was: "open" };
  assert.deepEqual(json(noteOf(at, rule)), note);

  await say(repo);
  assert.equal(readFileSync(exclude, "utf8"), `*.log\n/${RULE}\n`, "a second call changes nothing");
  assert.deepEqual(json(noteOf(at, rule)), note);

  // An older text of the app is replaced, and the line stays the app's.
  writeFileSync(rule, "an older text");
  writeFileSync(noteOf(at, rule), JSON.stringify({ ...note, sha256: sha("an older text") }));
  await say(repo);
  assert.equal(readFileSync(rule, "utf8"), ruleText);
  assert.deepEqual(json(noteOf(at, rule)), note);

  // What somebody changed is theirs.
  writeFileSync(rule, ruleText + "mine");
  await say(repo);
  assert.equal(readFileSync(rule, "utf8"), ruleText + "mine");
  assert.deepEqual(json(noteOf(at, rule)), note);

  // A worktree has its rule; git reads the exclude file of the main checkout there, where the line is.
  const other = worktree();
  await say(other);
  assert.equal(readFileSync(join(other, RULE), "utf8"), ruleText);
  assert.equal(git(other, "status", "--porcelain"), "");
  assert.deepEqual(
    json(noteOf(at, join(other, RULE))),
    { path: join(other, RULE), sha256: sha(ruleText), exclude, line: null },
    "a line that was there is not this rule's",
  );
});

test("a folder without git, one inside a repository, and a rule that is not the app's", async (t) => {
  const at = desk(t);
  await standInHost(t, at.root, { "call.open": opened() });
  const say = (folder) => at.hook("cursor", calling("cursor", { workspace_roots: [folder] }));
  await say(at.cwd);
  assert.equal(readFileSync(join(at.cwd, RULE), "utf8"), ruleText);
  assert.deepEqual(json(noteOf(at, join(at.cwd, RULE))), {
    path: join(at.cwd, RULE),
    sha256: sha(ruleText),
    exclude: null,
    line: null,
  });

  const { repo } = makeRepo({ "a [1] 가/x.txt": "x\n" });
  t.after(() => rmSync(dirname(repo), { recursive: true, force: true }));
  await say(join(repo, "a [1] 가"));
  assert.equal(git(repo, "status", "--porcelain"), "", "the line fits a folder with signs of git");

  const foreign = join(at.home, "foreign");
  mkdirSync(join(foreign, ".cursor", "rules"), { recursive: true });
  writeFileSync(join(foreign, RULE), "theirs");
  await say(foreign);
  assert.equal(readFileSync(join(foreign, RULE), "utf8"), "theirs");
  assert.equal(existsSync(noteOf(at, join(foreign, RULE))), false);
  await Promise.all([
    at.hook("claude-code", calling("claude-code", { cwd: at.base })),
    at.hook("codex", calling("codex", { cwd: at.base })),
  ]);
  assert.equal(existsSync(join(at.base, ".cursor")), false, "only Cursor needs it");
});

test("two first calls of Cursor at the same moment write one rule and one line", async (t) => {
  const at = desk(t);
  await standInHost(t, at.root, { "call.open": opened() });
  const { repo } = makeRepo();
  t.after(() => rmSync(dirname(repo), { recursive: true, force: true }));
  const payload = calling("cursor", { workspace_roots: [repo] });
  await Promise.all(Array.from({ length: 6 }, () => at.hook("cursor", payload)));
  const lines = readFileSync(join(repo, ".git", "info", "exclude"), "utf8").split("\n");
  assert.equal(lines.filter((line) => line === "/" + RULE).length, 1);
  assert.equal(json(noteOf(at, join(repo, RULE))).line, "/" + RULE);
  assert.deepEqual(readdirSync(join(repo, ".cursor", "rules")), ["lemonade.mdc"]);
});

// ---- lemonade open -------------------------------------------------------------------------------

/** The `lemonade` command: the host under its other name, started by `by` (else by this test). */
async function lemonade(at, args, { env, cwd } = {}) {
  const command = join(at.base, UNIX ? "lemonade" : "lemonade.exe");
  if (!existsSync(command)) copyFileSync(binary, command);
  const child = spawn(command, ["open", "--root", at.root, ...args], {
    cwd: cwd ?? at.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...at.env, ...env },
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (data) => (out += data));
  child.stderr.on("data", (data) => (err += data));
  const [code] = await once(child, "close");
  return { code, out, err };
}

test("lemonade open does what the hook does and prints its text, with the forms of the command", async (t) => {
  const at = desk(t);
  const host = await standInHost(t, at.root, {
    "call.open": opened({ plan: plan([step("read-dates")]) }),
  });
  const hook = given(await at.hook("codex", calling("codex", { cwd: at.cwd })));
  const args = ["--session", CODEX, "--agent", "codex", "--transcript", "/x/rollout.jsonl"];
  const open = await lemonade(at, args);
  assert.equal(open.code, 0, open.err);
  // A hook of Codex comes with LEMON's tools. A call without one proves neither, so the command that
  // does the same stands there with its JSON.
  const tools = hook.indexOf(" Only where they are missing, a command does the same");
  const shown = hook.indexOf('\n\nPlan "');
  assert.ok(tools > 0 && shown > tools, hook);
  assert.ok(open.out.startsWith(hook.slice(0, tools) + " Where they are missing, this command"));
  assert.match(open.out, /`plan set` takes this form.+`plan report` takes this one/s);
  assert.ok(open.out.endsWith(hook.slice(shown) + "\n"), open.out);
  const { call } = host.asked("call.open")[1];
  assert.equal(call.process, null, "no agent is above this test");
  assert.deepEqual(
    [call.cwd, call.transcript, call.times, call.by],
    [at.cwd, "/x/rollout.jsonl", 2, "command"],
  );
  const line = await lemonade(at, [...args, "--json"]);
  assert.deepEqual(JSON.parse(line.out), {
    window: true,
    project: PROJECT,
    text: open.out.slice(0, -1),
  });
});

test("lemonade open finds the agent by the conversation's file, and refuses what it cannot", async (t) => {
  const at = desk(t);
  const host = await standInHost(t, at.root, { "call.open": opened() });
  const slug = at.cwd.replace(/[^A-Za-z0-9]/g, "-");
  const places = {
    "claude-code": join(at.home, ".claude/projects", slug, "c-1.jsonl"),
    codex: join(at.home, ".codex/sessions/2026/01/02/rollout-2026-01-02T03-04-05-c-2.jsonl"),
    cursor: join(
      at.home,
      ".cursor/projects",
      slug.replace(/^-+/, ""),
      "agent-transcripts/c-3/c-3.jsonl",
    ),
  };
  for (const [i, agent] of AGENTS.entries()) {
    mkdirSync(dirname(places[agent]), { recursive: true });
    writeFileSync(places[agent], "{}\n");
    const done = await lemonade(at, ["--session", "c-" + (i + 1)]);
    assert.equal(done.code, 0, done.err);
    const { call } = host.asked("call.open").at(-1);
    assert.deepEqual([call.agent, call.transcript], [agent, places[agent]]);
  }
  const unknown = await lemonade(at, ["--session", "c-9"]);
  assert.deepEqual([unknown.code, unknown.out], [1, ""]);
  assert.match(unknown.err, /--agent/);
  for (const args of [
    ["--session", "../x"],
    ["--session", "c-1", "--agent", "vim"],
    ["--agent", "codex"],
  ]) {
    const refused = await lemonade(at, args);
    assert.deepEqual([refused.code, refused.out], [2, ""], args.join(" "));
  }
  assert.equal(host.asked("call.open").length, 3);
});

test("lemonade open without a conversation opens the window", async (t) => {
  const at = desk(t);
  const none = await lemonade(at, []);
  assert.equal(none.code, 1);
  assert.match(none.err, /not installed any more/);
  placeApp(at);
  const done = await lemonade(at, ["--json"]);
  assert.equal(done.code, 0, done.err);
  assert.equal(JSON.parse(done.out).window, true);
  await waitFor(() => at.starts().length === 1, { label: "the program" });
  assert.deepEqual(at.starts()[0].args, ["--quiet"]);
  assert.equal(at.starts()[0].env.LEMONADE_ROOT, at.root);
  assert.equal(existsSync(join(at.root, "calls")), false, "nothing was called");
});

test(
  "the process of a call from the command is the agent above it",
  { skip: LINUX || !UNIX ? false : "tried on Linux and Windows only" },
  async (t) => {
    const at = desk(t);
    const host = await standInHost(t, at.root, { "call.open": opened() });
    await lemonade(at, ["--session", "c-0", "--agent", "codex"]);
    // An agent by its name, with a shell between it and the command as agents run them.
    const agent = join(at.base, !UNIX ? "codex.exe" : "codex");
    copyFileSync(!UNIX ? process.execPath : "/bin/sh", agent);
    chmodSync(agent, 0o755);
    const quote = !UNIX ? '"' : "'";
    const quoted = (word) => quote + word + quote;
    const program = quoted(join(at.base, !UNIX ? "lemonade.exe" : "lemonade"));
    const command = `${program} open --root ${quoted(at.root)} --session c-1 --agent codex`;
    const hidden = JSON.stringify({ stdio: "ignore", windowsHide: true });
    const run = `require("node:child_process").execSync(${JSON.stringify(command)}, ${hidden})`;
    const args = !UNIX ? ["-e", run] : ["-c", `sh -c "${command}; true"; true`];
    const child = spawn(agent, args, {
      env: { ...process.env, ...at.env },
      cwd: at.cwd,
      stdio: "ignore",
      windowsHide: true,
    });
    await once(child, "exit");
    const { call } = host.asked("call.open").at(-1);
    assert.equal(call.conversation, "c-1");
    assert.equal(call.process.pid, child.pid);
    if (LINUX) assert.equal(readlinkSync(`/proc/${process.pid}/exe`).includes("codex"), false);
  },
);

// ---- times ---------------------------------------------------------------------------------------

test("a call takes at most 1 s with a window and 0.5 s without one", async (t) => {
  const times = async (name, count, run) => {
    const all = [];
    for (let i = 0; i < count; i++) all.push(await run());
    all.sort((a, b) => a - b);
    const [median, p95, most] = [0.5, 0.95, 1].map((q) => all[Math.ceil(q * count) - 1]);
    t.diagnostic(
      `${name}: ${count} runs, median ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, most ${most.toFixed(1)} ms`,
    );
    return p95;
  };
  t.diagnostic(`${cpus()[0].model}, ${cpus().length} threads, ${process.platform}`);
  const open = desk(t);
  await standInHost(t, open.root, { "call.open": opened() });
  const run = async (at, agent) => {
    const done = await at.hook(agent, calling(agent));
    assert.ok(given(done).includes(GUIDE.trim()));
    return done.ms;
  };
  const on = () => run(open, "codex");
  const waits = () => run(open, "claude-code");
  // The contract's limits and half as much again, for a busy computer.
  assert.ok((await times("window open, Codex", 40, on)) < 1500);
  assert.ok((await times("window open, Claude Code without its tools", 20, waits)) < 1500);
  const closed = desk(t);
  placeApp(closed, { stay: 250 });
  const off = () => run(closed, "codex");
  assert.ok((await times("window closed, Codex", 20, off)) < 750);
  const bare = () => run(closed, "claude-code");
  assert.ok((await times("window closed, Claude Code without its tools", 20, bare)) < 750);
});
