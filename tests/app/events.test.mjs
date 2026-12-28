// The recorded events of a project as the window gets them (docs/desktop.md sections 9, 12.5 and 14.6),
// with the real host: what the agents really wrote, a Run from its start to its undoing, requests, and
// pages that miss nothing while the project goes on.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  Client,
  appHost,
  attachWindow,
  calledNow,
  ensureHost,
  git,
  makeRepo,
  scratch,
  waitFor,
  write,
} from "./support.mjs";

ensureHost();

const time = (at) => (at === null ? "…" : new Date(at).toISOString().slice(14, 23));

/** An event in one line: its kind, how it went, its time, its text, its files and what they gained. */
function brief(event, repo) {
  const ok = event.ok === null ? "" : event.ok ? " ok" : " no";
  const until = event.until === event.at ? "" : `–${time(event.until)}`;
  const files = event.files.map((path) => {
    const made = event.created.includes(path) ? "+" : event.deleted.includes(path) ? "-" : "";
    return ` [${made}${path}]`;
  });
  const lines = event.lines ? ` +${event.lines.added} -${event.lines.removed}` : "";
  const text = event.text.text.replaceAll(repo, "REPO").slice(0, 100);
  return `${time(event.at)}${until} ${event.kind}${ok}: ${text}${files.join("")}${lines}`;
}

/** Opens LEMON for a conversation as the hook of its call does, and answers its project. */
async function open(root, client, about) {
  const call = calledNow(root, about.conversation, about.cwd, about);
  return (await client.rpc("call.open", { call })).project;
}

/** The conversation of a transcript that an agent really wrote, in a project of its own. */
async function told(t, name) {
  const { root, client, clean } = await appHost(t);
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  const home = clean.dir(scratch("home"));
  const source = new URL(`./transcripts/${name}.jsonl`, import.meta.url);
  // As it stands in a line of JSON: a backslash is written twice.
  const inside = (path) => JSON.stringify(path).slice(1, -1);
  const text = readFileSync(source, "utf8")
    .replaceAll("/work/cli", () => inside(repo))
    .replaceAll("/home/person", () => inside(home));
  const agent = name.startsWith("codex") ? "codex" : "claude-code";
  const first = JSON.parse(text.slice(0, text.indexOf("\n")));
  const conversation = first.sessionId ?? first.payload.id;
  const transcript = join(home, `${agent === "codex" ? "rollout-" : ""}${conversation}.jsonl`);
  writeFileSync(transcript, text);
  await attachWindow(t, root);
  const project = await open(root, client, { agent, conversation, cwd: repo, transcript });
  const lines = text.trimEnd().split("\n").length;
  await waitFor(
    async () => {
      const { transcripts } = await client.rpc("transcript.status", {});
      return transcripts[0]?.lines === lines;
    },
    { label: "the last line" },
  );
  const { events, more } = await client.rpc("app.events", { project: project.id });
  assert.equal(more, false);
  for (const event of events) {
    assert.equal(event.call, `${agent}/${conversation}`);
    assert.equal(event.actor, agent);
    assert.equal(event.step, null);
  }
  return { client, project, repo, events, call: `${agent}/${conversation}` };
}

/**
 * Written down by reading the transcripts. An edit is there when it was made, a command from when it
 * ran, and what nobody told the end of ends with the next thing its agent did.
 */
const TOLD = {
  "claude-allowed-in-terminal": [
    "16:10.641 session: Conversation started",
    "16:10.641 prompt: Run exactly this command with the Bash tool, in the foreground, then stop: sleep 20 && touch made-1.",
    "16:11.731–16:34.643 run ok: sleep 20 && touch made-1.txt",
    "16:35.544 message: I ran `sleep 20 && touch made-1.txt` in the foreground. It finished with no output and no error, so ",
  ],
  "claude-question": [
    "16:10.481 session: Conversation started",
    "16:10.481 prompt: Call the AskUserQuestion tool once with exactly three questions: 'Which color?' (header Color, optio",
    "16:12.172–16:14.163 wait ok: Which color? and 2 more",
    "16:14.163 message: Color: teal (neither Red nor Blue; you wrote that in as your own answer)",
  ],
  "claude-edit-search-mcp": [
    "36:48.704 session: Conversation started",
    "36:48.704 prompt: Do these one after the other with the named tool, whatever the result of the one before, explain not",
    "36:51.473 edit ok: one.txt [+one.txt] +1 -0",
    "36:52.839 edit ok: one.txt [one.txt] +1 -1",
    "36:53.894–36:54.405 run ok: rm -r old",
    "36:58.717 read ok: electron window focus wayland",
    "37:07.656 message: All five steps ran in order. Each succeeded, with no errors.",
  ],
  "claude-parallel-and-esc": [
    "36:48.673 session: Conversation started",
    "36:48.673 prompt: In one message make two parallel Bash calls: touch one.txt and touch two.txt Then stop.",
    "36:49.741–36:55.926 run ok: touch one.txt",
    "36:49.892–36:57.110 run ok: touch two.txt",
    "36:57.917 message: Both files were created in the working directory, `one.txt` and `two.txt`. I stopped there as you as",
    "36:59.798 prompt: Run exactly this command with the Bash tool in the foreground, then stop: sleep 9 && touch three.txt",
    "37:00.945–37:12.215 run ok: sleep 9 && touch three.txt",
    "37:13.100 message: I ran `sleep 9 && touch three.txt` in the foreground. It finished with no output, so `three.txt` sho",
    "37:15.010 prompt: Run exactly this command with the Bash tool, then stop: touch four.txt",
    "37:15.993–37:18.210 run no: touch four.txt",
    "37:28.873 prompt: Say only: still here",
    "37:29.446 message: still here",
  ],
  "claude-plan-and-edit": [
    "32:32.438 session: Conversation started",
    "32:32.438 prompt: Make a very short plan (one step, no exploring) to create the file hello.txt with the word hi, then ",
    "32:35.594 plan ok: Wrote its plan",
    "32:36.411 plan no: Proposed a plan",
    "32:39.558 plan ok: Proposed a plan",
    "32:39.964 plan ok: Wrote its plan",
    "32:43.247 edit ok: hello.txt [+hello.txt] +1 -0",
    "32:43.646 edit ok: bye.txt [+bye.txt] +1 -0",
    "32:44.792 read ok: hello.txt [hello.txt]",
    "32:44.986 read ok: bye.txt [bye.txt]",
    "32:46.348 message: I created both files in `REPO`:",
  ],
  "codex-daemon-questions": [
    "42:52.553 session: Conversation started",
    '42:52.553 prompt: SCRIPT: [["run", "touch /var/tmp/lemonade-one.txt", {"sandbox_permissions": "require_escalated", "ju',
    "42:56.689 run ok: touch /var/tmp/lemonade-one.txt",
    "42:56.776–42:58.795 run ok: touch /var/tmp/lemonade-two.txt",
    "42:58.886–42:58.887 run no: touch /var/tmp/lemonade-four.txt",
    "42:58.936 message: Which color?",
    "43:04.981 message: codex is done",
  ],
  "codex-esc-and-tool": [
    "16:42.931 session: Conversation started",
    '16:42.931 prompt: SCRIPT: [["mcp", "lemonade", "report_plan", {"text": "hello"}], ["say", "called"]]',
    "16:43.054 message: called",
    '16:45.175 prompt: SCRIPT: [["run", "touch /var/tmp/lemonade-one.txt", {"sandbox_permissions": "require_escalated", "ju',
    "16:45.195–16:48.315 run no: touch /var/tmp/lemonade-one.txt",
    '16:52.442 prompt: SCRIPT: [["run", "touch /var/tmp/lemonade-two.txt", {"sandbox_permissions": "require_escalated", "ju',
    "16:53.509–16:55.560 run no: touch /var/tmp/lemonade-two.txt",
  ],
  "codex-hook-allow-and-deny": [
    "40:10.439 session: Conversation started",
    '40:10.439 prompt: SCRIPT: [["run", "touch /var/tmp/lemonade-one.txt", {"sandbox_permissions": "require_escalated", "ju',
    "40:12.628–40:12.629 run ok: touch /var/tmp/lemonade-one.txt",
    "40:12.672–40:13.722 run no: touch /var/tmp/lemonade-two.txt",
    "40:13.771 message: codex is done",
  ],
};

for (const [name, list] of Object.entries(TOLD))
  test(`what happened in ${name}`, async (t) => {
    const { events, repo } = await told(t, name);
    assert.deepEqual(
      events.map((event) => brief(event, repo)),
      list,
    );
  });

test("an edit of a transcript has the id it has in Changes", async (t) => {
  const { client, project, events } = await told(t, "claude-edit-search-mcp");
  const edits = events.filter((event) => event.kind === "edit");
  const [{ session }] = (await client.rpc("call.list")).calls;
  const scope = { session };
  const { files } = await client.rpc("changes.list", { workspace: project.id, scope });
  const known = files.flatMap((file) => file.edits.map((edit) => edit.event));
  assert.deepEqual(
    known.sort((a, b) => a - b),
    edits.map((event) => event.id).sort((a, b) => a - b),
  );
  assert.equal(edits.length, 2);
});

/** A project on screen, and conversations of Claude Code that go on in it. */
async function live(t, files) {
  const { root, client, clean } = await appHost(t);
  const { dir, repo } = makeRepo(files);
  clean.dir(dir);
  const window = await attachWindow(t, root);
  const at = { root, client, clean, repo, window };
  at.events = async (more) =>
    (await client.rpc("app.events", { project: at.project.id, ...more })).events;
  /** Waits until the project has an event that `fits`, and answers it. */
  at.event = (fits, label) =>
    waitFor(async () => (await at.events()).find(fits), { interval: 20, label });
  at.talk = async (conversation) => {
    const transcript = join(dir, `${conversation}.jsonl`);
    let count = 0;
    const say = (type, more) => {
      const line = {
        type,
        uuid: `${conversation}-${count++}`,
        sessionId: conversation,
        cwd: repo,
        version: "2.1.358",
        timestamp: new Date().toISOString(),
        ...more,
      };
      appendFileSync(transcript, JSON.stringify(line) + "\n");
    };
    const says = (content, more) =>
      say("assistant", {
        message: { id: `msg_${count}`, role: "assistant", content: [content], ...more },
      });
    const one = {
      id: `claude-code/${conversation}`,
      prompt: (text) => say("user", { message: { role: "user", content: text } }),
      calls: (id, name, input) => says({ type: "tool_use", id, name, input }),
      runs: (id, name, input) => say("call-started", { toolUseId: id, name, input }),
      ends: (id, content, toolUseResult) =>
        say("user", {
          message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
          toolUseResult,
        }),
      /** The turn is over. */
      done() {
        says({ type: "text", text: "Done." }, { stop_reason: "end_turn" });
        say("system", { subtype: "turn_duration", durationMs: 1000 });
      },
      /** The person stopped the turn. */
      stopped: () =>
        say("user", {
          message: {
            role: "user",
            content: [{ type: "text", text: "[Request interrupted by user]" }],
          },
        }),
      /** A command from its start to its end; `work` is what it does. */
      async command(id, command, work = () => {}) {
        one.calls(id, "Bash", { command });
        one.runs(id, "Bash", { command });
        await work();
        one.ends(id, "ok", { stdout: "ok", stderr: "", interrupted: false });
      },
      report: (changes, change) =>
        client.rpc("plan.report", { agent: "claude-code", conversation, changes, change }),
    };
    one.prompt(`Work of ${conversation}`);
    const about = { agent: "claude-code", conversation, cwd: repo, transcript };
    at.project = await open(root, client, about);
    await window.set({ project: at.project.id });
    await at.event((event) => event.kind === "prompt" && event.call === one.id, "the instruction");
    return one;
  };
  return at;
}

test("a request waits from its question to its answer, wherever that is given", async (t) => {
  const at = await live(t);
  const one = await at.talk("asks-0001");
  const ask = async (id, command) => {
    const input = { command };
    one.calls(id, "Bash", input);
    const client = new Client(at.root);
    t.after(() => client.close());
    const { approval } = await client.rpc("approval.request", {
      agent: "claude-code",
      conversation: "asks-0001",
      payload: {
        hook_event_name: "PermissionRequest",
        tool_name: "Bash",
        tool_input: input,
        tool_use_id: id,
        cwd: at.repo,
      },
      process: null,
    });
    return approval.id;
  };
  const waits = () => at.events({ kinds: ["wait"] });

  const first = await ask("toolu_1", "make one");
  const [open] = await waits();
  assert.deepEqual([open.until, open.ok, open.text.text], [null, null, "make one"]);
  assert.equal(open.call, one.id);
  await delay(50);
  await at.window.client.rpc("approval.decide", {
    approval: first,
    decision: "allow",
    change: "allow-1",
  });
  const [answered] = await waits();
  assert.equal(answered.id, open.id);
  assert.equal(answered.ok, true);
  assert.ok(answered.until >= answered.at + 50);

  // The person says yes in the terminal: the command runs.
  await ask("toolu_2", "make two");
  assert.equal((await waits()).at(-1).until, null);
  one.runs("toolu_2", "Bash", { command: "make two" });
  one.ends("toolu_2", "ok", { stdout: "ok", stderr: "", interrupted: false });
  const there = await waitFor(
    async () => (await waits()).find((event) => event.until && event.text.text === "make two"),
    {
      label: "the answer of the terminal",
    },
  );
  assert.equal(there.ok, true);

  // Nobody answers, and the conversation ends.
  await ask("toolu_3", "make three");
  const told = { agent: "claude-code", conversation: "asks-0001", event: "end", reason: "other" };
  await at.client.rpc("call.event", told);
  const last = (await waits()).at(-1);
  assert.equal(last.text.text, "make three");
  assert.equal(last.ok, null);
  assert.ok(last.until >= last.at);
  const all = await at.events();
  assert.ok(
    all.every((event) => event.until !== null),
    "nothing goes on after the end",
  );
});

test("a request ends with its turn when no line of its call says how, and one of a subagent stays", async (t) => {
  const at = await live(t);
  const ask = async (conversation, content, more = {}) => {
    const client = new Client(at.root);
    t.after(() => client.close());
    const { approval } = await client.rpc("approval.request", {
      agent: "claude-code",
      conversation,
      payload: {
        hook_event_name: "PermissionRequest",
        tool_name: "Write",
        tool_input: { file_path: join(at.repo, "a.txt"), content },
        cwd: at.repo,
        ...more,
      },
      process: null,
    });
    return approval.id;
  };
  const request = async (id) =>
    (await at.client.rpc("app.state", {})).requests.find((one) => one.id === id);
  const ended = (id) =>
    waitFor(async () => (await request(id))?.ended, { interval: 20, label: "the end of the card" });

  const done = await at.talk("turn-0001");
  const left = await ask("turn-0001", "one\n");
  const child = await ask("turn-0001", "two\n", { agent_id: "a1", agent_type: "Explore" });
  // The record holds a call of other words: what the hook got was changed on its way.
  done.calls("toolu_1", "Write", { file_path: join(at.repo, "a.txt"), content: "One\n" });
  done.runs("toolu_1", "Write", { file_path: join(at.repo, "a.txt"), content: "One\n" });
  await at.event((event) => event.kind === "prompt", "the prompt");
  await delay(300);
  assert.equal((await request(left)).ended, null, "the turn goes on");
  done.done();
  const over = performance.now();
  assert.equal((await ended(left)).text.text, "The agent finished first");
  assert.ok(performance.now() - over < 1000, `${performance.now() - over} ms`);
  assert.equal((await request(child)).ended, null, "a subagent works on");

  const stopped = await at.talk("turn-0002");
  const other = await ask("turn-0002", "three\n");
  stopped.stopped();
  assert.equal((await ended(other)).text.text, "Stopped");
});

test("an event keeps the step its conversation worked on then", async (t) => {
  const at = await live(t);
  const one = await at.talk("steps-0001");
  const two = await at.talk("steps-0002");
  const step = (id) => ({ id, name: `Step ${id}`, size: 1 });
  const plan = { title: "Lists", features: [{ name: "Lists", steps: [step("a"), step("b")] }] };
  await at.client.rpc("plan.set", {
    agent: "claude-code",
    conversation: "steps-0001",
    plan,
    change: "set",
  });
  const ran = (command) => at.event((event) => event.text.text === command && event.until, command);
  await one.command("toolu_1", "echo before");
  await ran("echo before");
  await one.report([{ op: "start", step: "a" }], "start-a");
  await one.command("toolu_2", "echo in a");
  await two.command("toolu_9", "echo beside");
  await ran("echo in a");
  await ran("echo beside");
  const { seq } = await at.client.rpc("app.events", { project: at.project.id });
  await one.report(
    [
      { op: "done", step: "a" },
      { op: "start", step: "b" },
    ],
    "start-b",
  );
  await one.command("toolu_3", "echo in b");
  await ran("echo in b");
  const steps = Object.fromEntries(
    (await at.events({ kinds: ["run"] })).map((event) => [event.text.text, event.step]),
  );
  assert.deepEqual(steps, {
    "echo before": null,
    "echo in a": "a",
    "echo beside": null,
    "echo in b": "b",
  });
  const plans = (await at.events({ kinds: ["plan"] })).map((event) => [
    event.text.text,
    event.step,
  ]);
  assert.deepEqual(plans, [
    ["Plan: Lists", null],
    ["Started: Step a", "a"],
    ["Done: Step a", "a"],
    ["Started: Step b", "b"],
  ]);
  const later = await at.events({ after: seq });
  assert.ok(
    later.every((event) => event.text.text !== "echo in a"),
    "what was done before the step changed stays as it was",
  );
});

test("a file is made, renamed and deleted", async (t) => {
  const at = await live(t);
  const one = await at.talk("files-0001");
  const path = (name) => join(at.repo, name);
  // The host lists the folder when a turn begins: what is not in the list is new.
  await delay(1500);
  await one.command("toolu_1", "make old", () => write(at.repo, "old.txt", "one\ntwo\n"));
  const became = async (name, created, deleted) => {
    const event = await at.event(
      (event) =>
        event.kind !== "prompt" &&
        event.created.includes(name) === created &&
        event.deleted.includes(name) === deleted &&
        event.files.includes(name),
      `${name}: ${created ? "made" : "deleted"}`,
    );
    assert.equal(event.call, one.id);
    return event;
  };
  const made = await became("old.txt", true, false);
  assert.deepEqual(made.lines, { added: 2, removed: 0 });
  await one.command("toolu_2", "mv old.txt new.txt", () =>
    renameSync(path("old.txt"), path("new.txt")),
  );
  await became("old.txt", false, true);
  await became("new.txt", true, false);
  await one.command("toolu_3", "rm new.txt", () => rmSync(path("new.txt")));
  await became("new.txt", false, true);
  one.done();
});

test("what the person changes and commits is an event without a conversation", async (t) => {
  const at = await live(t, { "a.txt": "one\ntwo\n" });
  const one = await at.talk("person-0001");
  one.done();
  // The first look takes in what is there.
  await delay(3000);
  write(at.repo, "a.txt", "one\n2\n");
  write(at.repo, "b.txt", "new\n");
  const own = (kind) => (event) => event.kind === kind && event.call === null;
  await waitFor(async () => (await at.events()).filter(own("edit")).length === 2, {
    label: "the edits",
  });
  git(at.repo, "add", "-A");
  git(at.repo, "commit", "-qm", "Two is a number");
  const commit = await at.event(own("commit"), "the commit");
  const edits = (await at.events()).filter(own("edit"));
  const said = edits
    .map((event) => [event.actor, event.text.text, event.files, event.created, event.lines])
    .sort((a, b) => a[1].localeCompare(b[1]));
  assert.deepEqual(said, [
    ["person", "a.txt", ["a.txt"], [], { added: 1, removed: 1 }],
    ["person", "b.txt", ["b.txt"], ["b.txt"], { added: 1, removed: 0 }],
  ]);
  assert.deepEqual(
    [commit.actor, commit.step, commit.prompt, commit.files.toSorted(), commit.ok],
    ["person", null, null, ["a.txt", "b.txt"], null],
  );
  assert.match(commit.text.text, /^[0-9a-f]{7} Two is a number$/);
});

test("pages and changes at once hold every event once and in its last state", async (t) => {
  const at = await live(t);
  const [one, two] = [await at.talk("pages-0001"), await at.talk("pages-0002")];
  for (let n = 0; n < 40; n++) await (n % 3 ? one : two).command(`toolu_${n}`, `echo ${n}`);
  await at.event((event) => event.text.text === "echo 39" && event.until, "the first commands");
  const held = new Map();
  const take = (events) => events.forEach((event) => held.set(event.id, event));
  const ask = (more) => at.client.rpc("app.events", { project: at.project.id, limit: 7, ...more });

  // A command of each conversation goes on while the page reads: its end changes an event that was read.
  one.calls("toolu_a", "Bash", { command: "make a" });
  one.runs("toolu_a", "Bash", { command: "make a" });
  await at.event((event) => event.text.text === "make a", "the command that goes on");
  let page = await ask({});
  const from = page.seq;
  take(page.events);
  let n = 100;
  while (page.more) {
    page = await ask({ before: page.events[0].id });
    take(page.events);
    await two.command(`toolu_${n}`, `echo ${n}`);
    n++;
  }
  one.ends("toolu_a", "ok", { stdout: "ok", stderr: "", interrupted: false });
  for (const [talk, command] of [
    [one, "echo last of one"],
    [two, "echo last of two"],
  ]) {
    await talk.command(`toolu_${command}`, command);
    await at.event((event) => event.text.text === command && event.until, command);
  }
  let after = from;
  for (;;) {
    const next = await ask({ after });
    assert.ok(next.events.length <= 7);
    take(next.events);
    assert.ok(next.seq >= after);
    after = next.seq;
    if (!next.more) break;
  }
  const whole = await at.events({ limit: 5000 });
  const order = (a, b) => a.at - b.at || a.id - b.id;
  assert.deepEqual([...held.values()].sort(order), whole);
  assert.equal(whole.find((event) => event.text.text === "make a").ok, true);
  assert.equal(new Set(whole.map((event) => event.id)).size, whole.length);
});
