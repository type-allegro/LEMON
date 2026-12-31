// `lemonade plan` and the plan in the store, with the real host (docs/desktop.md sections 8.5, 9 and
// 16). Synthetic data only; no model and no network.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { atEnd } from "../ext/support/index.mjs";
import { standInAgents } from "../ext/support/standin.mjs";
import { end } from "../win/processes.mjs";
import { placeOf } from "./stand-in-host.mjs";
import {
  Client,
  appHost,
  attachWindow,
  binary,
  cleanup,
  ensureHost,
  makeRepo,
  record,
  runIs,
  scratch,
  waitFor,
} from "./support.mjs";

ensureHost();

const NOT_CALLED = "LEMON is not open for this conversation, so nothing was recorded.";
const NO_PLAN = "The project has no plan yet. Make one with set_plan.";
const tookBack = (files) =>
  `The person took back your changes in ${files} just now: ` +
  "send reopen for a step that is not done any more.";
const steps = (count) =>
  Array.from({ length: count }, (_, i) => ({ id: `s${i}`, name: `Step ${i}`, size: 1 }));
const PLAN = { title: "Export dates", features: [{ name: "Dates", steps: steps(4) }] };

/** A host of a window with a project, called conversations and the installed `lemonade`. */
async function app(t, conversations, env = {}, folder = "data") {
  const clean = cleanup(t);
  const root = join(clean.dir(scratch("plan")), folder);
  const host = await appHost(t, { root, clean, env });
  const { repo, dir } = makeRepo();
  clean.dir(dir);
  const workspace = (await host.client.rpc("journal.open", { root: repo })).id;
  const db = new DatabaseSync(join(root, "journal.sqlite"));
  db.exec("PRAGMA busy_timeout=10000");
  for (const [agent, conversation] of conversations) {
    const folder = join(root, "calls", agent);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = { v: 1, agent, conversation, cwd: repo, called: Date.now(), times: 1 };
    writeFileSync(join(folder, `${conversation}.json`), JSON.stringify(file));
    db.prepare(
      `INSERT INTO called(agent, conversation, workspace, cwd, called, times, seq)
       VALUES (?, ?, ?, ?, ?, 1, 1)`,
    ).run(agent, conversation, workspace, repo, file.called);
  }
  db.close();
  const bin = clean.dir(scratch("bin"));
  const lemonade = join(bin, process.platform === "win32" ? "lemonade.exe" : "lemonade");
  copyFileSync(binary, lemonade);
  /** Runs `<program> <words>` with `input` as JSON, and tells `begun` of its process. */
  const run = (program, words, input, begun = () => {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(program, [...words, "--root", root], {
        cwd: repo,
        windowsHide: true,
        env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (data) => (out += data));
      child.stderr.on("data", (data) => (err += data));
      child.stdin.on("error", () => {});
      child.once("error", reject);
      child.once("close", (code) => resolve({ code, out: out.trim(), err: err.trim() }));
      child.stdin.end(typeof input === "string" ? input : input && JSON.stringify(input));
      begun(child);
    });
  const plan = (words, input, begun) => run(lemonade, ["plan", ...words], input, begun);
  return { ...host, root, repo, clean, workspace, run, plan };
}

/** What the tests change in the store as a clock that was set would have left it. */
function store(root, sql, ...values) {
  const db = new DatabaseSync(join(root, "journal.sqlite"), { timeout: 5000 });
  try {
    return db.prepare(sql).run(...values);
  } finally {
    db.close();
  }
}

/** What it holds: the rows of a query. */
function rows(root, sql, ...values) {
  const db = new DatabaseSync(join(root, "journal.sqlite"), { readOnly: true, timeout: 5000 });
  try {
    return db.prepare(sql).all(...values);
  } finally {
    db.close();
  }
}

/** The open requests of plans, as the window shows them. */
const cardsOf = async (window) =>
  (await window.rpc("app.state")).requests.filter(
    ({ kind, state }) => kind === "plan" && state === "open",
  );
const cardOf = (window, label = "the card") =>
  waitFor(async () => (await cardsOf(window))[0], { label });
const clicks = (window, id, decision, reason) =>
  window.rpc("approval.decide", { approval: id, decision, reason, change: `${id}-${decision}` });

/**
 * The MCP server of Codex, or of another `client`. `say` calls a tool, in a thread where the client
 * names one, and gives what the agent reads.
 */
async function mcpServer(t, root, cwd, client = "codex-mcp-client") {
  const child = spawn(binary, ["mcp", "--root", root], {
    cwd,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
  });
  // It stands in the project, so it ends before the project is removed.
  atEnd(t, async () => {
    const done = once(child, "close");
    child.stdin.end();
    await done;
  });
  const answers = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    answers.get(message.id)?.(message);
  });
  const send = (message) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  let last = 0;
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = ++last;
      answers.set(id, resolve);
      send({ id, method, params });
    });
  await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: client, version: "1.0.0" },
  });
  send({ method: "notifications/initialized" });
  return {
    async say(threadId, name, args) {
      const { result } = await request("tools/call", {
        name,
        arguments: args,
        _meta: { threadId },
      });
      return { text: result.content[0].text, error: result.isError === true };
    },
  };
}

test("lemonade plan says what the tools say, and refuses with exit code 1", async (t) => {
  const { client, workspace, plan } = await app(t, [
    ["claude-code", "a"],
    ["codex", "x"],
  ]);
  const of = (id) => ["--conversation", id];
  const none = await plan(["get", ...of("a")]);
  assert.deepEqual(none, {
    code: 0,
    out: "The project has no plan yet. Make one with set_plan.",
    err: "",
  });
  assert.deepEqual(await plan(["set", ...of("a")], PLAN), {
    code: 0,
    out: 'Stored the plan "Export dates": 1 feature, 4 steps. The plan is at 0%.',
    err: "",
  });
  const report = { changes: [{ op: "done", step: "s0" }] };
  const reported = await plan(["report", ...of("codex/x")], report);
  assert.deepEqual(reported, {
    code: 0,
    out: "Stored: done s0. The plan is at 25%.",
    err: "",
  });
  const shown = await client.rpc("plan.show", { workspace });
  assert.deepEqual(shown.steps[0].owners, ["codex/x"]);
  const whole = await plan(["get", ...of("x"), "--json"], { feature: "Dates" });
  assert.deepEqual(JSON.parse(whole.out).plan, shown);

  const wrong = await plan(["report", ...of("a")], { changes: [{ op: "end", step: "s0" }] });
  assert.deepEqual([wrong.code, wrong.out], [1, ""]);
  assert.match(wrong.err, /^Change 1: "end" is no op\. Send start,/);
  const text = await plan(["set", ...of("a")], "title: Export");
  assert.equal(text.code, 1);
  assert.match(text.err, /^The input is no JSON of set_plan: /);
  assert.deepEqual(await plan(["get", ...of("b")]), { code: 1, out: "", err: NOT_CALLED });
  for (const words of [["get"], [...of("a")], ["show", ...of("a")]]) {
    assert.equal((await plan(words, {})).code, 2, words.join(" "));
  }
  assert.deepEqual(await client.rpc("plan.show", { workspace }), shown, "a refusal stores nothing");
});

test("the minutes an agent expects stand in every plan, also in the one of the next host", async (t) => {
  const { root, clean, process: host, client, workspace, plan } = await app(t, [["codex", "x"]]);
  const of = ["--conversation", "x"];
  const timed = (minutes) => {
    const [first, second] = steps(2);
    return { ...PLAN, features: [{ name: "Dates", steps: [{ ...first, minutes }, second] }] };
  };
  assert.deepEqual(await plan(["set", ...of], timed(0)), {
    code: 1,
    out: "",
    err: "Step 1 of feature 1 (s0): minutes is 0. Send a number greater than 0 and at most 1440, such as 15.",
  });
  assert.equal((await plan(["set", ...of], timed(12.34))).code, 0);
  const shown = await client.rpc("plan.show", { workspace });
  assert.deepEqual(
    shown.steps.map(({ minutes }) => minutes),
    [12.3, null],
  );
  assert.deepEqual(JSON.parse((await plan(["get", ...of, "--json"])).out).plan, shown);
  const gone = once(host, "exit");
  host.kill("SIGKILL");
  await gone;

  const next = (await appHost(t, { root, clean })).client;
  assert.deepEqual((await next.rpc("plan.list", { workspace })).plans, [shown]);
  assert.deepEqual((await next.rpc("app.state", { project: workspace })).plan, shown);
});

test("a write of an agent wakes the window, which reads the plan and its changes", async (t) => {
  const { root, client, workspace, plan } = await app(t, [["codex", "x"]]);
  const window = await attachWindow(t, root);
  const { seq } = await client.rpc("journal.wait", { after: 0, timeoutMs: 0 });
  const woken = window.client.rpc("journal.wait", { after: seq, timeoutMs: 20_000 });
  await plan(["set", "--conversation", "x"], PLAN);
  assert.ok((await woken).seq > seq);
  const shown = await window.client.rpc("plan.show", { workspace });
  const { changes } = await window.client.rpc("plan.changes", { plan: shown.id });
  assert.deepEqual(
    changes.map((change) => [change.op, change.conversation, change.before, change.after]),
    [["set", "codex/x", 0, 0]],
  );
});

test("a host that is killed between two reports loses nothing and counts nothing twice", async (t) => {
  const { root, clean, process: host, client, workspace } = await app(t, [["codex", "x"]]);
  const writes = (method, field, value, change) => ({
    method,
    params: { agent: "codex", conversation: "x", [field]: value, change },
  });
  const set = writes("plan.set", "plan", PLAN, "change-set");
  await client.rpc(set.method, set.params);
  const first = writes(
    "plan.report",
    "changes",
    [
      { op: "done", step: "s0" },
      { op: "start", step: "s1", now: "Writing rows" },
    ],
    "change-1",
  );
  const stored = await client.rpc(first.method, first.params);
  assert.equal(stored.percent.value, 25);
  const gone = once(host, "exit");
  host.kill("SIGKILL");
  await gone;

  const next = await appHost(t, { root, clean });
  assert.deepEqual(await next.client.rpc("plan.show", { workspace }), stored);
  // The agent did not hear the answer and sends the report again: it is the one that was stored.
  assert.deepEqual(await next.client.rpc(first.method, first.params), stored);
  const second = writes("plan.report", "changes", [{ op: "done", step: "s1" }], "change-2");
  const after = await next.client.rpc(second.method, second.params);
  assert.equal(after.percent.value, 50);
  const { changes } = await next.client.rpc("plan.changes", { plan: after.id });
  assert.deepEqual(
    changes.map((change) => `${change.op} ${change.step} ${change.before}-${change.after}`),
    ["done s1 25-50", "start s1 25-25", "done s0 0-25", "set null 0-0"],
  );
});

test("a report that mcp.call gets twice under one ID counts once, also at the next host", async (t) => {
  const { root, repo, clean, process: host, client, workspace } = await app(t, [["codex", "x"]]);
  const info = { name: "codex-mcp-client", version: "1" };
  const conversation = { agent: "codex", id: "x" };
  const link = { ancestry: [], cwd: repo, client: info, conversation };
  const call = (to, tool, args, change) =>
    to.rpc("mcp.call", { tool, arguments: args, client: info, link, change });
  const report = {
    changes: [
      { op: "done", step: "s0" },
      { op: "add", step: "s9", name: "Step 9", size: 1, feature: "Dates", reason: "One more" },
    ],
  };
  await call(client, "set_plan", PLAN, "change-set");
  const first = await call(client, "report_progress", report, "change-1");
  assert.deepEqual(first, { text: "Stored: done s0, add s9. The plan is at 20%." });
  const stored = await client.rpc("plan.show", { workspace });
  assert.deepEqual(await call(client, "report_progress", report, "change-1"), first);
  const gone = once(host, "exit");
  host.kill("SIGKILL");
  await gone;

  const next = (await appHost(t, { root, clean })).client;
  assert.deepEqual(await call(next, "report_progress", report, "change-1"), first);
  assert.deepEqual(await next.rpc("plan.show", { workspace }), stored);
  const { changes } = await next.rpc("plan.changes", { plan: stored.id });
  assert.deepEqual(
    changes.map((change) => change.op),
    ["add", "done", "set"],
  );
  // Under another ID it is another report, and the plan has the step.
  const { error } = await call(next, "report_progress", report, "change-2");
  assert.match(error, /^Change 2 \(add\): "s9" is the ID of the step "Step 9" already\./);
});

// Codex runs the commands of an agent where no program may connect to another one. A socket that
// nobody may open refuses in the same way.
const NEEDS_UNIX = {
  skip: (process.platform === "win32" || process.getuid() === 0) && "needs a person's Unix",
};
const BARRED =
  "This command is not allowed to connect to LEMON, for example because it runs in a sandbox";
const STORED = 'Stored the plan "Export dates": 1 feature, 4 steps. The plan is at 0%.';
const UNANSWERED =
  "The request ended without an answer. Ask the person in the conversation: the plan stays proposed until its first step begins.";

test(
  "a command that may not connect names the tools as its agent knows them",
  NEEDS_UNIX,
  async (t) => {
    const agents = [
      ["claude-code", "a"],
      ["codex", "x"],
      ["cursor", "c"],
    ];
    const { root, client, workspace, plan } = await app(t, agents);
    const socket = placeOf(root);
    const named =
      "mcp__lemonade__get_plan, mcp__lemonade__set_plan and mcp__lemonade__report_progress";
    const again = "Where they are missing, run this command again outside the sandbox";
    const says = {
      "claude-code": [named, `${again}: LEMON allows it without asking the person.`],
      codex: [named, `${again}: LEMON allows it without asking the person.`],
      cursor: [
        "get_plan, set_plan and report_progress of the MCP server lemonade",
        // LEMON has no rule in Cursor that would allow it.
        `${again}.`,
      ],
    };
    for (const [agent, id] of agents) {
      const [tools, last] = says[agent];
      const err = `${BARRED}, so nothing was read or recorded. The tools ${tools} do the same and do not run in the sandbox. ${last}`;
      const words = ["set", "--conversation", `${agent}/${id}`];
      chmodSync(socket, 0);
      const barred = await plan(words, PLAN);
      chmodSync(socket, 0o700);
      assert.deepEqual(barred, { code: 1, out: "", err }, agent);
      assert.equal(await client.rpc("plan.show", { workspace }), null, agent);
    }
    assert.equal((await plan(["set", "--conversation", "x"], PLAN)).code, 0);
  },
);

// A folder with a long path has its socket elsewhere (host/src/transport.rs), so what may not be read
// there is its keys.
const FOLDERS = { "": "data", " with a long path": "깊은 자리 ".repeat(8).trim() };
for (const [what, folder] of Object.entries(FOLDERS))
  test(
    `a folder${what} that may not be read is no host that does not run`,
    NEEDS_UNIX,
    async (t) => {
      const { root, run, plan, process: host, client } = await app(t, [["codex", "x"]], {}, folder);
      assert.ok(!what || Buffer.byteLength(join(root, "host.sock")) >= 100);
      const says = (word) => run(binary, [word]);
      const barred = { code: 1, out: "", err: `${BARRED}. Run it outside the sandbox.` };
      assert.equal((await says("status")).code, 0);
      for (const path of [placeOf(root), root]) {
        chmodSync(path, 0);
        const said = [await says("status"), await says("stop")];
        chmodSync(path, 0o700);
        assert.deepEqual(said, [barred, barred], path);
      }
      assert.equal((await says("status")).code, 0, "nobody stopped it");

      // Without a host, and without the folder, nobody is refused anything.
      const gone = once(host, "exit");
      await client.rpc("shutdown").catch(() => undefined);
      await gone;
      const none = await plan(["get", "--conversation", "x"]);
      assert.deepEqual([none.code, none.out], [5, ""]);
      assert.match(none.err, /^No LEMON window is open, so the plan cannot be read\./);
      const { code, err } = await says("status");
      rmSync(root, { recursive: true });
      assert.deepEqual(await says("status"), { code, out: "", err });
      assert.doesNotMatch(err, /not allowed/);
    },
  );

test(
  "a command that may not connect any more while it waits says that the plan is stored",
  NEEDS_UNIX,
  async (t) => {
    const { root, client, workspace, plan } = await app(t, [["codex", "x"]]);
    const window = (await attachWindow(t, root)).client;
    const waits = plan(["set", "--conversation", "x"], { ...PLAN, ask: true });
    await cardOf(window);
    const socket = placeOf(root);
    // It asks the host again after 10 s at the latest.
    chmodSync(socket, 0);
    const said = await waits;
    chmodSync(socket, 0o700);
    const barred =
      "This command is not allowed to connect to LEMON any more, for example because it runs in a sandbox.";
    assert.deepEqual(said, { code: 0, out: `${STORED} ${barred} ${UNANSWERED}`, err: "" });
    assert.equal((await client.rpc("plan.show", { workspace })).state, "proposed");
  },
);

test(
  "the MCP server that may not connect does not say that no window is open",
  NEEDS_UNIX,
  async (t) => {
    const { root, repo, client, workspace } = await app(t, [["codex", "x"]]);
    const codex = await mcpServer(t, root, repo);
    const because =
      "The MCP server lemonade is not allowed to connect to LEMON, for example because it runs in a sandbox, so ";
    const socket = placeOf(root);
    chmodSync(socket, 0);
    const set = await codex.say("x", "set_plan", { ...PLAN, ask: true });
    const get = await codex.say("x", "get_plan", {});
    chmodSync(socket, 0o700);
    assert.deepEqual(set, {
      text: `${because}the plan was not stored and nobody was asked. Ask the person in the conversation.`,
      error: true,
    });
    assert.deepEqual(get, {
      text: `${because}the plan cannot be read. The task goes on as usual.`,
      error: true,
    });
    assert.equal(await client.rpc("plan.show", { workspace }), null);
    assert.equal((await codex.say("x", "set_plan", PLAN)).text, STORED);
  },
);

/** `lemonade plan set` with `ask`, whose card is there, and the end of its host by a kill. */
async function asksWhileItsHostDies(t, pause = false) {
  const at = await app(t, [["codex", "x"]]);
  const first = await attachWindow(t, at.root);
  let child;
  const waits = at.plan(
    ["set", "--conversation", "x"],
    { ...PLAN, ask: true },
    (one) => (child = one),
  );
  const { id } = await cardOf(first.client);
  if (pause) {
    // By now it asks the host for the answer.
    await delay(500);
    // It stands still until the host answered that nobody decided yet, which it does after 10 s: the
    // host is gone between two questions of the command, and no connection was lost.
    child.kill("SIGSTOP");
    await delay(11_000);
  }
  first.hang();
  const gone = once(at.process, "exit");
  assert.ok(await end(at.process.pid, { by: Date.now() }));
  await gone;
  const died = performance.now();
  if (pause) child.kill("SIGCONT");
  return { ...at, id, waits, died };
}

for (const [when, pause] of [
  ["while it asks", false],
  ["between two questions", true],
])
  test(
    `lemonade plan set waits on at the next host when its host is killed ${when}`,
    { skip: pause && process.platform === "win32" && "a process stands still by SIGSTOP" },
    async (t) => {
      const { root, clean, id, waits, plan } = await asksWhileItsHostDies(t, pause);
      // A slow computer needs a while to start the next one.
      await delay(2500);
      await appHost(t, { root, clean });
      const window = (await attachWindow(t, root)).client;
      assert.equal((await cardOf(window)).id, id, "the same request");
      await delay(500);
      await clicks(window, id, "deny", "Split the import");
      assert.deepEqual(await waits, { code: 0, out: SENT_BACK, err: "" });
      const { out } = await plan(["get", "--conversation", "x"]);
      assert.ok(!out.includes("Split the import"), out);
    },
  );

test("lemonade plan set ends when no host or no window comes back", async (t) => {
  const none = await asksWhileItsHostDies(t);
  const ended = { code: 0, out: `${STORED} ${UNANSWERED}`, err: "" };
  assert.deepEqual(await none.waits, ended);
  const waited = performance.now() - none.died;
  assert.ok(waited > 4500 && waited < 8000, `${waited} ms`);

  // A host comes back, and its window does not: it waits ten seconds for one.
  const { root, clean, waits, died } = await asksWhileItsHostDies(t);
  await appHost(t, { root, clean });
  assert.deepEqual(await waits, ended);
  t.diagnostic(`without a window it ends after ${performance.now() - died} ms`);
  assert.deepEqual({ ...rows(root, "SELECT state FROM plans")[0] }, { state: "proposed" });
});

test("lemonade plan starts no host when no window is open", async (t) => {
  const { root, client, process: host, plan } = await app(t, [["codex", "x"]]);
  const gone = once(host, "exit");
  await client.rpc("shutdown").catch(() => undefined);
  await gone;
  const said = await plan(["report", "--conversation", "x"], { changes: [] });
  assert.deepEqual(said, {
    code: 5,
    out: "",
    err: "No LEMON window is open, so nothing was recorded. The task goes on as usual.",
  });
  const again = new Client(root);
  t.after(() => again.close());
  await assert.rejects(again.rpc("hello"));
});

test("a plan that changes ends its request, and the call that waits hears it", async (t) => {
  const { root, repo, client, workspace, plan } = await app(t, [
    ["claude-code", "a"],
    ["codex", "x"],
  ]);
  const window = (await attachWindow(t, root)).client;
  const codex = await mcpServer(t, root, repo);
  // A new plan each time: the one before it can have begun.
  const asking = { ...PLAN, ask: true, replace: "The person asked for another plan" };
  // The call of the tool, and the command of a conversation without the tools.
  const calls = {
    "codex/x": async (input) => (await codex.say("x", "set_plan", input)).text,
    "claude-code/a": async (input) => {
      const { code, out, err } = await plan(["set", "--conversation", "claude-code/a"], input);
      assert.deepEqual([code, err], [0, ""]);
      return out;
    },
  };
  const others = {
    "codex/x": (tool, input) => codex.say("x", tool, input),
    "claude-code/a": (tool, input) =>
      plan([tool === "set_plan" ? "set" : "report", "--conversation", "claude-code/a"], input),
  };
  const ways = {
    "sent again": ["set_plan", { ...PLAN, title: "Export every date" }, "active"],
    "sent again and asked": ["set_plan", { ...PLAN, ask: true }, "proposed"],
    "sent again as it was": ["set_plan", asking, "proposed"],
    replaced: ["set_plan", { ...PLAN, replace: "Another way" }, "active"],
    begun: ["report_progress", { changes: [{ op: "start", step: "s0" }] }, "active"],
  };
  const requests = async () =>
    (await window.rpc("app.state")).requests.filter((one) => one.kind === "plan");
  const open = async () => (await requests()).filter((one) => one.state === "open");
  for (const [waiting, ask] of Object.entries(calls)) {
    for (const [by, change] of Object.entries(others)) {
      for (const [way, [tool, input, state]] of Object.entries(ways)) {
        const about = `${way} by ${by} while ${waiting} waits`;
        let heard = null;
        const answer = ask(asking).then((text) => ((heard = performance.now()), text));
        const [card] = await waitFor(async () => (await open()).length === 1 && open(), {
          label: `the card, ${about}`,
        });
        assert.equal(heard, null, about);
        // One that asks again waits itself, and hears the person's word.
        const changed = change(tool, input);
        await waitFor(async () => !(await open()).some((one) => one.id === card.id), {
          label: `the end of the card, ${about}`,
        });
        const ended = performance.now();
        assert.equal(
          await answer,
          "The plan changed before the person answered. Read it with get_plan and go on with it. " +
            "Ask again only when something of your own in it still needs the person's word.",
          about,
        );
        assert.ok(heard - ended < 1000, `${about}: ${heard - ended} ms`);
        const closed = (await requests()).find((one) => one.id === card.id);
        assert.equal(closed.ended.text.code, "ask.ended.planChanged", about);
        await assert.rejects(
          window.rpc("approval.decide", {
            approval: card.id,
            decision: "allow",
            change: `${card.id}-late`,
          }),
          /The plan changed before you answered\. Nothing was started\./,
          about,
        );
        assert.equal((await client.rpc("plan.show", { workspace })).state, state, about);
        if (input.ask) {
          const cards = await waitFor(async () => (await open()).length > 0 && open(), {
            label: `the new card, ${about}`,
          });
          assert.equal(cards.length, 1, about);
          await window.rpc("approval.decide", {
            approval: cards[0].id,
            decision: "allow",
            change: `${cards[0].id}-start`,
          });
          const said = await changed;
          assert.match(
            said.text ?? said.out,
            /The person started the plan\. Go on with it in this turn\.$/,
            about,
          );
          assert.equal((await client.rpc("plan.show", { workspace })).state, "active", about);
        }
        const said = await changed;
        assert.ok(!said.error && !said.err, `${about}: ${JSON.stringify(said)}`);
        assert.deepEqual(await open(), [], about);
      }
    }
  }
});

/** `app` with the stand-in agents, and what the person does with their work. */
async function working(t) {
  const agents = standInAgents();
  const gitconfig = join(agents.dir, "gitconfig");
  writeFileSync(gitconfig, "");
  const env = { ...agents.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" };
  const at = await app(t, [], env);
  at.clean.dir(agents.dir);
  const { client, workspace } = at;
  const window = (await attachWindow(t, at.root, { project: workspace })).client;
  const state = () => client.rpc("app.state", { project: workspace });
  const undo = async (target, change) => {
    const { id, digest, ok, refusal } = await client.rpc("revert.preview", { workspace, target });
    assert.equal(ok, true, JSON.stringify(refusal));
    const applied = { workspace, preview: id, digest, retire: [], change };
    await client.rpc("revert.apply", applied);
  };
  return { ...at, agents, window, state, undo };
}
const writes = (path) => [{ expect: "user" }, { write: { path, text: "one\n" } }];
const DONE = { result: "Done." };

test("an agent hears from its own tools once that its work was taken back", async (t) => {
  const { client, workspace, agents, window, state, undo } = await working(t);
  const asks = { mcp: { tool: "set_plan", arguments: { ...PLAN, ask: true } } };
  const gets = { mcp: { tool: "get_plan", arguments: {} } };
  const user = { expect: "user" };
  agents.scenario("claude", [
    ...writes("one.txt"),
    DONE,
    ...[user, asks, DONE],
    ...[user, gets, DONE],
  ]);
  const { session } = await client.rpc("session.start", {
    workspace,
    tool: "claude-code",
    mode: "direct",
    prompt: "Write a file.",
    change: "start",
  });
  const idle = (label) =>
    waitFor(async () => (await state()).calls.some((call) => call.state === "idle"), { label });
  await idle("the end of the first turn");
  await undo({ kind: "session", session }, "undo");
  await client.rpc("session.send", { session, text: "Make a plan.", change: "second" });
  const card = await waitFor(
    async () => (await state()).requests.find((one) => one.kind === "plan" && one.state === "open"),
    { label: "the card" },
  );
  await window.rpc("approval.decide", { approval: card.id, decision: "allow", change: "go" });
  await idle("the end of the second turn");
  await client.rpc("session.send", { session, text: "Look at it.", change: "third" });
  // What the agent reads of each call.
  const answers = () =>
    agents
      .log()
      .filter((line) => line.kind === "out")
      .flatMap((line) => JSON.parse(line.data).message?.content ?? [])
      .filter((part) => part.type === "tool_result" && Array.isArray(part.content))
      .map((part) => part.content[0].text);
  const [asked, got] = await waitFor(() => answers().length === 2 && answers(), {
    label: "both answers",
  });
  assert.equal(
    asked,
    'Stored the plan "Export dates": 1 feature, 4 steps. The plan is at 0%. ' +
      `The person started the plan. Go on with it in this turn. ${tookBack("one.txt")}`,
  );
  assert.match(got, /^Plan "Export dates" \(active\)/);
  assert.doesNotMatch(got, /took back/, "it is told once");
});

/**
 * A Cursor conversation asks about a plan, and its call ends before the person answers with
 * `decision`. Returns what the agent reads then, and the next time.
 */
async function answeredLate(t, decision) {
  const { client, root, repo, workspace } = await app(t, [["cursor", "c-1"]]);
  const window = (await attachWindow(t, root, { project: workspace })).client;
  const prompt = {
    conversation_id: "c-1",
    generation_id: "g-1",
    hook_event_name: "beforeSubmitPrompt",
    cursor_version: "2026.12.15",
    workspace_roots: [repo],
    prompt: "Export the dates",
  };
  assert.equal((await record(root, prompt, { source: "cursor" })).code, 0);
  const cursor = await mcpServer(t, root, repo, "cursor-agent");
  const asked = performance.now();
  const { text } = await cursor.say(undefined, "set_plan", { ...PLAN, ask: true });
  const waited = performance.now() - asked;
  assert.equal(
    text,
    `${STORED} No answer yet. The request stays open in the LEMON window until your turn ends, and ` +
      "the next answer of a plan tool tells what the person said. Do not wait and do not ask again: " +
      "do what needs no answer, then call get_plan once. If the plan is still proposed then, ask the " +
      "person in the conversation.",
  );
  assert.ok(waited >= 50_000 && waited < 55_000, `${waited} ms`);
  const [card] = (await window.rpc("app.state")).requests.filter((one) => one.kind === "plan");
  assert.deepEqual([card.state, card.can], ["open", ["allow", "deny"]]);
  await window.rpc("approval.decide", { approval: card.id, change: "answer", ...decision });
  const get = async () => (await cursor.say(undefined, "get_plan", {})).text.split("\n");
  const [first, next] = [await get(), await get()];
  assert.deepEqual(next, first.slice(0, -1), "it is told once");
  return { state: (await client.rpc("plan.show", { workspace })).state, first };
}

test("in Cursor the call ends after 50 s, and the next one tells the person's answer", async (t) => {
  const [started, sentBack] = await Promise.all([
    answeredLate(t, { decision: "allow" }),
    answeredLate(t, { decision: "deny", reason: "Split the import" }),
  ]);
  assert.equal(started.state, "active");
  assert.match(started.first[0], /^Plan "Export dates" \(active\)/);
  assert.equal(started.first.at(-1), "The person started the plan. Go on with it in this turn.");
  assert.equal(sentBack.state, "proposed");
  assert.match(sentBack.first[0], /^Plan "Export dates" \(proposed, not started yet\)/);
  assert.equal(
    sentBack.first.at(-1),
    "The person did not approve this plan yet and answered in the LEMON window: " +
      '"Split the import" Send the changed plan with set_plan and ask.',
  );
});

/**
 * The calls of an agent as its MCP server hands them to the host, without the server: a `set_plan`
 * with `ask` whose call is over leaves its request behind, as in Cursor after 50 s.
 */
function callsOf({ repo }, client, agent, id) {
  const info = { name: agent, version: "1" };
  const link = { ancestry: [], cwd: repo, client: info, conversation: { agent, id } };
  return (tool, args = {}, change = undefined) =>
    client.rpc("mcp.call", { tool, arguments: args, client: info, link, change });
}

const SENT_BACK =
  "The person did not approve this plan yet and answered in the LEMON window: " +
  '"Split the import" Send the changed plan with set_plan and ask.';

test("an answer that no call got is told once by the next tool, whichever agent asked", async (t) => {
  const agents = [
    ["claude-code", "a"],
    ["codex", "x"],
    ["cursor", "c"],
  ];
  const at = await app(t, agents);
  const window = (await attachWindow(t, at.root)).client;
  for (const [agent, id] of agents) {
    const call = callsOf(at, at.client, agent, id);
    // The answer comes at once, and with a clock that was set forth or back since the request.
    for (const moved of [0, 3_600_000, -3_600_000]) {
      const about = `${agent}, the clock went by ${moved} ms`;
      const plan = { ...PLAN, ask: true, replace: about };
      const { approval } = await call("set_plan", plan);
      store(at.root, "UPDATE asks SET at=at-? WHERE id=?", moved, approval);
      await clicks(window, approval, "deny", "Split the import");
      assert.equal((await call("get_plan")).meanwhile, SENT_BACK, about);
      assert.equal((await call("get_plan")).meanwhile, undefined, `${about}, a second time`);
    }
  }
});

test("an answer that the command got is not told again, however long it waited", async (t) => {
  const agents = [
    ["claude-code", "a"],
    ["codex", "x"],
    ["cursor", "c"],
  ];
  const at = await app(t, agents);
  const window = (await attachWindow(t, at.root)).client;
  for (const [agent, id] of agents) {
    const of = ["--conversation", `${agent}/${id}`];
    const waits = at.plan(["set", ...of], { ...PLAN, ask: true, replace: agent });
    const card = await cardOf(window);
    store(at.root, "UPDATE asks SET at=at-600000 WHERE id=?", card.id);
    await clicks(window, card.id, "deny", "Split the import");
    assert.deepEqual(await waits, { code: 0, out: SENT_BACK, err: "" }, agent);
    const { out } = await at.plan(["get", ...of]);
    assert.match(out, /^Plan "Export dates" \(proposed, not started yet\)/);
    assert.ok(!out.includes("Split the import"), `${agent}: ${out}`);
  }
});

test("what happened meanwhile ends the answer of the command and of the MCP server", async (t) => {
  const at = await app(t, [["codex", "x"]]);
  const { root, repo, client, plan } = at;
  const window = (await attachWindow(t, root)).client;
  const codex = await mcpServer(t, root, repo);
  const call = callsOf(at, client, "codex", "x");
  /** The person sends a plan back that no call waits for. */
  const sendsBack = async (title) => {
    const { approval } = await call("set_plan", {
      ...PLAN,
      title,
      ask: true,
      replace: "Another way",
    });
    await clicks(window, approval, "deny", `Not ${title}`);
    return `The person asked for changes to the earlier plan "${title}" in the LEMON window: "Not ${title}"`;
  };
  const next = { ...PLAN, ask: true, replace: "Another way" };
  const ways = {
    command: async (input) => (await plan(["set", "--conversation", "x"], input)).out,
    "command with --json": async (input) =>
      JSON.parse((await plan(["set", "--conversation", "x", "--json"], input)).out).text,
    "MCP server": async (input) => (await codex.say("x", "set_plan", input)).text,
  };
  for (const [way, sets] of Object.entries(ways)) {
    const earlier = await sendsBack(`Dates of the ${way}`);
    const waits = sets(next);
    const { id } = await cardOf(window, way);
    await clicks(window, id, "allow");
    assert.equal(
      await waits,
      `${STORED} The person started the plan. Go on with it in this turn. ${earlier}`,
      way,
    );
  }
  // A plan of several lines has it in a line of its own, and so has the JSON.
  const title = "Dates in lines";
  const { approval } = await call("set_plan", {
    ...PLAN,
    title,
    ask: true,
    replace: "Another way",
  });
  await clicks(window, approval, "deny", "Split the import");
  const got = JSON.parse((await plan(["get", "--conversation", "x", "--json"])).out);
  assert.equal(got.meanwhile, undefined);
  assert.equal(got.plan.title, title);
  assert.equal(got.text.split("\n").at(-1), SENT_BACK);
  // A refusal ends with it too.
  const { approval: last } = await call("set_plan", { ...next, title });
  await clicks(window, last, "allow");
  const wrong = { changes: [{ op: "done", step: "none" }] };
  const refused = await plan(["report", "--conversation", "x"], wrong);
  assert.equal(refused.code, 1);
  assert.match(
    refused.err,
    /^Change 1 \(done\): .* The person started the plan\. Go on with it in this turn\.$/s,
  );
});

test("a plan is not stored without its request, and none can come between them", async (t) => {
  const at = await app(t, [
    ["claude-code", "a"],
    ["codex", "x"],
  ]);
  const window = (await attachWindow(t, at.root)).client;
  // The store refuses the request: nothing of the call is there.
  store(
    at.root,
    "CREATE TRIGGER full BEFORE INSERT ON asks BEGIN SELECT RAISE(ABORT, 'full'); END",
  );
  const one = callsOf(at, at.client, "claude-code", "a");
  await assert.rejects(one("set_plan", { ...PLAN, ask: true }));
  assert.equal(await at.client.rpc("plan.show", { workspace: at.workspace }), null);
  assert.deepEqual(rows(at.root, "SELECT id FROM plans"), []);
  store(at.root, "DROP TRIGGER full");

  // Two agents send plans at the same time: whatever plan stands as proposed has its card.
  const clients = [new Client(at.root), new Client(at.root)];
  t.after(() => Promise.all(clients.map((client) => client.close())));
  const two = callsOf(at, clients[0], "claude-code", "a");
  const three = callsOf(at, clients[1], "codex", "x");
  for (let round = 0; round < 40; round += 1) {
    const plan = (title) => ({ ...PLAN, title, ask: true, replace: "Another way" });
    const said = await Promise.all([
      two("set_plan", plan(`Mine ${round}`)),
      three("set_plan", plan(`Yours ${round}`)),
    ]);
    for (const { text, approval } of said) assert.ok(approval, `round ${round}: ${text}`);
    const cards = await cardsOf(window);
    const shown = await at.client.rpc("plan.show", { workspace: at.workspace });
    assert.equal(shown.state, "proposed");
    assert.deepEqual(
      cards.map(({ title }) => title.text.includes(shown.title)),
      [true],
      `round ${round}: ${JSON.stringify(cards.map(({ title }) => title))}`,
    );
  }
});

test("the agents of a result hear of its undo only while their sessions go on", async (t) => {
  const { client, root, repo, workspace, agents, state, undo } = await working(t);
  const both = (text) => ({ write: { path: "both.txt", text } });
  agents.scenario("claude", [...writes("one.txt"), both("a\n"), DONE]);
  agents.scenario("codex", [...writes("two.txt"), both("b\n"), DONE]);
  const { id: run } = await client.rpc("coderun.start", {
    workspace,
    title: "Three files",
    task: "Write three files.",
    agents: [{ tool: "claude-code" }, { tool: "codex" }],
    verify: "git --version",
    command: "start",
  });
  const reached = (wanted) => runIs(client, run, wanted);
  await reached("blocked");
  // Of the file that both wrote, the version of Claude Code goes into the result.
  const choice = { agent: "a" };
  await client.rpc("coderun.resolve", { run, path: "both.txt", choice, command: "take" });
  await reached("verified");
  const { digest } = await client.rpc("coderun.preview", { run });
  await client.rpc("coderun.approve", { run, digest, command: "apply" });
  const there = () =>
    ["both.txt", "one.txt", "two.txt"].map((path) => existsSync(join(repo, path)));
  assert.deepEqual(there(), [true, true, true]);
  await undo({ kind: "run", run }, "undo");
  assert.deepEqual(there(), [false, false, false]);

  // The copies go with the approval, and so do the sessions of their agents.
  const calls = await waitFor(
    async () => {
      const { calls } = await state();
      return calls.length === 2 && calls.every((call) => call.state === "ended") && calls;
    },
    { label: "the end of the agents" },
  );
  const info = { name: "agent", version: "1" };
  const get = async (agent) => {
    const { session } = calls.find((call) => call.agent === agent);
    const link = { ancestry: [], cwd: repo, client: info, session };
    const asked = { tool: "get_plan", arguments: {}, client: info, link };
    const { text, meanwhile } = await client.rpc("mcp.call", asked);
    return [text, meanwhile];
  };
  for (const agent of ["claude-code", "codex"])
    assert.deepEqual(await get(agent), [NO_PLAN, undefined], agent);
  // One whose session goes on hears of the files that it made in the result.
  const db = new DatabaseSync(join(root, "journal.sqlite"), { timeout: 5000 });
  db.exec("UPDATE sessions SET state='idle', ended=NULL WHERE run IS NOT NULL");
  db.close();
  assert.deepEqual(await get("claude-code"), [NO_PLAN, tookBack("both.txt and one.txt")]);
  assert.deepEqual(await get("codex"), [NO_PLAN, tookBack("two.txt")]);
  for (const agent of ["claude-code", "codex"])
    assert.deepEqual(await get(agent), [NO_PLAN, undefined], agent);
});
