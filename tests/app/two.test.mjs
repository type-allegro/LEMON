// Two agents with the same task (docs/desktop.md sections 7.14 and 12.10) with the real host and the
// stand-in agents: the files that do not fit are asked about one after the other, with what the
// examples of the agents give, and the work goes on from there until it is applied or thrown away.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { standInAgents } from "../ext/support/standin.mjs";
import {
  atEnd,
  appHost,
  attachWindow,
  binary,
  calledNow,
  cleanup,
  ensureHost,
  makeRepo,
  runIs,
  waitFor,
} from "./support.mjs";

ensureHost();

const BASE = `export function parseDate(text) {
  const [year, month, day] = text.split("-");
  return [year, month, day].join("-");
}
`;
/** `parseDate` that reads a date with slashes with the month or the day first. */
const dates = (first, second) => `export function parseDate(text) {
  if (text.includes("-")) return text;
  const [${first}, ${second}, year] = text.split("/");
  return [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-");
}
`;
const MONTH_FIRST = dates("month", "day");
const DAY_FIRST = dates("day", "month");
const FILES = {
  "src/dates.mjs": BASE,
  "date.mjs":
    'import { parseDate } from "./src/dates.mjs";\nconsole.log(parseDate(process.argv[2]));\n',
  "src/list.txt": "one\ntwo\nthree\n",
  ".gitignore": ".here\n",
};

const says = (text, examples = []) => ({
  mcp: { tool: "report_result", arguments: { says: text, examples } },
});
const date = (input) => ({ input, command: `node date.mjs ${input}` });

/** A host of a window with a project and the stand-in agents. */
async function start(t, files = FILES) {
  const clean = cleanup(t);
  const agents = standInAgents();
  clean.dir(agents.dir);
  const { dir, repo } = makeRepo(files);
  clean.dir(dir);
  const gitconfig = join(dir, "gitconfig");
  writeFileSync(gitconfig, "");
  const env = { ...agents.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" };
  const at = { agents, repo, dir };
  /** Starts the host, also once more on the same data folder. */
  at.serve = async (root) => {
    const host = await appHost(t, { env, clean, root });
    Object.assign(at, host);
    at.project = (await host.client.rpc("journal.open", { root: repo })).id;
    at.window = await attachWindow(t, host.root, { project: at.project });
  };
  await at.serve();
  at.state = () => at.client.rpc("app.state", { project: at.project });
  at.requests = async (kind) =>
    (await at.state()).requests.filter((request) => request.kind === kind);
  at.show = (run) => at.client.rpc("coderun.show", { run });
  at.events = async (more) =>
    (await at.client.rpc("app.events", { project: at.project, ...more })).events;
  at.run = async (change, more = {}) =>
    (
      await at.client.rpc("coderun.start", {
        workspace: at.project,
        title: "Import dates",
        task: "Read dates with slashes.",
        agents: [{ tool: "claude-code" }, { tool: "codex" }],
        verify: "git --version",
        command: change,
        ...more,
      })
    ).id;
  at.reached = (run, state) => runIs(at.client, run, state);
  /** The open request for `path`. */
  at.asked = (path, ready = () => true) =>
    waitFor(
      async () =>
        (await at.requests("conflict")).find(
          (request) => request.state === "open" && request.detail.path === path && ready(request),
        ),
      { timeout: 60_000, label: `the question about ${path}` },
    );
  at.compare = (run, path) => at.client.rpc("app.compare", { run, path });
  at.resolve = (run, path, choice, command, more = {}) =>
    at.client.rpc("coderun.resolve", { run, path, choice, command, ...more });
  at.apply = async (run) => {
    const { digest } = await at.client.rpc("coderun.preview", { run });
    return at.client.rpc("coderun.approve", { run, digest, command: "apply" });
  };
  at.read = (path) => readFileSync(join(repo, path), "utf8");
  /** Ends the host as a crash does, and starts it again on the same data. */
  at.crash = async () => {
    at.window.hang();
    const gone = once(at.process, "exit");
    at.process.kill("SIGKILL");
    await gone;
    await at.serve(at.root);
  };
  /** What the agents were told (`in`) or told themselves (`out`), with the answers of the tools. */
  at.lines = (kind) =>
    at.agents
      .log()
      .filter((line) => line.kind === kind)
      .map((line) => (typeof line.data === "string" ? line.data : JSON.stringify(line.data)));
  return at;
}

/** An agent that does its task: `steps`, and the end of its turn. */
/** `ln -s` of Git Bash makes a copy unless it is told to make a link of Windows. */
const WINDOWS = process.platform === "win32";
const LINKS = WINDOWS ? "MSYS=winsymlinks:nativestrict" : "";
const does = (...steps) => [{ expect: "user" }, ...steps, { result: "Done." }];
const writes = (path, text) => ({ write: { path, text } });

/** The order of events, each with what it says of its end. */
const brief = (events) =>
  events.map(({ kind, text, ok, until }) =>
    [kind, text.text, ok === null ? null : ok ? "ok" : "failed", until === null ? "open" : null]
      .filter((part) => part !== null)
      .join(" | "),
  );

test("the examples make the question, and each command runs where it does no harm", async (t) => {
  const at = await start(t);
  const { client } = at;
  // Each agent has a file git does not know of: without it the commands hang, or write into sources.
  const hangs = { input: "a long list", command: "[ -f .here ] || sleep 60; echo 3" };
  const spoils = {
    input: "an empty list",
    command: "[ -f .here ] || echo spoilt | tee src/list.txt > src/spoilt.txt; echo 0",
  };
  const examples = [date("2026-03-04"), date("9/9/2026"), date("3/4/2026"), spoils, hangs];
  const work = (text, words, dates) =>
    does(
      { run: "touch .here" },
      writes("src/dates.mjs", text),
      ...dates.map((run) => ({ run })),
      { run: spoils.command },
      { run: hangs.command },
      says("Reads dates."),
      says(words, examples),
    );
  const each = ["node date.mjs 2026-03-04", 'cd "$PWD" && node date.mjs 3/4/2026'];
  // Claude Code likes to run its examples with one call.
  const together = ["pwd; node date.mjs 2026-03-04; node date.mjs 3/4/2026"];
  at.agents.scenario("claude", work(MONTH_FIRST, "Reads the month first.", together));
  at.agents.scenario("codex", work(DAY_FIRST, "Reads the day first.", each));
  const run = await at.run("start");
  const first = await at.asked("src/dates.mjs");
  assert.equal(first.id, `${run}:src/dates.mjs`);
  assert.deepEqual(
    [first.via, first.where, first.can, first.agents, first.agent, first.project, first.call],
    ["run", "window", ["answer"], ["claude-code", "codex"], "claude-code", at.project, null],
  );
  assert.equal((await at.show(run)).state, "blocked");
  assert.equal((await at.state()).running, 0, "it waits for the person");

  const asked = await at.asked("src/dates.mjs", ({ title }) => title.args.input);
  assert.deepEqual(asked.title, {
    code: "ask.title.whichGives",
    args: { input: "3/4/2026" },
    text: "What should 3/4/2026 give?",
  });
  assert.equal(asked.at, first.at, "it is the same request");
  assert.deepEqual(asked.detail, {
    kind: "conflict",
    run,
    path: "src/dates.mjs",
    sides: [
      {
        agent: "a",
        tools: ["claude-code"],
        answer: "2026-03-04",
        says: "Reads the month first.",
      },
      { agent: "b", tools: ["codex"], answer: "2026-04-03", says: "Reads the day first." },
    ],
    checks: null,
  });

  const known = await waitFor(
    async () => {
      const compared = await at.compare(run, "src/dates.mjs");
      const last = compared.examples.at(-1);
      return last.input === hangs.input && last.base && compared;
    },
    { timeout: 60_000, label: "every answer" },
  );
  const same = (text, ok = true) => ({ text, ok });
  assert.deepEqual(known.examples, [
    {
      input: "2026-03-04",
      base: same("2026-03-04"),
      sides: [same("2026-03-04"), same("2026-03-04")],
    },
    // Nobody ran the one with nines, so it is not here.
    {
      input: "3/4/2026",
      base: known.examples[1].base,
      sides: [same("2026-03-04"), same("2026-04-03")],
    },
    { input: "an empty list", base: same("0"), sides: [same("0"), same("0")] },
    {
      input: "a long list",
      base: same("> 10 s", false),
      sides: [same("> 10 s", false), same("> 10 s", false)],
    },
  ]);
  assert.equal(known.symbol, "parseDate()");
  assert.deepEqual(known.files, [{ path: "src/dates.mjs", taken: null }]);
  assert.deepEqual(known.base, {
    places: [{ start: 1, lines: BASE.trimEnd().split("\n") }],
    checks: null,
  });
  assert.deepEqual(
    known.sides.map(({ agent, tools, places }) => [agent, tools, places]),
    [
      ["a", ["claude-code"], [{ start: 1, lines: MONTH_FIRST.trimEnd().split("\n") }]],
      ["b", ["codex"], [{ start: 1, lines: DAY_FIRST.trimEnd().split("\n") }]],
    ],
  );
  const answers = at.lines("out").filter((text) => text.includes("Not stored"));
  assert.equal(answers.length, 2, "one for each agent");
  for (const text of answers)
    assert.match(
      text,
      /and 4 examples\. Not stored: example 2 \(9\/9\/2026\): LEMON saw no run of exactly this/,
    );

  const chosen = await at.resolve(run, "src/dates.mjs", { agent: "b" }, "choose");
  const again = await at.resolve(run, "src/dates.mjs", { agent: "b" }, "choose");
  assert.equal(again.merge.conflicts[0].decided, chosen.merge.conflicts[0].decided);
  const [answered] = await at.requests("conflict");
  assert.equal(answered.state, "ended");
  assert.deepEqual(answered.can, []);
  assert.deepEqual([answered.ended.how, answered.ended.by], ["answered", "window"]);
  const after = await at.compare(run, "src/dates.mjs");
  assert.deepEqual(after.files, [{ path: "src/dates.mjs", taken: "b" }]);
  assert.deepEqual(after.examples, known.examples, "it stays right after the choice");

  const done = await at.reached(run, "verified");
  assert.deepEqual(
    done.merge.changes.map((file) => file.path),
    ["src/dates.mjs"],
    "what the commands wrote is nowhere",
  );
  assert.equal(at.read("src/list.txt"), FILES["src/list.txt"]);
  const later = await at.compare(run, "src/dates.mjs");
  assert.deepEqual(later, after, "and after the merge, until the work ends");
  await waitFor(async () => (await at.requests("conflict")).length === 0, {
    label: "the answered request to go",
  });
  const [apply] = await at.requests("apply");
  assert.deepEqual(apply.agents, ["claude-code", "codex"]);
  await at.apply(run);
  assert.equal(at.read("src/dates.mjs"), DAY_FIRST);
  assert.ok(!existsSync(join(at.repo, "src/spoilt.txt")));
  await assert.rejects(at.compare(run, "src/dates.mjs"), /This work has ended/);

  const told = await at.events();
  assert.deepEqual(brief(told.filter(({ kind }) => ["merge", "wait", "apply"].includes(kind))), [
    "merge | Merged the copies: the same lines changed in 1 file | failed",
    "wait | Choose a version: Import dates | ok",
    "merge | Merged the copies: 1 file",
    "wait | Apply: Import dates | ok",
    "merge | Applied to the project: 1 file | ok",
  ]);
  assert.equal(new Set(told.map(({ id }) => id)).size, told.length, "each once");
  await client.rpc("hello");
});

test("two files are asked about one after the other, and words go to the agent", async (t) => {
  const at = await start(t);
  const both = (text, list) => does(writes("src/dates.mjs", text), writes("src/list.txt", list));
  at.agents.scenario("claude", both(MONTH_FIRST, "one\nTWO\nthree\n"));
  at.agents.scenario("codex", both(DAY_FIRST, "one\nzwei\nthree\n"));
  const run = await at.run("start");
  const dates = await at.asked("src/dates.mjs");
  assert.equal(dates.title.text, "Which parseDate()?", "nobody told an example");
  assert.equal((await at.requests("conflict")).length, 1, "one after the other");
  await at.resolve(run, "src/dates.mjs", { agent: "a" }, "first");
  const list = await at.asked("src/list.txt");
  assert.deepEqual(list.title.args, { name: "src/list.txt" });
  assert.deepEqual(
    (await at.requests("conflict")).map(({ detail, state }) => [detail.path, state]),
    [
      ["src/list.txt", "open"],
      ["src/dates.mjs", "ended"],
    ],
  );

  const merged = "one\nTWO (zwei)\nthree\n";
  at.agents.scenario("claude", does({ sleep: 1500 }, writes("src/list.txt", merged)));
  const words = "Keep the capitals and put the other word behind it.";
  await at.resolve(run, "src/list.txt", "agent-merge", "second", { words });
  await waitFor(async () => (await at.state()).running === 1, { label: "the agent that merges" });
  const merging = await waitFor(
    async () => (await at.state()).calls.find((call) => call.state === "working"),
    { label: "its conversation" },
  );
  assert.deepEqual([merging.agent, merging.origin, merging.run], ["claude-code", "app", run]);
  const done = await at.reached(run, "verified");
  assert.deepEqual(
    done.merge.conflicts.map(({ path, choice }) => [path, choice]),
    [
      ["src/dates.mjs", { agent: "a" }],
      ["src/list.txt", "agent-merge"],
    ],
  );
  const text = at.lines("in").find((told) => told.includes(words));
  assert.ok(text, "the words reach the agent");
  const place = (part) => text.indexOf(part);
  assert.ok(place("TWO") > 0 && place("zwei") > place("TWO"), text);
  assert.ok(place(words) > place("zwei"), "after both versions");
  assert.match(text, /The person saw both versions and wrote this/);
  const shown = (await at.events({ kinds: ["prompt"] })).map((event) => event.text.text);
  assert.ok(!shown.some((said) => said.includes("get_plan")), shown.join("\n"));
  await at.apply(run);
  assert.deepEqual([at.read("src/dates.mjs"), at.read("src/list.txt")], [MONTH_FIRST, merged]);
  const edits = await at.events({ kinds: ["edit"] });
  assert.equal(edits.filter((event) => event.call === merging.id).length >= 1, true);
});

test("what was said of a result that did not fit is not said of the one after it", async (t) => {
  const at = await start(t);
  const path = "src/dates.mjs";
  at.agents.scenario("claude", does(writes(path, MONTH_FIRST), says("The month comes first.")));
  at.agents.scenario("codex", does(writes(path, DAY_FIRST), says("The day comes first.")));
  const first = await at.run("start");
  await at.asked(path);
  const said = async (run) => (await at.compare(run, path)).sides.map((side) => side.says);
  assert.deepEqual(await said(first), ["The month comes first.", "The day comes first."]);

  // The person writes the same lines, so neither result fits the folder any more.
  writeFileSync(join(at.repo, path), BASE.replace('split("-")', 'trim().split("-")'));
  const { id: run } = await at.client.rpc("coderun.recheck", { run: first, command: "again" });
  const isFailed = ({ agents }) => agents.every(({ state }) => state === "failed");
  const { agents } = await waitFor(
    async () => {
      const shown = await at.show(run);
      return isFailed(shown) && shown;
    },
    { timeout: 60_000, label: "neither fits" },
  );
  assert.match(agents[0].failure.text, /copy a does not apply on the new base/);
  // Both are made anew. One of the agents says nothing of what it made.
  at.agents.scenario("claude", does(writes(path, MONTH_FIRST)));
  at.agents.scenario("codex", does(writes(path, DAY_FIRST), says("The day is first now.")));
  for (const agent of ["a", "b"])
    await at.client.rpc("coderun.retry", { run, agent, command: `retry-${agent}` });
  await at.asked(path, ({ detail }) => detail.run === run);
  const now = await said(run);
  assert.notEqual(now[0], "The month comes first.");
  assert.equal(now[1], "The day is first now.");
});

test("a crash of the host loses no question, no answer and no example", async (t) => {
  const at = await start(t);
  // Slow in every place but the copies: there is time to end the host in the middle.
  const slow = { input: "3/4/2026", command: "[ -f .here ] || sleep 2; node date.mjs 3/4/2026" };
  const work = (text, words) =>
    does(
      { run: "touch .here" },
      writes("src/dates.mjs", text),
      { run: slow.command },
      says(words, [slow]),
    );
  at.agents.scenario("claude", work(MONTH_FIRST, "Reads the month first."));
  at.agents.scenario("codex", work(DAY_FIRST, "Reads the day first."));
  const run = await at.run("start");
  const asked = await at.asked("src/dates.mjs");
  assert.equal(asked.title.code, "ask.title.which", "nothing answered yet");
  const folder = join(at.root, "worktrees", run);
  await waitFor(() => existsSync(join(folder, "examples/date.mjs")), {
    label: "the first example",
  });

  // While an example runs, and the request is open.
  await at.crash();
  const known = await at.asked("src/dates.mjs", ({ title }) => title.args.input);
  assert.deepEqual([known.id, known.at, known.title.args.input], [asked.id, asked.at, slow.input]);
  assert.deepEqual(
    known.detail.sides.map((side) => side.answer),
    ["2026-03-04", "2026-04-03"],
  );

  // While an agent puts the versions together: the question is there again.
  at.agents.scenario("claude", does({ sleep: 60_000 }));
  await at.resolve(run, "src/dates.mjs", "agent-merge", "combine", { words: "Month first." });
  await waitFor(async () => (await at.state()).running === 1, { label: "the agent that merges" });
  await waitFor(() => at.lines("in").some((told) => told.includes("Month first.")), {
    label: "its task",
  });
  await at.crash();
  const again = await at.asked("src/dates.mjs");
  assert.equal(again.id, asked.id);
  assert.ok(again.at > asked.at, "it is asked anew");
  assert.equal((await at.state()).running, 0, "nothing goes on by itself");
  await at.resolve(run, "src/dates.mjs", { agent: "a" }, "take");
  await at.reached(run, "verified");
  await waitFor(() => !existsSync(join(folder, "examples")), { label: "its copy to go" });
  await at.apply(run);
  assert.equal(at.read("src/dates.mjs"), MONTH_FIRST);
  const waits = brief(await at.events({ kinds: ["wait"] }));
  assert.deepEqual(waits, [
    "wait | Choose a version: Import dates | ok",
    "wait | Choose a version: Import dates | ok",
    "wait | Apply: Import dates | ok",
  ]);
});

test("work that app.stop ended while an agent merged goes on with the next answer", async (t) => {
  const at = await start(t);
  at.agents.scenario("claude", does(writes("src/list.txt", "one\nTWO\nthree\n")));
  at.agents.scenario("codex", does(writes("src/list.txt", "one\nzwei\nthree\n")));
  const run = await at.run("start");
  const asked = await at.asked("src/list.txt");
  at.agents.scenario("claude", does({ sleep: 60_000 }));
  await at.resolve(run, "src/list.txt", "agent-merge", "combine");
  await waitFor(async () => (await at.state()).running === 1, { label: "the agent that merges" });
  assert.deepEqual(await at.client.rpc("app.stop", { change: "stop" }), { stopped: 1 });
  assert.equal((await at.show(run)).state, "interrupted");
  const again = await at.asked("src/list.txt");
  assert.deepEqual([again.id, again.at > asked.at], [asked.id, true], "it is asked anew");
  assert.equal((await at.state()).running, 0);
  await at.resolve(run, "src/list.txt", { agent: "b" }, "take");
  await at.reached(run, "verified");
  await at.apply(run);
  assert.equal(at.read("src/list.txt"), "one\nzwei\nthree\n");
});

test("a binary file, a deleted one and a link are asked about like any other", async (t) => {
  const at = await start(t, { ...FILES, "src/old.txt": "old\n", "src/link": "a file\n" });
  if (WINDOWS) {
    try {
      symlinkSync("repo", join(at.dir, "may"));
    } catch (error) {
      if (error.code === "EPERM") return t.skip("This Windows makes no links to files.");
      throw error;
    }
    // Git keeps links there only where it was told that the system makes them.
    spawnSync("git", ["config", "core.symlinks", "true"], { cwd: at.repo });
  }
  const work = (byte, link, last) =>
    does(
      { run: `printf '\\000${byte}' > src/data.bin` },
      { run: `rm src/link && ${LINKS} ln -s ${link} src/link` },
      last,
    );
  at.agents.scenario("claude", work("a", "list.txt", { run: "rm src/old.txt" }));
  at.agents.scenario("codex", work("b", "dates.mjs", writes("src/old.txt", "new\n")));
  const run = await at.run("start");
  for (const [path, side] of [
    ["src/data.bin", "b"],
    ["src/link", "a"],
    ["src/old.txt", "a"],
  ]) {
    const asked = await at.asked(path);
    assert.deepEqual(asked.title.args, { name: path });
    assert.deepEqual(
      asked.detail.sides.map(({ agent, answer }) => [agent, answer]),
      [
        ["a", null],
        ["b", null],
      ],
    );
    const compared = await at.compare(run, path);
    assert.equal(compared.symbol, null);
    assert.equal(compared.sides.length, 2);
    await at.resolve(run, path, { agent: side }, `take-${path.replace(/\W/g, "-")}`);
  }
  await at.reached(run, "verified");
  await at.apply(run);
  assert.deepEqual(readFileSync(join(at.repo, "src/data.bin")), Buffer.from("\0b"));
  assert.ok(lstatSync(join(at.repo, "src/link")).isSymbolicLink());
  assert.equal(readlinkSync(join(at.repo, "src/link")), "list.txt");
  assert.ok(!existsSync(join(at.repo, "src/old.txt")));
});

test("without a command for checks the work goes on until it is applied", async (t) => {
  const at = await start(t);
  at.agents.scenario("claude", does(writes("src/list.txt", "one\nTWO\nthree\n")));
  at.agents.scenario("codex", does(writes("src/list.txt", "one\nzwei\nthree\n")));
  const run = await at.run("start", { verify: undefined });
  const asked = await at.asked("src/list.txt");
  assert.equal(asked.detail.checks, 0);
  await at.resolve(run, "src/list.txt", { agent: "a" }, "take");
  const done = await at.reached(run, "verified");
  assert.equal(done.verification, null);
  assert.ok(done.agents.every((agent) => !agent.verify));
  const [apply] = await at.requests("apply");
  assert.deepEqual([apply.state, apply.detail.checks], ["open", null]);
  assert.ok(apply.at >= asked.at);
  await at.apply(run);
  assert.equal(at.read("src/list.txt"), "one\nTWO\nthree\n");
  const told = await at.events();
  assert.deepEqual(
    told.filter((event) => event.kind === "check"),
    [],
    "nothing was checked",
  );
});

/** Fails while the list has a bad line, or while the parts of both agents are there without `all`. */
const CHECK = `import { existsSync, readFileSync } from "node:fs";
const bad = readFileSync("src/list.txt", "utf8").includes("bad");
const apart = existsSync("src/a.txt") && existsSync("src/b.txt") && !existsSync("src/all.txt");
if (bad) console.log("the list has a bad line");
if (apart) console.log("the parts do not know each other");
console.log(bad || apart ? "3 passed, 1 failed" : "4 passed");
process.exit(bad || apart ? 1 : 0);
`;
const CHECKED = { ...FILES, "check.mjs": CHECK };

test("after three failed attempts the work says what failed, and goes on when asked", async (t) => {
  const at = await start(t, CHECKED);
  at.agents.scenario("claude", does(writes("src/list.txt", "one\nbad\nthree\n")));
  at.agents.scenario("codex", does(writes("src/b.txt", "b\n")));
  const run = await at.run("start", { verify: "node check.mjs" });
  const failed = await at.reached(run, "blocked");
  assert.equal(failed.block, "taskFailed");
  const [claude, codex] = failed.agents;
  assert.deepEqual([claude.state, claude.attempt, codex.state], ["failed", 3, "done"]);
  assert.equal(claude.failure.args.command, "node check.mjs");
  assert.equal(claude.verify.exitCode, 1);
  assert.match(claude.verify.output, /the list has a bad line/);
  const [listed] = (await at.client.rpc("coderun.list", { workspace: at.project })).runs;
  assert.deepEqual(
    [listed.id, listed.agents[0].failure, listed.agents[0].verify.output],
    [run, claude.failure, claude.verify.output],
  );
  const state = await at.state();
  assert.deepEqual(state.requests, [], "it is no request");
  assert.equal(state.running, 0);
  assert.deepEqual(
    state.calls.map((call) => call.state),
    ["idle", "idle"],
  );

  at.agents.scenario("claude", does(writes("src/list.txt", "one\ngood\nthree\n")));
  await at.client.rpc("coderun.retry", { run, command: "again" });
  await at.reached(run, "verified");
  await at.apply(run);
  assert.equal(at.read("src/list.txt"), "one\ngood\nthree\n");
  const checks = await at.events({ kinds: ["check"] });
  const of = (ok) => checks.filter((event) => event.ok === ok).map((event) => event.tests);
  const broke = { passed: 3, total: 4 };
  const passed = { passed: 4, total: 4 };
  assert.deepEqual(of(false), [broke, broke, broke]);
  assert.deepEqual(of(true), [passed, passed, passed], "both copies, and what came of them");
});

test("a merged result that fails is repaired in its copy, or thrown away", async (t) => {
  const at = await start(t, CHECKED);
  at.agents.scenario("claude", does(writes("src/a.txt", "a\n")));
  at.agents.scenario("codex", does(writes("src/b.txt", "b\n")));
  const broken = async (command) => {
    const run = await at.run(command, { verify: "node check.mjs" });
    const failed = await at.reached(run, "blocked");
    assert.equal(failed.block, "verifyFailed");
    const { command: ran, exitCode, output } = failed.verification;
    assert.deepEqual([ran, exitCode], ["node check.mjs", 1]);
    assert.match(output, /the parts do not know each other/);
    const state = await at.state();
    assert.deepEqual([state.requests, state.running], [[], 0]);
    return run;
  };
  const thrown = await broken("first");
  await at.client.rpc("coderun.reject", { run: thrown, command: "discard" });
  assert.equal((await at.show(thrown)).state, "rejected");
  assert.deepEqual((await at.state()).requests, [], "nothing was asked, so nothing ended");

  const run = await broken("second");
  at.agents.scenario("claude", does(writes("src/all.txt", "a b\n")));
  await at.client.rpc("coderun.retry", { run, command: "again" });
  const done = await at.reached(run, "verified");
  assert.equal(done.verification.passed, true);
  const [apply] = await at.requests("apply");
  assert.match(apply.detail.checks.text, /4/);
  await at.apply(run);
  assert.equal(at.read("src/all.txt"), "a b\n");
  const told = await at.events({ kinds: ["merge", "check", "wait"] });
  const [first, second] = (await at.events({ kinds: ["prompt"] })).map((event) => event.id);
  const of = (prompt) => brief(told.filter((event) => event.prompt === prompt && !event.call));
  const failed = ["merge | Merged the copies: 2 files", "check | node check.mjs | failed"];
  assert.deepEqual(of(first), failed);
  assert.deepEqual(of(second), [
    ...failed,
    "check | node check.mjs | ok",
    "wait | Apply: Import dates | ok",
    "merge | Applied to the project: 3 files | ok",
  ]);
});

const PLAN = {
  title: "Dates with slashes",
  features: [
    {
      name: "Dates",
      steps: [
        { id: "read", name: "Read dates", size: 1 },
        { id: "write", name: "Write dates", size: 2 },
        { id: "list", name: "List dates", size: 1 },
      ],
    },
  ],
};
const reports = (...changes) => ({ mcp: { tool: "report_progress", arguments: { changes } } });

/** The tools of a called Codex conversation, as its MCP server gives them. */
function tools(t, root, cwd, conversation) {
  const child = spawn(binary, ["mcp", "--root", root], { cwd, windowsHide: true });
  const pending = new Map();
  let next = 1;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
  });
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = next++;
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  atEnd(t, async () => {
    const gone = once(child, "close");
    child.stdin.end();
    await gone;
  });
  const ready = request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "codex-mcp-client", version: "1.0.0" },
  });
  return async (name, args) => {
    await ready;
    const _meta = { threadId: conversation };
    const { result } = await request("tools/call", { name, arguments: args, _meta });
    assert.notEqual(result.isError, true, result.content[0].text);
    return result.content[0].text;
  };
}

test("agents of the app and a called conversation report on one plan", async (t) => {
  const at = await start(t);
  const call = calledNow(at.root, "called-0001", at.repo, { agent: "codex" });
  await at.client.rpc("call.open", { call });
  const called = tools(t, at.root, at.repo, "called-0001");
  at.agents.scenario(
    "claude",
    does(
      { mcp: { tool: "get_plan", arguments: {} } },
      { mcp: { tool: "set_plan", arguments: { ...PLAN, ask: true } } },
      reports({ op: "start", step: "read" }),
      { mcp: { tool: "note_assumption", arguments: { key: "order", value: "month first" } } },
      { sleep: 500 },
      writes("src/list.txt", "one\nTWO\nthree\n"),
      reports({ op: "done", step: "read" }),
    ),
  );
  at.agents.scenario("codex", [
    { expect: "user" },
    { expect: "steer" },
    reports({ op: "start", step: "list" }),
    { sleep: 60_000 },
  ]);
  const run = await at.run("start");
  // The plan is asked about, like one of a called conversation.
  const [plan] = await waitFor(
    async () => {
      const plans = await at.requests("plan");
      return plans.length > 0 && plans;
    },
    { label: "the card of the plan" },
  );
  const own = (await at.state()).calls.find((one) => one.agent === "claude-code");
  assert.deepEqual([plan.call, plan.state, plan.agent], [own.id, "open", "claude-code"]);
  assert.equal((await at.client.rpc("plan.show", { workspace: at.project })).state, "proposed");
  await at.client.rpc("approval.decide", {
    approval: plan.id,
    decision: "allow",
    change: "allow",
  });
  await waitFor(
    async () =>
      (await at.client.rpc("plan.show", { workspace: at.project })).steps[0].state !== "todo",
    { label: "the first report" },
  );
  await called("report_progress", { changes: [{ op: "start", step: "write" }] });
  for (const text of ["Months", "Days", "Years"])
    await called("report_progress", { changes: [{ op: "now", step: "write", text }] });
  const codex = (await at.state()).calls.find((one) => one.agent === "codex" && one.run === run);
  await at.client.rpc("session.send", { session: codex.session, text: "Go on.", change: "go" });
  const done = await waitFor(
    async () => {
      const shown = await at.client.rpc("plan.show", { workspace: at.project });
      return shown.steps[0].state === "done" && shown.steps[2].state === "doing" && shown;
    },
    { label: "the steps of both agents" },
  );
  const thread = (await at.state()).calls.find((one) => one.session === codex.session);
  assert.doesNotMatch(thread.id, /session-/, "Codex has named its thread");
  assert.deepEqual(
    done.steps.map((step) => [step.id, step.state, step.now, step.owners]),
    [
      ["read", "done", null, [own.id]],
      ["write", "doing", "Years", ["codex/called-0001"]],
      ["list", "doing", null, [thread.id]],
    ],
  );
  assert.equal(done.percent.value, 25);
  assert.equal(done.steps[0].by.conversation, own.id);
  const { calls } = await at.state();
  assert.deepEqual(calls.map(({ id, origin }) => [id, origin]).sort()[0], [own.id, "app"]);
  const text = at.lines("in").find((told) => told.includes("Read dates with slashes."));
  assert.match(text, /The person started this work in LEMON/);
  const [prompt] = await at.events({ kinds: ["prompt"] });
  assert.equal(prompt.text.text, "Read dates with slashes.");
  const [assumed] = await at.events({ kinds: ["decision"] });
  assert.deepEqual(assumed.text, {
    code: "event.line",
    args: { text: "month first" },
    text: "month first",
  });
  const edit = await waitFor(async () => (await at.events({ kinds: ["edit"] }))[0], {
    label: "the edit",
  });
  assert.deepEqual([edit.call, edit.step], [own.id, "read"], "the work counts for its step");
  await at.client.rpc("coderun.cancel", { run, command: "stop" });
});

test("an agent that works alone is not asked for a result, and has the other tools", async (t) => {
  const at = await start(t);
  at.agents.scenario(
    "claude",
    does(
      says("Reads dates.", []),
      { mcp: { tool: "get_plan", arguments: {} } },
      writes("src/list.txt", "one\n"),
    ),
  );
  await at.client.rpc("session.start", {
    workspace: at.project,
    tool: "claude-code",
    mode: "direct",
    prompt: "Shorten the list.",
    change: "start",
  });
  await waitFor(() => at.read("src/list.txt") === "one\n", { label: "its work" });
  const [task] = at.lines("in");
  assert.match(task, /get_plan/);
  assert.doesNotMatch(task, /report_result/);
  const said = at.lines("out").join("\n");
  assert.match(said, /You are the only one here/);
  assert.match(said, /The project has no plan yet/);
});
