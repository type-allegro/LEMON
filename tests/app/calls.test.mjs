// Conversations that call LEMON, with the real host (docs/desktop.md chapter 5): the folder of the call
// files, the ends, and a host that is killed. A hook writes the file and then tells the host; the
// tests do the same.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  Client,
  SANDBOX,
  allEvents,
  appHost,
  attachWindow,
  cleanup,
  ensureHost,
  hook,
  makeRepo,
  record,
  scratch,
  serve,
  waitFor,
} from "./support.mjs";

ensureHost();

/** A data folder that only its owner opens, as the hook makes it. */
function dataFolder(clean) {
  const root = join(clean.dir(scratch("calls")), "data");
  mkdirSync(root, { mode: 0o700 });
  return root;
}

function repository(clean) {
  const made = makeRepo();
  clean.dir(made.dir);
  return made;
}

const called = (conversation, cwd, more = {}) => ({
  v: 1,
  agent: "claude-code",
  conversation,
  cwd,
  transcript: null,
  config: null,
  process: null,
  called: Date.now(),
  times: 1,
  ...more,
});

function writeCall(root, call) {
  const folder = join(root, "calls", call.agent);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, `${call.conversation}.json`), JSON.stringify(call), { mode: 0o600 });
}

/** What the hook of a call does: the file first. A host that starts forgets a call without one. */
async function open(client, root, call) {
  writeCall(root, call);
  return client.rpc("call.open", { call });
}

const list = async (client) => (await client.rpc("call.list")).calls;
const find = async (client, conversation) =>
  (await list(client)).find((call) => call.conversation === conversation);

async function kill(host) {
  const ended = once(host.process, "exit");
  host.process.kill("SIGKILL");
  await ended;
  await host.client.close();
}

test("a call that was written while no host ran appears after the start", async (t) => {
  const clean = cleanup(t);
  const root = dataFolder(clean);
  const { repo } = repository(clean);
  writeCall(root, called("early", repo));
  const { client } = await appHost(t, { root, clean });
  const call = await waitFor(() => find(client, "early"), { label: "the call" });
  assert.equal(call.state, "working");
  // One that comes while the host runs and that nobody tells it of.
  writeCall(root, called("later", repo, { agent: "codex" }));
  await waitFor(() => find(client, "later"), { timeout: 3_000, label: "the second call" });
  const { projects } = await client.rpc("app.state");
  assert.deepEqual(
    projects.map(({ name, branch, git }) => ({ name, branch, git })),
    [{ name: "repo", branch: "main", git: true }],
  );
});

test("a subfolder and a linked worktree belong to the project of their repository", async (t) => {
  const { client, root, clean } = await appHost(t);
  const made = repository(clean);
  const linked = made.worktree();
  const answers = [];
  for (const [conversation, cwd] of [
    ["top", made.repo],
    ["sub", join(made.repo, "src")],
    ["linked", linked],
  ]) {
    answers.push(await open(client, root, called(conversation, cwd)));
  }
  assert.equal(new Set(answers.map(({ project }) => project.id)).size, 1);
  assert.equal(answers[2].project.root, made.repo);
  assert.equal((await client.rpc("app.state")).projects.length, 1);
});

test("a call from the home folder has the home folder as its project", async (t) => {
  const { client, root } = await appHost(t);
  const { project } = await open(client, root, called("home", SANDBOX.home));
  assert.equal(project.name, basename(SANDBOX.home));
  assert.equal(project.root, SANDBOX.home);
  assert.equal(project.git, false);
  assert.equal(project.branch, null);
  assert.equal((await find(client, "home")).project, project.id);
});

test("a conversation ends the way its agent says, or when its process is gone", async (t) => {
  const { client, root, clean } = await appHost(t);
  await attachWindow(t, root);
  const { repo } = repository(clean);
  const agent = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => agent.kill("SIGKILL"));
  await once(agent, "spawn");
  const running = { pid: agent.pid, start: Date.now() };
  const ends = {
    cleared: { reason: "clear", next: "another" },
    switched: { reason: "resume", next: "another" },
    closed: { reason: "prompt_input_exit" },
    gone: null,
  };
  for (const how of Object.keys(ends)) {
    await open(client, root, called(how, repo, { process: running }));
    await record(root, hook(how, "UserPromptSubmit", repo, { prompt: `Work on ${how}` }));
    await waitFor(async () => (await find(client, how)).title === `Work on ${how}`);
  }
  for (const [how, end] of Object.entries(ends)) {
    if (!end) continue;
    const event = { agent: "claude-code", conversation: how, event: "end", ...end };
    assert.deepEqual(await client.rpc("call.event", event), { window: true, plan: null });
    assert.equal((await find(client, how)).ended.how, how);
  }
  await delay(6_000);
  assert.equal((await find(client, "gone")).state, "working", "its process runs");
  agent.kill("SIGKILL");
  const gone = await waitFor(
    async () => {
      const call = await find(client, "gone");
      return call.ended && call;
    },
    { label: "the end of the killed process" },
  );
  assert.equal(gone.ended.how, "gone");
  assert.equal(gone.state, "ended");
});

/** What must be the same however often the host was killed: no times and no numbers of rows. */
async function summary(client) {
  const state = await client.rpc("app.state");
  const events = [];
  for (const { id } of state.projects) events.push(...(await allEvents(client, id)));
  return {
    projects: state.projects.map(({ name, waiting }) => ({ name, waiting })),
    calls: state.calls
      .map(({ id, title, state, ended }) => ({ id, title, state, how: ended?.how ?? null }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
    events: events.map(({ kind, summary }) => `${kind} ${summary}`).sort(),
  };
}

test("a host that is killed between any two steps comes back to the same state", async (t) => {
  const clean = cleanup(t);
  const { repo } = repository(clean);
  const event = (conversation, agent, more) => (client) =>
    client.rpc("call.event", { agent, conversation, ...more });
  const steps = ({ first, second, again }) => [
    (_, root) => writeCall(root, first),
    (client) => client.rpc("call.open", { call: first }),
    (_, root) => record(root, hook("first", "UserPromptSubmit", repo, { prompt: "Add a cart" })),
    (_, root) => writeCall(root, second),
    (client) => client.rpc("call.open", { call: second }),
    event("first", "claude-code", { event: "end", reason: "clear", next: "third" }),
    (_, root) => writeCall(root, Object.assign(again, first, { called: Date.now(), times: 2 })),
    (client) => client.rpc("call.open", { call: again }),
    event("second", "codex", { event: "end", reason: "other" }),
  ];
  const run = async (killAfter) => {
    const root = dataFolder(clean);
    let host = await appHost(t, { root, clean });
    const calls = {
      first: called("first", repo),
      second: called("second", repo, { agent: "codex" }),
      again: {},
    };
    for (const [n, step] of steps(calls).entries()) {
      await step(host.client, root);
      if (n !== killAfter) continue;
      await kill(host);
      host = await appHost(t, { root, clean });
    }
    // The hook's document waits in the spool for a moment.
    await waitFor(async () => (await find(host.client, "first"))?.title === "Add a cart");
    const seen = await summary(host.client);
    await host.stop();
    return seen;
  };
  const whole = await run(-1);
  assert.deepEqual(whole.calls, [
    { id: "claude-code/first", title: "Add a cart", state: "working", how: null },
    { id: "codex/second", title: "Codex", state: "ended", how: "closed" },
  ]);
  for (const n of steps({}).keys()) assert.deepEqual(await run(n), whole, `killed after step ${n}`);
});

test("a host that is killed while it takes a call in has the call once after the start", async (t) => {
  const clean = cleanup(t);
  const { repo } = repository(clean);
  for (const wait of [0, 1, 2, 4, 8, 16]) {
    const root = dataFolder(clean);
    const first = await appHost(t, { root, clean });
    const call = called("c-1", repo);
    writeCall(root, call);
    const asked = first.client.rpc("call.open", { call }).catch(() => undefined);
    await delay(wait);
    await kill(first);
    await asked;
    const { client, stop } = await appHost(t, { root, clean });
    await waitFor(() => find(client, "c-1"), { label: "the call" });
    const state = await client.rpc("app.state");
    assert.equal(state.calls.length, 1);
    const starts = (await allEvents(client, state.projects[0].id)).length;
    assert.equal(starts, 1, `killed after ${wait} ms`);
    await stop();
  }
});

test("ten calls at the same moment are all taken in", async (t) => {
  const { client, root, clean } = await appHost(t);
  const { repo } = repository(clean);
  const hooks = Array.from({ length: 10 }, () => new Client(root));
  t.after(() => Promise.all(hooks.map((one) => one.close())));
  const calls = hooks.map((_, n) => called(`c-${n}`, repo));
  const answers = await Promise.all(
    hooks.map((one, n) => {
      writeCall(root, calls[n]);
      return one.rpc("call.open", { call: calls[n] });
    }),
  );
  assert.equal(new Set(answers.map(({ project }) => project.id)).size, 1);
  assert.equal((await list(client)).length, 10);
  // The same conversation ten times is one.
  await Promise.all(hooks.map((one) => one.rpc("call.open", { call: calls[0] })));
  await delay(1_500);
  const state = await client.rpc("app.state");
  assert.equal(state.calls.length, 10);
  assert.equal(state.projects.length, 1);
  assert.equal((await allEvents(client, state.projects[0].id)).length, 10);
});

test("a host without a window's switch leaves the call files alone", async (t) => {
  const clean = cleanup(t);
  const root = dataFolder(clean);
  const { repo } = repository(clean);
  writeCall(root, called("c-1", repo));
  const { client } = clean.host(await serve(root));
  await delay(2_500);
  assert.deepEqual(await list(client), []);
});
