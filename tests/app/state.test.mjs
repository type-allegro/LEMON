// What the window reads of the host (docs/desktop.md chapters 6, 9 and 14.4), with the real host.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  Client,
  appHost,
  attachWindow,
  calledNow,
  ensureHost,
  hook,
  makeRepo,
  record,
  scratch,
  waitFor,
} from "./support.mjs";

ensureHost();

const parts = (state) =>
  ["projects", "calls", "requests", "plan"].filter((part) => part in state).join(" ");

test("a window that waits wakes up and reads only what changed", async (t) => {
  const { client, root, clean } = await appHost(t);
  const made = makeRepo();
  clean.dir(made.dir);
  const { project } = await client.rpc("call.open", { call: calledNow(root, "c-1", made.repo) });
  const window = await attachWindow(t, root, { project: project.id });
  let state = await window.client.rpc("app.state", { project: project.id });
  assert.equal(parts(state), "projects calls requests plan");
  assert.equal(state.projects[0].id, project.id);

  /** Waits as the window does until a part changes, and answers the parts. */
  const next = async (change) => {
    const reader = new Client(root);
    try {
      const changed = (async () => {
        for (;;) {
          await reader.rpc("journal.wait", { after: state.seq, timeoutMs: 10_000 });
          state = await reader.rpc("app.state", { project: project.id, after: state.seq });
          if (parts(state)) return parts(state);
        }
      })();
      await change();
      return await changed;
    } finally {
      await reader.close();
    }
  };
  const prompt = hook("c-1", "UserPromptSubmit", made.repo, { prompt: "Add a cart" });
  assert.equal(await next(() => record(root, prompt)), "calls");
  assert.equal(state.calls[0].title, "Add a cart");
  // A branch has no row: the look finds it.
  const head = join(made.repo, ".git", "HEAD");
  assert.equal(await next(() => writeFileSync(head, "ref: refs/heads/cart\n")), "projects");
  assert.equal(state.projects[0].branch, "cart");
});

test("what another one saw first still wakes the window", async (t) => {
  const { client, root, clean } = await appHost(t);
  const made = makeRepo();
  clean.dir(made.dir);
  const { project } = await client.rpc("call.open", { call: calledNow(root, "c-1", made.repo) });
  const { client: window } = await attachWindow(t, root, { project: project.id });
  const reader = new Client(root);
  t.after(() => reader.close());
  /** The answer the window gets after `change`, when `client` asks before the host looks. */
  const after = async (change, seen) => {
    const { seq } = await window.rpc("app.state", {});
    change();
    await waitFor(async () => seen(await client.rpc("app.state", {})), { interval: 5 });
    await reader.rpc("journal.wait", { after: seq, timeoutMs: 5_000 });
    return window.rpc("app.state", { after: seq });
  };
  // A branch has no row, and neither has the time for which a request that ended is listed.
  const head = join(made.repo, ".git", "HEAD");
  const isCart = ({ projects }) => projects[0].branch === "cart";
  const state = await after(() => writeFileSync(head, "ref: refs/heads/cart\n"), isCart);
  assert.ok(state.projects && isCart(state), JSON.stringify(state));
  const { approval } = await client.rpc("approval.request", {
    agent: "claude-code",
    conversation: "c-1",
    payload: {
      hook_event_name: "PermissionRequest",
      session_id: "c-1",
      cwd: made.repo,
      tool_name: "Bash",
      tool_input: { command: "npm install" },
      permission_mode: "default",
    },
    process: null,
  });
  await client.rpc("approval.decide", { approval: approval.id, decision: "allow", change: "one" });
  const left = await after(
    () => {},
    ({ requests }) => requests.length === 0,
  );
  assert.deepEqual(left.requests, []);
});

test("what the window showed and set is there after a restart", async (t) => {
  const host = await appHost(t);
  const folder = host.clean.dir(scratch("folder"));
  const call = calledNow(host.root, "c-1", folder);
  const { project } = await host.client.rpc("call.open", { call });
  const before = Date.now();
  const window = await attachWindow(t, host.root, { project: project.id });
  await window.client.rpc("app.settings", { codexWaitMs: 30_000, change: "shorter" });
  await window.close();
  await host.stop();
  const { client } = await appHost(t, { root: host.root, clean: host.clean });
  const [shown] = (await client.rpc("app.state")).projects;
  assert.ok(shown.opened >= before, `${shown.opened}`);
  assert.deepEqual(await client.rpc("app.settings"), { codexWaitMs: 30_000 });
});

test("an emptied project is gone, and its conversation is read again from its first line", async (t) => {
  const { client, root, clean } = await appHost(t);
  await attachWindow(t, root);
  const made = makeRepo();
  clean.dir(made.dir);
  const slug = made.repo.replace(/[^A-Za-z0-9]/g, "-");
  const folder = join(process.env.CLAUDE_CONFIG_DIR, "projects", slug);
  mkdirSync(folder, { recursive: true });
  const id = "11111111-2222-4333-8444-555555555555";
  const transcript = join(folder, `${id}.jsonl`);
  const line = {
    parentUuid: null,
    isSidechain: false,
    type: "user",
    message: { role: "user", content: "Add a cart" },
    uuid: "aaaaaaaa-0000-4000-8000-000000000001",
    timestamp: new Date().toISOString(),
    cwd: made.repo,
    sessionId: id,
    version: "2.1.0",
  };
  writeFileSync(transcript, JSON.stringify(line) + "\n");
  const call = calledNow(root, id, made.repo, { transcript });
  const title = async () => (await client.rpc("call.list")).calls[0]?.title;
  const { project } = await client.rpc("call.open", { call });
  await waitFor(async () => (await title()) === "Add a cart", { timeout: 15_000, label: "title" });

  const left = await client.rpc("app.empty", { project: project.id, change: "empty" });
  assert.deepEqual(left.projects, []);
  assert.deepEqual((await client.rpc("app.state")).projects, []);
  await client.rpc("call.open", { call: { ...call, called: Date.now() } });
  await waitFor(async () => (await title()) === "Add a cart", {
    timeout: 15_000,
    label: "the title after the project was emptied",
  });
});
