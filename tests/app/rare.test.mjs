// The requests that come seldom, answered in the window all the same (docs/inside.md sections 10 and 11,
// docs/desktop.md sections 7.3 to 7.6): one with a permission mode, one of Codex that waits until the
// person answers, a long set of questions, a plan without its text, and one whose host went away. The
// host and the hook are the real programs; the agent is this test.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sent } from "./stand-in-host.mjs";
import {
  Client,
  appHost,
  attachWindow,
  calledNow,
  ensureHost,
  makeRepo,
  scratch,
  startHook,
  waitFor,
} from "./support.mjs";

ensureHost();

/** A hook that waits though it should not would keep a test for a day. */
const LIMIT = { timeout: 90_000 };

const CONVERSATION = "0a1b2c3d-0000-4000-8000-000000000001";
const AGENTS = ["claude-code", "codex", "cursor"];
/** As long as the hook of Claude Code may run (docs/desktop.md section 7.6). */
const UNTIL_ANSWERED = 86_400_000;

const MODE = (mode, destination = "session") => ({ type: "setMode", mode, destination });
const EDITS = MODE("acceptEdits");
const FOLDER = { type: "addDirectories", directories: ["/work/cli"], destination: "session" };

const bash = (command) => ({
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command, description: "Synthetic" },
});
const file = (suggestions) => ({
  ...sent("claude-code", "PermissionRequest", {}, "a new file"),
  permission_suggestions: suggestions,
});
const plan = (input, more = {}) => ({
  ...sent("claude-code", "PermissionRequest", more, "a plan to start"),
  tool_input: input,
});
const questions = (list) => ({
  ...sent("claude-code", "PermissionRequest", {}, "questions"),
  tool_input: { questions: list },
});
/** Synthetic questions, each with its choices. */
const manyQuestions = (count, choices) =>
  Array.from({ length: count }, (_, n) => ({
    question: `Which part ${n + 1}?`,
    header: `Part ${n + 1}`,
    options: Array.from({ length: choices }, (_, i) => ({
      label: `Choice ${n + 1}.${i + 1}`,
      description: `What choice ${i + 1} means`,
    })),
    multiSelect: n % 2 === 1,
  }));

/** What the agent reads, to the letter: an object of the host has its members in their order. */
const printed = (decision) =>
  JSON.stringify({ hookSpecificOutput: { decision, hookEventName: "PermissionRequest" } }) + "\n";
const inOrder = (value) =>
  Array.isArray(value)
    ? value.map(inOrder)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, inOrder(value[key])]),
        )
      : value;

/** A window, its host and a project in which a conversation of each agent called LEMON. */
async function desk(t) {
  let host = await appHost(t);
  const { root, clean } = host;
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  const home = clean.dir(scratch("home"));
  const env = {
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: undefined,
    CLAUDE_CONFIG_DIR: undefined,
  };
  let window = await attachWindow(t, root);
  let project = null;
  const transcript = join(home, `${CONVERSATION}.jsonl`);
  writeFileSync(transcript, "");
  for (const agent of AGENTS) {
    const more = agent === "claude-code" ? { transcript } : {};
    const call = calledNow(root, CONVERSATION, repo, { agent, ...more });
    project = (await host.client.rpc("call.open", { call })).project.id;
  }
  const it = {
    root,
    repo,
    home,
    env,
    transcript,
    get window() {
      return window;
    },
    get client() {
      return window.client;
    },
    get process() {
      return host.process;
    },
    /** Starts the hook program, as the agent does. */
    hook(agent, payload) {
      const own = { cwd: repo, session_id: CONVERSATION, transcript_path: null };
      if (agent === "claude-code") own.transcript_path = transcript;
      if (agent === "cursor") Object.assign(own, { conversation_id: CONVERSATION });
      const started = startHook(root, agent, { ...payload, ...own }, { env });
      t.after(() => started.child.kill("SIGKILL"));
      return started;
    },
    async requests() {
      return (await window.client.rpc("app.state", { project })).requests;
    },
    /** The one request that waits, once it is there. */
    async asked(is = (request) => request.state === "open" && request.where !== "terminal") {
      let found;
      await waitFor(async () => (found = (await it.requests()).find(is)) !== undefined, {
        interval: 20,
        label: "the request",
      });
      return found;
    },
    decide: (id, decision, more = {}) =>
      window.client.rpc("approval.decide", {
        approval: id,
        decision,
        change: randomUUID(),
        ...more,
      }),
    row(sql, ...values) {
      const db = new DatabaseSync(join(root, "journal.sqlite"), { timeout: 5000 });
      try {
        return db.prepare(sql).get(...values);
      } finally {
        db.close();
      }
    },
    async kill() {
      window.hang();
      const gone = once(host.process, "exit");
      host.process.kill("SIGKILL");
      await gone;
    },
    /** The next host of the same data folder, with its window unless told otherwise. */
    async next({ attach = true } = {}) {
      host = await appHost(t, { root, clean });
      if (attach) window = await attachWindow(t, root);
      return host;
    },
    async attach() {
      window = await attachWindow(t, root);
    },
  };
  return it;
}

// ---- the permission mode ---------------------------------------------------------------------------

test(
  "a request is allowed with the mode Claude Code suggests, and without it",
  LIMIT,
  async (t) => {
    const at = await desk(t);
    const shown = MODE("bypassPermissions", "projectSettings");
    const suggestions = [FOLDER, EDITS, { type: "setMode" }, { mode: "plan" }, shown, EDITS];
    for (const [mode, permissions] of [
      [undefined, null],
      ["acceptEdits", EDITS],
      ["bypassPermissions", shown],
    ]) {
      const hook = at.hook("claude-code", file(suggestions));
      const request = await at.asked();
      assert.deepEqual(
        request.modes,
        ["acceptEdits", "bypassPermissions"],
        "in its order, once each",
      );
      await at.decide(request.id, "allow", mode ? { mode } : {});
      const done = await hook.done;
      const decision = { behavior: "allow" };
      if (permissions) decision.updatedPermissions = [permissions];
      assert.equal(done.stdout, printed(inOrder(decision)));
      const ended = (await at.requests()).find(({ id }) => id === request.id);
      assert.deepEqual(ended.modes, [], "nothing can be chosen any more");
      const said = mode ? `Allowed, permission mode ${mode}` : "Allowed";
      assert.equal(ended.ended.text.text, said);
      const event = at.row(
        "SELECT summary FROM events WHERE kind='approval' ORDER BY id DESC LIMIT 1",
      );
      // The records keep the title of the engine (section 7.13).
      const title = "Write /home/person/.claude/plans/short-plan.md (new file, 10 lines)";
      assert.equal(event.summary, `${mode ? said : "Approved"}: ${title}`);
    }
  },
);

test("a mode goes only with an allow, and only when it was suggested", LIMIT, async (t) => {
  const at = await desk(t);
  const hook = at.hook("claude-code", file([EDITS]));
  const { id, modes, offers } = await at.asked();
  assert.deepEqual(modes, ["acceptEdits"]);
  const refused = (decision, more) => assert.rejects(at.decide(id, decision, more), /mode/);
  await refused("allow", { mode: "bypassPermissions" });
  await refused("allow", { mode: "" });
  await refused("deny", { mode: "acceptEdits" });
  await refused("allowAlways", { mode: "acceptEdits", rule: offers[0]?.rule });
  assert.equal((await at.asked()).id, id, "nothing was decided");
  await at.decide(id, "allow", { mode: "acceptEdits" });
  assert.deepEqual((await hook.done).json.hookSpecificOutput.decision, {
    behavior: "allow",
    updatedPermissions: [EDITS],
  });
});

test("a plan starts with the mode beside its own input", LIMIT, async (t) => {
  const at = await desk(t);
  const input = { plan: "# Import\n\n1. Read the files", planFilePath: "/work/plan.md" };
  for (const mode of ["acceptEdits", undefined]) {
    const hook = at.hook("claude-code", { ...plan(input), permission_suggestions: [EDITS] });
    const request = await at.asked();
    assert.deepEqual([request.kind, request.modes], ["plan", ["acceptEdits"]]);
    await at.decide(request.id, "allow", mode ? { mode } : {});
    const decision = { behavior: "allow", updatedInput: input };
    if (mode) decision.updatedPermissions = [EDITS];
    assert.equal((await hook.done).stdout, printed(inOrder(decision)));
    const { ended } = (await at.requests()).find(({ id }) => id === request.id);
    assert.equal(ended.text.text, mode ? "Started, permission mode acceptEdits" : "Started");
  }
});

test(
  "no mode is offered that Claude Code did not suggest, and none of another agent",
  LIMIT,
  async (t) => {
    const at = await desk(t);
    const suggested = { permission_suggestions: [EDITS] };
    for (const [agent, payload] of [
      ["claude-code", bash("make all")],
      ["claude-code", { ...bash("make all"), permission_suggestions: [FOLDER] }],
      ["claude-code", { ...bash("make all"), permission_suggestions: "setMode" }],
      ["codex", { ...bash("make all"), ...suggested }],
      [
        "cursor",
        {
          ...sent("cursor", "beforeShellExecution", suggested),
          command: "git push --force origin main",
        },
      ],
    ]) {
      const hook = at.hook(agent, payload);
      const request = await at.asked();
      assert.deepEqual(request.modes, [], agent);
      await assert.rejects(at.decide(request.id, "allow", { mode: "acceptEdits" }), agent);
      await at.decide(request.id, "deny");
      const { json } = await hook.done;
      assert.doesNotMatch(JSON.stringify(json), /updatedPermissions|acceptEdits/);
    }
  },
);

test("an Always and a rule set no mode", LIMIT, async (t) => {
  const at = await desk(t);
  const payload = { ...bash("npm run lint"), permission_suggestions: [EDITS] };
  const first = at.hook("claude-code", payload);
  const { id, offers } = await at.asked();
  await at.decide(id, "allowAlways", { rule: offers[0].rule });
  assert.equal((await first.done).stdout, printed({ behavior: "allow" }));
  const second = await at.hook("claude-code", payload).done;
  assert.equal(second.stdout, printed({ behavior: "allow" }));
});

// ---- the wait of Codex ------------------------------------------------------------------------------

test(
  "Codex waits as long as the setting says, and until the answer when that is chosen",
  LIMIT,
  async (t) => {
    const at = await desk(t);
    const { client } = at;
    for (const ms of [30_000, 60_000, 120_000, 300_000, 540_000, UNTIL_ANSWERED]) {
      const change = `wait-${ms}`;
      assert.deepEqual(await client.rpc("app.settings", { codexWaitMs: ms, change }), {
        codexWaitMs: ms,
      });
    }
    await assert.rejects(
      client.rpc("app.settings", { codexWaitMs: 600_000, change: "wait-other" }),
    );

    // The hook that a fixed time lets go after a second waits on now, also behind a hidden window.
    const set = (ms) => {
      const db = new DatabaseSync(join(at.root, "journal.sqlite"), { timeout: 5000 });
      db.prepare("UPDATE app_settings SET value=? WHERE key='codexWaitMs'").run(String(ms));
      db.close();
    };
    set(1000);
    const short = await at.hook("codex", bash("make short")).done;
    assert.equal(short.stdout, "");
    assert.ok(short.ms > 900 && short.ms < 4000, `${short.ms} ms`);
    set(UNTIL_ANSWERED);
    const long = at.hook("codex", bash("make long"));
    const { id } = await at.asked();
    await delay(2000);
    await at.window.set({ visible: false });
    await delay(1500);
    assert.equal(long.child.exitCode, null, "it waits");
    await at.decide(id, "allow");
    assert.equal((await long.done).stdout, printed({ behavior: "allow" }));

    // Without the window nobody can answer.
    await at.window.set({ visible: true });
    const last = at.hook("codex", bash("make last"));
    await at.asked();
    const closed = performance.now();
    await at.window.close();
    assert.equal((await last.done).stdout, "");
    assert.ok(performance.now() - closed < 1500);
  },
);

// ---- questions --------------------------------------------------------------------------------------

test("seven questions with six choices each are answered in the window", LIMIT, async (t) => {
  const at = await desk(t);
  const list = manyQuestions(7, 6);
  const hook = at.hook("claude-code", questions(list));
  const request = await at.asked();
  assert.equal(request.kind, "question");
  assert.deepEqual(
    request.detail.questions,
    list.map((one) => ({
      text: one.question,
      header: one.header,
      options: one.options.map(({ label, description }) => ({ label, about: description })),
      several: one.multiSelect,
    })),
  );
  const answers = Object.fromEntries(
    list.map((one, n) => [
      one.question,
      one.multiSelect ? [one.options[0].label, one.options[5].label] : one.options[n % 6].label,
    ]),
  );
  const { [list[6].question]: _last, ...six } = answers;
  await assert.rejects(at.decide(request.id, "allow", { answers: six }), /every question/);
  await at.decide(request.id, "allow", { answers });
  const words = Object.fromEntries(
    Object.entries(answers).map(([text, given]) => [text, [given].flat().join(", ")]),
  );
  assert.deepEqual((await hook.done).json.hookSpecificOutput.decision, {
    behavior: "allow",
    updatedInput: { questions: list, answers: words },
  });
});

test(
  "a set with a question without a text, and one that is too long, stay in the terminal",
  LIMIT,
  async (t) => {
    const at = await desk(t);
    const nameless = manyQuestions(3, 2);
    nameless[1].question = " ";
    const long = manyQuestions(2, 2);
    long[0].options[0].description = "x".repeat(300 * 1024);
    for (const list of [nameless, long, []]) {
      const done = await at.hook("claude-code", questions(list)).done;
      assert.equal(done.stdout, "");
      assert.deepEqual(await at.requests(), []);
    }
  },
);

// ---- a plan without its text ------------------------------------------------------------------------

test(
  "a plan without its text shows the last message of its agent in the turn",
  LIMIT,
  async (t) => {
    const at = await desk(t);
    const line = (type, more) =>
      appendFileSync(
        at.transcript,
        JSON.stringify({
          type,
          uuid: `0a1b2c3d-0000-4000-9000-${String(++line.count).padStart(12, "0")}`,
          parentUuid: null,
          sessionId: CONVERSATION,
          cwd: at.repo,
          timestamp: new Date().toISOString(),
          isSidechain: false,
          ...more,
        }) + "\n",
      );
    line.count = 0;
    const says = (text) =>
      line("assistant", {
        message: { id: `msg_${line.count}`, role: "assistant", content: [{ type: "text", text }] },
      });
    const tells = (text) => line("user", { message: { role: "user", content: text } });
    const isRead = (count) =>
      waitFor(
        async () =>
          (await at.client.rpc("transcript.status", {})).transcripts.some(
            (one) => one.lines === count,
          ),
        { interval: 20, label: `line ${count}` },
      );
    const detailOf = async (input) => {
      const hook = at.hook("claude-code", plan(input));
      const { id, detail } = await at.asked();
      await at.decide(id, "deny", { reason: "Later" });
      await hook.done;
      return { text: detail.text, lastMessage: detail.lastMessage };
    };
    tells("Plan the import.");
    await isRead(1);
    assert.deepEqual(await detailOf({}), { text: null, lastMessage: null }, "the record has none");
    says("I read the files.");
    says("First the dates.\n\n1. Read them\n2. Write a test");
    await isRead(3);
    await delay(20);
    const last = "First the dates.\n\n1. Read them\n2. Write a test";
    assert.deepEqual(await detailOf({}), { text: null, lastMessage: last });
    assert.deepEqual(await detailOf({ plan: " " }), { text: null, lastMessage: last });
    assert.deepEqual(await detailOf({ plan: "# Dates" }), { text: "# Dates", lastMessage: null });
    tells("Now plan the export.");
    await isRead(4);
    await delay(20);
    assert.deepEqual(await detailOf({}), { text: null, lastMessage: null }, "of this turn alone");
  },
);

// ---- a host that goes away ---------------------------------------------------------------------------

const requestsOf = (at) => at.row("SELECT count(*) AS n FROM asks").n;

for (const [how, end] of [
  ["dies", (at) => at.kill()],
  [
    "is replaced",
    async (at) => {
      at.window.hang();
      const gone = once(at.process, "exit");
      await at.client.rpc("shutdown", {}).catch(() => undefined);
      await gone;
    },
  ],
])
  test(`a hook whose host ${how} waits on at the next one, with one request`, LIMIT, async (t) => {
    const at = await desk(t);
    const hooks = [
      ["claude-code", { ...bash("make first"), permission_suggestions: [EDITS] }],
      ["codex", bash("make second")],
    ].map(([agent, payload]) => ({ agent, hook: at.hook(agent, payload) }));
    await waitFor(async () => (await at.requests()).length === 2, { label: "both requests" });
    const before = await at.requests();
    await delay(300);
    await end(at);
    await delay(1500);
    // The window comes a while after its host.
    await at.next({ attach: false });
    await delay(1000);
    await at.attach();
    await waitFor(
      async () => {
        const now = await at.requests();
        return now.length === 2 && now.every((one) => one.can.length > 0);
      },
      { label: "both requests at the next host" },
    );
    await delay(1500);
    const after = await at.requests();
    const asIs = (requests) =>
      requests.map(({ id, where, modes, can, state }) => [id, where, modes, can, state]).sort();
    assert.deepEqual(asIs(after), asIs(before));
    assert.equal(requestsOf(at), 2, "asked once");
    for (const { agent, hook } of hooks) {
      const { id } = after.find((one) => one.agent === agent);
      assert.equal(hook.child.exitCode, null);
      await at.decide(id, "allow", agent === "claude-code" ? { mode: "acceptEdits" } : {});
      await assert.rejects(at.decide(id, "deny"), "the first answer counts");
      const decision = { behavior: "allow" };
      if (agent === "claude-code") decision.updatedPermissions = [EDITS];
      assert.equal((await hook.done).stdout, printed(inOrder(decision)));
    }
    assert.equal(requestsOf(at), 2);
  });

test(
  "an answer that the hook did not get from its host counts at the next one",
  LIMIT,
  async (t) => {
    const at = await desk(t);
    const hook = at.hook("claude-code", bash("make all"));
    const { id } = await at.asked();
    await delay(200);
    // It stands still, so that the host is gone before the answer is fetched.
    hook.child.kill("SIGSTOP");
    await delay(1200);
    await at.decide(id, "deny", { reason: "Use the other target." });
    await at.kill();
    await at.next();
    hook.child.kill("SIGCONT");
    assert.deepEqual((await hook.done).json.hookSpecificOutput.decision, {
      behavior: "deny",
      message: 'The person denied this and wrote in the LEMON window: "Use the other target."',
    });
    assert.equal(requestsOf(at), 1);
  },
);

test("a hook ends without an answer when no host comes within 20 s", LIMIT, async (t) => {
  const at = await desk(t);
  const hook = at.hook("claude-code", bash("make all"));
  await at.asked();
  await at.kill();
  const died = performance.now();
  const done = await hook.done;
  const waited = performance.now() - died;
  assert.deepEqual([done.code, done.stdout, done.stderr], [0, "", ""]);
  assert.ok(waited > 18_000 && waited < 23_000, `${waited} ms`);
  await at.next();
  await at.client.rpc("transcript.status", {});
  const state = at.row("SELECT ended FROM asks");
  assert.equal(state.ended, null, "the agent asks in its terminal, which may still answer");
});

test("a host that ends because its window is gone lets its requests go first", LIMIT, async (t) => {
  const at = await desk(t);
  const hooks = AGENTS.slice(0, 2).map((agent) => at.hook(agent, bash("make " + agent)));
  await waitFor(async () => (await at.requests()).length === 2, { label: "both requests" });
  const gone = once(at.process, "exit");
  const closed = performance.now();
  await at.window.close();
  for (const hook of hooks) {
    const done = await hook.done;
    assert.deepEqual([done.code, done.stdout], [0, ""]);
    assert.ok(performance.now() - closed < 1500, "at once, and not after 20 s");
  }
  await gone;
  assert.ok(performance.now() - closed > 9000, "the host ends by itself, after 10 s");
});

test("a request waits on while LEMON puts a newer version in its place", LIMIT, async (t) => {
  const at = await desk(t);
  const hook = at.hook("claude-code", bash("make all"));
  const { id } = await at.asked();
  // What the app writes before it ends for the installer (docs/desktop.md section 18.6).
  const folder = join(at.root, "app", "update");
  mkdirSync(folder, { recursive: true });
  const note = (at) => JSON.stringify({ v: 1, version: "9.9.9", tag: "v9.9.9", size: 1, at });
  writeFileSync(join(folder, "note.json"), note(Date.now()));
  const old = at.process;
  await at.window.close();
  await delay(3000);
  assert.equal(hook.child.exitCode, null, "it waits without a window");
  const gone = once(old, "exit");
  // The new app asks the old host to stop, on a connection that shows no window.
  const asking = new Client(at.root);
  await asking.rpc("shutdown", {}).catch(() => undefined);
  await gone;
  await asking.close();
  await delay(1000);
  await at.next();
  await waitFor(async () => (await at.requests()).some((one) => one.can.length > 0), {
    label: "the request at the next host",
  });
  await at.decide(id, "allow");
  assert.equal((await hook.done).stdout, printed({ behavior: "allow" }));

  // A note that was left behind says nothing.
  writeFileSync(join(folder, "note.json"), note(Date.now() - 6 * 60_000));
  const second = at.hook("claude-code", bash("make more"));
  await at.asked();
  const closed = performance.now();
  await at.window.close();
  assert.equal((await second.done).stdout, "");
  assert.ok(performance.now() - closed < 1500);
});
