// The host of a window reads the transcripts of the conversations that called LEMON, from their first
// line and as they are written (docs/desktop.md chapter 6), with the real host program.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  SANDBOX,
  appHost,
  attachWindow,
  cleanup,
  ensureHost,
  hook,
  makeRepo,
  record,
  scratch,
  storeCall,
  waitFor,
} from "./support.mjs";

ensureHost();

/** Runs `body` on the journal of a host, beside it. */
function onJournal(root, body) {
  const db = new DatabaseSync(join(root, "journal.sqlite"), { timeout: 5000 });
  try {
    return body(db);
  } finally {
    db.close();
  }
}

/** What a call leaves: its file, and the row that tells the reader of it. */
function call(root, { agent = "claude-code", conversation, cwd, transcript, workspace }) {
  const file = join(root, "calls", agent, `${conversation}.json`);
  mkdirSync(dirname(file), { recursive: true });
  const called = Date.now();
  writeFileSync(
    file,
    JSON.stringify({ v: 1, agent, conversation, cwd, transcript, called, times: 1 }),
  );
  storeCall(root, { agent, conversation, workspace, cwd, transcript, called });
}

/** The lines Claude Code writes for a turn with one command. */
function turn(conversation, cwd, n, at) {
  const line = (type, more, after) => ({
    type,
    uuid: `${conversation}-${n}-${after}`,
    sessionId: conversation,
    cwd,
    version: "2.1.358",
    timestamp: new Date(at + after * 100).toISOString(),
    ...more,
  });
  const message = (content, after) =>
    line(
      "assistant",
      {
        message: {
          id: `msg_${n}_${after}`,
          role: "assistant",
          model: "claude-opus-5-6",
          content,
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      },
      after,
    );
  const id = `toolu_${n}`;
  const input = { command: `echo ${n}` };
  return [
    line("user", { message: { role: "user", content: `Step ${n}` } }, 0),
    message([{ type: "tool_use", id, name: "Bash", input }], 1),
    line("call-started", { toolUseId: id, name: "Bash", input }, 2),
    line(
      "user",
      {
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: id, content: `${n}` }],
        },
        toolUseResult: { stdout: `${n}`, stderr: "", interrupted: false },
      },
      3,
    ),
    message([{ type: "text", text: `Done with ${n}` }], 4),
  ];
}

const text = (lines) => lines.map((line) => JSON.stringify(line) + "\n").join("");

/** Where Claude Code keeps the transcript of a conversation. */
function transcriptOf(repo, conversation) {
  const folder = join(SANDBOX.home, ".claude", "projects", repo.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true });
  return join(folder, `${conversation}.jsonl`);
}

const linesRead = async (client) =>
  (await client.rpc("transcript.status", {})).transcripts[0]?.lines ?? 0;

/** What the journal holds, without the IDs a host gives. */
const held = (root) =>
  onJournal(root, (db) => ({
    events: db.prepare("SELECT at, actor, kind, summary, detail FROM events ORDER BY id").all(),
    usage: db
      .prepare("SELECT count(*) AS n, sum(input) AS i, sum(output) AS o FROM usage_events")
      .all(),
    read: db.prepare("SELECT path, offset, lines FROM transcripts").all(),
    sessions: db.prepare("SELECT actor, agent_session, state FROM sessions").all(),
  }));

test("a call is read at once from its first line, and what comes then as it comes", async (t) => {
  const { root, client, clean } = await appHost(t);
  await attachWindow(t, root);
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  const { id: workspace } = await client.rpc("journal.open", { root: repo });
  const took = [];
  for (let n = 0; n < 5; n++) {
    const conversation = `read-at-once-${n}`;
    const transcript = transcriptOf(repo, conversation);
    writeFileSync(transcript, text(turn(conversation, repo, 1, Date.now() - 1000)));
    const count = () => {
      const found = onJournal(root, (db) =>
        db
          .prepare(
            "SELECT count(*) AS n FROM events e JOIN sessions s ON s.id=e.session WHERE s.agent_session=? AND e.kind IN ('prompt', 'command')",
          )
          .get(conversation),
      );
      return found.n;
    };
    call(root, { conversation, cwd: repo, transcript, workspace });
    const started = performance.now();
    await waitFor(() => count() === 2, { interval: 5, label: "the first pass" });
    took.push(performance.now() - started);
    appendFileSync(transcript, text(turn(conversation, repo, 2, Date.now())));
    await waitFor(() => count() === 4, { interval: 5, label: "the next lines" });
  }
  took.sort((a, b) => a - b);
  t.diagnostic(
    `from the call to its first events: ${took.map((ms) => ms.toFixed(0)).join(", ")} ms`,
  );
  assert.ok(took[2] < 400, `${took[2]} ms`);
});

test("a host that is killed at any moment loses nothing and stores nothing twice", async (t) => {
  const clean = cleanup(t);
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  const conversation = "killed-0001";
  const transcript = transcriptOf(repo, conversation);
  const turns = 1500;
  const at = Date.now() - turns * 1000;
  const lines = Array.from({ length: turns }, (_, n) => turn(conversation, repo, n, at + n * 1000));
  writeFileSync(transcript, text(lines.flat()));
  const all = turns * 5;

  const readAll = async (kills) => {
    const root = join(clean.dir(scratch("killed")), "data");
    let host = await appHost(t, { root, clean });
    let window = await attachWindow(t, root);
    const { id: workspace } = await host.client.rpc("journal.open", { root: repo });
    call(root, { conversation, cwd: repo, transcript, workspace });
    const reached = [];
    for (let n = 0; n < kills; n++) {
      const before = reached.at(-1) ?? 0;
      await waitFor(async () => (await linesRead(host.client)) > before, {
        interval: 5,
        timeout: 60_000,
        label: `more than ${before} lines`,
      });
      // Somewhere in what it reads next: a kill between two passes would be the easy case.
      await delay(20 + 35 * n);
      const gone = once(host.process, "exit");
      host.process.kill("SIGKILL");
      await gone;
      await window.close();
      await host.client.close();
      reached.push(
        onJournal(root, (db) => db.prepare("SELECT lines FROM transcripts").get().lines),
      );
      host = await appHost(t, { root, clean });
      window = await attachWindow(t, root);
    }
    await waitFor(async () => (await linesRead(host.client)) === all, {
      timeout: 60_000,
      label: "the last line",
    });
    await window.close();
    await host.stop();
    return { reached, held: held(root) };
  };

  const whole = await readAll(0);
  assert.equal(whole.held.events.filter((event) => event.kind === "prompt").length, turns);
  assert.equal(whole.held.events.filter((event) => event.kind === "command").length, turns);
  const killed = await readAll(6);
  assert.ok(killed.reached.at(-1) < all, `killed at ${killed.reached}`);
  t.diagnostic(`killed after ${killed.reached.join(", ")} of ${all} lines`);
  assert.deepEqual(killed.held, whole.held);
});

test("a conversation that did not call leaves no trace beside one that did", async (t) => {
  const { root, client, clean } = await appHost(t);
  await attachWindow(t, root);
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  const { id: workspace } = await client.rpc("journal.open", { root: repo });
  const [called, other] = ["beside-called", "beside-other"];
  for (const conversation of [called, other]) {
    const lines = turn(conversation, repo, 1, Date.now() - 1000);
    writeFileSync(transcriptOf(repo, conversation), text(lines));
  }
  const rollout = join(SANDBOX.codexHome, "sessions", "2026", "12", "25");
  mkdirSync(rollout, { recursive: true });
  const thread = "01b52000-0000-7000-8000-00000000abcd";
  const now = new Date().toISOString();
  writeFileSync(
    join(rollout, `rollout-2026-12-25T10-00-00-${thread}.jsonl`),
    text([
      { timestamp: now, type: "session_meta", payload: { id: thread, cwd: repo, timestamp: now } },
      {
        timestamp: now,
        type: "event_msg",
        payload: { type: "user_message", message: "Not called" },
      },
    ]),
  );
  call(root, {
    conversation: called,
    cwd: repo,
    transcript: transcriptOf(repo, called),
    workspace,
  });
  for (const [session, source] of [
    [other, "claude-code"],
    [thread, "codex"],
  ]) {
    const prompt = hook(session, "UserPromptSubmit", repo, { prompt: "Not called" });
    assert.equal((await record(root, prompt, { source })).code, 0);
    const doc = {
      v: 1,
      source,
      phase: "post",
      at: Date.now(),
      pid: 1,
      cwd: repo,
      files: [],
      payload: prompt,
    };
    assert.deepEqual(await client.rpc("journal.record", { source, payload: doc }), { stored: 0 });
  }
  const prompt = hook(called, "UserPromptSubmit", repo, { prompt: "Called" });
  assert.equal((await record(root, prompt)).code, 0);
  const prompts = () => held(root).events.filter((event) => event.kind === "prompt").length;
  await waitFor(() => prompts() === 2 && readdirSync(join(root, "spool")).length === 0, {
    label: "the called conversation",
  });
  // The look for new conversations, which the host of a window does not take, comes every 10 s.
  await delay(11_000);
  const { sessions, read } = held(root);
  assert.deepEqual(
    sessions.map((session) => session.agent_session),
    [called],
  );
  assert.equal(read.length, 1);
  const named = onJournal(root, (db) =>
    db.prepare("SELECT count(*) AS n FROM events WHERE summary LIKE '%Not called%'").get(),
  );
  assert.equal(named.n, 0);
});
