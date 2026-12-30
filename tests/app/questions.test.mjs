// The questions Codex asks while it goes on working (docs/desktop.md section 7.4) with the real host: in
// conversations that were recorded with codex-cli 0.180.0 and grow line by line, and in a Run of the
// stand-in agent, which waits for the answer once the turn is over (section 12.10). And the question that
// an agent of the app asks with `ask_decision` while no window is open (section 8.5).
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { standInAgents } from "../ext/support/standin.mjs";
import {
  appHost,
  attachWindow,
  calledNow,
  cleanup,
  ensureHost,
  makeRepo,
  scratch,
  waitFor,
} from "./support.mjs";

ensureHost();

const CONVERSATION = "0a1b2c3d-0020-7000-8000-000000000020";
const CALL = `codex/${CONVERSATION}`;
/** What Codex wraps the questions and their answers in, which nobody should ever read. */
const INNER = /send_user_message_question_reply|request_user_input_async/;

const COLOR = {
  text: "Which color?",
  header: null,
  options: [
    { label: "Red", about: null },
    { label: "Blue", about: null },
  ],
  several: false,
};
const NAME = { text: "Which name?", header: null, options: [], several: false };

/** The lines of a recorded conversation. Its instruction names the function; the person's words may. */
function recorded(name, { repo, home }) {
  const source = new URL(`./transcripts/codex-question-${name}.jsonl`, import.meta.url);
  const text = readFileSync(source, "utf8")
    .replaceAll("/work/cli", repo)
    .replaceAll("/home/person", home);
  return text
    .trimEnd()
    .split("\n")
    .map((line) => line.replace(/(SCRIPT: \[\[\\")request_user_input_async/, "$1ask"));
}

/** A called conversation of Codex whose rollout has no line yet. */
async function grows(t, name) {
  let host = await appHost(t);
  const { root, clean } = host;
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  const home = clean.dir(scratch("home"));
  const lines = recorded(name, { repo, home });
  const transcript = join(home, `rollout-${CONVERSATION}.jsonl`);
  let last = 0;
  let written = 0;

  /** Appends a line that the agent writes now. */
  const line = (text) => {
    last = Math.max(last + 1, Date.now());
    const now = JSON.stringify(new Date(last).toISOString());
    appendFileSync(
      transcript,
      text.replace(/"timestamp":"[^"]*"/, () => `"timestamp":${now}`) + "\n",
    );
    written += 1;
  };
  const read = async () => {
    const { transcripts } = await host.client.rpc("transcript.status", {});
    return transcripts[0]?.lines === written;
  };
  line(lines[0]);
  let window = await attachWindow(t, root);
  const about = { agent: "codex", conversation: CONVERSATION, cwd: repo, transcript };
  const call = calledNow(root, CONVERSATION, repo, about);
  const project = (await host.client.rpc("call.open", { call })).project.id;

  const it = {
    lines,
    line,
    project,
    get window() {
      return window;
    },
    /** Writes the recording up to the line `count`, each once the one before it was read. */
    async to(count) {
      while (written < count) {
        line(lines[written]);
        await waitFor(read, { interval: 10, label: `line ${written}` });
      }
      return it.now();
    },
    /** Waits until all that was written is read. */
    async read(more) {
      await waitFor(read, { interval: 10, label: "the last line" });
      return it.now(more);
    },
    /** What the window shows, none of it in the words Codex has for itself (`inner`). */
    async now({ inner = false } = {}) {
      const { client } = host;
      const state = await client.rpc("app.state", { project });
      const { events } = await client.rpc("app.events", { project });
      const [of] = state.calls;
      const shown =
        of.session === null ? {} : await client.rpc("session.show", { session: of.session });
      if (!inner)
        for (const answer of [state, events, shown])
          assert.doesNotMatch(JSON.stringify(answer), INNER);
      return {
        call: of,
        requests: state.requests,
        open: state.requests.filter((request) => request.state === "open"),
        events,
        episodes: shown.episodes ?? [],
      };
    },
    /** Ends the host and starts another one on the same data. */
    async restart(meanwhile = () => {}) {
      await window.close();
      await host.stop();
      meanwhile();
      host = await appHost(t, { root, clean });
      window = await attachWindow(t, root);
      return it.read();
    },
  };
  return it;
}

/** The timeline in one line per event, without the start of the conversation and its instructions. */
const told = ({ events }) =>
  events
    .filter((event) => event.kind !== "session" && event.kind !== "prompt")
    .map((event) => `${event.kind} ${event.actor}: ${event.text.text}`);

const ASKED = ["message codex: Which color?", "message codex: Which name?"];
const BLUE = "message person: Which color? Blue";
const LEMON = "message person: Which name? lemon tree";
const DONE = "message codex: codex is done";

/** That nothing waits for the question, and that no instruction came of it or of its answers. */
function goesOn(now, state = "working") {
  assert.equal(now.call.state, state);
  assert.deepEqual(
    now.events.filter((event) => event.kind === "wait"),
    [],
  );
  const prompts = now.events.filter((event) => event.kind === "prompt");
  assert.equal(prompts.length, 1);
  assert.equal(now.episodes.length, 1);
  for (const event of now.events)
    if (event.kind === "message") assert.equal(event.prompt, prompts[0].id, event.text.text);
}

/** The question of both parts as the terminal has it. */
function asksBoth(now) {
  assert.equal(now.open.length, 1);
  const { id, at, step, session, project, ...request } = now.open[0];
  assert.equal(typeof id, "string");
  assert.ok(Math.abs(at - Date.now()) < 60_000);
  assert.deepEqual([step, session, project], [null, now.call.session, now.call.project]);
  assert.deepEqual(request, {
    kind: "question",
    via: "question",
    call: CALL,
    agent: "codex",
    subagent: null,
    title: {
      code: "ask.title.questions",
      args: { question: "Which color?", count: 1 },
      text: "Which color? and 1 more",
    },
    where: "terminal",
    goesOn: true,
    can: [],
    offers: [],
    modes: [],
    detail: { kind: "question", questions: [COLOR, NAME], why: null },
    state: "open",
    ended: null,
  });
  return id;
}

/** The request once nothing of it is open. */
function closed(now, id, questions, text) {
  assert.deepEqual(now.open, []);
  const request = now.requests.find((one) => one.id === id);
  assert.ok(request, "the closed card is still shown");
  assert.deepEqual(request.detail.questions, questions);
  assert.deepEqual(request.can, []);
  assert.equal(request.ended.text.text, text);
  return request.ended;
}

test("each answer of the terminal closes its question", async (t) => {
  const it = await grows(t, "in-terminal");
  assert.deepEqual((await it.to(15)).requests, []);
  let now = await it.to(16);
  const id = asksBoth(now);
  assert.deepEqual(told(now), ASKED);
  goesOn(now);

  now = await it.to(21);
  assert.equal(now.open.length, 1);
  assert.equal(now.open[0].id, id);
  assert.equal(now.open[0].title.text, "Which name?");
  assert.deepEqual(now.open[0].detail.questions, [NAME]);
  assert.deepEqual(told(now), [...ASKED, BLUE]);
  goesOn(now);

  now = await it.to(24);
  const ended = closed(now, id, [NAME], "Answered in Codex");
  assert.deepEqual([ended.how, ended.by], ["answered", "terminal"]);
  assert.deepEqual(told(now), [...ASKED, BLUE, LEMON]);
  goesOn(now);

  now = await it.to(it.lines.length);
  assert.deepEqual(told(now), [...ASKED, BLUE, LEMON, DONE]);
  goesOn(now, "idle");
});

test("one message with two answers closes both within a second", async (t) => {
  const it = await grows(t, "by-daemon");
  const id = asksBoth(await it.to(16));
  await it.to(20);
  const at = performance.now();
  it.line(it.lines[20]);
  await waitFor(async () => (await it.now()).open.length === 0, { interval: 10 });
  assert.ok(performance.now() - at < 1000, `${performance.now() - at} ms`);
  const now = await it.now();
  closed(now, id, [COLOR, NAME], "Answered in Codex");
  assert.deepEqual(told(now), [...ASKED, BLUE, LEMON]);
  goesOn(now);
  goesOn(await it.to(it.lines.length), "idle");
});

test("a second answer to a question changes nothing", async (t) => {
  const it = await grows(t, "answered-twice");
  await it.to(16);
  const before = await it.to(24);
  assert.deepEqual(told(before), [...ASKED, BLUE, LEMON]);
  const now = await it.to(27);
  assert.deepEqual(now.requests, before.requests);
  assert.deepEqual(now.events, before.events);
  goesOn(await it.to(it.lines.length), "idle");
});

test("the end of the turn closes it, and a later answer still belongs to its instruction", async (t) => {
  const it = await grows(t, "after-turn");
  const id = asksBoth(await it.to(22));
  let now = await it.to(23);
  const ended = closed(now, id, [COLOR, NAME], "The agent finished first");
  assert.equal(ended.how, "stopped");
  assert.deepEqual(told(now), [...ASKED, DONE]);
  goesOn(now, "idle");

  now = await it.to(27);
  assert.deepEqual(now.open, []);
  assert.deepEqual(told(now), [...ASKED, DONE, BLUE]);
  goesOn(now);
  goesOn(await it.to(32), "idle");
  now = await it.to(it.lines.length);
  assert.deepEqual(told(now), [...ASKED, DONE, BLUE, DONE, LEMON, DONE]);
  goesOn(now, "idle");
});

test("the end of the conversation closes it within a second", async (t) => {
  const it = await grows(t, "in-terminal");
  const id = asksBoth(await it.to(18));
  const end = { agent: "codex", conversation: CONVERSATION, event: "end", reason: "other" };
  await it.window.client.rpc("call.event", end);
  const at = performance.now();
  await waitFor(async () => (await it.now()).open.length === 0, { interval: 10 });
  assert.ok(performance.now() - at < 1000, `${performance.now() - at} ms`);
  const ended = closed(await it.now(), id, [COLOR, NAME], "The conversation ended");
  assert.equal(ended.how, "gone");
});

test("a new start of the host brings back an open question", async (t) => {
  const it = await grows(t, "in-terminal");
  const id = asksBoth(await it.to(18));
  assert.equal(asksBoth(await it.restart()), id);
  // Codex went on while no host ran: the first answer is in the file.
  const now = await it.restart(() => {
    for (const line of it.lines.slice(18, 21)) it.line(line);
  });
  assert.equal(now.open.length, 1);
  assert.equal(now.open[0].id, id);
  assert.deepEqual(now.open[0].detail.questions, [NAME]);
  assert.deepEqual(told(now), [...ASKED, BLUE]);
  goesOn(now);
  closed(await it.to(24), id, [NAME], "Answered in Codex");
});

test("words that only look like an answer are an instruction", async (t) => {
  const it = await grows(t, "in-terminal");
  await it.to(18);
  const answer = JSON.parse(it.lines[20]);
  const [real] = answer.payload.item.content;
  const looks = [
    real.text.replace("</send_user_message_question_reply>", ""),
    real.text.replace("[{", "[{,"),
    real.text.replace("request_user_input_async", "request_user_input"),
    real.text.replace(/call_[0-9a-f]+/, "call_unknown"),
    `What is this? ${real.text}`,
  ];
  for (const [i, text] of looks.entries()) {
    assert.notEqual(text, real.text);
    const item = { ...answer.payload.item, id: `look-${i}`, content: [{ ...real, text }] };
    it.line(JSON.stringify({ ...answer, payload: { ...answer.payload, item } }));
  }
  const now = await it.read({ inner: true });
  assert.equal(now.open.length, 1);
  assert.deepEqual(now.open[0].detail.questions, [COLOR, NAME]);
  assert.equal(now.events.filter((event) => event.kind === "prompt").length, 1 + looks.length);
  assert.deepEqual(told(now), ASKED);
});

test("an answer from the window is refused where the terminal alone has the question", async (t) => {
  const it = await grows(t, "in-terminal");
  const id = asksBoth(await it.to(18));
  const answers = { "Which color?": "Blue" };
  await assert.rejects(
    it.window.client.rpc("question.answer", { question: id, answers, change: "blue-1" }),
    /This request is in Codex now\. Answer it there\./,
  );
  asksBoth(await it.now());
});

/** What both said, without what the agent did meanwhile. */
const says = (now) => told(now).filter((line) => line.startsWith("message "));

/** A Run of one Codex agent that asks both questions in its first turn and does the rest in the next. */
async function runs(t) {
  const clean = cleanup(t);
  const agents = standInAgents();
  clean.dir(agents.dir);
  const { dir, repo } = makeRepo({ "src/list.txt": "one\n" });
  clean.dir(dir);
  const gitconfig = join(dir, "gitconfig");
  writeFileSync(gitconfig, "");
  agents.scenario("codex", [
    { expect: "user" },
    { write: { path: "src/first.txt", text: "1\n" } },
    {
      ask: [
        { title: COLOR.text, options: COLOR.options.map(({ label }) => label) },
        { title: NAME.text, options: null },
      ],
    },
    { sleep: 1500 },
    { result: "The first half is done." },
    { expect: "user" },
    { sleep: 1500 },
    { write: { path: "src/second.txt", text: "2\n" } },
    { result: "All of it is done." },
  ]);
  const env = { ...agents.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" };
  const { client, root } = await appHost(t, { env, clean });
  const project = (await client.rpc("journal.open", { root: repo })).id;
  const window = await attachWindow(t, root, { project });
  const { id: run } = await client.rpc("coderun.start", {
    workspace: project,
    title: "Paint",
    task: "Paint the wall.",
    agents: [{ tool: "codex" }],
    verify: "git --version",
    command: "start",
  });
  const now = async () => {
    const { calls, requests } = await client.rpc("app.state", { project });
    const { events } = await client.rpc("app.events", { project });
    for (const answer of [calls, requests, events])
      assert.doesNotMatch(JSON.stringify(answer), INNER);
    const { state } = await client.rpc("coderun.show", { run });
    const asked = requests.filter((request) => request.kind === "question");
    return { call: calls[0], request: asked[0], events, state };
  };
  const until = (label, fits) =>
    waitFor(async () => [await now()].find(fits), { interval: 25, timeout: 60_000, label });
  /** How often the result of the Run was checked. */
  const verified = async () => {
    const { events } = await client.rpc("coderun.events", { run, after: 0 });
    return events.filter(({ kind, body }) => kind === "run.state" && body.to === "verified").length;
  };

  // While the turn goes on nothing waits.
  const open = await until("the question", ({ request }) => request);
  assert.equal(open.request.goesOn, true);
  assert.deepEqual([open.request.where, open.request.can], ["window", ["answer"]]);
  assert.equal(open.call.state, "working");
  // Then the Run does, for longer than the ten seconds it leaves a person after a message.
  const waiting = await until("the end of the turn", ({ call }) => call.state !== "working");
  assert.equal(waiting.call.state, "waiting");
  assert.equal(waiting.request.state, "open");
  assert.equal(waiting.request.goesOn, undefined);
  await delay(11_000);
  const still = await now();
  assert.deepEqual([still.state, still.call.state], ["running", "waiting"]);
  assert.equal(await verified(), 0);
  assert.deepEqual(says(still), [...ASKED, "message codex: The first half is done."]);
  return { client: window.client, run, session: waiting.call.session, now, until, verified, still };
}

/** The end of the second turn comes before the check of the result, which has the work of both. */
async function goesOnToItsEnd(it) {
  const before = await it.until("the second turn or the check", (now) => {
    return now.state !== "running" || told(now).includes("message codex: All of it is done.");
  });
  assert.ok(told(before).includes("message codex: All of it is done."), "it was checked too early");
  await it.until("the check", ({ state }) => state === "verified");
  const { files } = await it.client.rpc("coderun.preview", { run: it.run });
  assert.deepEqual(files.map(({ path }) => path).sort(), ["src/first.txt", "src/second.txt"]);
}

test("a Run waits for the answer after the turn, and is checked once after the next one", async (t) => {
  const it = await runs(t);
  const question = it.still.request.id;
  const answers = { "Which color?": "Blue", "Which name?": "lemon tree" };
  await it.client.rpc("question.answer", { question, answers, change: "answer-1" });
  const answered = await it.now();
  assert.deepEqual([answered.state, answered.call.state], ["running", "working"]);
  assert.equal(answered.request.ended.text.text, "Answered");
  await goesOnToItsEnd(it);
  assert.equal(await it.verified(), 1);
  const now = await it.now();
  const half = "message codex: The first half is done.";
  const all = "message codex: All of it is done.";
  assert.deepEqual(says(now), [...ASKED, half, BLUE, LEMON, all]);
  assert.equal(now.events.filter(({ kind }) => kind === "prompt").length, 1);
});

test("another message of the person ends the wait of a Run", async (t) => {
  const it = await runs(t);
  const message = { session: it.session, text: "Take any color.", change: "message-1" };
  await it.client.rpc("session.send", message);
  const now = await it.until("the end of the question", ({ request }) => request?.ended);
  assert.equal(now.request.ended.text.text, "The agent finished first");
  assert.deepEqual([now.state, now.call.state], ["running", "working"]);
  await goesOnToItsEnd(it);
  assert.equal(await it.verified(), 1);
});

test("Stop ends the wait of a Run", async (t) => {
  const it = await runs(t);
  await it.client.rpc("coderun.cancel", { run: it.run, command: "stop" });
  const now = await it.until("the end of the question", ({ request }) => request?.ended);
  assert.equal(now.request.ended.text.text, "The conversation ended");
  await it.until("the end of the Run", ({ state }) => state === "cancelled");
  assert.equal(await it.verified(), 0);
});

test("a question of work that was started in the app waits for the next window", async (t) => {
  const clean = cleanup(t);
  const agents = standInAgents();
  clean.dir(agents.dir);
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  const decision = { tool: "ask_decision", arguments: { question: "Which unit?" } };
  agents.scenario("claude", [{ expect: "user" }, { mcp: decision }, { result: "Done." }]);
  const { client, root } = await appHost(t, { env: agents.env, clean });
  const workspace = (await client.rpc("journal.open", { root: repo })).id;
  const window = await attachWindow(t, root, { project: workspace });
  await client.rpc("session.start", {
    workspace,
    tool: "claude-code",
    mode: "direct",
    prompt: "Ask for the unit.",
    change: "start",
  });
  const open = async () =>
    (await client.rpc("app.state", { project: workspace })).requests.filter(
      ({ kind, state }) => kind === "question" && state === "open",
    );
  const [{ id }] = await waitFor(async () => (await open()).length === 1 && open(), {
    label: "the question",
  });
  await window.close();
  await delay(2500);
  assert.deepEqual(
    (await open()).map((card) => card.id),
    [id],
    "the host stays for this work",
  );
  const next = await attachWindow(t, root, { project: workspace });
  await next.client.rpc("question.answer", { question: id, answer: "Days", change: "answer" });
  const heard = () =>
    agents
      .log()
      .filter((line) => line.kind === "out")
      .flatMap((line) => JSON.parse(line.data).message?.content ?? [])
      .filter((part) => part.type === "tool_result" && Array.isArray(part.content))
      .map((part) => part.content[0].text);
  await waitFor(() => heard().length > 0, { label: "the answer" });
  assert.deepEqual(heard(), ["The person answered: Days"]);
});
