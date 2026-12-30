// What the main process does with the real host and the real hook, without Electron
// (docs/desktop.md chapter 10): calls, requests and plans that reach the window, the work that runs
// when it closes, and the files that an editor may open.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { HostLink } from "../../desktop/host/link.ts";
import { workOf } from "../../desktop/host/work.ts";
import { Closing } from "../../desktop/life/closing.ts";
import { Watch } from "../../desktop/life/watch.ts";
import { fileToOpen } from "../../desktop/open/file.ts";
import { Coming } from "../../desktop/window/coming.ts";
import { standInAgents } from "../ext/support/standin.mjs";
import { sent } from "./stand-in-host.mjs";
import {
  Client,
  binary,
  cleanup,
  ensureHost,
  makeRepo,
  runHook,
  scratch,
  startHook,
  waitFor,
} from "./support.mjs";

// The hosts the link starts inherit this environment: no agent of this computer is started.
process.env.LEMON_EXTERNAL_PROVIDERS = "off";
ensureHost();
const VERSION = JSON.parse(readFileSync("package.json", "utf8")).version;

/** Asks a host as a hook does, on a connection of its own. */
async function tell(root, method, params = {}) {
  const client = new Client(root);
  try {
    return await client.rpc(method, params);
  } finally {
    await client.close();
  }
}

const CALLS = { "claude-code": "UserPromptExpansion", codex: "UserPromptSubmit" };

/** The hook of a conversation in which the person typed `/lemon app`. */
async function callFrom(root, conversation, cwd, { agent = "claude-code" } = {}) {
  const payload = sent(agent, CALLS[agent], { session_id: conversation, cwd });
  const { code } = await runHook(root, agent, payload);
  assert.equal(code, 0);
}

/** The file of a call from before this window, as the hook left it. */
function calledBefore(root, conversation, cwd, called) {
  const call = { v: 1, agent: "claude-code", conversation, cwd, called, times: 1 };
  const folder = join(root, "calls", call.agent);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, `${conversation}.json`), JSON.stringify(call), { mode: 0o600 });
}

/** The hook of an agent that asks for a permission. `done` resolves with what the agent is told. */
const askFrom = (root, conversation, cwd, command) =>
  startHook(
    root,
    "claude-code",
    sent(
      "claude-code",
      "PermissionRequest",
      { session_id: conversation, cwd, tool_input: { command, description: "Synthetic" } },
      "a command",
    ),
  );

/**
 * The parts of main around a window that is played: `win.focused` is whether it has the focus and
 * `win.gives` whether the system gives it when it is asked for.
 */
function mainOn(t, { root, started = Date.now(), wanted = null } = {}) {
  const clean = cleanup(t);
  const folder = root ?? join(clean.dir(scratch("main")), "데이터 data");
  const win = { focused: false, gives: true, came: 0 };
  const seen = { shown: [], told: [], back: [], called: [], lines: [] };
  const coming = new Coming({
    come: async () => {
      if (win.focused) return true;
      win.came += 1;
      await delay(600);
      return (win.focused = win.gives);
    },
    tell: (call) => watch.refused(call),
    onMoving: () => {},
  });
  const watch = new Watch({
    started,
    show: (project, call, request) => seen.shown.push({ project, call, request }),
    forward: (call) => coming.ask(call),
    clicked: () => void coming.clicked(),
    tell(notice) {
      seen.told.push(notice);
      return () => seen.back.push(notice.body);
    },
    focused: () => win.focused,
    settings: () => ({ requests: true, finished: true }),
    called: (agents) => seen.called.push(...agents),
  });
  const link = new HostLink({
    root: folder,
    version: VERSION,
    bundled: binary,
    log: (line) => seen.lines.push(line),
    onState: () => {},
    onNews: (news, ask) => watch.take(news, ask),
  });
  link.present({ visible: true, focused: false, project: null });
  if (wanted) watch.want(wanted);
  clean.host({
    async stop() {
      await link.close();
      await tell(folder, "shutdown").catch(() => undefined);
      const gone = () =>
        tell(folder, "hello").then(
          () => false,
          () => true,
        );
      await waitFor(gone, { label: "the host to end" });
    },
  });
  return { root: folder, link, watch, win, clean, ...seen };
}

function repository(clean) {
  const made = makeRepo();
  clean.dir(made.dir);
  return made;
}

test("a call brings the window forward once and shows its conversation", async (t) => {
  const { root, link, win, clean, shown, told, called } = mainOn(t);
  const { repo } = repository(clean);
  await link.start();
  const before = performance.now();
  await callFrom(root, "first", repo);
  await waitFor(() => win.focused, { label: "the focus", interval: 10 });
  assert.ok(performance.now() - before < 1_000 + 600, "600 ms of it is the played system");
  assert.equal(shown.length, 1);
  assert.equal(shown[0].call, "claude-code/first");
  const { projects } = await link.call("app.state", {});
  assert.equal(shown[0].project, projects.find((project) => project.root === repo)?.id);

  // It has the focus: another call shows its conversation and does not touch the window.
  await callFrom(root, "second", repo, { agent: "codex" });
  await waitFor(() => shown.length === 2, { label: "the second call" });
  await delay(1_500);
  assert.equal(win.came, 1);
  assert.deepEqual(called, ["claude-code", "codex"]);
  assert.deepEqual(told, []);
});

test("ten calls within a second bring it forward once, and all of them are there", async (t) => {
  const { root, link, win, clean, shown } = mainOn(t);
  const { repo } = repository(clean);
  await link.start();
  await Promise.all(Array.from({ length: 10 }, (_, i) => callFrom(root, `many-${i}`, repo)));
  await waitFor(() => win.focused, { label: "the focus" });
  await delay(1_500);
  assert.equal(win.came, 1);
  assert.ok(shown.length >= 1);
  assert.equal((await link.call("app.state", {})).calls.length, 10);
});

test("a system that refuses the focus gives one notification, whose click shows the call", async (t) => {
  const { root, link, watch, win, clean, shown, told } = mainOn(t);
  const { repo } = repository(clean);
  win.gives = false;
  await link.start();
  await callFrom(root, "refused", repo);
  await waitFor(() => told.length === 1, { label: "the notification" });
  assert.equal(told[0].body, "LEMON is open for the Claude Code conversation");
  assert.equal(told[0].title, "repo");
  await delay(1_500);
  assert.equal(told.length, 1);
  watch.opened(told[0].about);
  assert.deepEqual(shown.at(-1), shown[0]);
  await waitFor(() => win.came === 2, { label: "the window to be asked again" });
  await delay(1_500);
  assert.equal(told.length, 1, "no notification about a click");
});

test("what called before the window brings nothing forward, but the conversation it was started for is shown", async (t) => {
  const own = cleanup(t);
  const { repo } = repository(own);
  const folder = join(own.dir(scratch("main-before")), "data");
  mkdirSync(folder, { mode: 0o700 });
  calledBefore(folder, "old", repo, Date.now() - 60_000);
  calledBefore(folder, "other", repo, Date.now() - 30_000);
  const wanted = { id: "claude-code/mine", at: Date.now() - 10_000 };
  calledBefore(folder, "mine", repo, wanted.at);
  const { link, watch, win, shown } = mainOn(t, { root: folder, wanted });
  await link.start();
  await waitFor(() => shown.length > 0, { label: "the call" });
  await delay(1_000);
  assert.deepEqual(
    shown.map(({ call }) => call),
    ["claude-code/mine"],
  );
  assert.equal(win.came, 0);
  // A second start for a conversation the host knows shows it at once.
  watch.want({ id: "claude-code/old", at: Date.now() });
  assert.equal(shown.at(-1).call, "claude-code/old");
});

test("a request of a conversation gives one notification, whose click opens it while it waits", async (t) => {
  const { root, link, watch, win, clean, shown, told, back } = mainOn(t);
  const { repo } = repository(clean);
  win.gives = false;
  await link.start();
  await callFrom(root, "asking", repo);
  await waitFor(() => told.length === 1, { label: "the notification of the call" });
  const requests = async () => (await link.call("app.state", {})).requests;

  const hook = askFrom(root, "asking", repo, "touch made.txt");
  await waitFor(() => told.length === 2, { label: "the notification of the request" });
  assert.deepEqual(
    [told[1].title, told[1].body],
    ["repo", "Claude Code asks: Run touch made.txt?"],
  );
  const [request] = await requests();
  watch.opened(told[1].about);
  assert.equal(shown.at(-1).request, request.id);
  await link.call("approval.decide", {
    approval: request.id,
    decision: "allow",
    change: "allowed",
  });
  assert.equal((await hook.done).json.hookSpecificOutput.decision.behavior, "allow");
  await waitFor(async () => (await requests()).every((one) => one.state === "ended"), {
    label: "the end of the request",
  });
  await waitFor(() => back.length === 1, { label: "the notification to go" });
  assert.deepEqual(back, [told[1].body]);
  watch.opened(told[1].about);
  assert.deepEqual(
    [shown.at(-1).project, shown.at(-1).request],
    [request.project, null],
    "one that ended opens the project alone",
  );

  // Two at once are one notification; a host that is started again tells none of them again.
  const two = ["touch a.txt", "touch b.txt"].map((command) =>
    askFrom(root, "asking", repo, command),
  );
  await waitFor(() => told.length === 3, { label: "the notification of both" });
  assert.equal(told[2].body, "2 waiting requests");
  await tell(root, "shutdown").catch(() => undefined);
  await waitFor(() => link.current.state !== "ready", { label: "the host to go", interval: 5 });
  await waitFor(() => link.current.state === "ready", { label: "the host to come back" });
  // The hooks ask the next host again, and their requests wait there (docs/inside.md section 10).
  const open = async () => (await requests()).filter((one) => one.state === "open");
  await waitFor(async () => (await open()).length === 2, {
    label: "both requests in the next host",
  });
  await delay(3_000);
  assert.equal(told.length, 3);
  for (const { id } of await open())
    await link.call("approval.decide", {
      approval: id,
      decision: "allow",
      change: "allowed-" + id,
    });
  for (const { done } of two)
    assert.equal((await done).json.hookSpecificOutput.decision.behavior, "allow");
});

test("a plan that is finished gives a notification of its own", async (t) => {
  const { root, link, watch, win, clean, told, shown } = mainOn(t);
  const { repo } = repository(clean);
  await link.start();
  await callFrom(root, "planner", repo);
  await waitFor(() => win.focused, { label: "the focus" });
  const conversation = { agent: "claude-code", conversation: "planner" };
  const plan = {
    title: "Monthly limits",
    features: [{ name: "Limits", steps: [{ id: "one", name: "Store them", size: 1 }] }],
  };
  await tell(root, "plan.set", { ...conversation, plan, change: "set" });
  const report = (op) =>
    tell(root, "plan.report", { ...conversation, changes: [{ op, step: "one" }], change: op });
  await report("start");
  win.focused = false;
  await delay(500);
  assert.deepEqual(told, []);
  await report("done");
  await waitFor(() => told.length === 1, { label: "the notification" });
  assert.deepEqual([told[0].title, told[0].body], ["repo", "The plan is finished: Monthly limits"]);
  watch.opened(told[0].about);
  assert.equal(shown.at(-1).project, shown[0].project);
  await delay(1_000);
  assert.equal(told.length, 1);
});

test("closing asks while work runs that was started here, and not after it", async (t) => {
  const own = cleanup(t);
  const agents = standInAgents();
  own.dir(agents.dir);
  agents.scenario("claude", [{ expect: "user" }, { sleep: 60_000 }, { result: "Done." }]);
  process.env.LEMON_AGENT_BIN_DIR = agents.bin;
  t.after(() => delete process.env.LEMON_AGENT_BIN_DIR);
  const { root, link, clean } = mainOn(t);
  const { repo } = repository(clean);
  await link.start();
  const did = [];
  const closing = () =>
    new Closing({
      running: () => workOf((method, params) => link.call(method, params)),
      ask: (running) => did.push(running),
      close: () => did.push("close"),
    });
  closing().wanted();
  await waitFor(() => did.length === 1, { label: "the count" });
  assert.deepEqual(did, ["close"]);

  const { id: workspace } = await tell(root, "journal.open", { root: repo });
  const { session } = await link.call("session.start", {
    workspace,
    tool: "claude-code",
    mode: "direct",
    prompt: "Say something",
    change: "start",
  });
  const asked = closing();
  assert.equal(asked.wanted(), false);
  await waitFor(() => did.length === 2, { label: "the question" });
  assert.equal(did[1], 1);
  assert.equal(asked.wanted(), true);

  await link.call("session.stop", { session, change: "stop" });
  await waitFor(async () => (await workOf((m, p) => link.call(m, p))) === 0, { label: "its end" });
  closing().wanted();
  await waitFor(() => did.length === 3, { label: "the count" });
  assert.equal(did[2], "close");
});

test("a file is opened from the project and its worktrees and from nowhere else", async (t) => {
  const { root, link, clean } = mainOn(t);
  const made = repository(clean);
  const wt = made.worktree("limits");
  writeFileSync(join(wt, "only-here.txt"), "1\n");
  writeFileSync(join(made.dir, "secret.txt"), "2\n");
  if (process.platform !== "win32") {
    symlinkSync("../secret.txt", join(made.repo, "leads-out.txt"));
    symlinkSync("src/a.txt", join(made.repo, "stays.txt"));
  }
  await link.start();
  await callFrom(root, "files", made.repo);
  const ask = (method, params) => link.call(method, params);
  const [{ id: project }] = (await link.call("app.state", {})).projects;
  const open = (path, tree) => fileToOpen(ask, { project, path, ...(tree ? { tree } : {}) });

  assert.equal(await open("src/a.txt"), join(made.repo, "src", "a.txt"));
  assert.equal(await open("only-here.txt", "../wt"), join(wt, "only-here.txt"));
  for (const [path, tree] of [
    ["../secret.txt"],
    [join(made.dir, "secret.txt")],
    ["secret.txt", ".."],
    ["secret.txt", made.dir],
    ["gone.txt"],
    ["src"],
    ...(process.platform === "win32" ? [] : [["leads-out.txt"]]),
  ])
    await assert.rejects(open(path, tree), { name: "HostError" }, `${path} ${tree}`);
  if (process.platform !== "win32")
    assert.equal(await open("stays.txt"), join(made.repo, "stays.txt"));
  await assert.rejects(fileToOpen(ask, { project: "nobody", path: "src/a.txt" }), {
    name: "HostError",
  });
});
