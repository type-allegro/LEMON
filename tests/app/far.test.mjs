// One project over two computers (docs/inside.md section 9.3), with two real hosts: each has a data folder
// and a clone of one repository, and a link on loopback. Synthetic data only; no model and no network.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { RemoteClient } from "../remote/client.mjs";
import { pairRoots, refOf } from "../remote/tools.mjs";
import {
  Client,
  appHost,
  atEnd,
  attachWindow,
  calledNow,
  cleanup,
  ensureHost,
  git,
  scratch,
  startHook,
  waitFor,
  write,
} from "./support.mjs";

ensureHost();

const steps = (count) =>
  Array.from({ length: count }, (_, i) => ({ id: `s${i}`, name: `Step ${i}`, size: 1 }));
const PLAN = { title: "Export dates", features: [{ name: "Dates", steps: steps(4) }] };
const NO_PLAN = "The project has no plan yet. Make one with set_plan.";
/** What a paired computer reads of the app, and what of it stays local. */
const READ = [
  "app.attach",
  "app.beat",
  "app.changes",
  "app.compare",
  "app.events",
  "app.state",
  "app.words",
  "plan.carried",
  "plan.carry",
  "plan.changes",
  "plan.far",
  "plan.list",
  "plan.show",
  "plan.yield",
];
/** What its window does with the files of a project here. */
const DOES = [
  "app.checks",
  "branch.apply",
  "branch.at",
  "branch.preview",
  "check.command",
  "check.failed",
  "check.run",
  "check.stop",
  "file.write",
  "git.branches",
  "git.commit",
  "git.fetch",
  "git.pull",
  "git.push",
  "git.status",
];
const away = (name) =>
  `The plan of this project is on ${name}, and LEMON there cannot be reached now, so nothing was read or recorded. Go on with the task and report again later.`;
const silent = (name) =>
  `The plan of this project is on ${name}, and LEMON there did not answer in time, so it is not known whether this was recorded. Go on with the task and report again later.`;

let writes = 0;
const fresh = () => `change-${++writes}`;
const running = (process) => process.exitCode === null && process.signalCode === null;
/** What a refused request says: its kind, and the code of its sentence. */
const refused = (promise) =>
  promise.then(
    (answer) => assert.fail(`not refused: ${JSON.stringify(answer)}`),
    (error) => [error.kind, error.data?.coded?.code ?? null],
  );

/**
 * Two computers that are paired in both directions, each with a host of a window and a clone of one
 * repository in which conversations called LEMON.
 */
async function computers(t, { calls = ["one"] } = {}) {
  const clean = cleanup(t);
  const dir = realpathSync(clean.dir(scratch("far")));
  const source = join(dir, "source");
  mkdirSync(source);
  git(source, "init", "-q", "-b", "main");
  write(source, "a.txt", "alpha\n");
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "First");
  write(source, "a.txt", "beta\n");
  git(source, "commit", "-q", "-am", "Second");
  const made = ["desktop", "laptop"].map((name) => ({
    name,
    root: join(dir, name),
    repo: join(dir, `${name}-shop`),
  }));
  const [desktop, laptop] = made;
  // Each is a client of the other: a window on either side can carry.
  const there = await pairRoots(dir, {
    host: desktop.name,
    hostRoot: desktop.root,
    client: laptop.name,
    clientRoot: laptop.root,
  });
  await pairRoots(dir, {
    host: laptop.name,
    hostRoot: laptop.root,
    client: desktop.name,
    clientRoot: desktop.root,
  });
  desktop.ref = there.hostRef;
  laptop.ref = there.clientRef.replace("c-", "h-");
  for (const one of made) {
    git(dir, "clone", "-q", source, one.repo);
    one.far = { computer: one.ref, name: one.name };
    one.start = async () => Object.assign(one, await appHost(t, { root: one.root, clean }));
    /** A conversation of `agent` calls LEMON in the clone, and the host says its project. */
    one.call = async (conversation, agent = "claude-code", cwd = one.repo) => {
      const call = calledNow(one.root, conversation, cwd, { agent });
      return (await one.client.rpc("call.open", { call })).project;
    };
    /** Its agent calls a tool of the plan, as the MCP server hands it on: one connection waits. */
    one.tool = async (conversation, tool, args, change = fresh()) => {
      const client = new Client(one.root);
      const [agent, id] = conversation.includes("/")
        ? conversation.split("/")
        : ["claude-code", conversation];
      const info = { name: agent, version: "1.0.0" };
      const link = { conversation: { agent, id }, cwd: one.repo, client: info };
      const began = performance.now();
      try {
        const answer = await client.rpc("mcp.call", {
          tool,
          arguments: args,
          client: info,
          link,
          change,
        });
        return { ...answer, ms: performance.now() - began };
      } finally {
        await client.close();
      }
    };
    one.report = (conversation, changes, change) =>
      one.tool(conversation, "report_progress", { changes }, change);
    one.show = () => one.client.rpc("plan.show", { workspace: one.project.id });
    one.kill = async () => {
      const gone = once(one.process, "exit");
      one.process.kill("SIGKILL");
      await gone;
    };
    /** Every row of its plans, to see that nothing was stored. */
    one.stored = () => {
      const db = new DatabaseSync(join(one.root, "journal.sqlite"), {
        readOnly: true,
        timeout: 5000,
      });
      try {
        return ["plans", "plan_steps", "plan_changes"].map((table) =>
          db.prepare(`SELECT * FROM ${table}`).all(),
        );
      } finally {
        db.close();
      }
    };
    await one.start();
    // Nobody is meant to end a host here because no window is open on it.
    one.window = await attachWindow(t, one.root);
    for (const conversation of calls) one.project = await one.call(conversation);
  }
  /** A connection of a window on `from` to the host of `to`, over the link. */
  const over = async (from, to) => {
    const client = new RemoteClient(from.root, { host: to.name });
    atEnd(t, () => client.close());
    assert.equal((await client.rpc("hello")).remote, true);
    return client;
  };
  /** A connection of a window to the host of its own computer. */
  const beside = (one) => {
    const client = new Client(one.root);
    atEnd(t, () => client.close());
    return client;
  };
  return { clean, dir, desktop, laptop, over, beside };
}

/**
 * What the main process of a window does that is connected to both hosts: it asks `keeps` for the calls
 * that wait, gives them to `plan`, the host of the plan, and brings the answers back. `given` has the
 * calls it was given, `times` when, and it does nothing with those that it `leaves`.
 */
function carrier(t, { keeps, plan, from, to, repo, leaves = () => false }) {
  const it = { given: [], times: [], stopped: false };
  const list = [{ repo, ...to }];
  it.once = async (wait = 500) => {
    const { calls } = await keeps.rpc("plan.carry", { plans: list, wait });
    for (const call of calls) {
      it.given.push(call);
      it.times.push(performance.now());
      if (leaves(call)) continue;
      const { id, from: who, ...rest } = call;
      const asked = { ...rest, from: { ...who, ...from }, change: id };
      const answer = await plan.rpc("plan.far", asked).then(
        (result) => ({ result }),
        (error) => ({ refused: error.data.coded }),
      );
      await keeps.rpc("plan.carried", { id, answer });
    }
  };
  it.run = async () => {
    while (!it.stopped) await it.once();
  };
  it.start = () => {
    it.ended = it.run().catch((error) => {
      if (!it.stopped) throw error;
    });
    return it;
  };
  it.stop = async () => {
    it.stopped = true;
    await it.ended;
  };
  atEnd(t, it.stop);
  return it;
}

test("the clones of one repository have one name, and a folder without a commit has none", async (t) => {
  const { dir, desktop, laptop } = await computers(t);
  const first = git(desktop.repo, "rev-list", "--max-parents=0", "HEAD");
  const repoOf = async (one, id = one.project.id) =>
    (await one.client.rpc("app.state", {})).projects.find((project) => project.id === id).repo;
  assert.equal(desktop.project.repo, first);
  assert.deepEqual([await repoOf(desktop), await repoOf(laptop)], [first, first]);

  const plain = join(dir, "plain");
  mkdirSync(plain);
  assert.equal((await desktop.call("plain", "codex", plain)).repo, null, "no repository");
  const empty = join(dir, "empty");
  mkdirSync(empty);
  git(empty, "init", "-q", "-b", "main");
  const none = await desktop.call("empty", "codex", empty);
  assert.equal(none.repo, null, "no commit");
  write(empty, "b.txt", "one\n");
  git(empty, "add", "-A");
  git(empty, "commit", "-q", "-m", "Its first");
  const begun = git(empty, "rev-parse", "HEAD");
  await waitFor(async () => (await repoOf(desktop, none.id)) === begun, {
    label: "its first commit",
  });
  write(empty, "b.txt", "two\n");
  git(empty, "commit", "-q", "-am", "Its second");
  assert.equal(await repoOf(desktop, none.id), begun, "a later commit changes nothing");
});

test("a paired computer reads the project and its plan as the window here does", async (t) => {
  const { desktop, laptop, over } = await computers(t);
  const project = desktop.project.id;
  await desktop.tool("one", "set_plan", PLAN);
  await desktop.report("one", [{ op: "done", step: "s0" }]);
  const far = await over(laptop, desktop);
  const plan = await desktop.show();
  const { events } = await desktop.client.rpc("app.events", { project });
  const reads = [
    ["app.state", { project }],
    ["app.events", { project }],
    ["app.words", { project, events: events.slice(0, 5).map(({ id }) => id) }],
    ["app.changes", { project }],
    ["app.compare", { run: "none", path: "a.txt" }],
    ["plan.list", { workspace: project }],
    ["plan.show", { workspace: project }],
    ["plan.changes", { plan: plan.id }],
  ];
  // Whether it serves a request or refuses its content, it says the same on both ways.
  const said = (promise) =>
    promise.then(
      (value) => ({ value }),
      (error) => ({ error: error.message }),
    );
  for (const [method, params] of reads) {
    const [there, here] = [
      await said(far.rpc(method, params)),
      await said(desktop.client.rpc(method, params)),
    ];
    assert.deepEqual(there, here, method);
    assert.ok(!/Unsupported/.test(there.error ?? ""), method);
  }
  assert.deepEqual((await far.rpc("app.state", { project })).plan, plan);
  const { changes } = await far.rpc("plan.changes", { plan: plan.id });
  assert.deepEqual(
    changes.map(({ op }) => op),
    ["done", "set"],
  );

  const { methods } = await far.rpc("hello");
  const mine = methods.filter((name) =>
    /^(app|branch|call|check|file|git|pair|plan|rule)\./.test(name),
  );
  assert.deepEqual(mine.filter((name) => name !== "app.output").sort(), [...READ, ...DOES].sort());
  // What takes a folder of this computer, its settings, its pairing, its calls and its rules by hand.
  const local = [
    ["app.empty", { project, change: "empty" }],
    ["app.joins", { project, joins: false, change: "joins" }],
    ["app.open", { root: desktop.repo, change: "open" }],
    ["app.settings", {}],
    ["app.stop", { change: "stop" }],
    ["app.storage", {}],
    ["approval.configure", {}],
    ["call.forget", { project, change: "forget" }],
    ["call.list", {}],
    ["git.init", { root: desktop.repo, ignore: [], change: "init" }],
    ["git.look", { root: desktop.repo }],
    ["pair.list", {}],
    ["rule.add", { project, what: { command: "npm test" }, change: "rule" }],
  ];
  for (const [method, params] of local) {
    assert.deepEqual(await refused(far.rpc(method, params)), ["unsupported", null], method);
  }
});

/** The hook of Codex before a command that needs the person's word. */
const permission = (conversation, cwd) => ({
  hook_event_name: "PermissionRequest",
  session_id: conversation,
  turn_id: "turn-1",
  cwd,
  tool_name: "Bash",
  tool_input: { command: "npm publish" },
});

test("a request waits for the window of a paired computer, and the first answer counts", async (t) => {
  const { desktop, laptop, over } = await computers(t, { calls: [] });
  desktop.project = await desktop.call("one", "codex");
  await desktop.window.close();
  const ask = () => startHook(desktop.root, "codex", permission("one", desktop.repo));
  assert.equal((await ask().done).stdout, "", "nobody can answer: Codex asks by itself");

  const far = await over(laptop, desktop);
  await far.rpc("app.attach", { pid: 1, version: "0.0.0", visible: true });
  const beat = () => far.rpc("app.beat", { visible: true, focused: false, project: null });
  await beat();
  const timer = setInterval(() => void beat().catch(() => undefined), 1000);
  t.after(() => clearInterval(timer));
  const open = (client) =>
    waitFor(
      async () => {
        const { requests } = await client.rpc("app.state", {});
        return requests.find(({ state }) => state === "open");
      },
      { label: "the request", interval: 150 },
    );
  const decide = (client, { id }, decision) =>
    client.rpc("approval.decide", { approval: id, decision, change: fresh() });

  const first = ask();
  await decide(far, await open(far), "allow");
  const allowed = (await first.done).json;
  assert.equal(allowed.hookSpecificOutput.decision.behavior, "allow", "answered from there");

  // A window here comes too, and the person answers in it.
  const window = await attachWindow(t, desktop.root);
  const second = ask();
  const asked = await open(far);
  await decide(window.client, asked, "deny");
  assert.equal((await second.done).json.hookSpecificOutput.decision.behavior, "deny");
  await assert.rejects(decide(far, asked, "allow"), /already/, "the first answer counts");
  await window.close();

  // The other computer goes away: nobody can answer any more, and Codex asks by itself.
  const third = ask();
  await open(far);
  clearInterval(timer);
  const gone = performance.now();
  await far.kill();
  assert.equal((await third.done).stdout, "");
  const took = performance.now() - gone;
  assert.ok(took < 6000, `let go after ${took} ms`);
});

test("a host with no window of its own ends although a paired computer beats", async (t) => {
  const { desktop, laptop, over } = await computers(t);
  const far = await over(laptop, desktop);
  await far.rpc("app.attach", { pid: 1, version: "0.0.0", visible: true });
  const beat = () => far.rpc("app.beat", { visible: true, focused: true, project: null });
  const timer = setInterval(() => void beat().catch(() => undefined), 1000);
  t.after(() => clearInterval(timer));
  await beat();
  assert.equal((await desktop.window.client.rpc("hello")).remote, false);
  await desktop.window.set({ focused: true });
  const ended = once(desktop.process, "exit");
  const closed = performance.now();
  await desktop.window.close();
  const opened = await desktop.client.rpc("call.open", {
    call: calledNow(desktop.root, "one", desktop.repo),
  });
  assert.equal(opened.window, false, "a call opens the window of this computer");
  await ended;
  const after = performance.now() - closed;
  assert.ok(after > 9_500 && after < 14_000, `${after} ms`);
});

test("a report goes to the plan on the other computer and its answer comes back", async (t) => {
  const { desktop, laptop, over, beside } = await computers(t);
  assert.match(
    (await desktop.tool("one", "set_plan", PLAN)).text,
    /^Stored the plan "Export dates"/,
  );
  const { repo } = desktop.project;
  const ways = [
    // A window on the computer of the conversation, and one on the computer of the plan.
    { keeps: beside(laptop), plan: await over(laptop, desktop) },
    { keeps: await over(desktop, laptop), plan: beside(desktop) },
  ];
  for (const [at, way] of ways.entries()) {
    const carries = carrier(t, { ...way, from: laptop.far, to: desktop.far, repo }).start();
    // The host learns from the first question where the plan is.
    await delay(700);
    const step = `s${at}`;
    const began = await laptop.report("one", [{ op: "start", step }]);
    assert.match(began.text, new RegExp(`^Stored: start ${step}\\. The plan is at`));
    assert.ok(began.ms < 4000, `${began.ms} ms`);
    const plan = await desktop.show();
    const mine = `claude-code/one@${laptop.ref}`;
    assert.deepEqual(plan.steps[at].owners, [mine], "it says whose step it is");
    assert.deepEqual(
      [plan.steps[at].by.kind, plan.steps[at].by.conversation ?? mine],
      ["claim", mine],
    );
    // The conversation reads the plan there, and the one beside the plan reads who works.
    const read = await laptop.tool("one", "get_plan", {});
    assert.deepEqual(read.plan, plan);
    assert.match(read.text, new RegExp(`${step} \\[1\\] doing by you: Step ${at}`));
    const told = await desktop.tool("one", "get_plan", {});
    assert.match(
      told.text,
      new RegExp(`${step} \\[1\\] doing by claude-code/one on laptop: Step ${at}`),
    );
    // What the plan's computer refuses, the agent reads in the same words.
    const wrong = [{ op: "done", step: "none" }];
    const [there, here] = [await laptop.report("one", wrong), await desktop.report("one", wrong)];
    assert.equal(typeof here.error, "string");
    assert.equal(there.error, here.error);
    await laptop.report("one", [{ op: "done", step }]);
    const { id, ...call } = carries.given[0];
    assert.match(id, /^change-/);
    assert.deepEqual(call, {
      repo,
      tool: "report_progress",
      args: { changes: [{ op: "start", step }] },
      from: { agent: "claude-code", conversation: "one", title: "Claude Code" },
    });
    await carries.stop();
  }
  assert.equal((await desktop.show()).percent.value, 50);
  const [plans] = laptop.stored();
  assert.deepEqual(plans, [], "nothing of it is stored beside the conversation");
});

test("of two carriers one gets a call, and a call that is brought twice counts once", async (t) => {
  const { desktop, laptop, over, beside } = await computers(t, { calls: ["one", "two", "three"] });
  await desktop.tool("one", "set_plan", PLAN);
  const { repo } = desktop.project;
  const way = { from: laptop.far, to: desktop.far, repo };
  const here = carrier(t, { ...way, keeps: beside(laptop), plan: await over(laptop, desktop) });
  const there = carrier(t, { ...way, keeps: await over(desktop, laptop), plan: beside(desktop) });
  here.start();
  there.start();
  await delay(700);
  const answers = await Promise.all(
    ["one", "two", "three"].map((id, at) => laptop.report(id, [{ op: "done", step: `s${at}` }])),
  );
  for (const [at, { text }] of answers.entries()) {
    assert.match(text, new RegExp(`^Stored: done s${at}\\. `));
  }
  const given = [...here.given, ...there.given];
  assert.equal(new Set(given.map(({ id }) => id)).size, 3);
  assert.equal(given.length, 3, "each call goes to one of them");
  const plan = await desktop.show();
  assert.equal(plan.percent.value, 75);
  // The same call once more, as a carrier brings it whose answer was lost.
  const [{ id, from, ...call }] = given;
  const again = { ...call, from: { ...from, ...laptop.far }, change: id };
  const { text } = await desktop.client.rpc("plan.far", again);
  assert.match(text, /^Stored: done s\d\. /);
  assert.deepEqual(await desktop.show(), plan);
  const { changes } = await desktop.client.rpc("plan.changes", { plan: plan.id });
  assert.equal(changes.length, 4, "the plan and three reports");
});

test("without a carrier the agent goes on after 5 s, and nothing is stored", async (t) => {
  const { desktop, laptop, over, beside } = await computers(t);
  await desktop.tool("one", "set_plan", PLAN);
  const way = { from: laptop.far, to: desktop.far, repo: desktop.project.repo };
  const keeps = beside(laptop);
  await carrier(t, { ...way, keeps, plan: await over(laptop, desktop) }).once(0);
  // Also at the next host: it kept where the plan is.
  await laptop.kill();
  await laptop.start();
  const before = desktop.stored();
  const answers = await Promise.all([
    laptop.report("one", [{ op: "done", step: "s0" }]),
    laptop.tool("one", "set_plan", PLAN),
    laptop.tool("one", "get_plan", {}),
  ]);
  for (const { ms, ...answer } of answers) {
    assert.deepEqual(answer, { error: away("desktop") });
    assert.ok(ms > 4_800 && ms < 7_000, `${ms} ms`);
  }
  assert.deepEqual(laptop.stored()[0], [], "no second plan is made meanwhile");
  assert.deepEqual(desktop.stored(), before);
});

test("a carrier that goes away with a call is followed by the next one, and no agent waits for ever", async (t) => {
  const { desktop, laptop, over, beside } = await computers(t, { calls: ["one", "two"] });
  await desktop.tool("one", "set_plan", PLAN);
  const { repo } = desktop.project;
  const plans = [{ repo, ...desktop.far }];
  const first = new Client(laptop.root);
  await first.rpc("plan.carry", { plans, wait: 0 });
  const began = performance.now();
  const calls = [
    laptop.report("one", [{ op: "done", step: "s0" }]),
    laptop.report("two", [{ op: "done", step: "s1" }]),
  ];
  const taken = [];
  while (taken.length < 2) {
    taken.push(...(await first.rpc("plan.carry", { plans, wait: 1000 })).calls);
  }
  await first.close();
  // The next one brings only the call of the first conversation.
  const lost = taken.find(({ from }) => from.conversation === "two").id;
  const next = carrier(t, {
    keeps: beside(laptop),
    plan: await over(laptop, desktop),
    from: laptop.far,
    to: desktop.far,
    repo,
    leaves: ({ id }) => id === lost,
  }).start();
  const [one, two] = await Promise.all(calls);
  assert.match(one.text, /^Stored: done s0\. /);
  assert.ok(next.given.length >= 2);
  for (const at of next.times) {
    const after = at - began;
    assert.ok(after > 19_500 && after < 24_000, `${after} ms`);
  }
  assert.equal(two.error, silent("desktop"));
  assert.ok(two.ms > 24_500 && two.ms < 27_000, `${two.ms} ms`);
  // An answer that comes after that is no error for who brings it.
  const late = { id: lost, answer: { result: { text: "Stored." } } };
  assert.deepEqual(await laptop.client.rpc("plan.carried", late), {});
});

test("of two plans one gives way, and its conversations report to the other from then on", async (t) => {
  const { desktop, laptop, over, beside } = await computers(t);
  const { repo } = desktop.project;
  await desktop.tool("one", "set_plan", PLAN);
  await laptop.tool("one", "set_plan", { ...PLAN, title: "Import dates" });
  await laptop.report("one", [{ op: "done", step: "s3" }]);
  const way = { from: laptop.far, to: desktop.far, repo };
  const connect = async () =>
    carrier(t, { ...way, keeps: beside(laptop), plan: await over(laptop, desktop) }).start();
  let carries = await connect();
  await delay(700);
  await laptop.report("one", [{ op: "done", step: "s2" }]);
  const own = await laptop.show();
  assert.deepEqual([own.title, own.percent.value], ["Import dates", 50], "a plan of its own stays");
  assert.deepEqual(carries.given, []);

  const give = { project: laptop.project.id, to: desktop.far, change: "give" };
  assert.deepEqual(await laptop.client.rpc("plan.yield", give), {});
  assert.deepEqual(await laptop.client.rpc("plan.yield", give), {}, "asked again");
  const replaced = { ...own, state: "replaced" };
  const kept = async () => {
    const { updated, seq, ...plan } = await laptop.show();
    assert.ok(updated >= own.updated && seq > own.seq);
    return { ...plan, updated: own.updated, seq: own.seq };
  };
  assert.deepEqual(await kept(), replaced, "the plan is read as before");
  const shown = await laptop.client.rpc("app.state", { project: laptop.project.id });
  assert.equal(shown.plan, null, "it does not count any more");
  const listed = await laptop.client.rpc("plan.list", { workspace: laptop.project.id });
  assert.deepEqual(
    listed.plans.map(({ id, state }) => [id, state]),
    [[own.id, "replaced"]],
  );

  // Another host, which has it from the store.
  await carries.stop();
  await laptop.kill();
  await laptop.start();
  carries = await connect();
  const { text } = await laptop.report("one", [{ op: "done", step: "s0" }]);
  assert.equal(text, "Stored: done s0. The plan is at 25%.");
  assert.equal((await desktop.show()).percent.value, 25);
  assert.deepEqual(await kept(), replaced);
});

test("the plan here gives way to the one of the computer that asks over the link, and to no other", async (t) => {
  const { desktop, laptop, over, beside } = await computers(t);
  await desktop.tool("one", "set_plan", PLAN);
  await laptop.tool("one", "set_plan", { ...PLAN, title: "Import dates" });
  const far = await over(laptop, desktop);
  const project = desktop.project.id;
  const third = { computer: "h-00000000000000aa", name: "studio" };
  for (const to of [third, desktop.far]) {
    const asked = far.rpc("plan.yield", { project, to, change: fresh() });
    assert.deepEqual(await refused(asked), ["conflict", "plan.refused.farOther"]);
  }
  assert.equal((await desktop.show()).state, "active");

  // The main process on the laptop knows the ref of its own computer from its own host.
  const own = beside(laptop);
  const to = { computer: refOf("h", (await own.rpc("hello")).host), name: "laptop" };
  const give = { project, to, change: fresh() };
  assert.deepEqual(await far.rpc("plan.yield", give), {});
  assert.deepEqual(await far.rpc("plan.yield", give), {}, "asked again");
  assert.equal((await desktop.show()).state, "replaced");
  const { repo } = laptop.project;
  carrier(t, { keeps: far, plan: own, from: desktop.far, to, repo }).start();
  const { text } = await desktop.report("one", [{ op: "done", step: "s0" }]);
  assert.equal(text, "Stored: done s0. The plan is at 25%.");
  const { title, percent } = await laptop.show();
  assert.deepEqual([title, percent.value], ["Import dates", 25]);
});

test("65 calls at once: 64 wait and the next one is refused at once", async (t) => {
  const { desktop, laptop, beside } = await computers(t);
  const plans = [{ repo: desktop.project.repo, ...desktop.far }];
  const keeps = beside(laptop);
  await keeps.rpc("plan.carry", { plans, wait: 0 });
  const clients = Array.from({ length: 65 }, () => beside(laptop));
  await Promise.all(clients.map((client) => client.rpc("hello")));
  const info = { name: "claude-code", version: "1.0.0" };
  const conversation = { agent: "claude-code", id: "one" };
  const link = { conversation, cwd: laptop.repo, client: info };
  const began = performance.now();
  const answers = await Promise.all(
    clients.map(async (client, at) => {
      const args = { changes: [{ op: "done", step: `s${at}` }] };
      const params = { tool: "report_progress", arguments: args, client: info, link };
      const answer = await client.rpc("mcp.call", { ...params, change: fresh() });
      return { ...answer, ms: performance.now() - began };
    }),
  );
  const quick = answers.filter(({ ms }) => ms < 4_000);
  assert.equal(quick.length, 1, "one of them is over at once");
  assert.match(quick[0].error, /^The plan of this project is on desktop, and too many calls wait/);
  for (const { error, ms } of answers.filter((answer) => answer !== quick[0])) {
    assert.equal(error, away("desktop"));
    assert.ok(ms < 9_000, `${ms} ms`);
  }
  assert.equal(
    (await laptop.tool("one", "get_plan", {})).error,
    away("desktop"),
    "there is room again",
  );
});

test("a computer that has no plan of the repository any more says so, and the agent makes one", async (t) => {
  const { desktop, laptop, over, beside } = await computers(t);
  const { repo } = desktop.project;
  const plan = await over(laptop, desktop);
  const carries = carrier(t, {
    keeps: beside(laptop),
    plan,
    from: laptop.far,
    to: desktop.far,
    repo,
  });
  await carries.once(0);
  const report = laptop.report("one", [{ op: "done", step: "s0" }]);
  while (!carries.given.length) await carries.once();
  assert.equal(
    (await report).error,
    "The computer that was asked has no plan of this repository, so nothing was read or recorded. Go on with the task.",
  );
  // From now on it is a project without a plan, as before.
  assert.equal((await laptop.tool("one", "get_plan", {})).text, NO_PLAN);
  assert.match((await laptop.tool("one", "set_plan", PLAN)).text, /^Stored the plan/);
  assert.equal((await laptop.show()).title, PLAN.title);
  assert.ok(running(laptop.process));
  assert.equal(JSON.parse(readFileSync(join(laptop.root, "calls/claude-code/one.json"))).v, 1);
});
