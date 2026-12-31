// Work that was started in the app (docs/desktop.md section 12.10) with the real host and the stand-in
// agents: it is a conversation like a called one, it keeps the host alive, and `app.stop` ends it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { standInAgents } from "../ext/support/standin.mjs";
import {
  atEnd,
  appHost,
  attachWindow,
  calledNow,
  cleanup,
  ensureHost,
  makeRepo,
  runIs,
  waitFor,
} from "./support.mjs";

ensureHost();

/** A host of a window with a project and the stand-in agents. */
async function start(t) {
  const clean = cleanup(t);
  const agents = standInAgents();
  clean.dir(agents.dir);
  const { dir, repo } = makeRepo({ "src/list.txt": "one\ntwo\n" });
  clean.dir(dir);
  const gitconfig = join(dir, "gitconfig");
  writeFileSync(gitconfig, "");
  const env = { ...agents.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" };
  const host = await appHost(t, { env, clean });
  const project = (await host.client.rpc("journal.open", { root: repo })).id;
  const window = await attachWindow(t, host.root, { project });
  const { client } = host;
  const at = { ...host, env, agents, repo, project, window };
  at.state = () => client.rpc("app.state", { project });
  at.events = async (more) => (await client.rpc("app.events", { project, ...more })).events;
  /** A Run of a Claude Code and a Codex agent. */
  at.run = (task, change) =>
    client.rpc("coderun.start", {
      workspace: project,
      title: "Import dates",
      task,
      agents: [{ tool: "claude-code" }, { tool: "codex" }],
      verify: "git --version",
      command: change,
    });
  at.reached = (run, state) => runIs(client, run, state);
  return at;
}

test("the result of an agent that took several steps belongs to the work, of one step to the step", async (t) => {
  const at = await start(t);
  const { client, project, repo } = at;
  const mcp = (tool, args) => ({ mcp: { tool, arguments: args } });
  const reports = (...changes) => mcp("report_progress", { changes });
  const plan = mcp("set_plan", {
    title: "Prices",
    features: [
      {
        name: "Prices",
        steps: [
          { id: "format", name: "Format prices", size: 1 },
          { id: "tests", name: "Run the test suite", size: 1 },
        ],
      },
    ],
  });
  const work = async (steps, title) => {
    at.agents.scenario("codex", [{ expect: "user" }, ...steps, { result: "Done." }]);
    const { id: run } = await client.rpc("coderun.start", {
      workspace: project,
      ...{ title, task: title, agents: [{ tool: "codex" }], verify: "git --version" },
      command: title.replaceAll(" ", "-"),
    });
    await at.reached(run, "verified");
    const [request] = (await at.state()).requests;
    const { digest } = await client.rpc("coderun.preview", { run });
    await client.rpc("coderun.approve", { run, digest, command: `apply-${request.id}` });
    const events = await at.events();
    const first = events.find(({ kind, text }) => kind === "prompt" && text.text === title);
    const { sets } = await client.rpc("app.changes", { project, since: at.since });
    return {
      run,
      asks: request.step,
      set: sets.find((set) => set.run === run).task,
      // What LEMON did with the result, and the time in which it waited.
      own: events
        .filter(
          ({ kind, call, prompt }) => prompt === first.id && call === null && kind !== "prompt",
        )
        .map(({ kind, step }) => [kind, step]),
      first: `prompt:${first.id}`,
    };
  };
  at.since = Date.now() - 60_000;
  const one = await work(
    [plan, reports({ op: "start", step: "format" }), { write: { path: "src/a.txt", text: "a\n" } }],
    "Add a",
  );
  assert.deepEqual([one.asks, one.set], ["format", "step:format"]);
  assert.deepEqual(one.own, [
    ["merge", "format"],
    ["check", "format"],
    ["wait", "format"],
    ["merge", "format"],
  ]);
  const two = await work(
    [
      reports({ op: "start", step: "format" }),
      { write: { path: "src/b.txt", text: "b\n" } },
      reports({ op: "done", step: "format" }, { op: "start", step: "tests" }),
      { write: { path: "src/c.txt", text: "c\n" } },
    ],
    "Add b and c",
  );
  assert.equal(two.asks, "tests", "the plan shows where it waits");
  assert.equal(two.set, two.first, "its changes are those of the whole work");
  assert.deepEqual(two.own, [
    ["merge", null],
    ["check", null],
    ["wait", null],
    ["merge", null],
  ]);
  assert.ok(existsSync(join(repo, "src/c.txt")));
  // Of the two steps in it only the finished one is set back by an undo of the result.
  const target = { kind: "run", run: two.run };
  const undo = await client.rpc("revert.preview", { workspace: project, target });
  const undone = await client.rpc("revert.apply", {
    ...{ workspace: project, preview: undo.id, digest: undo.digest, retire: [], change: "undo" },
  });
  assert.ok(!existsSync(join(repo, "src/c.txt")));
  const { id, steps, percent } = await client.rpc("plan.show", { workspace: project });
  assert.deepEqual(undone.plan, { id, steps: ["format"], before: 50, after: 0 });
  assert.deepEqual(
    steps.map((step) => [step.state, step.undone === null]),
    [
      ["todo", false],
      ["doing", true],
    ],
  );
  assert.deepEqual([percent.value, percent.was.value], [0, 50]);
});

test("a Run is told from its start to its undoing", async (t) => {
  const at = await start(t);
  const { client, repo, project } = at;
  const writes = (path, text, said) => [
    { expect: "user" },
    { write: { path, text } },
    { result: said },
  ];
  at.agents.scenario("claude", writes("src/claude.txt", "a\nb\n", "Added a."));
  at.agents.scenario("codex", writes("src/codex.txt", "c\n", "Added c."));
  const { id: run } = await at.run("Add one file each.\nKeep them short.", "start");
  await waitFor(async () => (await at.state()).calls.length === 2, { label: "both agents" });
  const { calls, running } = await at.state();
  assert.deepEqual(calls.map((call) => [call.agent, call.origin, call.run]).sort(), [
    ["claude-code", "app", run],
    ["codex", "app", run],
  ]);
  assert.equal(running, 1, "a Run is one work");
  await at.reached(run, "verified");
  assert.equal((await at.state()).running, 0, "it only waits to be applied");
  const claude = (await at.state()).calls.find((call) => call.agent === "claude-code").id;

  const told = await at.events();
  const prompts = told.filter((event) => event.kind === "prompt");
  assert.deepEqual(
    prompts.map((event) => event.text.text),
    ["Add one file each."],
    "the task is told once, not once for each agent",
  );
  const [first] = prompts;
  const work = told.filter((event) => event.kind !== "session");
  assert.ok(
    work.every((event) => event.prompt === first.id),
    JSON.stringify(work.filter((event) => event.prompt !== first.id)),
  );
  const edits = told.filter((event) => event.kind === "edit");
  assert.deepEqual(
    edits.map((event) => [event.actor, event.files, event.created, event.lines]).sort(),
    [
      ["claude-code", ["src/claude.txt"], ["src/claude.txt"], { added: 2, removed: 0 }],
      ["codex", ["src/codex.txt"], ["src/codex.txt"], { added: 1, removed: 0 }],
    ],
  );
  assert.equal(edits.find((event) => event.actor === "claude-code").call, claude);
  const own = (kind) => told.filter((event) => event.kind === kind && event.call === null);
  assert.deepEqual(
    own("merge").map((event) => [event.actor, event.ok, event.files.toSorted()]),
    [["other", null, ["src/claude.txt", "src/codex.txt"]]],
    "the copies are one result, which is not in the folder yet",
  );
  const [open] = own("wait");
  assert.deepEqual([open.until, open.ok], [null, null], "it waits for the person");

  const preview = await client.rpc("coderun.preview", { run });
  await client.rpc("coderun.approve", {
    run,
    digest: preview.digest,
    files: preview.files.map((file) => file.path),
    command: "apply",
  });
  assert.ok(existsSync(join(repo, "src/claude.txt")));
  const applied = await at.events();
  const answered = applied.find((event) => event.id === open.id);
  assert.equal(answered.ok, true);
  assert.ok(answered.until >= answered.at);
  const merges = applied.filter((event) => event.kind === "merge");
  assert.deepEqual(
    merges.map((event) => [event.ok, event.prompt, event.call]),
    [
      [null, first.id, null],
      [true, first.id, null],
    ],
    "merged in its copy, and applied to the folder",
  );

  const undo = await client.rpc("revert.preview", {
    workspace: project,
    target: { kind: "run", run },
  });
  await client.rpc("revert.apply", {
    workspace: project,
    preview: undo.id,
    digest: undo.digest,
    retire: [],
    change: "undo",
  });
  assert.ok(!existsSync(join(repo, "src/claude.txt")));
  const [undone] = await at.events({ kinds: ["undo"] });
  assert.deepEqual(
    [undone.actor, undone.call, undone.prompt, undone.deleted.toSorted()],
    ["person", null, first.id, ["src/claude.txt", "src/codex.txt"]],
  );
  assert.equal(undone.text.text, "Undid 2 files");
});

test("a result that is checked again on a newer folder is still the same work", async (t) => {
  const at = await start(t);
  const { client, repo, project } = at;
  const tool = (tool, args) => ({ mcp: { tool, arguments: args } });
  const step = { id: "add", name: "Add a list", size: 1 };
  const steps = [step, { id: "test", name: "Run the tests", size: 1 }];
  const plan = { title: "Lists", features: [{ name: "Lists", steps }] };
  at.agents.scenario("claude", [
    { expect: "user" },
    tool("get_plan", {}),
    tool("set_plan", plan),
    tool("report_progress", { changes: [{ op: "start", step: "add" }] }),
    tool("report_step", { kind: "decision", text: "A list of its own keeps the first one short." }),
    // What the agent says and what it does come on two ways: a pause keeps their order.
    { sleep: 700 },
    { write: { path: "src/more.txt", text: "a\nb\n" } },
    { sleep: 700 },
    { result: "Added [src/more.txt](/w/copies/cr-1/a/src/more.txt)." },
  ]);
  const { id: first } = await client.rpc("coderun.start", {
    ...{ workspace: project, title: "Another list", task: "Add another list." },
    ...{ agents: [{ tool: "claude-code" }], verify: "git --version", command: "start" },
  });
  await at.reached(first, "verified");
  const requestOf = async (run) => {
    const { requests } = await at.state();
    return requests.find(({ detail }) => detail.kind === "apply" && detail.run === run);
  };
  const about = ({ step, session, agent, detail }) => ({
    step,
    session,
    agent,
    files: detail.files,
  });
  const asked = await requestOf(first);
  const [call] = (await at.state()).calls;
  assert.deepEqual([asked.step, asked.session, call.run], ["add", call.session, first]);
  assert.deepEqual(
    asked.detail.files.map(({ path, reason }) => [path, reason]),
    [["src/more.txt", "A list of its own keeps the first one short."]],
  );
  const [said] = await at.events({ kinds: ["message"] });
  assert.equal(said.text.text, "Added src/more.txt.");

  // The folder goes on, so the result has to be looked at again.
  writeFileSync(join(repo, "src/list.txt"), "one\ntwo\nthree\n");
  await waitFor(async () => (await requestOf(first)).detail.blocked, { label: "it is behind" });
  const { id: run } = await client.rpc("coderun.recheck", { run: first, command: "again" });
  assert.deepEqual(
    [(await requestOf(first)).state, (await requestOf(first)).ended.text.text],
    ["ended", "Checking again"],
  );
  const { agents } = await at.reached(run, "verified");
  assert.deepEqual(
    agents.map(({ branch, session }) => [branch, session]),
    [["lemonade/another-list-claude-2", null]],
    "no agent works in the newer copy",
  );
  const again = await requestOf(run);
  assert.deepEqual(about(again), about(asked), "the same work with the same reasons");
  assert.deepEqual([again.state, again.detail.blocked], ["open", null]);
  assert.equal((await at.state()).calls[0].run, run, "its conversation belongs to the newer Run");

  const { digest } = await client.rpc("coderun.preview", { run });
  await client.rpc("coderun.approve", { run, digest, files: ["src/more.txt"], command: "apply" });
  // The person's own change is told once the file has stood still for a second and the folder was
  // looked at again, which can be after the result was applied.
  const { sets } = await waitFor(
    async () => {
      const changes = await client.rpc("app.changes", { project, since: 0 });
      const has = (is) => changes.sets.some(is);
      return has((set) => set.run === run) && has((set) => set.task === "own") && changes;
    },
    { label: "the applied result and the person's change among the changes" },
  );
  assert.deepEqual(
    sets.map((set) => [set.task, set.run, set.files.map(({ path }) => path)]),
    [
      ["step:add", run, ["src/more.txt"]],
      ["own", null, ["src/list.txt"]],
    ],
  );
  const target = { kind: "run", run };
  const undo = await client.rpc("revert.preview", { workspace: project, target });
  assert.equal(undo.title.text, "Undo: Another list");
  const agreed = { preview: undo.id, digest: undo.digest, retire: [], change: "undo" };
  await client.rpc("revert.apply", { workspace: project, ...agreed });
  assert.ok(!existsSync(join(repo, "src/more.txt")));
  const [prompt] = await at.events({ kinds: ["prompt"] });
  const own = (await at.events()).filter(({ kind }) => kind === "undo" || kind === "merge");
  assert.ok(own.length >= 3, JSON.stringify(own));
  for (const event of own) assert.deepEqual([event.step, event.prompt], ["add", prompt.id]);
});

test("a result waits since the last turn of its agent is over, not since its checks passed", async (t) => {
  const at = await start(t);
  const { client, project } = at;
  at.agents.scenario("claude", [
    ...[{ expect: "user" }, { write: { path: "src/list.txt", text: "one\n" } }, over()],
    // It goes on by itself in the middle of the check of the merged result, and longer than that.
    ...[{ sleep: 19_000 }, ...beginsByItself, { sleep: 6_000 }, over(), { expect: "user" }],
  ]);
  const { id: run } = await client.rpc("coderun.start", {
    ...{ workspace: project, title: "Sort", task: "Sort the list.", command: "start" },
    agents: [{ tool: "claude-code" }],
    // LEMON waits ten seconds for more, checks what the agent did, and then the merged result.
    verify: `node -e "setTimeout(Number, 8000)"`,
  });
  const { verification } = await at.reached(run, "verified");
  const { requests } = await at.state();
  const [wait] = await at.events({ kinds: ["wait"] });
  assert.deepEqual(
    requests.map(({ kind, at }) => [kind, at]),
    [["apply", wait.at]],
    "the card and the timeline tell the same time",
  );
  const later = wait.at - verification.at;
  assert.ok(later > 1_000, `the checks were over ${later} ms before`);
});

test("beside a file of a result stands what its agent said, and never what the person did", async (t) => {
  const at = await start(t);
  const { client, project } = at;
  const write = (path) => ({ write: { path, text: "a\nb\n" } });
  const said = (step) => ({ mcp: { tool: "report_step", arguments: step } });
  at.agents.scenario("claude", [
    { expect: "user" },
    said({ kind: "decision", text: "A list of its own keeps the first one short." }),
    { sleep: 700 },
    write("src/more.txt"),
    { sleep: 700 },
    // The person writes while the agent works.
    { expect: "user" },
    { sleep: 700 },
    write("src/count.txt"),
    { sleep: 700 },
    { result: "Added a list." },
  ]);
  const { id: run } = await client.rpc("coderun.start", {
    ...{ workspace: project, title: "Another list", task: "Add another list." },
    ...{ agents: [{ tool: "claude-code" }], verify: "git --version", command: "start" },
  });
  const [{ session }] = await waitFor(
    async () => {
      const { runs } = await client.rpc("coderun.list", { workspace: project });
      const edits = await at.events({ kinds: ["edit"] });
      return edits.length > 0 && runs.find(({ id }) => id === run).agents;
    },
    { label: "the first file" },
  );
  await client.rpc("session.send", { session, text: "Count its lines too.", change: "more" });
  await at.reached(run, "verified");
  const { requests } = await at.state();
  const { files } = requests.find(({ detail }) => detail.kind === "apply").detail;
  assert.deepEqual(files.map(({ path, reason }) => [path, reason]).toSorted(), [
    ["src/count.txt", null],
    ["src/more.txt", "A list of its own keeps the first one short."],
  ]);
});

/** What the agents read since the start, each message as one text. */
const readBy = (agents) =>
  agents
    .log()
    .filter(({ kind }) => kind === "in")
    .map(({ data }) => JSON.stringify(data));

test("a conversation that goes on where another one failed knows what the person wrote to that one", async (t) => {
  const at = await start(t);
  const { client, project } = at;
  const task = "Import the dates.";
  const wrote = ["Only the dates of this year.", "Leave the first line out."];
  const limit = "You have reached your limit.";
  at.agents.scenario("claude", [
    { expect: "user" },
    { result: "Began with it." },
    { expect: "user" },
    { result: "Only this year." },
    { expect: "user" },
    {
      emit: {
        ...{ type: "result", subtype: "success", is_error: true, num_turns: 1 },
        ...{ result: limit, session_id: "{{session}}" },
      },
    },
  ]);
  const { id: run } = await client.rpc("coderun.start", {
    ...{ workspace: project, title: "Import dates", task, command: "start" },
    ...{ agents: [{ tool: "claude-code" }], verify: "git --version" },
  });
  const state = async () => (await at.state()).calls;
  const waits = () =>
    waitFor(async () => (await state()).find((call) => call.state === "idle"), {
      label: "the agent waits for the next message",
    });
  const { session } = await waits();
  for (const [index, text] of wrote.entries()) {
    await client.rpc("session.send", { session, text, change: `message-${index}` });
    await waitFor(() => readBy(at.agents).some((line) => line.includes(text)), {
      label: "the message",
    });
    if (index === 0) await waits();
  }
  const { agents } = await at.reached(run, "blocked");
  assert.ok(agents[0].failure.text.endsWith(limit), agents[0].failure.text);

  at.agents.scenario("claude", [
    { expect: "user" },
    { write: { path: "src/dates.txt", text: "2026\n" } },
    { result: "Imported them." },
  ]);
  await client.rpc("coderun.retry", { run, agent: "a", command: "again" });
  await at.reached(run, "verified");
  const told = readBy(at.agents).filter((line) => line.includes(task));
  assert.equal(told.length, 2, "each conversation got the task once");
  assert.ok(!told[0].includes(wrote[0]));
  const places = [task, ...wrote].map((text) => told[1].indexOf(text));
  assert.ok(places[0] >= 0 && places[0] < places[1] && places[1] < places[2], told[1]);

  // The person said each once, and the new conversation is at the last of them.
  const [first, second] = (await state()).map(({ id }) => id).reverse();
  const prompts = await at.events({ kinds: ["prompt"] });
  assert.deepEqual(
    prompts.map(({ text, calls, stopped }) => [text.text, calls, stopped ?? null]),
    [
      [task, [first], null],
      [wrote[0], [first], null],
      [wrote[1], [first, second], null],
    ],
  );
  await client.rpc("coderun.reject", { run, command: "discard" });
});

test("a message that did not arrive is nobody's work, before and after the agent begins again", async (t) => {
  const at = await start(t);
  const { client, project } = at;
  const task = "Import the dates.";
  const lost = "Use tabs.";
  const dies = [{ silent: "turn/steer" }, { expect: "user" }, { sleep: 2_500 }, { exit: 1 }];
  // Codex names its conversation a moment after it began: until then the call has a name of LEMON's.
  const works = async (without = []) => {
    const isNew = ({ id, session, state }) =>
      state === "working" && id !== `codex/session-${session}` && !without.includes(id);
    return waitFor(async () => (await at.state()).calls.find(isNew), { label: "the agent works" });
  };
  const prompts = async () =>
    (await at.events({ kinds: ["prompt"] })).map(({ text, calls, stopped }) => [
      text.text,
      calls,
      stopped !== undefined,
    ]);
  at.agents.scenario("codex", dies);
  const { id: run } = await client.rpc("coderun.start", {
    ...{ workspace: project, title: "Import dates", task, command: "start" },
    ...{ agents: [{ tool: "codex" }], verify: "git --version" },
  });
  const { id: first, session } = await works();
  await assert.rejects(
    client.rpc("session.send", { session, text: lost, change: "lost" }),
    /did not take the message/,
  );
  await at.reached(run, "blocked");
  assert.deepEqual(await prompts(), [
    [task, [first], true],
    [lost, [], true],
  ]);

  at.agents.scenario("codex", [
    { expect: "user" },
    { sleep: 1_500 },
    { write: { path: "src/dates.txt", text: "2026\n" } },
    { result: "Imported them." },
  ]);
  await client.rpc("coderun.retry", { run, agent: "a", command: "again" });
  const { id: second } = await works([first]);
  const now = [
    [task, [first, second], false],
    [lost, [], true],
  ];
  assert.deepEqual(await prompts(), now, "the new conversation works at the task");
  await at.reached(run, "verified");
  assert.deepEqual(await prompts(), now);
  const told = readBy(at.agents).filter((line) => line.includes(task));
  assert.equal(told.length, 2, "each conversation got the task once");
  assert.ok(!told[1].includes(lost), told[1]);
  await client.rpc("coderun.reject", { run, command: "discard" });

  // In the folder of the project as well, where nobody tries again.
  at.agents.scenario("codex", dies);
  const alone = await client.rpc("session.start", {
    ...{ workspace: project, tool: "codex", mode: "direct" },
    ...{ prompt: "Sort the dates.", change: "alone" },
  });
  await works([first, second]);
  await assert.rejects(
    client.rpc("session.send", { session: alone.session, text: "By month.", change: "by" }),
    /did not take the message/,
  );
  await waitFor(async () => (await prompts()).filter(([, , stopped]) => stopped).length === 3, {
    label: "what the agent did not finish",
  });
  assert.deepEqual((await prompts()).slice(2), [
    ["Sort the dates.", undefined, true],
    ["By month.", [], true],
  ]);
});

/** What an agent got after the first `before` lines, and what of it has `words`. */
const toldSince = (agents, before, words) =>
  readBy(agents)
    .slice(before)
    .filter((line) => line.includes(words));

/** For each line with the last of `parts` that an agent got after the first `before` lines: whether it
 * has all of them, each once and in this order. */
const toldInOrder = (agents, before, parts) =>
  toldSince(agents, before, parts.at(-1)).map((line) => {
    const places = parts.map((words) => line.indexOf(words));
    const isOnce = parts.every((words, i) => line.lastIndexOf(words) === places[i]);
    return isOnce && places.every((at, i) => at > (places[i - 1] ?? -1));
  });

test("a message that Claude Code never read stays with the person, whichever way the work goes on", async (t) => {
  const at = await start(t);
  const { client, project } = at;
  const lost = "Use tabs.";
  const more = "Newest first.";
  const prompts = async (run) => {
    const { calls } = await at.state();
    const own = new Set(calls.filter((call) => call.run === run).map(({ id }) => id));
    const all = await at.events({ kinds: ["prompt"] });
    return all
      .filter(({ call }) => own.has(call))
      .map(({ text, calls, stopped }) => [text.text, calls.length, stopped !== undefined]);
  };
  const ways = {
    "Import the dates.": (run) =>
      client.rpc("coderun.retry", { run, agent: "a", command: "again" }),
    "Sort the dates.": (_run, session) =>
      client.rpc("session.send", { session, text: more, change: "more" }),
  };
  for (const [task, goesOn] of Object.entries(ways)) {
    // Its settings are broken: it ends before it reads anything. Nobody knows that when it is written.
    at.agents.scenario("claude", [{ sleep: 500 }, { exit: 3 }]);
    const { id: run } = await client.rpc("coderun.start", {
      ...{ workspace: project, title: task, task, command: task.slice(0, 4) },
      ...{ agents: [{ tool: "claude-code" }], verify: "git --version" },
    });
    const { agents } = await at.reached(run, "blocked");
    const { session } = agents[0];
    await client.rpc("session.send", { session, text: lost, change: `lost-${session}` });
    const isLost = async () =>
      (await prompts(run)).some(([text, count]) => text === lost && count === 0);
    await waitFor(isLost, { label: "the message that did not arrive" });
    await at.reached(run, "blocked");
    assert.deepEqual(await prompts(run), [
      [task, 1, true],
      [lost, 0, true],
    ]);

    at.agents.scenario("claude", [
      { expect: "user" },
      { write: { path: "src/dates.txt", text: "2026\n" } },
      { result: "Imported them." },
    ]);
    const before = readBy(at.agents).length;
    await goesOn(run, session);
    await at.reached(run, "verified");
    const [told, twice] = toldSince(at.agents, before, task);
    assert.equal(twice, undefined, "it got the task once");
    assert.ok(!told.includes(lost), told);
    assert.equal(told.includes(more), goesOn === ways["Sort the dates."]);
    const [first, second, ...rest] = await prompts(run);
    assert.deepEqual([first[0], first[2]], [task, false], "the result has it");
    assert.deepEqual(second, [lost, 0, true], "nobody got it");
    assert.deepEqual(rest, told.includes(more) ? [[more, 1, false]] : []);
    await client.rpc("coderun.reject", { run, command: `discard-${session}` });
  }
});

test("a message that Codex refuses late leaves the work in the folder where it was", async (t) => {
  const at = await start(t);
  const { client, project } = at;
  at.agents.scenario("codex", [
    { refuse: "turn/steer", ms: 17_000 },
    { expect: "user" },
    { sleep: 16_000 },
    { write: { path: "src/months.txt", text: "12\n" } },
    { sleep: 3_000 },
    { result: "Sorted them." },
  ]);
  const { session } = await client.rpc("session.start", {
    ...{ workspace: project, tool: "codex", mode: "direct" },
    ...{ prompt: "Sort the dates.", change: "sort" },
  });
  const call = async () => (await at.state()).calls.find((one) => one.session === session);
  await waitFor(async () => (await call())?.state === "working", { label: "the agent works" });
  await assert.rejects(client.rpc("session.send", { session, text: "By month.", change: "by" }));
  await waitFor(async () => (await call()).state === "idle", {
    label: "the turn is over",
    timeout: 25_000,
  });
  const events = await at.events({ kinds: ["prompt", "edit"] });
  const [task, refused, edit] = events;
  assert.deepEqual(
    [task, refused].map(({ text, calls, stopped }) => [text.text, calls, stopped !== undefined]),
    [
      ["Sort the dates.", undefined, false],
      ["By month.", [], true],
    ],
  );
  assert.deepEqual([edit.files, edit.prompt], [["src/months.txt"], task.id]);
});

/** Codex has done a task in the folder or in a copy and gets `text`, for whose turn `then` holds. */
async function afterTask(t, place, text, then) {
  const at = await start(t);
  const { client, project } = at;
  // The first request of this method is the task. LEMON waits 15 s for the other one.
  const silent = { silent: "turn/start", after: 1, ms: place === "folder" ? 17_000 : 21_000 };
  at.agents.scenario("codex", [{ expect: "user" }, { result: "Sorted them." }, ...then, silent]);
  const prompt = "Sort the dates.";
  await (place === "folder"
    ? client.rpc("session.start", {
        ...{ workspace: project, tool: "codex", mode: "direct" },
        ...{ prompt, change: "sort" },
      })
    : client.rpc("coderun.start", {
        ...{ workspace: project, title: "Sort", task: prompt, command: "sort" },
        ...{ agents: [{ tool: "codex" }], verify: "git --version" },
      }));
  const is = (state) => async () => (await at.state()).calls[0]?.state === state;
  await waitFor(is("idle"), { label: "the task is done" });
  const [{ session }] = (await at.state()).calls;
  const send = (text) =>
    client.rpc("session.send", { session, text, change: text.replace(/\W+/g, "-") });
  /** The person's messages: whether each one is told as stopped, and as one Codex has not confirmed. */
  const told = async () =>
    (await at.events({ kinds: ["prompt"] })).map(({ text, stopped, unsure }) => [
      ...[text.text, stopped !== undefined, unsure !== undefined],
    ]);
  await assert.rejects(send(text));
  const task = [prompt, false, false];
  assert.deepEqual(await told(), [task, [text, true, true]]);
  if (place === "copy") {
    // The result from before stands again, and has nothing of the message.
    const stands = async () => {
      const [first] = await at.events({ kinds: ["prompt"] });
      assert.equal(first.whole, null, "how the whole stands has not changed");
      return (
        (await client.rpc("coderun.list", { workspace: project })).runs[0].state === "verified"
      );
    };
    await waitFor(stands, { label: "the result can be applied again" });
    assert.deepEqual(await told(), [task, [text, true, true]]);
  }
  return { at, is, send, told, task };
}

for (const place of ["folder", "copy"]) {
  test(`a message that Codex begins with late is work in the ${place} like any other`, async (t) => {
    const text = "By month.";
    const { at, is, told, task } = await afterTask(t, place, text, [
      ...[{ expect: "user" }, { write: { path: "src/months.txt", text: "12\n" } }],
      ...[{ sleep: 2_000 }, { result: text }],
    ]);
    const works = [text, false, false];
    await waitFor(is("working"), { label: "Codex begins with it" });
    assert.deepEqual(await told(), [task, works]);
    await waitFor(is("idle"), { label: "the turn is over" });
    assert.deepEqual(await told(), [task, works]);
    const [first, message, edit] = await at.events({ kinds: ["prompt", "edit"] });
    const own = place === "folder" ? message : first;
    assert.deepEqual([edit.files, edit.prompt], [["src/months.txt"], own.id]);
  });

  test(`a message before Codex has begun with the last one is alone at the work in the ${place}`, async (t) => {
    const text = "By month.";
    const { at, is, send, told, task } = await afterTask(t, place, text, [
      ...[{ expect: "user" }, { write: { path: "src/months.txt", text: "12\n" } }],
      { result: text },
    ]);
    at.agents.scenario("codex", [
      ...[{ expect: "user" }, { write: { path: "src/years.txt", text: "2026\n" } }],
      ...[{ sleep: 2_000 }, { result: "By year." }],
    ]);
    const before = readBy(at.agents).length;
    assert.equal((await send("By year.")).delivered, "resumed");
    assert.ok(await is("working")());
    await waitFor(is("idle"), { label: "the turn is over" });
    // Nobody got the first one.
    assert.deepEqual(await told(), [task, [text, true, false], ["By year.", false, false]]);
    assert.deepEqual(toldSince(at.agents, before, text), []);
    assert.equal(toldSince(at.agents, before, "By year.").length, 1);
    const [first, lost, next, edit] = await at.events({ kinds: ["prompt", "edit"] });
    assert.deepEqual(lost.calls, []);
    const own = place === "folder" ? next : first;
    assert.deepEqual([edit.files, edit.prompt], [["src/years.txt"], own.id]);
    assert.equal((await at.state()).calls.length, 1, "it is the same conversation");
  });
}

test("a message that Codex has not begun with when LEMON is killed is in no later result", async (t) => {
  const at = await start(t);
  const { project } = at;
  const told = async ({ client }) =>
    (await client.rpc("app.events", { project, kinds: ["prompt"] })).events.map((event) => [
      ...[event.text.text, event.calls, event.stopped !== undefined],
    ]);
  const silent = { silent: "turn/start", after: 1 };
  at.agents.scenario("codex", [{ expect: "user" }, atTheLimit, silent, { expect: "user" }]);
  const { id: run } = await at.client.rpc("coderun.start", {
    ...{ workspace: project, title: "Sort", task: "Sort the dates.", command: "sort" },
    ...{ agents: [{ tool: "codex" }], verify: "git --version" },
  });
  await at.reached(run, "blocked");
  const [{ session, id: first }] = (await at.state()).calls;
  await assert.rejects(at.client.rpc("session.send", { session, text: "By month.", change: "by" }));
  await at.reached(run, "blocked");
  const message = ["By month.", [first], true];
  assert.deepEqual(await told(at), [["Sort the dates.", [first], true], message]);
  const over = once(at.process, "exit");
  at.process.kill("SIGKILL");
  await over;

  at.agents.scenario("codex", [
    ...[{ expect: "user" }, { write: { path: "src/dates.txt", text: "2026\n" } }],
    { result: "Sorted them." },
  ]);
  const next = await appHost(t, { root: at.root, env: at.env });
  await attachWindow(t, at.root, { project });
  await next.client.rpc("coderun.retry", { run, agent: "a", command: "again" });
  await runIs(next.client, run, "verified");
  const [task, ...rest] = await told(next);
  assert.deepEqual([task[1].length, task[2]], [2, false], "the next conversation did the task");
  assert.deepEqual(rest, [message]);
});

/** The end of a turn that the limit of the account ended. */
const atTheLimit = {
  emit: {
    method: "turn/completed",
    params: {
      threadId: "{{thread}}",
      turn: {
        ...{ id: "{{turn}}", items: [], itemsView: "notLoaded", status: "failed" },
        error: {
          message: "You have reached your limit.",
          ...{ codexErrorInfo: "usageLimitExceeded", additionalDetails: null },
        },
      },
    },
  },
};

/** An agent works in the folder, for which `steps` holds, and can get another message then. */
async function intoTurn(t, steps, tool = "codex") {
  const at = await start(t);
  const { client, project } = at;
  at.agents.scenario(tool === "codex" ? "codex" : "claude", steps);
  const { session } = await client.rpc("session.start", {
    ...{ workspace: project, tool, mode: "direct" },
    ...{ prompt: "Sort the dates.", change: "sort" },
  });
  const is = (state) => async () => (await at.state()).calls[0]?.state === state;
  await waitFor(is("working"), { label: "the agent works" });
  /** The person's messages: whether each one is told as stopped, and what is not confirmed of it. */
  const told = async () =>
    (await at.events({ kinds: ["prompt"] })).map(({ stopped, unsure }) => [
      ...[stopped !== undefined, unsure ?? null],
    ]);
  const send = () => client.rpc("session.send", { session, text: "By month.", change: "by" });
  return { at, session, is, told, send };
}

test("a message into a turn says for as long as it is so that Codex has not confirmed it", async (t) => {
  const { is, told, send } = await intoTurn(t, [
    { silent: "turn/steer", ms: 17_000 },
    ...[{ expect: "user" }, { sleep: 22_000 }, { result: "Sorted them." }],
  ]);
  await assert.rejects(send());
  const [task, sure] = [
    [false, null],
    [false, null],
  ];
  assert.deepEqual(await told(), [task, [false, "turn"]]);
  await waitFor(async () => (await told())[1][1] === null, { label: "the answer" });
  assert.deepEqual([await told(), await is("working")()], [[task, sure], true]);
});

test("a turn that an error ended has stopped, also at a message that Codex never confirmed", async (t) => {
  const { is, told, send } = await intoTurn(t, [
    ...[{ silent: "turn/steer" }, { expect: "user" }, { sleep: 17_000 }, atTheLimit],
    { expect: "user" },
  ]);
  await assert.rejects(send());
  await waitFor(is("idle"), { label: "the end of the turn" });
  assert.deepEqual(await told(), [
    [false, null],
    [true, "turn"],
  ]);
});

/** Claude Code begins a turn by itself in a moment, as when a command it left in the background is over. */
const beginsByItself = [
  { sleep: 3_000 },
  {
    emit: {
      ...{ type: "system", subtype: "task_notification", session_id: "{{session}}" },
      ...{ task_id: "b1", tool_use_id: "toolu_checks", status: "completed" },
      ...{ output_file: "/tmp/b1.output", summary: "The checks are over" },
    },
  },
  { emit: { type: "system", subtype: "init", session_id: "{{session}}", mcp_servers: [] } },
  { sleep: 2_000 },
];
/** The end of a turn of Claude Code, which lets the played program go on. */
const over = (error) => ({
  emit: {
    ...{ type: "result", subtype: "success", is_error: error !== undefined, num_turns: 1 },
    ...{ result: error ?? "Sorted them.", session_id: "{{session}}" },
  },
});

test("an agent that goes on by itself after an error has finished its work", async (t) => {
  const error = over("API Error: Connection dropped (ECONNRESET).");
  const { is, told } = await intoTurn(
    t,
    [
      ...[{ expect: "user" }, { sleep: 1_000 }, error],
      ...[...beginsByItself, over(), { expect: "user" }],
    ],
    "claude-code",
  );
  await waitFor(is("idle"), { label: "the error" });
  assert.deepEqual(await told(), [[true, null]]);
  await waitFor(is("working"), { label: "the turn that the agent begins" });
  assert.deepEqual(await told(), [[false, null]]);
  await waitFor(is("idle"), { label: "the end of that turn" });
  assert.deepEqual(await told(), [[false, null]]);
});

for (const how of ["exits", "is stopped"])
  test(`an agent that ${how} before its first word in a turn of its own ended there, not with the error before it`, async (t) => {
    const error = over("API Error: Connection dropped (ECONNRESET).");
    const { at, session, is } = await intoTurn(
      t,
      [
        ...[{ expect: "user" }, { sleep: 1_000 }, error, ...beginsByItself],
        how === "exits" ? { exit: 3 } : { sleep: 30_000 },
      ],
      "claude-code",
    );
    /** When the instruction ended, and what failed at what time. */
    const ends = async () => {
      const events = await at.events({ kinds: ["prompt", "session"] });
      const { stopped } = events.find(({ kind }) => kind === "prompt");
      const failed = events.filter(({ ok }) => ok === false);
      return [stopped, ...failed.map(({ text, at }) => [text.code, at])];
    };
    await waitFor(is("idle"), { label: "the error" });
    const [first, ...failed] = await ends();
    assert.deepEqual(failed, [["event.session.failed", first]]);
    await waitFor(is("working"), { label: "the turn that the agent begins" });
    if (how === "is stopped") await at.client.rpc("session.stop", { session, change: "stop" });
    await waitFor(is("ended"), { label: "the end of its program" });
    const [last, before, ...since] = await ends();
    assert.deepEqual([before, last > first], [failed[0], true]);
    const codes = since.map(([code]) => code);
    assert.deepEqual(codes, how === "exits" ? ["session.error.exited"] : []);
  });

test("a message that comes with the end of a turn is work of its own", async (t) => {
  const { at, is, told, send } = await intoTurn(t, [
    // Codex looks at the message when an error has ended the turn, and begins the next one with it.
    ...[{ refuse: "turn/steer", ms: 2_000 }, { expect: "user" }],
    ...[{ write: { path: "src/days.txt", text: "31\n" } }, { sleep: 1_000 }, atTheLimit],
    ...[{ expect: "user" }, { write: { path: "src/months.txt", text: "12\n" } }],
    ...[{ sleep: 2_000 }, { result: "By month." }],
  ]);
  assert.equal((await send()).delivered, "turn");
  const both = [
    [true, null],
    [false, null],
  ];
  assert.deepEqual([await told(), await is("working")()], [both, true]);
  await waitFor(is("idle"), { label: "the end of the next turn" });
  assert.deepEqual(await told(), both);
  const events = await at.events({ kinds: ["prompt", "edit", "session"] });
  const [task, message] = events.filter(({ kind }) => kind === "prompt");
  const failed = events.find(({ text }) => text.code === "event.session.failed");
  assert.equal(failed.prompt, task.id);
  const edits = events.filter(({ kind }) => kind === "edit");
  assert.deepEqual(
    edits.map(({ files, prompt }) => [files, prompt]),
    [
      [["src/days.txt"], task.id],
      [["src/months.txt"], message.id],
    ],
  );
});

test("a message to an agent that could not begin comes after its task", async (t) => {
  const at = await start(t);
  const { client, project } = at;
  const task = "Import the dates.";
  const more = "Try it once more.";
  // Its settings are broken: it ends before it takes anything.
  at.agents.scenario("claude", [{ exit: 3 }]);
  const { id: run } = await client.rpc("coderun.start", {
    ...{ workspace: project, title: "Import dates", task, command: "start" },
    ...{ agents: [{ tool: "claude-code" }], verify: "git --version" },
  });
  const { agents } = await at.reached(run, "blocked");
  at.agents.scenario("claude", [
    { expect: "user" },
    { write: { path: "src/dates.txt", text: "2026\n" } },
    { result: "Imported them." },
  ]);
  const before = readBy(at.agents).length;
  await client.rpc("session.send", { session: agents[0].session, text: more, change: "more" });
  await at.reached(run, "verified");
  const [told] = readBy(at.agents)
    .slice(before)
    .filter((line) => line.includes(more));
  assert.ok(told.includes(task) && told.indexOf(task) < told.indexOf(more), told);
  await client.rpc("coderun.reject", { run, command: "discard" });
});

test("a message to an agent that could not begin in the place of another one comes after all that one was told", async (t) => {
  const at = await start(t);
  const { client } = at;
  const task = "Import the dates.";
  const wrote = "Only the dates of this year.";
  const more = "Try it once more.";
  const limit = "You have reached your limit.";
  const isOver = { type: "result", subtype: "success", is_error: true, num_turns: 1 };
  at.agents.scenario("claude", [
    { expect: "user" },
    { result: "Which dates?" },
    { expect: "user" },
    { emit: { ...isOver, result: limit, session_id: "{{session}}" } },
  ]);
  at.agents.scenario("codex", [{ expect: "user" }, { sleep: 4_000 }, { result: "Done." }]);
  const { id: run } = await at.run(task, "start");
  const waits = async () => {
    const { calls } = await at.state();
    return calls.find(({ agent, state }) => agent === "claude-code" && state === "idle");
  };
  const { session } = await waitFor(waits, { label: "the agent waits for the next message" });
  await client.rpc("session.send", { session, text: wrote, change: "wrote" });
  const failed = await at.reached(run, "blocked");
  assert.ok(failed.agents[0].failure.text.endsWith(limit), failed.agents[0].failure.text);

  at.agents.scenario("claude", [{ sleep: 500 }, { exit: 3 }]);
  await client.rpc("coderun.retry", { run, agent: "a", command: "again" });
  const { agents } = await waitFor(
    async () => {
      const now = await client.rpc("coderun.show", { run });
      return now.agents[0].state === "failed" && now.agents[0].session !== session && now;
    },
    { label: "the new conversation could not begin" },
  );
  at.agents.scenario("claude", [{ expect: "user" }, { result: "Imported them." }]);
  const before = readBy(at.agents).length;
  await client.rpc("session.send", { session: agents[0].session, text: more, change: "more" });
  await at.reached(run, "verified");
  assert.deepEqual(
    toldInOrder(at.agents, before, [task, "Another agent has the same task", wrote, more]),
    [true],
  );
  await client.rpc("coderun.reject", { run, command: "discard" });
});

test("the end of work in the folder says how its agent's program ended", async (t) => {
  const at = await start(t);
  const { client, project } = at;
  const ends = [{ expect: "user" }, { write: { path: "src/one.txt", text: "1\n" } }, { exit: 3 }];
  at.agents.scenario("claude", ends);
  const { session } = await client.rpc("session.start", {
    ...{ workspace: project, tool: "claude-code", mode: "direct" },
    ...{ prompt: "Write a file.", change: "one" },
  });
  const last = async (of = client) => {
    const [call] = (await of.rpc("app.state", { project })).calls;
    const { events } = await of.rpc("app.events", { project });
    const { text, ok } = events.filter(({ kind }) => kind === "session").at(-1) ?? {};
    return { ended: call?.ended?.how ?? null, text, ok };
  };
  const over = await waitFor(async () => {
    const now = await last();
    return now.ended ? now : null;
  });
  assert.equal(over.ended, "gone");
  assert.deepEqual(
    [over.text.code, over.text.args.code, over.ok],
    ["session.error.exited", "3", false],
  );
  assert.match(over.text.text, /^Claude Code exited with code 3\./);

  // LEMON itself goes away while the agent works.
  at.agents.scenario("claude", [{ expect: "user" }, { sleep: 60_000 }]);
  await client.rpc("session.send", { session, text: "And another one.", change: "two" });
  await waitFor(async () => (await last()).ended === null, { label: "the agent works again" });
  const gone = once(at.process, "exit");
  at.process.kill("SIGKILL");
  await gone;
  const next = await appHost(t, { root: at.root });
  const back = await last(next.client);
  assert.deepEqual([back.ended, back.text.code], ["gone", "event.session.interrupted"]);
});

test("a message to an agent whose program ended at its start is work of the Run", async (t) => {
  const at = await start(t);
  const { client } = at;
  const task = "Import the dates.";
  const more = "Try it once more.";
  at.agents.scenario("codex", [{ exit: 3 }]);
  at.agents.scenario("claude", [{ expect: "user" }, { result: "Which dates?" }]);
  const { id: run } = await at.run(task, "start");
  const isCodex = ({ tool, agent }) => (tool ?? agent) === "codex";
  const failed = await at.reached(run, "blocked");
  const { session, failure } = failed.agents.find(isCodex);
  assert.equal(failure.text, "Codex could not start: Codex exited with code 3.");
  const { calls } = await at.state();
  assert.equal(calls.find(isCodex).session, session, "the window's conversation is the agent's");

  at.agents.scenario("codex", [
    { expect: "user" },
    { write: { path: "src/dates.txt", text: "2026\n" } },
    { result: "Imported them." },
  ]);
  const before = readBy(at.agents).length;
  await client.rpc("session.send", { session, text: more, change: "more" });
  const { agents } = await at.reached(run, "verified");
  assert.equal(agents.find(isCodex).result.files, 1, "its work is in the result");
  assert.deepEqual(
    toldInOrder(at.agents, before, [task, "Another agent has the same task", more]),
    [true],
  );
  await client.rpc("coderun.reject", { run, command: "discard" });
});

test("an agent that repairs a result on the newer folder has the task and what the person wrote after it", async (t) => {
  const at = await start(t);
  const { client, repo, project } = at;
  const task = "Add another list.";
  const more = "Begin it with an a.";
  writeFileSync(join(repo, "state.txt"), "good\n");
  at.agents.scenario("claude", [
    { expect: "user" },
    { result: "Which letter?" },
    { expect: "user" },
    { write: { path: "src/more.txt", text: "a\n" } },
    { result: "Added it." },
  ]);
  const { id: first } = await client.rpc("coderun.start", {
    ...{ workspace: project, title: "Another list", task, command: "start" },
    ...{ agents: [{ tool: "claude-code" }], verify: "git grep -q good -- state.txt" },
  });
  const { session: before } = await waitFor(
    async () => (await at.state()).calls.find(({ state }) => state === "idle"),
    { label: "the agent waits for the next message" },
  );
  await client.rpc("session.send", { session: before, text: more, change: "more" });
  await at.reached(first, "verified");
  writeFileSync(join(repo, "state.txt"), "bad\n");
  const { id: run } = await client.rpc("coderun.recheck", { run: first, command: "again" });
  // The result does not pass there: an agent begins in the newer copy.
  const call = await waitFor(
    async () => (await at.state()).calls.find(({ session }) => session !== before),
    { timeout: 60_000, label: "the agent that repairs it" },
  );
  assert.deepEqual([call.run, call.origin], [run, "app"]);
  const said = await waitFor(
    () => readBy(at.agents).find((line) => line.includes("failed with exit 1 in your worktree")),
    { label: "what it was told" },
  );
  assert.ok(said.includes(task) && said.includes(more), said);
  const prompts = await at.events({ kinds: ["prompt"] });
  assert.deepEqual(
    prompts.map(({ text }) => text.text),
    [task, more],
    "the person said each once",
  );

  // Nobody writes to the conversation of the copy that is gone.
  const message = { session: before, text: "One more thing.", change: "late" };
  await assert.rejects(client.rpc("session.send", message), /This task has ended/);
  await client.rpc("coderun.cancel", { run, command: "stop" });
});

test("a result that waits for its repair stays when nobody is signed in any more", async (t) => {
  const at = await start(t);
  const { client, repo, project } = at;
  writeFileSync(join(repo, "state.txt"), "good\n");
  at.agents.scenario("claude", [
    { expect: "user" },
    { write: { path: "src/more.txt", text: "a\n" } },
    { result: "Added it." },
  ]);
  const { id: first } = await client.rpc("coderun.start", {
    ...{ workspace: project, title: "Another list", task: "Add it.", command: "start" },
    ...{ agents: [{ tool: "claude-code" }], verify: "git grep -q good -- state.txt" },
  });
  await at.reached(first, "verified");
  // It does not pass on the newer folder, and the agent that is to repair it cannot begin there. Its
  // conversations belong to the Run before it, but the copy holds what they made.
  at.agents.scenario("claude", { login: false, steps: [] });
  writeFileSync(join(repo, "state.txt"), "bad\n");
  const { id: run } = await client.rpc("coderun.recheck", { run: first, command: "again" });
  const { agents } = await at.reached(run, "blocked");
  assert.equal(agents[0].failure.args.reason.code, "session.refused.claudeSignedOut");
  // The host clears the copies of ended Runs every 2 s.
  await delay(3_000);
  assert.equal(readFileSync(join(at.root, "worktrees", run, "a", "src/more.txt"), "utf8"), "a\n");
  writeFileSync(join(repo, "state.txt"), "good\n");
  at.agents.scenario("claude", [
    { expect: "user" },
    { write: { path: "state.txt", text: "good\n" } },
    { result: "Repaired." },
  ]);
  await client.rpc("coderun.retry", { run, agent: "a", command: "retry" });
  await at.reached(run, "verified");
  await client.rpc("coderun.reject", { run, command: "discard" });
});

test("a Run none of whose agents can begin ends with the reason, and nothing of it stays", async (t) => {
  const at = await start(t);
  const { client, repo } = at;
  const branches = () =>
    execFileSync("git", ["branch", "--list", "lemonade/*"], { cwd: repo, encoding: "utf8" }).trim();
  for (const name of ["claude", "codex"]) at.agents.scenario(name, { login: false, steps: [] });
  const { id: run } = await at.run("Import dates from a CSV file", "begin");
  const ended = await at.reached(run, "cancelled");
  assert.deepEqual(
    [ended.notice.code, ended.notice.args.reason.code],
    ["run.attempt.startFailed", "session.refused.claudeSignedOut"],
  );
  assert.deepEqual(
    ended.agents.map(({ state, session }) => [state, session]),
    [
      ["failed", null],
      ["failed", null],
    ],
  );
  const state = await at.state();
  assert.deepEqual([state.running, state.calls, state.requests], [0, [], []]);
  await waitFor(() => branches() === "" && !existsSync(join(at.root, "worktrees", run)), {
    label: "the copies are gone",
  });

  // Signed in, the same task begins, and its copies have the names they were to have.
  for (const name of ["claude", "codex"])
    at.agents.scenario(name, [{ expect: "user" }, { result: "Done." }]);
  const again = await at.run("Import dates from a CSV file", "again");
  assert.deepEqual(
    again.agents.map(({ branch }) => branch),
    ended.agents.map(({ branch }) => branch),
  );
  await at.reached(again.id, "verified");
  await client.rpc("coderun.reject", { run: again.id, command: "discard" });
});

test("a Run that was about to begin when the host was killed ends with the next one", async (t) => {
  const at = await start(t);
  // The agent does not say yet whether somebody is signed in.
  const asked = join(at.agents.dir, "asked");
  const [name, text] =
    process.platform === "win32"
      ? ["claude.cmd", `@type nul > "${asked}"\r\n@ping -n 11 127.0.0.1 > nul\r\n`]
      : ["claude", `#!/bin/sh\n: > '${asked}'\nsleep 10\n`];
  writeFileSync(join(at.agents.bin, name), text);
  const { id: run } = await at.client.rpc("coderun.start", {
    ...{ workspace: at.project, title: "Import dates", task: "Import dates" },
    ...{ agents: [{ tool: "claude-code" }], verify: "git --version", command: "begin" },
  });
  await waitFor(() => existsSync(asked), { label: "the question for the sign-in" });
  const over = once(at.process, "exit");
  at.process.kill("SIGKILL");
  await over;

  const { client } = await appHost(t, { root: at.root });
  const ended = await runIs(client, run, "cancelled");
  assert.equal(ended.notice.code, "run.attempt.lost");
  await waitFor(() => !existsSync(join(at.root, "worktrees", run)), { label: "its copy is gone" });
});

test("a Run goes on with the agent that began, and says why the other one did not", async (t) => {
  const at = await start(t);
  at.agents.scenario("claude", { login: false, steps: [] });
  at.agents.scenario("codex", [{ expect: "user" }, { result: "Done." }]);
  const { id: run } = await at.run("Import dates from a CSV file", "begin");
  const { agents, block } = await at.reached(run, "blocked");
  assert.equal(block, "partialFailure");
  assert.deepEqual(
    agents.map(({ state, failure }) => [state, failure?.code ?? null]),
    [
      ["failed", "run.attempt.startFailed"],
      ["running", null],
    ],
  );
  const { calls, running } = await at.state();
  assert.deepEqual(
    calls.map((call) => [call.agent, call.run]),
    [["codex", run]],
  );
  assert.equal(running, 1, "the host stays with the agent that works on");
  at.agents.scenario("claude", [{ expect: "user" }, { result: "Done." }]);
  await at.client.rpc("coderun.retry", { run, agent: "a", command: "retry" });
  await at.reached(run, "verified");
});

test("the hooks of an agent of the app are taken, and it is a call", async (t) => {
  const at = await start(t);
  at.agents.scenario("claude", {
    hooks: true,
    steps: [
      { expect: "user" },
      { write: { path: "src/list.txt", text: "one\n2\nthree\n" } },
      { result: "Done." },
    ],
  });
  const { session } = await at.client.rpc("session.start", {
    workspace: at.project,
    tool: "claude-code",
    mode: "direct",
    prompt: "Make two a number.",
    change: "start",
  });
  const edit = await waitFor(async () => (await at.events({ kinds: ["edit"] }))[0], {
    label: "the edit",
  });
  assert.deepEqual([edit.created, edit.lines], [[], { added: 2, removed: 1 }]);
  const db = new DatabaseSync(join(at.root, "journal.sqlite"), { timeout: 5000 });
  atEnd(t, () => db.close());
  const heard = db.prepare(
    "SELECT count(*) AS n FROM session_channels WHERE session=? AND channel LIKE 'hook%'",
  );
  await waitFor(() => heard.get(session).n > 0, { label: "what its hooks told" });
  const [call] = (await at.state()).calls;
  assert.deepEqual(
    [call.session, call.origin, call.run, call.id],
    [session, "app", null, edit.call],
  );
});

test("app.stop ends all work of the app and leaves a called conversation alone", async (t) => {
  const at = await start(t);
  const { client, root, repo } = at;
  const waits = [{ expect: "user" }, { sleep: 60_000 }, { result: "Too late." }];
  at.agents.scenario("claude", waits);
  at.agents.scenario("codex", waits);
  const call = calledNow(root, "called-0001", repo);
  await client.rpc("call.open", { call });
  await client.rpc("session.start", {
    workspace: at.project,
    tool: "claude-code",
    mode: "direct",
    prompt: "Read the list.",
    change: "session",
  });
  const { id: run } = await at.run("Wait.", "run");
  await waitFor(async () => (await at.state()).calls.length === 4, { label: "all four" });
  await waitFor(async () => at.agents.agentPids().length === 3, { label: "the agents" });
  assert.equal((await at.state()).running, 2);

  assert.deepEqual(await client.rpc("app.stop", { change: "stop" }), { stopped: 2 });
  await waitFor(async () => (await at.state()).running === 0, {
    timeout: 20_000,
    label: "nothing works",
  });
  assert.deepEqual(
    await client.rpc("app.stop", { change: "stop" }),
    { stopped: 2 },
    "the same change has the same answer",
  );
  assert.deepEqual(await client.rpc("app.stop", { change: "again" }), { stopped: 0 });
  const { calls } = await at.state();
  const called = calls.find(({ origin }) => origin === "called");
  assert.equal(called.ended, null);
  assert.equal((await client.rpc("coderun.show", { run })).state, "interrupted");
  const alive = (pid) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  await waitFor(async () => !at.agents.agentPids().some(alive), { label: "the agents ended" });
});

test("the host stays while work of the app runs, and ends after it", async (t) => {
  const at = await start(t);
  at.agents.scenario("claude", [{ expect: "user" }, { sleep: 13_000 }, { result: "Done." }]);
  await at.client.rpc("session.start", {
    workspace: at.project,
    tool: "claude-code",
    mode: "direct",
    prompt: "Take your time.",
    change: "start",
  });
  await waitFor(async () => (await at.state()).running === 1, { label: "the agent" });
  const gone = once(at.process, "exit").then(() => performance.now());
  const closed = performance.now();
  await at.window.close();
  await at.client.close();
  const lived = (await gone) - closed;
  t.diagnostic(`the host lived ${(lived / 1000).toFixed(1)} s without a window`);
  assert.ok(lived > 12_000, `${lived} ms`);
  assert.ok(lived < 40_000, `${lived} ms`);
});
