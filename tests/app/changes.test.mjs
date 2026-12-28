// What was changed today, by task (docs/desktop.md sections 12.7 to 12.9), with the real host: the
// conversations call LEMON with the real hook program and are told by their transcripts, the person
// saves files, and a Run works in copies. In every case the page (`app.changes`), the lines
// (`changes.list`, `changes.file`) and what an undo takes back (`revert.preview`) have the same numbers.
import assert from "node:assert/strict";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { standInAgents } from "../ext/support/standin.mjs";
import { TEN, files, said, start, ten } from "./day.mjs";
import { cleanup, ensureHost, git, scratch, waitFor, write } from "./support.mjs";

ensureHost();

test("two agents and the person in one project, and one file two tasks changed", async (t) => {
  const at = await start(t, { "src/a.ts": TEN, "src/날짜 b.ts": TEN, "notes.md": "a\n" });
  const one = await at.talk("claude-code", "claude-0001");
  const two = await at.talk("codex", "0a1b2c3d-0000-7000-8000-000000000002");
  const first = await one.asked("Change the first line");
  const second = await two.asked("Change the last line");
  await one.writes("src/a.ts", ten({ 1: "one" }));
  await two.writes("src/a.ts", ten({ 1: "one", 10: "ten" }));
  await two.writes("src/날짜 b.ts", ten({ 5: "five" }));
  const both = [
    `${second} [codex] m src/a.ts +1 -1; m src/날짜 b.ts +1 -1`,
    `${first} [claude-code] m src/a.ts +1 -1`,
  ];
  await at.until(both, ["m src/a.ts +2 -2", "m src/날짜 b.ts +1 -1"]);
  await one.done();
  await two.done();
  // The person saves a file in the editor; nobody tells the host.
  await delay(1500);
  write(at.repo, "notes.md", "a\nb\n");
  const { sets } = await at.until(
    ["own [] m notes.md +1 -0", ...both],
    ["m notes.md +1 -0", "m src/a.ts +2 -2", "m src/날짜 b.ts +1 -1"],
  );
  const early = sets.at(-1).at;
  assert.deepEqual(said(await at.changes(early)), [both[1]], "as it was after the first edit");
  assert.deepEqual(files((await at.changes(early)).files), ["m src/a.ts +1 -1"]);

  // Undone alone, the first task leaves the line of the second.
  await at.undo({ kind: "file", scope: at.scope(first), path: "src/a.ts", tree: "" });
  assert.equal(at.reads("src/a.ts"), ten({ 10: "ten" }));
  await at.until(
    ["own [] m notes.md +1 -0", both[0], `${first} [claude-code] m src/a.ts +0 -0 (back)`],
    ["m notes.md +1 -0", "m src/a.ts +1 -1", "m src/날짜 b.ts +1 -1"],
  );
  const { events } = await at.client.rpc("app.events", { project: at.project, kinds: ["undo"] });
  assert.deepEqual(
    events.map((event) => [event.actor, `prompt:${event.prompt}`, event.files]),
    [["person", first, ["src/a.ts"]]],
    "the undo stands on the track of the task",
  );
});

test("an undo stops no agent that works, and what it does next counts as before", async (t) => {
  const at = await start(t, { "a.ts": TEN, "b.ts": TEN });
  const one = await at.talk("claude-code", "claude-0001");
  const first = await one.asked("The first line");
  await one.writes("a.ts", ten({ 1: "x" }));
  const second = await one.asked("The next file");
  await one.writes("b.ts", ten({ 2: "y" }));
  await at.until([`${second} [claude-code] m b.ts +1 -1`, `${first} [claude-code] m a.ts +1 -1`]);
  const state = async () => (await at.client.rpc("call.list", {})).calls.map((call) => call.state);
  assert.deepEqual(await state(), ["working"]);
  const preview = await at.engine("revert.preview", { target: at.some(first, "a.ts") });
  assert.deepEqual([preview.ok, preview.pause], [true, null]);
  await at.undo(at.some(first, "a.ts"));
  assert.equal(at.reads("a.ts"), TEN);
  assert.deepEqual(await state(), ["working"]);
  await one.writes("b.ts", ten({ 2: "y", 3: "z" }));
  await at.until([
    `${second} [claude-code] m b.ts +2 -2`,
    `${first} [claude-code] m a.ts +0 -0 (back)`,
  ]);
});

test("a later change on the same lines is refused with the agent, its task and the time", async (t) => {
  const at = await start(t, { "a.ts": TEN, "b.ts": TEN });
  const one = await at.talk("claude-code", "claude-0001");
  const two = await at.talk("codex", "0a1b2c3d-0000-7000-8000-000000000002");
  const first = await one.asked("The first line");
  await one.writes("a.ts", ten({ 1: "x" }));
  await one.writes("b.ts", ten({ 1: "x" }));
  const second = await two.asked("The same line");
  await two.writes("a.ts", ten({ 1: "y" }));
  await one.done();
  await two.done();
  const { sets } = await at.until([
    `${second} [codex] m a.ts +1 -1`,
    `${first} [claude-code] m a.ts +1 -1; m b.ts +1 -1`,
  ]);
  const preview = await at.engine("revert.preview", { target: at.some(first, "a.ts", "b.ts") });
  assert.equal(preview.ok, false);
  const { actor, by, task, time, path } = preview.refusal.args;
  assert.deepEqual(
    { actor, by, task, time, path },
    { actor: "codex", by: "Codex", task: second, time: sets[0].at, path: "a.ts" },
  );
  assert.equal(at.reads("b.ts"), ten({ 1: "x" }), "a preview writes nothing");
  await at.undo(at.some(first, "b.ts"));
  assert.equal(at.reads("b.ts"), TEN);
  assert.equal(at.reads("a.ts"), ten({ 1: "y" }));
});

test("a step that changes, and one that the plan drops", async (t) => {
  const at = await start(t);
  const one = await at.talk("claude-code", "claude-0001");
  const task = await one.asked("Export the dates");
  const plan = (ids, more) => {
    const steps = ids.map((id) => ({ id, name: id, size: 3, after: [] }));
    const whole = { title: "Dates", features: [{ name: "Dates", steps }], ...more };
    return at.plans(one, "plan.set", { plan: whole });
  };
  const report = (...changes) => at.plans(one, "plan.report", { changes });
  await plan(["read", "write"]);
  await report({ op: "start", step: "read" });
  await one.writes("read.ts", "r\n");
  await report({ op: "done", step: "read" }, { op: "start", step: "write" });
  await one.writes("write.ts", "w\n");
  await one.writes("read.ts", "r\nw\n");
  await at.until(
    [
      "step:write [claude-code] a write.ts +1 -0; m read.ts +1 -0",
      "step:read [claude-code] a read.ts +1 -0",
    ],
    ["a read.ts +2 -0", "a write.ts +1 -0"],
  );
  await plan(["write"], { replace: "One step is enough" });
  await at.until([
    "step:write [claude-code] a write.ts +1 -0; m read.ts +1 -0",
    `${task} [claude-code] a read.ts +1 -0`,
  ]);
});

test("a file made, renamed and deleted, and a commit that holds a part of it", async (t) => {
  const at = await start(t, { "old name.ts": TEN, "kept.ts": TEN });
  const one = await at.talk("codex", "0a1b2c3d-0000-7000-8000-000000000003");
  const task = await one.asked("Move it");
  await one.writes("draft.ts", "d\n");
  await one.writes("draft.ts", null);
  await one.writes("새 이름.ts", TEN);
  await one.writes("old name.ts", null);
  await one.writes("kept.ts", ten({ 3: "three" }));
  const set = [`${task} [codex] a 새 이름.ts +10 -0; d old name.ts +0 -10; m kept.ts +1 -1`];
  const all = ["m kept.ts +1 -1", "d old name.ts +0 -10", "a 새 이름.ts +10 -0"];
  const { sets } = await at.until(set, all);
  // git counts whole seconds.
  await delay(1100);
  git(at.repo, "add", "-A", "--", "old name.ts", "새 이름.ts");
  git(at.repo, "commit", "-q", "-m", "Move the file");
  await at.until(set, ["m kept.ts +1 -1"]);
  assert.deepEqual(files((await at.changes(sets[0].at)).files), all, "before the commit");
  assert.deepEqual(files((await at.changes(Date.now())).files), ["m kept.ts +1 -1"], "after it");
  await one.done();
  // The whole set, also what the commit holds.
  await at.undo(at.some(task, "kept.ts", "old name.ts", "새 이름.ts"));
  assert.equal(at.reads("old name.ts"), TEN);
  assert.ok(!existsSync(join(at.repo, "새 이름.ts")));
  await at.until(
    [`${task} [codex] a 새 이름.ts +0 -0; d old name.ts +0 -0; m kept.ts +0 -0 (back)`],
    ["a old name.ts +10 -0", "d 새 이름.ts +0 -10"],
  );
});

test("a folder without git keeps its changes until the day ends", async (t) => {
  const at = await start(t, { "a.ts": TEN }, { folder: true });
  const one = await at.talk("claude-code", "claude-0001");
  const task = await one.asked("Change the file");
  await one.writes("a.ts", ten({ 1: "x" }));
  await one.writes("new.ts", "n\n");
  await at.until(
    [`${task} [claude-code] m a.ts +1 -1; a new.ts +1 -0`],
    ["m a.ts +1 -1", "a new.ts +1 -0"],
  );
  await delay(5);
  at.since = Date.now();
  assert.deepEqual(await at.changes(), { sets: [], files: [] }, "another day");
});

/** Claude Code tells how its command in the background ended. */
const over = (one, id, status, how) =>
  one.line("queue-operation", {
    operation: "enqueue",
    content: [
      "<task-notification>",
      `<task-id>b-${id}</task-id>`,
      `<tool-use-id>${id}</tool-use-id>`,
      `<status>${status}</status>`,
      `<summary>Background command "${id}" ${how}</summary>`,
      "</task-notification>",
    ].join("\n"),
  });

/** Claude Code runs a command in the background: its result comes at once. */
const begins = (one, id, command) => {
  const input = { command, run_in_background: true };
  one.says({ type: "tool_use", id, name: "Bash", input });
  one.line("call-started", { toolUseId: id, name: "Bash", input });
  const content = [{ type: "tool_result", tool_use_id: id, content: "Running in the background." }];
  const result = { stdout: "", stderr: "", interrupted: false, backgroundTaskId: `b-${id}` };
  one.line("user", { message: { role: "user", content }, toolUseResult: result });
};

test("what the person writes right before a server is stopped is theirs", async (t) => {
  const at = await start(t, { "notes.md": "# Notes\n" });
  const one = await at.talk("claude-code", "claude-0001");
  await one.asked("Start the server");
  begins(one, "toolu_serve", "node serve.mjs");
  await one.done();
  await delay(3000);
  write(at.repo, "notes.md", "# Notes\n\nMine.\n");
  await delay(3000);
  assert.deepEqual(said(await at.asked()), []);
  over(one, "toolu_serve", "killed", "was stopped");
  await at.until(["own [] m notes.md +2 -0"], ["m notes.md +2 -0"]);
});

test("a command that goes on without its call holds the person's changes for ten seconds", async (t) => {
  const at = await start(t, { "lock.json": TEN, "notes.md": "# Notes\n" });
  const one = await at.talk("claude-code", "claude-0001");
  const task = await one.asked("Install the packages");
  begins(one, "toolu_install", "node install.mjs");
  await one.done();
  // The command writes a file after the turn, and its end is told four seconds after that.
  write(at.repo, "lock.json", ten({ 3: "installed" }));
  const seen = [];
  for (const end = Date.now() + 4000; Date.now() < end; await delay(500))
    seen.push(...said(await at.asked()));
  assert.deepEqual(seen, []);
  over(one, "toolu_install", "completed", "completed (exit code 0)");
  const installed = `${task} [claude-code] m lock.json +1 -1`;
  await at.until([installed], ["m lock.json +1 -1"]);
  // A server goes on: what the person writes beside it is told as theirs after ten seconds.
  begins(one, "toolu_serve", "node serve.mjs");
  await one.done();
  // A command that ended up to two seconds before could have written it.
  await delay(1500);
  write(at.repo, "notes.md", "# Notes\n\nMine.\n");
  const from = Date.now();
  await waitFor(async () => said(await at.asked()).length > 1, {
    label: "the person's change",
    timeout: 30_000,
  });
  assert.ok(Date.now() - from > 8000, `${Date.now() - from} ms`);
  await at.until(["own [] m notes.md +2 -0", installed], ["m lock.json +1 -1", "m notes.md +2 -0"]);
});

test("a result that takes long to write is all of the agents, and nothing of it the person's", async (t) => {
  const clean = cleanup(t);
  const agents = standInAgents();
  clean.dir(agents.dir);
  const config = join(clean.dir(scratch("git")), "gitconfig");
  appendFileSync(config, "");
  const env = { ...agents.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" };
  const paths = Array.from({ length: 1200 }, (_, n) => `many/f${n}.txt`);
  const at = await start(t, { "a.ts": TEN }, { env });
  const { client } = at;
  agents.scenario("claude", [
    { expect: "user" },
    ...paths.map((path) => ({ write: { path, text: "new\n" } })),
    { result: "Made many files." },
  ]);
  const { id: run } = await client.rpc("coderun.start", {
    workspace: at.project,
    title: "Many files",
    task: "Make many files",
    agents: [{ tool: "claude-code" }],
    verify: "git --version",
    command: "start",
  });
  await waitFor(async () => (await client.rpc("coderun.show", { run })).state === "verified", {
    timeout: 90_000,
    label: "the result",
  });
  const { digest } = await client.rpc("coderun.preview", { run });
  const from = performance.now();
  await client.rpc("coderun.approve", { run, digest, files: paths, command: "apply" });
  t.diagnostic(`written in ${Math.round(performance.now() - from)} ms`);
  // The look of the host at the project comes every two seconds, and takes a change after one more.
  await delay(4000);
  const { sets } = await at.asked();
  assert.deepEqual(
    sets.map((set) => [set.run, set.files.length]),
    [[run, paths.length]],
  );
});

test("a Run in its copies, applied and taken back", async (t) => {
  const clean = cleanup(t);
  const agents = standInAgents();
  clean.dir(agents.dir);
  const config = join(clean.dir(scratch("git")), "gitconfig");
  appendFileSync(config, "");
  const env = { ...agents.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" };
  const at = await start(t, { "both.ts": TEN, "a.ts": TEN }, { env });
  const { client } = at;
  agents.scenario("claude", [
    { expect: "user" },
    { write: { path: "both.ts", text: ten({ 1: "one" }) } },
    { result: "Changed the first line." },
  ]);
  agents.scenario("codex", [
    { expect: "user" },
    { write: { path: "both.ts", text: ten({ 10: "ten" }) } },
    { write: { path: "new.ts", text: "n\n" } },
    { sleep: 4000 },
    { result: "Changed the last line." },
  ]);
  const { id: run } = await client.rpc("coderun.start", {
    workspace: at.project,
    title: "Both ends",
    task: "Change both ends",
    agents: [{ tool: "claude-code" }, { tool: "codex" }],
    verify: "git --version",
    command: "start",
  });
  const scope = { run };
  const list = () => at.engine("changes.list", { scope });
  const copies = await waitFor(
    async () => {
      const { files: found } = await list();
      const both = found.find(({ path }) => path === "both.ts");
      return both?.run.parts.length === 2 && found.length === 2 && found;
    },
    { timeout: 20_000, label: "what both copies changed" },
  );
  assert.equal((await client.rpc("coderun.show", { run })).state, "running");
  assert.deepEqual(copies.map(({ path }) => path).sort(), ["both.ts", "new.ts"]);
  assert.deepEqual(await at.changes(), { sets: [], files: [] }, "nothing is in the folder yet");
  // Each copy beside the base, and no result.
  const shown = await at.engine("changes.file", { scope, path: "both.ts" });
  const parts = Object.fromEntries(shown.run.parts.map((part) => [part.agent, part.headText]));
  assert.deepEqual([shown.baseText, shown.headText], [TEN, null]);
  assert.deepEqual(Object.values(parts).sort(), [ten({ 1: "one" }), ten({ 10: "ten" })].sort());

  await waitFor(async () => (await client.rpc("coderun.show", { run })).state === "verified", {
    timeout: 60_000,
    label: "the result",
  });
  assert.deepEqual(await at.changes(), { sets: [], files: [] });
  const preview = await client.rpc("coderun.preview", { run });
  await client.rpc("coderun.approve", {
    run,
    digest: preview.digest,
    files: preview.files.map((file) => file.path),
    command: "apply",
  });
  const { events } = await client.rpc("app.events", { project: at.project });
  const task = `prompt:${events.find((e) => e.kind === "prompt" && e.text.text === "Change both ends").id}`;
  const both = `${task} [claude-code,codex] m both.ts +2 -2; a new.ts +1 -0`;
  const applied = await at.until([both], ["m both.ts +2 -2", "a new.ts +1 -0"]);
  const [set] = applied.sets;
  assert.equal(set.run, run);
  assert.deepEqual(await at.changes(set.at - 1), { sets: [], files: [] }, "before it was applied");
  // A conversation in the folder works beside it.
  const one = await at.talk("claude-code", "claude-0001");
  const beside = `${await one.asked("Another file")} [claude-code] m a.ts +1 -1`;
  await one.writes("a.ts", ten({ 2: "two" }));
  await one.done();
  await at.until([beside, both], ["m a.ts +1 -1", "m both.ts +2 -2", "a new.ts +1 -0"]);
  const after = await at.engine("changes.file", { scope, path: "both.ts" });
  assert.deepEqual([after.baseText, after.headText], [TEN, ten({ 1: "one", 10: "ten" })]);

  await at.undo({ kind: "run", run });
  assert.equal(at.reads("both.ts"), TEN);
  assert.ok(!existsSync(join(at.repo, "new.ts")));
  await at.until(
    [beside, `${task} [claude-code,codex] m both.ts +0 -0; a new.ts +0 -0 (back)`],
    ["m a.ts +1 -1"],
  );
  const undone = await client.rpc("app.events", { project: at.project, kinds: ["undo"] });
  assert.deepEqual(
    undone.events.map((event) => `prompt:${event.prompt}`),
    [task],
    "on the track of the Run",
  );
});

test("a request to apply names the files other work changed too", async (t) => {
  const clean = cleanup(t);
  const agents = standInAgents();
  clean.dir(agents.dir);
  const config = join(clean.dir(scratch("git")), "gitconfig");
  appendFileSync(config, "");
  const env = { ...agents.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" };
  const at = await start(t, { "a.ts": TEN, "b.ts": TEN }, { env });
  const { client } = at;
  agents.scenario("claude", [
    { expect: "user" },
    { write: { path: "a.ts", text: ten({ 1: "one" }) } },
    { write: { path: "b.ts", text: ten({ 1: "one" }) } },
    { result: "Done." },
  ]);
  const { id: run } = await client.rpc("coderun.start", {
    workspace: at.project,
    title: "The first line",
    task: "Change the first lines",
    agents: [{ tool: "claude-code" }],
    verify: "git --version",
    command: "start",
  });
  await waitFor(async () => (await client.rpc("coderun.show", { run })).state === "verified", {
    timeout: 60_000,
    label: "the result",
  });
  const shared = async () => {
    const { requests } = await client.rpc("app.state", { project: at.project });
    const request = requests.find(({ kind, state }) => kind === "apply" && state === "open");
    return request?.detail.shared;
  };
  assert.deepEqual(await waitFor(shared, { label: "the request to apply" }), []);
  const one = await at.talk("codex", "0a1b2c3d-0000-7000-8000-000000000004");
  await one.asked("The last line");
  await one.writes("b.ts", ten({ 10: "ten" }));
  assert.deepEqual(
    await waitFor(async () => (await shared())?.length && shared(), { label: "the shared file" }),
    ["b.ts"],
  );
});
