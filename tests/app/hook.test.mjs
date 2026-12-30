// The hook of the agents after and without a call (docs/desktop.md chapters 5 to 7), with a host that
// plays a script. The call itself is in call.test.mjs. Synthetic data only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createConnect } from "../../desktop/connect/index.ts";
import { ready } from "../win/processes.mjs";
import { HELLO, PAYLOADS, sent, standInHost } from "./stand-in-host.mjs";
import {
  binary,
  cleanup,
  ensureHost,
  lemonadeOf,
  record,
  scratch,
  startHook,
  waitFor,
} from "./support.mjs";

ensureHost();

const UNIX = process.platform !== "win32";
const AGENTS = ["claude-code", "codex", "cursor"];
const FOLDERS = { "claude-code": ".claude", codex: ".codex", cursor: ".cursor" };
const text = (name) =>
  readFileSync(new URL("../../texts/" + name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const GUIDE = text("guide.md");
const SKILLS = {
  "claude-code": text("skill.md"),
  codex: text("skill.md"),
  cursor: text("skill-cursor.md").replace("{guide}", () => GUIDE),
};
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const idOf = (payload) => payload.conversation_id ?? payload.session_id;

/** Folders of their own for one test. The skill files are there unless a test takes them away. */
function desk(t) {
  const clean = cleanup(t);
  const base = join(realpathSync(clean.dir(scratch("hook"))), "자리 a b");
  const home = join(base, "home 집");
  // In the home folder: on Windows LEMON takes no other place (docs/remote.md, decision 1).
  const at = { base, home, root: join(home, "data 데이터") };
  mkdirSync(at.home, { recursive: true });
  mkdirSync(at.root, { mode: 0o700 });
  at.skill = (agent) => join(at.home, FOLDERS[agent], "skills", "lemon", "SKILL.md");
  for (const agent of AGENTS) {
    mkdirSync(dirname(at.skill(agent)), { recursive: true });
    writeFileSync(at.skill(agent), "of somebody");
  }
  at.env = {
    HOME: at.home,
    USERPROFILE: at.home,
    CODEX_HOME: undefined,
    CLAUDE_CONFIG_DIR: undefined,
  };
  /** The app's own hook in the settings of an agent, as far as a hook looks at it. */
  at.connected = (agent, folder = join(at.home, FOLDERS[agent])) => {
    mkdirSync(folder, { recursive: true });
    const path = join(folder, agent === "claude-code" ? "settings.json" : "hooks.json");
    const command = `${join(at.root, "bin", "lemonade-host")} hook ${agent}`;
    writeFileSync(path, JSON.stringify({ hooks: { SessionStart: [{ command }] } }));
  };
  at.start = (agent, payload, env) => {
    const hook = startHook(at.root, agent, payload, { env: { ...at.env, ...env } });
    // A letter of several bytes can come in two pieces.
    hook.child.stdout.setEncoding("utf8");
    return hook;
  };
  at.hook = (...args) => at.start(...args).done;
  /** Makes the conversation of a payload a called one. */
  at.mark = (agent, payload, change) => {
    const folder = join(at.root, "calls", agent);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const call = {
      v: 1,
      agent,
      conversation: idOf(payload),
      cwd: "/work/cli",
      transcript: payload.transcript_path,
      config: null,
      process: null,
      called: 1000,
      times: 3,
      by: "hook",
      ...change,
    };
    writeFileSync(join(folder, call.conversation + ".json"), JSON.stringify(call));
    return call;
  };
  at.call = (agent, id) => json(join(at.root, "calls", agent, id + ".json"));
  /** The conversations the live files name. */
  at.live = () => {
    const folder = join(at.root, "calls", "live");
    const names = existsSync(folder) ? readdirSync(folder) : [];
    return names.filter((name) => name.endsWith(".json")).map((name) => json(join(folder, name)));
  };
  at.spool = (root = at.root) => {
    const folder = join(root, "spool");
    const names = existsSync(folder) ? readdirSync(folder).sort() : [];
    return names.map((name) => {
      const { at: _at, pid: _pid, ...document } = json(join(folder, name));
      return document;
    });
  };
  return at;
}

/** What the hook told of the conversations. Each has the time at which the hook began. */
function toldTo(host, since) {
  return host.asked("call.event").map(({ at, ...event }) => {
    assert.ok(since <= at && at <= Date.now(), `the time ${at}`);
    return event;
  });
}

/** Every file below a folder with its bytes, to see that nothing changed. */
function everything(folder) {
  return readdirSync(folder, { recursive: true })
    .map((name) => join(folder, name))
    .filter((path) => lstatSync(path).isFile() && !path.includes("identity"))
    .map((path) => [path, readFileSync(path, "utf8")])
    .sort();
}

/** What an agent sends in a conversation that calls nothing. */
const plain = (agent, sample) => {
  if (agent === "claude-code" && sample.event === "UserPromptExpansion")
    return { ...sample.payload, command_name: "review", command_args: "app" };
  return sample.payload.prompt
    ? { ...sample.payload, prompt: "Read the dates and explain lemon app." }
    : sample.payload;
};

function statistics(t, name, all) {
  const sorted = [...all].sort((a, b) => a - b);
  const at = (q) => sorted[Math.ceil(q * sorted.length) - 1];
  t.diagnostic(
    `${name}: ${all.length} runs, median ${at(0.5).toFixed(1)} ms, p95 ${at(0.95).toFixed(1)} ms, most ${at(1).toFixed(1)} ms`,
  );
  return at(0.95);
}

// ---- conversations that did not call -------------------------------------------------------------

test("an event of a conversation that did not call prints, sends and writes nothing", async (t) => {
  const at = desk(t);
  const host = await standInHost(t, at.root);
  const before = everything(at.base);
  for (const agent of AGENTS)
    for (const sample of PAYLOADS[agent]) {
      const done = await at.hook(agent, plain(agent, sample));
      assert.deepEqual([done.code, done.stdout, done.stderr], [0, "", ""], sample.about);
    }
  assert.deepEqual(host.heard, []);
  assert.deepEqual(everything(at.base), before);
});

test("a hook that is started wrongly ends without a word", async (t) => {
  const at = desk(t);
  const payload = sent("codex", "PermissionRequest");
  at.mark("codex", payload);
  for (const agent of ["", "vim", "codex2", "--help"]) {
    const done = await at.hook(agent, payload);
    assert.deepEqual([done.code, done.stdout, done.stderr], [0, "", ""], agent);
  }
  // Another agent's name for the same ID is another conversation.
  assert.equal((await at.hook("claude-code", payload)).stdout, "");
  const nowhere = await at.hook("codex", payload, { LEMONADE_ROOT: "relative" });
  assert.deepEqual([nowhere.code, nowhere.stdout], [0, ""]);
  // Standard input that stays open and never holds a whole event.
  const child = spawn(binary, ["hook", "codex"], {
    env: { ...process.env, ...at.env, LEMONADE_ROOT: at.root },
  });
  child.stdin.write('{"hook_event_name": "Perm');
  const started = performance.now();
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  assert.ok(performance.now() - started < 2000);
});

test("a hook of a conversation that did not call takes at most 50 ms", async (t) => {
  const at = desk(t);
  t.diagnostic(`${cpus()[0].model}, ${cpus().length} threads, ${process.platform}`);
  for (const agent of AGENTS) {
    const events = new Map(PAYLOADS[agent].map((s) => [s.event, plain(agent, s)]));
    for (const [event, payload] of events) {
      const all = [];
      for (let i = 0; i < 200; i++) all.push((await at.hook(agent, payload)).ms);
      // Four times the contract's 50 ms, for a busy computer and a build that is not optimized.
      assert.ok(statistics(t, `${agent} ${event}`, all) < 200);
    }
  }
});

test("an event the hook has no part in does nothing in a called conversation either", async (t) => {
  const at = desk(t);
  const host = await standInHost(t, at.root);
  const none = {
    "claude-code": ["UserPromptSubmit", "Interrupt"],
    codex: ["PostToolUse", "Interrupt"],
    cursor: ["afterShellExecution"],
  };
  for (const agent of AGENTS)
    for (const event of none[agent]) {
      const payload = sent(agent, event);
      at.mark(agent, payload);
      const before = everything(at.base);
      const done = await at.hook(agent, payload);
      assert.deepEqual([done.code, done.stdout, done.stderr], [0, "", ""], event);
      assert.deepEqual(everything(at.base), before);
    }
  assert.deepEqual(host.heard, []);
});

// ---- before a tool call of Claude Code (section 4.4) ----------------------------------------------

/** What Claude Code sends before it uses a tool. */
const toolCall = () => ({
  ...sent("claude-code", "PermissionRequest"),
  hook_event_name: "PreToolUse",
  tool_use_id: "toolu_01",
});

/** The control file of the conversation, as the host writes it (docs/extension.md section 4.13). */
function control(at, conversation, file) {
  const name = createHash("sha256").update(`claude-code\n${conversation}`).digest("hex");
  const path = join(at.root, "control", name.slice(0, 32) + ".json");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify({ v: 1, ...file, since: 1000 }));
}

test("before a tool call the control file alone answers, and the hook says once that it ran", async (t) => {
  const at = desk(t);
  const host = await standInHost(t, at.root);
  const payload = toolCall();
  const before = async (more) => {
    const done = await at.hook("claude-code", { ...payload, ...more });
    assert.deepEqual([done.code, done.stderr], [0, ""]);
    return done.json;
  };
  control(at, payload.session_id, { state: "paused" });
  const all = everything(at.base);
  assert.equal(await before(), null, "it did not call");
  assert.deepEqual(everything(at.base), all);

  at.mark("claude-code", payload);
  const denied = (reason) => ({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  });
  const paused = denied("Paused in LEMON. Wait: the person will resume this session.");
  assert.deepEqual(await before(), paused);
  const ran = join(at.root, "calls", "claude-code", payload.session_id + ".tools");
  assert.ok(existsSync(ran));
  const kept = everything(at.base);
  assert.deepEqual(await before({ tool_name: "AskUserQuestion", tool_input: {} }), paused);
  assert.deepEqual(everything(at.base), kept, "each call is denied, and nothing is written again");
  control(at, payload.session_id, { state: "stopped" });
  assert.deepEqual(await before(), denied("Stopped in LEMON. Stop working and end your turn now."));
  // A message waits for the end of the turn.
  control(at, payload.session_id, { message: "Use tabs." });
  const waits = everything(at.base);
  assert.equal(await before(), null);
  assert.deepEqual(everything(at.base), waits);
  assert.deepEqual(at.spool(), []);
  assert.deepEqual(host.heard, []);
});

test("the hook before a tool call takes at most 50 ms", async (t) => {
  const at = desk(t);
  t.diagnostic(`${cpus()[0].model}, ${cpus().length} threads, ${process.platform}`);
  const payload = toolCall();
  for (const [name, called] of [
    ["not called", false],
    ["called, nothing holds", true],
  ]) {
    if (called) at.mark("claude-code", payload);
    const all = [];
    for (let i = 0; i < 200; i++) all.push((await at.hook("claude-code", payload)).ms);
    assert.ok(statistics(t, `PreToolUse, ${name}`, all) < 200);
  }
});

// ---- requests ------------------------------------------------------------------------------------

const REQUESTS = {
  "claude-code": PAYLOADS["claude-code"].filter((s) => s.event === "PermissionRequest"),
  codex: PAYLOADS.codex.filter((s) => s.event === "PermissionRequest"),
  cursor: PAYLOADS.cursor.filter((s) => s.event === "beforeShellExecution"),
};
const command = (agent) => structuredClone(REQUESTS[agent][0].payload);
const isOwn = (payload) => String(payload.tool_name).startsWith("mcp__lemonade__");
const decided = (decision, message = null, more = {}) => ({
  approval: "a-1",
  decision,
  message,
  ...more,
});
/** The host answers the whole request (shared/session.ts). */
const asked = (over = {}) => ({ result: { approval: { id: "a-1" }, decided: null, ...over } });
const waited = (over = {}) => ({ result: { decided: [], leave: [], ...over } });
/** A host in which the person decides at once. */
const deciding = (...args) => ({
  "approval.request": asked(),
  "approval.wait": waited({ decided: [decided(...args)] }),
});
const decisionOf = (done) => {
  assert.deepEqual(Object.keys(done.json), ["hookSpecificOutput"]);
  assert.equal(done.json.hookSpecificOutput.hookEventName, "PermissionRequest");
  assert.deepEqual(Object.keys(done.json.hookSpecificOutput).sort(), ["decision", "hookEventName"]);
  return done.json.hookSpecificOutput.decision;
};

test("an allow and a denial reach each agent in its form", async (t) => {
  const why = 'The person denied this and wrote in the LEMON window: "나중에"';
  for (const agent of AGENTS)
    for (const { payload, about } of REQUESTS[agent].filter((s) => !isOwn(s.payload))) {
      const at = desk(t);
      at.mark(agent, payload);
      const question = payload.tool_name === "AskUserQuestion";
      const answers = { "Which color?": "Blue", "Which size?": "Small, 아주 작게" };
      const host = await standInHost(t, at.root, {
        "approval.request": asked(),
        "approval.wait": [
          waited({ decided: [decided("allow", null, question ? { answers } : {})] }),
          waited({ decided: [decided("deny", why)] }),
        ],
      });
      const since = Date.now();
      const allowed = await at.hook(agent, payload);
      const denied = await at.hook(agent, payload);
      assert.deepEqual([allowed.code, denied.code, allowed.stderr], [0, 0, ""]);
      if (agent === "cursor") {
        assert.equal(allowed.stdout, "", "Cursor asks by its own rules");
        const { permission, user_message, agent_message, ...rest } = denied.json;
        assert.deepEqual([permission, user_message, agent_message, rest], ["deny", why, why, {}]);
      } else {
        // Claude Code checks an input that it gets back anew, so only these two get theirs (7.3).
        const back = question || payload.tool_name === "ExitPlanMode";
        const input = question ? { ...payload.tool_input, answers } : payload.tool_input;
        const allow = { behavior: "allow", ...(back && { updatedInput: input }) };
        assert.deepEqual(decisionOf(allowed), allow, about);
        assert.deepEqual(decisionOf(denied), { behavior: "deny", message: why }, about);
      }
      const [first] = host.asked("approval.request");
      const { process: agentProcess, at: began, ...params } = first;
      assert.deepEqual(params, { agent, conversation: idOf(payload), payload });
      assert.ok(since <= began && began <= since + allowed.ms, `the time ${began}`);
      assert.equal(agentProcess.pid, process.pid);
      assert.deepEqual(host.asked("approval.wait")[0], { ids: ["a-1"], timeoutMs: 1000 });
      assert.equal(host.heard.filter((h) => h.event === "open").length, 2, "one connection each");
    }
});

test("a decision that is there already is printed without a wait", async (t) => {
  const at = desk(t);
  at.mark("claude-code", command("claude-code"));
  const host = await standInHost(t, at.root, {
    "approval.request": asked({ decided: decided("allowAlways") }),
  });
  const done = await at.hook("claude-code", command("claude-code"));
  assert.equal(decisionOf(done).behavior, "allow");
  assert.equal(host.asked("approval.wait").length, 0);
});

test("a data folder with a long path has its socket elsewhere, and the hook finds it", async (t) => {
  const at = desk(t);
  at.root = join(at.home, "깊은 자리 ".repeat(8).trim());
  mkdirSync(at.root, { mode: 0o700 });
  assert.ok(Buffer.byteLength(join(at.root, "host.sock")) >= 100);
  at.mark("codex", command("codex"));
  await standInHost(t, at.root, deciding("allow"));
  assert.equal(decisionOf(await at.hook("codex", command("codex"))).behavior, "allow");
});

test("the hook asks again until the person decides, on one connection", async (t) => {
  const at = desk(t);
  at.mark("claude-code", command("claude-code"));
  const host = await standInHost(t, at.root, {
    "approval.request": asked(),
    "approval.wait": [
      { ...waited(), after: 1000 },
      {
        ...waited({ decided: [{ ...decided("deny"), approval: "a-2" }], leave: ["a-3"] }),
        after: 1000,
      },
      { ...waited(), after: 1000 },
      { ...waited({ decided: [decided("allow")] }), after: 300 },
    ],
  });
  const done = await at.hook("claude-code", command("claude-code"));
  assert.equal(decisionOf(done).behavior, "allow");
  assert.equal(host.asked("approval.wait").length, 4);
  assert.equal(host.heard.filter((h) => h.event === "open").length, 1);
  assert.ok(done.ms > 3300);
});

test("a hook that is let go, refused or answered with nonsense ends without an answer", async (t) => {
  const cases = {
    "let go at once": { "approval.request": { result: { leave: true } } },
    "let go later": {
      "approval.request": asked(),
      "approval.wait": [waited(), waited({ leave: ["a-1"] })],
    },
    refused: {},
    "a refused wait": { "approval.request": asked() },
    "no approval": { "approval.request": { result: {} } },
    "no lists": { "approval.request": asked(), "approval.wait": { result: {} } },
    "an unknown decision": deciding("later"),
    "a text": { "approval.request": { raw: "Good morning" } },
    "another answer": { "approval.request": { raw: '{"jsonrpc":"2.0","id":"x","result":{}}' } },
    "no frame": { "approval.request": asked(), "approval.wait": { garbage: 40_000 } },
    closed: { "approval.request": asked(), "approval.wait": [waited(), { close: true }] },
    "closed at once": { hello: { close: true } },
  };
  for (const [name, script] of Object.entries(cases))
    for (const agent of AGENTS) {
      const at = desk(t);
      at.mark(agent, command(agent));
      const host = await standInHost(t, at.root, script);
      const done = await at.hook(agent, command(agent));
      assert.deepEqual([done.code, done.stdout, done.stderr], [0, "", ""], `${name}, ${agent}`);
      assert.ok(done.ms < 1000, `${name}: ${done.ms} ms`);
      await host.kill();
    }
});

test("a host that is stopped or silent holds a request up no longer than the contract says", async (t) => {
  // So that a host is paused at once.
  if (!UNIX) await ready();
  const agent = "claude-code";
  const run = async (script, act) => {
    const at = desk(t);
    at.mark(agent, command(agent));
    const host = await standInHost(t, at.root, script);
    if (act === "before") await host.pause();
    const hook = at.start(agent, command(agent));
    const heard = act && act !== "before" ? await host.hears((h) => h.method === act) : null;
    if (heard) await host.pause();
    const since = performance.now();
    const done = await hook.done;
    assert.deepEqual([done.code, done.stdout], [0, ""]);
    await host.kill();
    return heard ? performance.now() - since : done.ms;
  };
  const never = { never: true };
  const [stopped, deaf, silent, later, half, whileAsked, whileWaiting] = await Promise.all([
    run({}, "before"),
    run({ deaf: true }),
    run({ "approval.request": never }),
    run({ "approval.request": asked(), "approval.wait": never }),
    run({ "approval.request": asked(), "approval.wait": { garbage: 4096 } }),
    run({ "approval.request": { ...asked(), after: 500 } }, "approval.request"),
    run(
      { "approval.request": asked(), "approval.wait": { ...waited(), after: 900 } },
      "approval.wait",
    ),
  ]);
  t.diagnostic(JSON.stringify({ stopped, deaf, silent, later, half, whileAsked, whileWaiting }));
  // 500 ms after the start, or 2.5 s after the last sign; 700 ms more for a busy computer.
  for (const ms of [stopped, deaf]) assert.ok(ms > 450 && ms < 1200, `${ms}`);
  for (const ms of [silent, later, half, whileAsked, whileWaiting])
    assert.ok(ms > 2300 && ms < 3400, `${ms}`);
});

/** The `hello` of the host that started as the n-th one. */
const startedAs = (n) => ({ result: { ...HELLO, started: n } });

test("a hook whose host dies while it waits looks 20 s for the next one, and no longer", async (t) => {
  await Promise.all(
    AGENTS.map(async (agent) => {
      const at = desk(t);
      at.mark(agent, command(agent));
      const host = await standInHost(t, at.root, {
        "approval.request": asked(),
        "approval.wait": { never: true },
      });
      const hook = at.start(agent, command(agent));
      await host.hears((h) => h.method === "approval.wait");
      const since = performance.now();
      await host.kill();
      const done = await hook.done;
      const waited = performance.now() - since;
      assert.deepEqual([done.code, done.stdout, done.stderr], [0, "", ""]);
      assert.ok(waited > 19_000 && waited < 22_500, `section 7.11: ${waited} ms`);
    }),
  );
});

test("a hook asks the next host about the same request, until that one has its window", async (t) => {
  for (const agent of AGENTS) {
    const at = desk(t);
    at.mark(agent, command(agent));
    const first = await standInHost(t, at.root, {
      hello: startedAs(1),
      "approval.request": asked(),
      "approval.wait": { never: true },
    });
    const hook = at.start(agent, command(agent));
    await first.hears((h) => h.method === "approval.wait");
    await delay(600);
    await first.kill();
    const next = await standInHost(t, at.root, {
      hello: startedAs(2),
      "approval.request": [{ result: { leave: true, soon: true } }, asked()],
      "approval.wait": [waited(), waited({ decided: [decided("deny", "No.")] })],
    });
    const done = await hook.done;
    if (agent === "cursor") assert.equal(done.json.permission, "deny");
    else assert.deepEqual(decisionOf(done), { behavior: "deny", message: "No." });
    const [before] = first.asked("approval.request");
    const again = next.asked("approval.request");
    assert.equal(again.length, 2);
    for (const { again: about, ...request } of again) {
      assert.deepEqual(request, before, "the same request");
      assert.equal(about.approval, "a-1");
      assert.ok(about.waited >= 600 && about.waited < 15_000, `${about.waited} ms`);
    }
    assert.ok(again[0].again.waited < again[1].again.waited);
    assert.equal(next.asked("approval.wait").length, 2);
  }
});

test("a hook that the next host lets go, refuses or leaves without a word ends", async (t) => {
  const agent = "claude-code";
  const cases = {
    "let go": { "approval.request": { result: { leave: true } } },
    refused: {},
    silent: { "approval.request": { never: true } },
  };
  await Promise.all(
    Object.entries(cases).map(async ([name, script]) => {
      const at = desk(t);
      at.mark(agent, command(agent));
      const first = await standInHost(t, at.root, {
        hello: startedAs(1),
        "approval.request": asked(),
        "approval.wait": { never: true },
      });
      const hook = at.start(agent, command(agent));
      await first.hears((h) => h.method === "approval.wait");
      await first.kill();
      const next = await standInHost(t, at.root, { hello: startedAs(2), ...script });
      await next.hears((h) => h.method === "approval.request");
      const since = performance.now();
      const done = await hook.done;
      assert.deepEqual([done.code, done.stdout], [0, ""], name);
      assert.ok(performance.now() - since < 3400, name);
      assert.equal(next.asked("approval.request").length, 1, name);
    }),
  );
});

test("a hook the agent ends closes its connection and leaves nothing behind", async (t) => {
  for (const signal of ["SIGTERM", "SIGKILL", "SIGINT"]) {
    const at = desk(t);
    at.mark("claude-code", command("claude-code"));
    const host = await standInHost(t, at.root, {
      "approval.request": asked(),
      "approval.wait": { ...waited(), after: 1000 },
    });
    const before = everything(at.base);
    const hook = at.start("claude-code", command("claude-code"));
    await host.hears((h) => h.method === "approval.wait");
    hook.child.kill(signal);
    const done = await hook.done;
    assert.deepEqual([done.signal, done.stdout], [signal, ""]);
    await host.hears((h) => h.event === "close");
    assert.deepEqual(everything(at.base), before);
  }
});

test("a hook whose agent was killed ends by itself", async (t) => {
  // The first agent's hook has a reader that is gone, the second one's reader stays.
  for (const out of ["pipe", "inherit"]) {
    const at = desk(t);
    const payload = command("claude-code");
    at.mark("claude-code", payload);
    const host = await standInHost(t, at.root, {
      "approval.request": asked(),
      "approval.wait": { ...waited(), after: 1000 },
    });
    const script = `const child = require("node:child_process").spawn(${JSON.stringify(binary)}, ["hook", "claude-code"], { stdio: ["pipe", ${JSON.stringify(out)}, "inherit"] });
child.stdin.end(${JSON.stringify(JSON.stringify(payload))});`;
    const agent = spawn(process.execPath, ["-e", script], {
      env: { ...process.env, ...at.env, LEMONADE_ROOT: at.root },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await host.hears((h) => h.method === "approval.wait");
    const since = performance.now();
    agent.kill("SIGKILL");
    await host.hears((h) => h.event === "close");
    assert.ok(performance.now() - since < 2500, out);
  }
});

test("LEMON's own tools and its plan command are allowed without the host", async (t) => {
  const at = desk(t);
  const host = await standInHost(t, at.root, deciding("deny"));
  for (const agent of ["claude-code", "codex"]) {
    const tool = REQUESTS[agent].find((s) => isOwn(s.payload)).payload;
    at.mark(agent, tool);
    const behaviors = [];
    const input = (line) => ({ command: line, description: "Report the plan" });
    const line = `${lemonadeOf(at.root, agent)} plan report --conversation ${agent}/${idOf(tool)}`;
    // The JSON on its standard input, as the shell of the agent on this system writes it.
    const document =
      UNIX || agent === "claude-code"
        ? `${line} <<'JSON'\n{"changes": []}\nJSON`
        : `$OutputEncoding=[Text.UTF8Encoding]::new($false); @'\n{"changes": []}\n'@ | ${line}`;
    const own = [
      tool,
      { ...tool, tool_name: "Bash", tool_input: input(line) },
      { ...tool, tool_name: "Bash", tool_input: input(document) },
    ];
    for (const payload of own) {
      const { behavior, ...rest } = decisionOf(await at.hook(agent, payload));
      behaviors.push(behavior);
      assert.deepEqual(rest, {});
    }
    assert.deepEqual(behaviors, ["allow", "allow", "allow"]);
    assert.equal(host.asked("approval.request").length, 0);
    const more = { ...tool, tool_name: "Bash", tool_input: input(`${line}; rm x`) };
    assert.equal(decisionOf(await at.hook(agent, more)).behavior, "deny", "the person is asked");
    const other = { ...tool, tool_name: "mcp__lemonades__x" };
    assert.equal(decisionOf(await at.hook(agent, other)).behavior, "deny");
    host.heard.length = 0;
  }
});

test("a request of 5 MB, with unknown members, and one that is cut off", async (t) => {
  const at = desk(t);
  const payload = sent("claude-code", "PermissionRequest", { later: [{ x: null }] }, "a new file");
  const line = '가 "\\ 🙂\n';
  payload.tool_name = "ExitPlanMode";
  payload.tool_input = { plan: line.repeat(400_000), count: 1.5e300 };
  at.mark("claude-code", payload);
  const host = await standInHost(t, at.root, deciding("allow"));
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) > 5_000_000);
  const done = await at.hook("claude-code", payload);
  assert.deepEqual(decisionOf(done).updatedInput, payload.tool_input);
  assert.deepEqual(host.asked("approval.request")[0].payload, payload);
  const cut = await at.hook("claude-code", JSON.stringify(payload).slice(0, 4_000_000));
  assert.deepEqual([cut.code, cut.stdout], [0, ""]);
  const huge = { ...payload, more: "x".repeat(9_000_000) };
  const over = await at.hook("claude-code", huge);
  assert.deepEqual([over.code, over.stdout], [0, ""], "above what the engine reads");
  assert.equal(host.asked("approval.request").length, 1);
});

test("two requests of one conversation at the same moment get their own answers", async (t) => {
  const at = desk(t);
  const plan = (text) => ({ tool_name: "ExitPlanMode", tool_input: { plan: text } });
  const first = { ...command("claude-code"), ...plan("one") };
  const second = {
    ...sent("claude-code", "PermissionRequest", {}, "a command of a subagent"),
    ...plan("two"),
  };
  at.mark("claude-code", first);
  const host = await standInHost(t, at.root, deciding("allow"));
  const both = await Promise.all([first, second].map((p) => at.hook("claude-code", p)));
  assert.deepEqual(
    both.map((d) => decisionOf(d).updatedInput),
    [first.tool_input, second.tool_input],
  );
  assert.equal(host.asked("approval.request").length, 2);
});

test("a request with the app closed takes at most 200 ms", async (t) => {
  const at = desk(t);
  for (const agent of AGENTS) {
    at.mark(agent, command(agent));
    const all = [];
    for (let i = 0; i < 100; i++) {
      const done = await at.hook(agent, command(agent));
      assert.equal(done.stdout, "");
      all.push(done.ms);
    }
    assert.ok(statistics(t, `${agent}, a request, no host`, all) < 400);
  }
});

// ---- the start and the end of a conversation -----------------------------------------------------

const told = (window, plan = null) => ({ "call.event": { result: { window, plan } } });
const context = (done) => done.json?.hookSpecificOutput?.additionalContext ?? null;
const PLAN = {
  id: "plan-1",
  workspace: "w-1",
  number: 1,
  title: "A tool that reads dates",
  state: "active",
  from: "reported",
  features: [{ id: "import", name: "Import", after: [], order: 0, percent: 40 }],
  steps: [
    {
      id: "read-dates",
      feature: "import",
      name: "Read dates",
      size: 3,
      after: [],
      state: "doing",
      now: "Day before month",
      share: null,
      tasks: [],
      owners: [],
      started: 1_800_000_000_000,
      ended: null,
      order: 0,
      by: { kind: "claim", conversation: null, at: 1_800_000_000_000 },
      reason: null,
      part: 0.4,
    },
  ],
  percent: { value: 40, done: 1.2, total: 3, estimate: true, was: null },
  created: 1_800_000_000_000,
  updated: 1_800_000_000_000,
  seq: 1,
};

test("a called conversation that starts writes its process and tells the host", async (t) => {
  for (const [agent, event] of [
    ["claude-code", "SessionStart"],
    ["codex", "SessionStart"],
    ["cursor", "sessionStart"],
  ]) {
    const at = desk(t);
    const payload = sent(agent, event, agent === "cursor" ? {} : { source: "startup" });
    const call = at.mark(agent, payload);
    const host = await standInHost(t, at.root, told(true, PLAN));
    const since = Date.now();
    const done = await at.hook(agent, payload);
    assert.deepEqual([done.code, done.stdout], [0, ""], agent);
    const { process: now, ...rest } = at.call(agent, idOf(payload));
    assert.deepEqual({ ...rest, process: null }, call, "nothing else of the call changes");
    assert.equal(now.pid, process.pid);
    assert.deepEqual(at.live(), [{ v: 1, agent, conversation: idOf(payload) }]);
    assert.deepEqual(toldTo(host, since), [
      {
        agent,
        conversation: idOf(payload),
        event: "start",
        ...(agent === "cursor" ? {} : { reason: "startup" }),
      },
    ]);
  }
});

test("a start that changes nothing writes no file again", async (t) => {
  for (const [agent, event] of [
    ["claude-code", "SessionStart"],
    ["codex", "SessionStart"],
  ]) {
    const at = desk(t);
    const payload = sent(agent, event, { source: "startup" });
    at.mark(agent, payload);
    const host = await standInHost(t, at.root, told(true, PLAN));
    /** Every file of the calls with the time it was written. */
    const written = () =>
      readdirSync(join(at.root, "calls"), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map(({ parentPath, name }) => [name, lstatSync(join(parentPath, name)).mtimeMs])
        .sort();
    await at.hook(agent, payload);
    const before = written();
    assert.equal(before.length, 2, "the call and the live file");
    const again = await at.hook(agent, payload);
    assert.equal(again.code, 0);
    assert.deepEqual(written(), before, agent);
    assert.equal(host.asked("call.event").length, 2, "the host hears of both");
  }
});

test("the text comes again after compact and resume while a window is open", async (t) => {
  for (const agent of ["claude-code", "codex"])
    for (const source of ["compact", "resume", "clear", "startup"])
      for (const window of [true, false]) {
        const at = desk(t);
        const payload = sent(agent, "SessionStart", { source });
        at.mark(agent, payload);
        await standInHost(t, at.root, told(window, PLAN));
        const words = context(await at.hook(agent, payload));
        if (!window || !["compact", "resume"].includes(source)) {
          assert.equal(words, null, `${agent} ${source} ${window}`);
          continue;
        }
        assert.ok(words.includes(GUIDE.trim()));
        assert.match(words, /^ {2}read-dates \[3\] doing\b.*: Read dates\b/m);
        assert.match(words.split("\n")[0], /the person wrote nothing new/);
        assert.ok(words.length <= 10_000);
      }
});

test("a conversation that takes over a process ends the called one that was there", async (t) => {
  const old = sent("claude-code", "SessionStart", {}, "after /compact");
  const next = sent("claude-code", "SessionStart", {}, "after /clear");
  for (const called of [true, false]) {
    const at = desk(t);
    at.mark("claude-code", old);
    if (called) at.mark("claude-code", next);
    const host = await standInHost(t, at.root, told(true));
    await at.hook("claude-code", old);
    host.heard.length = 0;
    const since = Date.now();
    const done = await at.hook("claude-code", next);
    assert.equal(done.stdout, "");
    const end = { agent: "claude-code", conversation: idOf(old), event: "end", next: idOf(next) };
    const start = {
      agent: "claude-code",
      conversation: idOf(next),
      event: "start",
      reason: "clear",
    };
    assert.deepEqual(toldTo(host, since), called ? [end, start] : [end]);
    assert.equal(host.heard.filter((h) => h.event === "open").length, 1, "on one connection");
    assert.deepEqual(
      at.live().map((live) => live.conversation),
      called ? [idOf(next)] : [],
    );
    host.heard.length = 0;
    await at.hook("claude-code", next);
    assert.equal(host.asked("call.event").length, called ? 1 : 0, "it is told once");
  }
});

test("a host that stays silent is asked once, and the spool keeps both events", async (t) => {
  const at = desk(t);
  const old = sent("claude-code", "SessionStart", {}, "after /compact");
  const next = sent("claude-code", "SessionStart", {}, "after /clear");
  for (const payload of [old, next]) at.mark("claude-code", payload);
  await at.hook("claude-code", old);
  rmSync(join(at.root, "spool"), { recursive: true });
  const host = await standInHost(t, at.root, { "call.event": { never: true } });
  const done = await at.hook("claude-code", next);
  assert.equal(host.asked("call.event").length, 1);
  assert.ok(done.ms < 1000, `500 ms and the first sign: ${done.ms}`);
  assert.deepEqual(
    at.spool().map(({ payload }) => [payload.hook_event_name, payload.session_id]),
    [
      ["SessionEnd", idOf(old)],
      ["SessionStart", idOf(next)],
    ],
  );
});

test("a process of Codex or Cursor has several conversations, and only their own end ends them", async (t) => {
  for (const [agent, event] of [
    ["codex", "SessionStart"],
    ["cursor", "sessionStart"],
  ]) {
    const at = desk(t);
    const first = sent(agent, event);
    const other = {
      ...first,
      session_id: "c-2",
      ...(first.conversation_id && { conversation_id: "c-2" }),
    };
    at.mark(agent, first);
    const host = await standInHost(t, at.root, told(true));
    await at.hook(agent, first);
    host.heard.length = 0;
    await at.hook(agent, other);
    assert.deepEqual(host.asked("call.event"), []);
    assert.deepEqual(
      at.live().map((live) => live.conversation),
      [idOf(first)],
    );
  }
});

test("a called conversation that ends tells it with the agent's word", async (t) => {
  for (const agent of AGENTS) {
    const event = agent === "cursor" ? "sessionEnd" : "SessionEnd";
    for (const { payload } of PAYLOADS[agent].filter((s) => s.event === event)) {
      const at = desk(t);
      at.mark(agent, payload);
      const host = await standInHost(t, at.root, told(true));
      await at.hook(
        agent,
        sent(agent, event.replace("End", "Start"), {
          session_id: payload.session_id,
          conversation_id: payload.conversation_id,
        }),
      );
      assert.equal(at.live().length, 1);
      host.heard.length = 0;
      const since = Date.now();
      const done = await at.hook(agent, payload);
      assert.deepEqual([done.code, done.stdout], [0, ""]);
      assert.deepEqual(toldTo(host, since), [
        { agent, conversation: idOf(payload), event: "end", reason: payload.reason },
      ]);
      assert.deepEqual(at.live(), []);
      assert.ok(existsSync(join(at.root, "calls", agent, idOf(payload) + ".json")), "it can go on");
      assert.ok(done.ms < 1500, "Codex gives 3 s");
    }
  }
});

test("an end that comes after the next start leaves the live file of the next one", async (t) => {
  const at = desk(t);
  const end = sent("claude-code", "SessionEnd", {}, "/clear");
  const next = sent("claude-code", "SessionStart", {}, "after /clear");
  at.mark("claude-code", end);
  at.mark("claude-code", next);
  await standInHost(t, at.root, told(true));
  await at.hook("claude-code", next);
  await at.hook("claude-code", end);
  assert.deepEqual(
    at.live().map((live) => live.conversation),
    [idOf(next)],
  );
});

test("without a host the start and the end wait in the spool as record writes them", async (t) => {
  for (const agent of AGENTS)
    for (const kind of ["Start", "End"]) {
      const at = desk(t);
      const payload = sent(agent, (agent === "cursor" ? "session" : "Session") + kind);
      at.mark(agent, payload);
      const done = await at.hook(agent, payload);
      assert.deepEqual([done.code, done.stdout], [0, ""]);
      const twin = join(at.base, "twin");
      await record(twin, payload, { source: agent });
      assert.equal(at.spool().length, 1);
      assert.deepEqual(at.spool(), at.spool(twin), `${agent} ${kind}`);
    }
  // A host that took it has it: nothing is told twice.
  const at = desk(t);
  const end = sent("codex", "SessionEnd");
  at.mark("codex", end);
  await standInHost(t, at.root, told(false));
  await at.hook("codex", end);
  assert.deepEqual(at.spool(), []);
});

test("a called conversation whose end nobody told is ended in the spool by the next one", async (t) => {
  const at = desk(t);
  const old = sent("claude-code", "SessionStart", {}, "after /compact");
  const next = sent("claude-code", "SessionStart", {}, "after /clear");
  const host = await standInHost(t, at.root, told(true));
  at.mark("claude-code", old);
  await at.hook("claude-code", old);
  await host.kill();
  await at.hook("claude-code", next);
  const [document, ...more] = at.spool();
  assert.deepEqual(more, []);
  assert.equal(document.payload.hook_event_name, "SessionEnd");
  assert.equal(document.payload.session_id, idOf(old));
  assert.deepEqual(at.live(), []);
});

// ---- the skill file ------------------------------------------------------------------------------

test("a skill file that somebody took away comes back at the next start, called or not", async (t) => {
  for (const agent of AGENTS)
    for (const called of [true, false]) {
      const at = desk(t);
      const payload = sent(agent, agent === "cursor" ? "sessionStart" : "SessionStart", {
        source: "startup",
      });
      if (called) at.mark(agent, payload);
      await standInHost(t, at.root, told(false));
      const left = await at.hook(agent, payload);
      assert.equal(left.stdout, "");
      assert.equal(readFileSync(at.skill(agent), "utf8"), "of somebody", "one that is there stays");

      rmSync(join(at.home, FOLDERS[agent], "skills"), { recursive: true });
      at.connected(agent, join(at.home, "another"));
      assert.equal((await at.hook(agent, payload)).stdout, "");
      assert.equal(existsSync(at.skill(agent)), false, "this folder is not connected");
      at.connected(agent);
      const done = await at.hook(agent, payload);
      assert.equal(readFileSync(at.skill(agent), "utf8"), SKILLS[agent]);
      assert.deepEqual(
        readdirSync(dirname(at.skill(agent))),
        ["SKILL.md"],
        "and nothing beside it",
      );
      const reload = { hookSpecificOutput: { hookEventName: "SessionStart", reloadSkills: true } };
      assert.deepEqual(done.json, agent === "claude-code" ? reload : null);
      const others = AGENTS.filter((other) => other !== agent);
      for (const other of others)
        assert.equal(readFileSync(at.skill(other), "utf8"), "of somebody");
    }
});

test("the skill goes into the settings folder the agent uses, and only into one that is there", async (t) => {
  const at = desk(t);
  for (const [agent, name] of [
    ["claude-code", "CLAUDE_CONFIG_DIR"],
    ["codex", "CODEX_HOME"],
  ]) {
    const folder = join(at.home, "설정 " + agent);
    const payload = sent(agent, "SessionStart");
    await at.hook(agent, payload, { [name]: folder });
    assert.equal(existsSync(folder), false);
    at.connected(agent, folder);
    // The agent may be given a link to it.
    const link = join(at.home, "link " + agent);
    symlinkSync(folder, link, "junction");
    await at.hook(agent, payload, { [name]: link });
    assert.equal(readFileSync(join(folder, "skills/lemon/SKILL.md"), "utf8"), SKILLS[agent]);
  }
  at.connected("codex");
  // A link that leads nowhere is somebody's too. Windows lets everybody make a junction.
  rmSync(at.skill("codex"));
  symlinkSync(join(at.base, "nowhere"), at.skill("codex"), "junction");
  await at.hook("codex", sent("codex", "SessionStart"));
  assert.ok(lstatSync(at.skill("codex")).isSymbolicLink());
  assert.equal(existsSync(join(at.base, "nowhere")), false);
});

test("a conversation from before Disconnect puts no skill file back", async (t) => {
  const at = desk(t);
  const texts = join(import.meta.dirname, "..", "..", "texts");
  const env = { HOME: at.home, PATH: "" };
  const connect = createConnect({
    root: at.root,
    texts,
    home: at.home,
    env,
    proc: null,
    usual: [],
  });
  for (const agent of AGENTS) {
    const payload = sent(agent, agent === "cursor" ? "sessionStart" : "SessionStart");
    assert.deepEqual((await connect.connect([agent])).failed, []);
    rmSync(dirname(at.skill(agent)), { recursive: true });
    await at.hook(agent, payload);
    assert.equal(readFileSync(at.skill(agent), "utf8"), SKILLS[agent]);
    assert.deepEqual((await connect.disconnect([agent])).failed, []);
    assert.equal(existsSync(at.skill(agent)), false);
    // Its agent goes on with the hooks it read at its start.
    await at.hook(agent, payload);
    assert.equal(existsSync(at.skill(agent)), false, agent);
  }
});

test("the skill and the lost text come in one answer", async (t) => {
  const at = desk(t);
  at.connected("claude-code");
  const payload = sent("claude-code", "SessionStart", {}, "after /compact");
  at.mark("claude-code", payload);
  await standInHost(t, at.root, told(true));
  rmSync(at.skill("claude-code"));
  const done = await at.hook("claude-code", payload);
  assert.equal(done.json.hookSpecificOutput.reloadSkills, true);
  assert.ok(context(done).includes(GUIDE.trim()));
});

// ---- Cursor's other events -----------------------------------------------------------------------

test("Cursor's events of a called conversation reach the engine as record sends them", async (t) => {
  const edit = {
    event: "afterFileEdit",
    payload: {
      ...sent("cursor", "stop"),
      hook_event_name: "afterFileEdit",
      file_path: "/work/cli/a.txt",
      edits: [{ old_string: "a", new_string: "b" }],
    },
  };
  const silent = ["beforeShellExecution", "afterShellExecution"];
  for (const { event, payload } of [...PAYLOADS.cursor, edit]) {
    const at = desk(t);
    at.mark("cursor", payload);
    const done = await at.hook(
      "cursor",
      payload.prompt ? { ...payload, prompt: "Go on" } : payload,
    );
    if (silent.includes(event)) {
      assert.deepEqual([done.stdout, at.spool()], ["", []], event);
      continue;
    }
    const twin = join(at.base, "twin");
    const phase = event === "preToolUse" ? "pre" : "post";
    const same = await record(twin, payload.prompt ? { ...payload, prompt: "Go on" } : payload, {
      source: "cursor",
      phase,
    });
    assert.equal(done.stdout, same.stdout, event);
    assert.equal(at.spool().length, 1, event);
    assert.deepEqual(at.spool(), at.spool(twin), event);
  }
});

test("the prompt of Cursor's call is the first the engine hears of the conversation", async (t) => {
  const at = desk(t);
  const work = join(at.home, "work");
  mkdirSync(work);
  await at.hook("cursor", sent("cursor", "beforeSubmitPrompt", { workspace_roots: [work] }));
  const [document, ...more] = at.spool();
  assert.deepEqual(more, []);
  assert.match(document.payload.prompt, /^\/lemon app/);
});

test("an event that only reports takes at most 50 ms", async (t) => {
  const at = desk(t);
  const payload = sent("cursor", "postToolUse");
  at.mark("cursor", payload);
  const all = [];
  for (let i = 0; i < 200; i++) all.push((await at.hook("cursor", payload)).ms);
  assert.ok(statistics(t, "cursor postToolUse, called", all) < 200);
  await waitFor(() => at.spool().length === 200, { label: "every report" });
});
