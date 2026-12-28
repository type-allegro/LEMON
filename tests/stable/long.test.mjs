// A host that serves for long (docs/desktop.md section 16): the same work again and again, lines of two
// transcripts, requests and calls through the real hook, against one host with a window. Its memory, its
// open files and its threads stop growing, and its store grows by the same amount for the same work.
// STABLE_LONG=1 does all of it: 100,000 lines, 5,000 requests and 2,000 calls. Synthetic data only.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  appWindow,
  calledNow,
  cleanup,
  ensureHost,
  makeRepo,
  runHook,
  scratch,
  startHook,
  waitFor,
} from "./support.mjs";
import { hostOf, roomyFolder, takes } from "./system.mjs";

ensureHost();

const ROUNDS = 10;
const ROUND = process.env.STABLE_LONG
  ? { lines: 10_000, requests: 500, calls: 200 }
  : { lines: 1_000, requests: 20, calls: 10 };

/** The conversations: what their agents really wrote, once more with other names for every copy. */
const TALKS = [
  {
    agent: "claude-code",
    id: "0a1b2c3d-0000-4000-8000-0000000000aa",
    of: "claude-edit-search-mcp",
  },
  { agent: "codex", id: "0a1b2c3d-0000-7000-8000-0000000000cc", of: "codex-hook-allow-and-deny" },
];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const NAMES = /\b(?:toolu|msg|call|ctc|ctco|exec|rs|fc|item)[_-][A-Za-z0-9]{6,}/g;

/** Writes copies of a recorded transcript to the end of one conversation. */
function writer({ id, of }, path, repo) {
  const source = new URL(`../app/transcripts/${of}.jsonl`, import.meta.url);
  const lines = readFileSync(source, "utf8").trimEnd().split("\n");
  const all = lines.map((line) => JSON.parse(line));
  const own = all.find((line) => line.sessionId)?.sessionId ?? all[0].payload.id;
  const cwd = all.find((line) => line.cwd)?.cwd ?? all[0].payload.cwd;
  let copies = 0;
  let written = 0;
  return {
    get written() {
      return written;
    },
    /** At least `count` lines. */
    writes(count) {
      let text = "";
      for (const until = written + count; written < until; copies += 1) {
        const n = copies.toString(16).padStart(6, "0");
        for (const [i, line] of lines.entries()) {
          // A conversation begins once.
          if (copies > 0 && all[i].type === "session_meta") continue;
          text +=
            line
              .replaceAll(own, id)
              .replaceAll(JSON.stringify(cwd), JSON.stringify(repo))
              .replace(UUID, (uuid) => (uuid === id ? uuid : uuid.slice(0, -6) + n))
              .replace(NAMES, (name) => `${name}${n}`)
              .replace(/"timestamp":"[^"]*"/, `"timestamp":"${new Date().toISOString()}"`) + "\n";
          written += 1;
        }
      }
      appendFileSync(path, text);
    },
  };
}

/** What the store takes now, in bytes. */
function stored(root) {
  const size = (name) => statSync(join(root, name), { throwIfNoEntry: false })?.size ?? 0;
  return { store: size("journal.sqlite"), wal: size("journal.sqlite-wal") };
}

test("a host that serves for long takes no more for the same work", async (t) => {
  const clean = cleanup(t);
  const folder = clean.dir(roomyFolder("stable-long"));
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  const home = clean.dir(scratch("home"));
  const root = join(folder, "data");
  const { call } = await appWindow(t, { root, clean });
  const talks = [];
  for (const talk of TALKS) {
    const name = talk.agent === "codex" ? `rollout-${talk.id}` : talk.id;
    const transcript = join(folder, `${name}.jsonl`);
    talks.push({ ...talk, transcript, writer: writer(talk, transcript, repo) });
  }
  for (const { agent, id, transcript, writer: one } of talks) {
    one.writes(1);
    const more = { agent, transcript };
    await call("call.open", { call: calledNow(root, id, repo, more) });
  }
  const [{ id: project }] = (await call("app.state", {})).projects;
  const host = await hostOf(root);

  const hook = (agent, conversation, event) => ({
    session_id: conversation,
    cwd: repo,
    transcript_path: null,
    permission_mode: "default",
    ...event,
  });
  /** What `find` finds in the state of the window, which hears of news as the real one does. */
  const shown = async (find) => {
    for (;;) {
      const state = await call("app.state", { project });
      const found = find(state);
      if (found) return found;
      await call("journal.wait", { after: state.seq, timeoutMs: 5_000 });
    }
  };
  /** An agent asks by its hook, and the person answers in the window. */
  const asks = async (n) => {
    const { agent, id } = talks[n % 2];
    const command = `node work-${n}.mjs`;
    const payload = hook(agent, id, {
      hook_event_name: "PermissionRequest",
      tool_name: "Bash",
      tool_input: { command, description: "Synthetic" },
    });
    const { done } = startHook(root, agent, payload, { env: { HOME: home } });
    const card = await shown(({ requests }) => requests.find(({ state }) => state === "open"));
    await call("approval.decide", { approval: card.id, decision: "allow", change: `allow-${n}` });
    const { json } = await done;
    assert.equal(json?.hookSpecificOutput?.decision?.behavior, "allow", command);
  };
  /** A person calls from one of the same conversations again. */
  const calls = async (n) => {
    const conversation = `again-${n % 20}`;
    const payload = hook("codex", conversation, {
      hook_event_name: "UserPromptSubmit",
      prompt: "$lemon app",
      turn_id: "turn",
    });
    const { code } = await runHook(root, "codex", payload, { env: { HOME: home } });
    assert.equal(code, 0, conversation);
  };

  const rows = [];
  let asked = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const began = Date.now();
    for (const { writer: one } of talks) one.writes(ROUND.lines / 2);
    await waitFor(
      async () => {
        const { transcripts } = await call("transcript.status", {});
        return talks.every(
          ({ transcript, writer: one }) =>
            transcripts.find(({ path }) => path === transcript)?.lines === one.written,
        );
      },
      { timeout: 300_000, interval: 100, label: `the lines of round ${round}` },
    );
    const read = Date.now();
    for (let n = 0; n < ROUND.requests; n += 1) await asks((asked += 1));
    const answered = Date.now();
    for (let n = 0; n < ROUND.calls; n += 1) await calls(n);
    const called = Date.now();
    // What the window reads after it.
    await call("app.events", { project, limit: 500 });
    await call("app.changes", { project, since: 0 });
    const times = [];
    for (let n = 0; n < 5; n += 1) {
      const from = performance.now();
      await call("app.state", { project });
      times.push(Math.round(performance.now() - from));
    }
    const ms = {
      lines: read - began,
      requests: answered - read,
      calls: called - answered,
      state: times.sort((a, b) => a - b)[2],
    };
    rows.push({ ...(await takes(host)), ...stored(root), ms });
    if (process.env.STABLE_LONG) console.error(JSON.stringify(rows.at(-1)));
    t.diagnostic(JSON.stringify(rows.at(-1)));
  }
  assert.equal(await hostOf(root), host, "it is the same host");
  const most = (of, name) => Math.max(...of.map((row) => row[name]));
  const [before, after] = [rows.slice(0, ROUNDS / 2), rows.slice(ROUNDS / 2)];
  for (const name of ["files", "threads"])
    assert.ok(most(after, name) <= most(before, name) + 2, `${name} stop growing`);
  // SQLite's caches and the gaps of the allocator fill up first: 40 MB of the host's own at most.
  assert.ok(most(rows, "memory") < 64 * 1024, "its memory has an end");
  if (process.env.STABLE_LONG)
    assert.ok(most(after, "memory") < most(before, "memory") + 8 * 1024, "memory stops growing");
  assert.ok(most(rows, "wal") < 16 * 1024 * 1024, "the store takes its log in");
  // The same work is stored in the same room. The first round makes the store.
  const grown = rows.slice(1).map(({ store }, i) => store - rows[i].store);
  const mean = (of) => of.reduce((sum, one) => sum + one, 0) / of.length;
  const half = Math.ceil(grown.length / 2);
  assert.ok(mean(grown.slice(half)) < 1.3 * mean(grown.slice(0, half)), "each round adds the same");
});
