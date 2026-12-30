// What an undo of the person does to the plan (docs/inside.md section 6, docs/desktop.md sections 8.3 to
// 8.5 and 12.8), with the real host: the conversations call LEMON with the real hook program and are
// told by their transcripts, a Run works with the stand-in agents, and every undo is a real one.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { standInAgents } from "../ext/support/standin.mjs";
import { TEN, start, ten } from "./day.mjs";
import { attachWindow, cleanup, ensureHost, runIs, write } from "./support.mjs";

ensureHost();

const X = ten({ 1: "x" });

/** A day in a project with a plan of these steps, each with its size and one task. */
async function planned(t, sizes, seeds, more) {
  const at = await start(t, seeds, more);
  const { client, project, repo } = at;
  const one = await at.talk("claude-code", "claude-0001");
  at.asked = await one.asked("Export the dates");
  at.sets = (sizes, more) => {
    const step = ([id, size]) => ({ id, name: `Step ${id}`, size, tasks: ["Write it"] });
    const features = [{ name: "Dates", steps: Object.entries(sizes).map(step) }];
    return at.plans(one, "plan.set", { plan: { title: "Export dates", features, ...more } });
  };
  if (sizes) at.id = (await at.sets(sizes)).id;
  /** Reports changes, each as its operation and its step. */
  at.reports = (of, ...changes) =>
    at.plans(of, "plan.report", {
      changes: changes.map(([op, step, more]) => ({ op, step, ...more })),
    });
  /** A step from its start to its end, with a file in between. */
  at.works = async (of, step, path, text = X) => {
    await at.reports(of, ["start", step]);
    if (path) await of.writes(path, text);
    await at.reports(of, ["done", step]);
  };
  at.plan = () => client.rpc("plan.show", { workspace: project });
  at.step = async (id) => (await at.plan()).steps.find((step) => step.id === id);
  at.states = async () =>
    (await at.plan()).steps.map(
      ({ id, state, undone }) => `${id} ${state}${undone === null ? "" : " undone"}`,
    );
  at.kept = async () => (await client.rpc("plan.changes", { plan: at.id })).changes;
  /** The changes of the plan that undos made, the oldest first. */
  at.backs = async () =>
    (await at.kept())
      .filter(({ op }) => op === "undo")
      .map(({ step, before, after }) => [step, before, after])
      .toReversed();
  /** What a plan tool answers a conversation. */
  at.calls = (of, tool, args) => {
    const info = { name: of.agent, version: "1" };
    const conversation = { agent: of.agent, id: of.conversation };
    const link = { ancestry: [], cwd: repo, client: info, conversation };
    return client.rpc("mcp.call", { tool, arguments: args, client: info, link });
  };
  /** What its next plan tool says that happened meanwhile. */
  at.hears = async (of) => (await at.calls(of, "get_plan", {})).meanwhile ?? null;
  return { at, one };
}

const file = (scope, path) => ({ kind: "file", scope, path, tree: "" });

test("a finished step whose work is undone is to do again, and says so everywhere", async (t) => {
  const { at, one } = await planned(t, { a: 2, b: 3, c: 5 }, { "a.ts": TEN, "b.ts": TEN });
  const { client, project } = at;
  await at.works(one, "a", "a.ts");
  await at.works(one, "b", "b.ts");
  const before = await at.plan();
  assert.deepEqual([before.percent.value, before.percent.was], [50, null]);

  const target = file(at.scope("step:a"), "a.ts");
  const { id: preview, digest } = await at.engine("revert.preview", { target });
  assert.deepEqual(await at.plan(), before, "a preview changes nothing");
  const undo = { preview, digest, retire: [], change: "undo-once" };
  const applied = await at.engine("revert.apply", undo);
  assert.equal(at.reads("a.ts"), TEN);
  assert.deepEqual(applied.plan, { id: at.id, steps: ["a"], before: 50, after: 30 });

  const plan = await at.plan();
  const [a, ...others] = plan.steps;
  const when = a.undone;
  assert.ok(when >= before.updated && when <= Date.now(), `${when}`);
  const { name, feature, size, after, order, reason, minutes, owners } = before.steps[0];
  assert.deepEqual(a, {
    ...{ id: "a", name, feature, size, after, order, reason, minutes, owners },
    ...{ state: "todo", part: 0, now: null, share: null, started: null, ended: null },
    tasks: [{ name: "Write it", done: false }],
    by: { kind: "person", conversation: null, at: when },
    undone: when,
  });
  assert.deepEqual(others, before.steps.slice(1), "the other steps are as they were");
  assert.equal(plan.percent.value, 30);
  assert.deepEqual(plan.percent.was, { value: 50, reason: "", at: when });
  const [change] = await at.kept();
  assert.deepEqual(change, {
    ...{ id: change.id, plan: at.id, at: when, conversation: null, op: "undo", step: "a" },
    ...{ reason: null, before: 50, after: 30 },
  });
  const { events } = await client.rpc("app.events", { project, kinds: ["plan"] });
  const { id, prompt, ...event } = events.at(-1);
  assert.ok(id > 0 && prompt === null);
  assert.deepEqual(
    [event.at, event.until, event.actor, event.call, event.step, event.text],
    [
      ...[when, when, "person", null, "a"],
      {
        code: "event.plan.undo",
        args: { step: "Step a" },
        text: "Undone, to do again: Step a",
      },
    ],
  );

  // Sent again it answers the same and changes nothing.
  assert.deepEqual(await at.engine("revert.apply", undo), applied);
  assert.deepEqual(await at.plan(), plan);
  assert.deepEqual(await at.backs(), [["a", 50, 30]]);

  assert.equal(
    await at.hears(one),
    "The person took back your changes in a.ts just now, and LEMON set the step a back to do again.",
  );
  assert.equal(await at.hears(one), null, "it is told once");

  await at.reports(one, ["start", "a"]);
  const begun = await at.step("a");
  assert.deepEqual([begun.state, begun.undone, begun.by.kind], ["doing", null, "claim"]);
  assert.ok(begun.started > when, "it began anew");
  await one.writes("a.ts", X);
  await at.reports(one, ["done", "a"]);
  const again = await at.plan();
  assert.deepEqual([again.percent.value, again.percent.was.value], [50, 50], "50 is not passed");
  await at.works(one, "c");
  const whole = await at.plan();
  assert.deepEqual([whole.state, whole.percent.value, whole.percent.was], ["done", 100, null]);
});

test("a file that several steps changed sets the finished ones back whose edits go", async (t) => {
  const { at, one } = await planned(t, { a: 2, b: 3, c: 5 }, { "s.ts": TEN });
  const lines = (...own) => ten(Object.fromEntries(own.map((line) => [line, "x"])));
  await at.works(one, "a", "s.ts", lines(1));
  await at.works(one, "b", "s.ts", lines(1, 5));
  await at.reports(one, ["start", "c"]);
  await one.writes("s.ts", lines(1, 5, 10));
  const alone = await at.undo(file(at.scope("step:b"), "s.ts"));
  assert.equal(at.reads("s.ts"), lines(1, 10));
  assert.deepEqual(alone.plan, { id: at.id, steps: ["b"], before: 50, after: 20 });
  assert.deepEqual(await at.states(), ["a done", "b todo undone", "c doing"]);
  await at.reports(one, ["start", "b"]);
  await one.writes("s.ts", lines(1, 5, 10));
  await at.reports(one, ["done", "b"]);

  const all = await at.undo(file({ since: at.since }, "s.ts"));
  assert.equal(at.reads("s.ts"), TEN);
  assert.deepEqual(all.plan, { id: at.id, steps: ["a", "b"], before: 50, after: 0 });
  assert.deepEqual(await at.states(), ["a todo undone", "b todo undone", "c doing"]);
  assert.deepEqual(await at.backs(), [
    ["b", 50, 20],
    ["a", 50, 30],
    ["b", 30, 0],
  ]);
  const { percent } = await at.plan();
  assert.deepEqual([percent.value, percent.was.value], [0, 50], "one undo is one fall");
  assert.equal(
    await at.hears(one),
    "The person took back your changes in s.ts just now, and LEMON set the steps a and b back to do again.",
  );
});

test("an undo of what no finished step made changes nothing of the plan", async (t) => {
  const seeds = { "a.ts": TEN, "b.ts": TEN, "none.ts": TEN };
  const { at, one } = await planned(t, { a: 1, b: 1 }, seeds);
  await one.writes("none.ts", X);
  await at.works(one, "b", "b.ts");
  await at.reports(one, ["start", "a"]);
  await one.writes("a.ts", X);
  const [before, kept] = [await at.plan(), await at.kept()];
  for (const [task, path] of [
    [at.asked, "none.ts"],
    ["step:a", "a.ts"],
  ]) {
    const applied = await at.undo(at.some(task, path));
    assert.equal(at.reads(path), TEN);
    assert.ok(!("plan" in applied), path);
    assert.deepEqual(await at.plan(), before, path);
    assert.deepEqual(await at.kept(), kept, path);
  }
  assert.equal(
    await at.hears(one),
    "The person took back your changes in a.ts and none.ts just now: " +
      "send reopen for a step that is not done any more.",
  );
});

test("a project without a plan has none after an undo", async (t) => {
  const { at, one } = await planned(t, null, { "a.ts": TEN });
  await one.writes("a.ts", X);
  const applied = await at.undo(at.some(at.asked, "a.ts"));
  assert.ok(!("plan" in applied));
  assert.equal(at.reads("a.ts"), TEN);
  assert.equal(await at.plan(), null);
});

test("going back to a moment sets back what was finished after it", async (t) => {
  const sizes = { a: 2, b: 3, c: 1, e: 2 };
  const { at, one } = await planned(t, sizes, { "a.ts": TEN, "b.ts": TEN, "e.ts": TEN });
  const two = await at.talk("codex", "0a1b2c3d-0000-7000-8000-000000000002");
  await two.asked("The last checks");
  await at.works(one, "a", "a.ts");
  await delay(5);
  const moment = Date.now();
  await delay(5);
  await at.works(one, "b", "b.ts");
  await at.works(two, "c");
  await at.reports(one, ["start", "e"]);
  await one.writes("e.ts", X);
  const added = { name: "Step d", size: 2, feature: "Dates", reason: "One more format" };
  await at.reports(one, ["add", "d", added]);
  assert.equal((await at.plan()).percent.value, 60);

  const target = {
    ...{ kind: "files", scope: { since: moment + 1 } },
    ...{ paths: ["b.ts", "e.ts"], tree: "" },
  };
  const { plan } = await at.undo(target);
  assert.deepEqual(plan, { id: at.id, steps: ["b", "c"], before: 60, after: 20 });
  assert.deepEqual([at.reads("a.ts"), at.reads("b.ts"), at.reads("e.ts")], [X, TEN, TEN]);
  assert.deepEqual(
    await at.states(),
    ["a done", "b todo undone", "c todo undone", "e doing", "d todo"],
    "c without a file of its own, e as it was, and d is still there",
  );
  assert.deepEqual(await at.backs(), [
    ["b", 60, 30],
    ["c", 30, 20],
  ]);
  const { percent } = await at.plan();
  assert.deepEqual(
    [percent.value, percent.was.value, percent.was.reason],
    [20, 75, "One more format"],
    "the first fall stands until its value is passed",
  );
  assert.equal(
    await at.hears(one),
    "The person took back your changes in b.ts and e.ts just now, and LEMON set the step b back to do again.",
  );
  assert.equal(
    await at.hears(two),
    "The person took back changes in the project just now, and LEMON set the step c back to do again.",
    "none of its files, but a step of its own",
  );
  assert.deepEqual([await at.hears(one), await at.hears(two)], [null, null]);
});

test("a plan that was done goes on, and only a report makes a step done again", async (t) => {
  const { at, one } = await planned(t, { a: 1, b: 1 }, { "a.ts": TEN });
  await at.works(one, "a", "a.ts");
  await at.works(one, "b");
  const done = await at.plan();
  assert.deepEqual([done.state, done.percent.value], ["done", 100]);
  const undone = await at.undo(at.some("step:a", "a.ts"));
  const plan = await at.plan();
  assert.deepEqual([plan.state, plan.percent.value, plan.percent.was.value], ["active", 50, 100]);
  // The undo is undone: the work is there again, and nobody said that it is done.
  const back = await at.undo({ kind: "episode", episode: undone.episode });
  assert.equal(at.reads("a.ts"), X);
  assert.ok(!("plan" in back));
  assert.deepEqual(await at.plan(), plan);
  assert.equal(
    await at.hears(one),
    "The person took back changes in the project just now, and LEMON set the step a back to do again.",
  );
  await at.reports(one, ["done", "a"]);
  const again = await at.plan();
  assert.deepEqual([again.state, again.percent.value, again.percent.was], ["done", 100, null]);
  assert.deepEqual(await at.states(), ["a done", "b done"]);
});

test("a plan that waits for the person's word still waits after an undo", async (t) => {
  const { at, one } = await planned(t, { a: 1 }, { "a.ts": TEN });
  const window = (await attachWindow(t, at.root, { project: at.project })).client;
  await at.works(one, "a", "a.ts");
  const steps = [
    { id: "a", name: "Step a", size: 1, state: "done" },
    { id: "b", name: "Step b", size: 1 },
  ];
  const sent = { title: "Two steps", features: [{ name: "Dates", steps }], replace: "One more" };
  const { approval } = await at.calls(one, "set_plan", { ...sent, ask: true });
  assert.ok(approval);
  const { id } = await at.plan();
  const { plan } = await at.undo(at.some("step:a", "a.ts"));
  assert.deepEqual(plan, { id, steps: ["a"], before: 50, after: 0 });
  assert.equal((await at.plan()).state, "proposed");
  assert.deepEqual(await at.states(), ["a todo undone", "b todo"]);
  const cards = (await window.rpc("app.state", {})).requests;
  assert.deepEqual(
    cards.map((card) => [card.id, card.state]),
    [[approval, "open"]],
  );
  await window.rpc("approval.decide", { approval, decision: "allow", change: "start" });
  assert.equal((await at.plan()).state, "active");
  assert.deepEqual(await at.states(), ["a todo undone", "b todo"], "the start is no report");
});

test("every way to take a step up again ends that it was undone, and so does a new plan", async (t) => {
  const ways = {
    start: ["doing"],
    now: ["doing", { text: "The dates" }],
    task_done: ["doing", { task: "Write it" }],
    done: ["done"],
    reopen: ["doing"],
  };
  const names = [...Object.keys(ways).map((op) => op.replace("_", "-")), "left"];
  const seeds = Object.fromEntries(names.map((name) => [`${name}.ts`, TEN]));
  const { at, one } = await planned(t, Object.fromEntries(names.map((n) => [n, 1])), seeds);
  for (const name of names) await at.works(one, name, `${name}.ts`);
  const paths = Object.keys(seeds);
  await at.undo({ kind: "files", scope: { since: at.since }, paths, tree: "" });
  assert.deepEqual(
    await at.states(),
    names.map((name) => `${name} todo undone`),
  );
  for (const [op, [state, more]] of Object.entries(ways)) {
    const id = op.replace("_", "-");
    await at.reports(one, [op, id, more]);
    const step = await at.step(id);
    assert.deepEqual([step.state, step.undone], [state, null], op);
    assert.equal(step.started === null, op === "done", `${op}: ${step.started}`);
  }
  assert.equal((await at.states()).at(-1), "left todo undone");
  await assert.rejects(at.reports(one, ["reopen", "start"]), /is in progress/);
  await at.sets({ left: 1 }, { replace: "The person asked for another way" });
  assert.deepEqual(await at.states(), ["left todo"]);
  await assert.rejects(at.reports(one, ["reopen", "left"]), /has not begun\. Send start/);
});

test("a file of a result sets the step back in which its agent made it", async (t) => {
  const clean = cleanup(t);
  const agents = standInAgents();
  clean.dir(agents.dir);
  write(agents.dir, "gitconfig", "");
  const gitconfig = join(agents.dir, "gitconfig");
  const env = { ...agents.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" };
  const { at } = await planned(t, { a: 1, b: 1, c: 2 }, { "src/list.txt": "one\n" }, { env });
  const { client, project } = at;
  const reports = (op, step) => ({
    mcp: { tool: "report_progress", arguments: { changes: [{ op, step }] } },
  });
  const works = (step) => [
    { expect: "user" },
    reports("start", step),
    { write: { path: `src/${step}.txt`, text: `${step}\n` } },
    reports("done", step),
    { result: "Done." },
  ];
  agents.scenario("claude", works("a"));
  agents.scenario("codex", works("b"));
  const { id: run } = await client.rpc("coderun.start", {
    ...{ workspace: project, title: "Two files", task: "One file each" },
    agents: [{ tool: "claude-code" }, { tool: "codex" }],
    ...{ verify: "git --version", command: "start" },
  });
  await runIs(client, run, "verified");
  const { digest } = await client.rpc("coderun.preview", { run });
  await client.rpc("coderun.approve", { run, digest, command: "apply" });
  assert.deepEqual(await at.states(), ["a done", "b done", "c todo"]);
  const one = await at.undo({ kind: "file", run, path: "src/a.txt", tree: "" });
  assert.deepEqual(one.plan, { id: at.id, steps: ["a"], before: 50, after: 25 });
  const whole = await at.undo({ kind: "run", run });
  assert.deepEqual(whole.plan, { id: at.id, steps: ["b"], before: 25, after: 0 });
  assert.deepEqual(await at.states(), ["a todo undone", "b todo undone", "c todo"]);
});
