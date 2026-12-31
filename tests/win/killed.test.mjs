// What is killed, and what then (docs/desktop.md section 16.2), as Windows does it: a process is
// ended at once, hears nothing of it, and its children are left alone.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { desk, kill, own, runs } from "./desk.mjs";
import { ONLY_WINDOWS, binary, calledNow, ensureHost, environment, waitFor } from "./support.mjs";

if (!ONLY_WINDOWS) ensureHost();

const SILENT = [0, "", ""];
const said = ({ code, stdout, stderr }) => [code, stdout, stderr];

test("a hook that is killed takes its card away", { skip: ONLY_WINDOWS }, async (t) => {
  const at = await desk(t);
  const hook = await at.asks("one");
  const other = await at.asks("two");
  await kill(hook.child.pid);
  const killed = performance.now();
  await waitFor(async () => (await at.cards()).length === 1, { label: "the card that goes" });
  assert.ok(performance.now() - killed < 2000);
  assert.ok((await at.cards())[0].call.endsWith("two"));
  assert.ok(runs(other.child.pid), "the other one waits");
  assert.equal(await at.ended("one"), null, "its conversation goes on");
});

test(
  "an agent that is killed ends its conversation and its card",
  { skip: ONLY_WINDOWS },
  async (t) => {
    const at = await desk(t);
    // The agent starts the hook, as Claude Code does it, and is all that knows of it.
    const payload = JSON.stringify(at.payload("one"));
    const script = `const hook = require("node:child_process").spawn(${JSON.stringify(binary)},
      ["hook", "claude-code"], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
    process.stdin.once("data", () => hook.stdin.end(${JSON.stringify(payload)}));
    console.log(hook.pid);`;
    const agent = own(t, ["-e", script], {
      env: environment(at.root),
      stdio: ["pipe", "pipe", "inherit"],
    });
    const started = Date.now();
    const hook = Number(await once(agent.stdout, "data"));
    const call = calledNow(at.root, "one", at.cwd, { process: { pid: agent.pid, start: started } });
    await at.client.rpc("call.open", { call });
    agent.stdin.write("ask");
    await waitFor(async () => (await at.cards()).length === 1, { label: "the card" });
    await kill(agent.pid);
    await waitFor(() => !runs(hook), { label: "the end of its hook" });
    await waitFor(async () => (await at.cards()).length === 0, { label: "the card that goes" });
    const ended = await waitFor(() => at.ended("one"), { label: "the end of the conversation" });
    assert.equal(ended.how, "gone");
  },
);

test(
  "a window that is killed lets the hooks go, and its host ends",
  { skip: ONLY_WINDOWS },
  async (t) => {
    const at = await desk(t);
    const hooks = [await at.asks("one"), await at.asks("two")];
    await kill(at.window.pid);
    const killed = performance.now();
    for (const hook of hooks) assert.deepEqual(said(await hook.done), SILENT);
    // Section 16.2: 1 s, and as much again for a busy computer.
    assert.ok(performance.now() - killed < 2000);
    await waitFor(() => !runs(at.host), { timeout: 20_000, label: "the end of the host" });
    assert.ok(performance.now() - killed > 9000, "the host waits 10 s for another window");
  },
);

test(
  "a host that is killed lets the hooks go and loses nothing",
  { skip: ONLY_WINDOWS },
  async (t) => {
    const at = await desk(t);
    const hook = await at.asks("one");
    const [card] = await at.cards();
    await kill(at.host);
    const killed = performance.now();
    assert.deepEqual(said(await hook.done), SILENT);
    // Section 7.11: the hook looks for the next host for 20 s, and none comes here.
    const waited = performance.now() - killed;
    assert.ok(waited > 19_000 && waited < 22_500, `${waited} ms`);
    await at.start();
    await at.open();
    const { calls, requests } = await at.client.rpc("app.state");
    assert.deepEqual(
      calls.map(({ id }) => id),
      ["claude-code/one"],
    );
    // Nobody listens to its answer any more: the agent asks in the terminal.
    assert.deepEqual(
      requests.map(({ id, where, can }) => [id, where, can]),
      [[card.id, "terminal", []]],
    );
  },
);
