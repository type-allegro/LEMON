// The permission hooks as the program speaks to the host (docs/desktop.md chapter 7): one connection
// that asks `approval.request` and then `approval.wait` second by second, with the real host.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  atEnd,
  Client,
  appHost,
  attachWindow,
  ensureHost,
  makeRepo,
  serve,
  waitFor,
} from "./support.mjs";

ensureHost();

const CONVERSATION = "0a1b2c3d-0000-4000-8000-000000000001";
const bash = (command) => ({
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command, description: "Synthetic" },
});
const LEAVE = { leave: true };

/** The host of a window with a project whose conversations called LEMON. */
async function start(t, { attach = true } = {}) {
  const host = await appHost(t);
  const { dir, repo } = makeRepo();
  host.clean.dir(dir);
  const { id } = await host.client.rpc("journal.open", { root: repo });
  const db = new DatabaseSync(join(host.root, "journal.sqlite"));
  atEnd(t, () => db.close());
  db.exec("PRAGMA busy_timeout=5000");
  // What `call.open` stores of a call.
  for (const agent of ["claude-code", "codex", "cursor"])
    db.prepare(
      `INSERT INTO called(agent, conversation, workspace, cwd, called, times, seq)
       VALUES (?, ?, ?, ?, 5, 1, 1)`,
    ).run(agent, CONVERSATION, id, repo);
  const window = attach ? await attachWindow(t, host.root) : null;
  /** A hook program: one connection that asks and then waits. */
  const hook = (agent = "claude-code") => {
    const client = new Client(host.root);
    t.after(() => client.close());
    return {
      client,
      ask: (payload) =>
        client.rpc("approval.request", {
          agent,
          conversation: CONVERSATION,
          payload: { ...payload, cwd: repo },
          process: null,
        }),
      wait: (id, timeoutMs = 1000) => client.rpc("approval.wait", { ids: [id], timeoutMs }),
    };
  };
  return { ...host, repo, workspace: id, db, window, hook };
}

const decide = (client, approval, decision, more = {}) =>
  client.rpc("approval.decide", { approval, decision, change: `${approval}-${decision}`, ...more });
const pending = async (host) =>
  (await host.client.rpc("approval.list", { workspace: host.workspace, state: "pending" }))
    .approvals;

test("a hook waits second by second and hears the answer of the window at once", async (t) => {
  const host = await start(t);
  const hook = host.hook();
  const { approval, decided } = await hook.ask(bash("make all"));
  assert.equal(decided, null);
  assert.equal(approval.title.text, "Run make all");
  const asked = performance.now();
  assert.deepEqual(await hook.wait(approval.id), { decided: [], leave: [] });
  assert.ok(performance.now() - asked > 900);
  const wait = hook.wait(approval.id).then((answer) => ({ answer, at: performance.now() }));
  await delay(100);
  const pressed = performance.now();
  await decide(host.window.client, approval.id, "deny", { reason: "Use the other target." });
  const { answer, at } = await wait;
  assert.ok(at - pressed < 500, `${at - pressed} ms`);
  assert.deepEqual(answer.decided, [
    {
      approval: approval.id,
      decision: "deny",
      message: 'The person denied this and wrote in the LEMON window: "Use the other target."',
    },
  ]);
});

test("three hooks leave within 1 s when the window is killed", async (t) => {
  const host = await start(t);
  const hooks = [host.hook(), host.hook("codex"), host.hook()];
  const ids = [];
  for (const hook of hooks) ids.push((await hook.ask(bash("make all"))).approval.id);
  const waits = hooks.map(async (hook, i) => {
    let answer;
    do answer = await hook.wait(ids[i]);
    while (answer.leave.length === 0);
    return { answer, at: performance.now() };
  });
  await delay(300);
  const killed = performance.now();
  host.window.hang();
  host.window.client.child.kill("SIGKILL");
  for (const [i, { answer, at }] of (await Promise.all(waits)).entries()) {
    assert.deepEqual(answer, { decided: [], leave: [ids[i]] });
    assert.ok(at - killed < 1000, `${at - killed} ms`);
  }
  assert.deepEqual(await host.hook().ask(bash("make all")), LEAVE);
});

test("a window that hangs lets the hooks go when its lease is over", async (t) => {
  const host = await start(t);
  const hook = host.hook();
  const { approval } = await hook.ask(bash("make all"));
  host.window.hang();
  const began = performance.now();
  const { leave } = await hook.wait(approval.id, 20_000);
  assert.deepEqual(leave, [approval.id]);
  assert.ok(performance.now() - began < 5000);
});

test("a hook that is killed closes its card, and a late answer says so", async (t) => {
  const host = await start(t);
  const hook = host.hook();
  const { approval } = await hook.ask(bash("make all"));
  const other = await host.hook().ask(bash("make more"));
  const wait = hook.wait(approval.id).catch(() => null);
  hook.client.child.kill("SIGKILL");
  await wait;
  await waitFor(async () => (await pending(host)).length === 1, { label: "the closed card" });
  assert.deepEqual(
    (await pending(host)).map((one) => one.id),
    [other.approval.id],
  );
  await assert.rejects(
    decide(host.window.client, approval.id, "allow"),
    /The agent withdrew this request before you answered/,
  );
});

test("the 65th hook passes at once", async (t) => {
  const host = await start(t);
  const hooks = Array.from({ length: 4 }, () => host.hook());
  for (let i = 0; i < 64; i++) {
    const { approval } = await hooks[i % 4].ask(bash(`make part-${i}`));
    assert.ok(approval.id);
  }
  assert.deepEqual(await host.hook().ask(bash("make one-more")), LEAVE);
  assert.equal((await pending(host)).length, 64);
});

test("of two answers at once one counts", async (t) => {
  const host = await start(t);
  const hook = host.hook();
  const { approval } = await hook.ask(bash("make all"));
  const other = host.hook().client;
  const answers = await Promise.allSettled([
    decide(host.window.client, approval.id, "allow"),
    decide(other, approval.id, "deny"),
  ]);
  assert.equal(answers.filter((one) => one.status === "fulfilled").length, 1);
  const { decided } = await hook.wait(approval.id);
  const won = answers[0].status === "fulfilled" ? "allow" : "deny";
  assert.equal(decided[0].decision, won);
});

test("Codex goes back to its terminal after the time of the settings", async (t) => {
  const host = await start(t);
  host.db.prepare("INSERT INTO app_settings(key, value) VALUES ('codexWaitMs', '1500')").run();
  const hook = host.hook("codex");
  const { approval } = await hook.ask(bash("make all"));
  const began = performance.now();
  let answer;
  do answer = await hook.wait(approval.id);
  while (answer.leave.length === 0);
  const after = performance.now() - began;
  assert.ok(after > 1300 && after < 2200, `${after} ms`);
  await hook.client.close();
  await assert.rejects(
    decide(host.window.client, approval.id, "allow"),
    /This request is in Codex now/,
  );
  // The end of a hook that was let go closes nothing: the terminal asks still.
  assert.equal((await pending(host)).length, 1);
});

// The computer's clock says nothing of how long a hook waits: it can be set, and it goes on in a sleep.
// What a clock that was set leaves behind is a request whose time is another one than that of now.
test("a clock that was set moves the end of a hook's wait neither way", async (t) => {
  const host = await start(t);
  const set = host.db.prepare("INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)");
  set.run("codexWaitMs", "1500");
  const requests = {
    codex: bash("make all"),
    cursor: { hook_event_name: "beforeShellExecution", command: "git push --force" },
  };
  for (const [agent, payload] of Object.entries(requests))
    for (const [clock, moved] of [
      ["set back by an hour", 3_600_000],
      ["set forth by an hour, or a sleep", -3_600_000],
    ]) {
      const about = `${agent}, ${clock}`;
      const hook = host.hook(agent);
      const began = performance.now();
      const { approval } = await hook.ask(payload);
      host.db.prepare("UPDATE asks SET at=at+? WHERE id=?").run(moved, approval.id);
      let answer;
      do answer = await hook.wait(approval.id);
      while (answer.leave.length === 0 && performance.now() - began < 5000);
      const after = performance.now() - began;
      assert.deepEqual(answer.leave, [approval.id], about);
      assert.ok(after > 1400 && after < 2500, `${about}: ${after} ms`);
    }
});

test("a host without a window asks nobody", async (t) => {
  const host = await start(t, { attach: false });
  assert.deepEqual(await host.hook().ask(bash("make all")), LEAVE);
  assert.deepEqual(await pending(host), []);
  await host.stop();
  // Nor does one that serves the engine alone.
  const engine = host.clean.host(await serve(host.root));
  assert.deepEqual(await host.hook().ask(bash("make all")), LEAVE);
  await engine.stop();
});
