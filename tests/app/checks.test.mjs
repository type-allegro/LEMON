// `Run its checks` and what the tests that failed said (docs/desktop.md sections 12.2, 12.3 and 14.8),
// with the real host, small projects and the test programs that are on this computer. What the others
// write is in `checks/`.
import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { end, nameOf } from "../win/processes.mjs";
import {
  REAL_HOME,
  appHost,
  attachWindow,
  calledNow,
  ensureHost,
  hook,
  makeRepo,
  record,
  waitFor,
  write,
} from "./support.mjs";

ensureHost();

const CONVERSATION = "c7ec0001-0000-4000-8000-000000000001";
const windows = process.platform === "win32";
/** The one of a test inside a test: `node --test` would run nothing in a host that has it. */
const PLAIN = { NODE_TEST_CONTEXT: undefined, FORCE_COLOR: undefined, NO_COLOR: undefined };

/** A module, two tests of which one reaches it, and a file that no test reaches. */
const NOTES = {
  "package.json": JSON.stringify({ type: "module", scripts: { test: "node --test" } }),
  "src/total.mjs": "export const total = (list) => list.reduce((sum, one) => sum + one, 0);\n",
  "src/names.mjs": "export const names = [];\n",
  "src/alone.mjs": "export const alone = 1;\n",
  "test/total.test.mjs": [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'import { total } from "../src/total.mjs";',
    'test("adds the amounts", () => assert.equal(total([2, 3]), 5));',
    "",
  ].join("\n"),
  "test/names.test.mjs": [
    'import { test } from "node:test";',
    'import "../src/names.mjs";',
    'test("names", () => {});',
    "",
  ].join("\n"),
};
const WRONG = "export const total = (list) => list.reduce((sum, one) => sum + one, 1);\n";

/** A project on screen, and a conversation of Claude Code in it that called LEMON. */
async function open(t, files, env = {}) {
  const host = await appHost(t, { env: { ...PLAIN, ...env } });
  const { root, client, clean } = host;
  const { dir, repo } = makeRepo(files);
  clean.dir(dir);
  await attachWindow(t, root);
  const call = calledNow(root, CONVERSATION, repo);
  const project = (await client.rpc("call.open", { call })).project.id;
  let changes = 0;
  const at = { ...host, repo, project, after: (fn) => t.after(fn) };
  at.command = (path) => client.rpc("check.command", { project, ...(path && { path }) });
  at.run = (path, change = `run-${++changes}`) =>
    client.rpc("check.run", { project, ...(path && { path }), change });
  at.stop = (event) => client.rpc("check.stop", { event, change: `stop-${++changes}` });
  at.failed = (path) => client.rpc("check.failed", { project, path });
  at.events = async (more) => (await client.rpc("app.events", { project, ...more })).events;
  at.event = async (id) => (await at.events()).find((event) => event.id === id);
  at.ended = (id) =>
    waitFor(
      async () => {
        const event = await at.event(id);
        return event?.until === null ? null : event;
      },
      { label: "the end of the check", timeout: 30_000 },
    );
  /** What an agent ran, with its result. */
  at.agent = async (command, output = "", failed = false) => {
    const before = (await at.events()).length;
    const use = { tool_name: "Bash", tool_input: { command } };
    const told = failed
      ? hook(CONVERSATION, "PostToolUseFailure", repo, { ...use, error: `Exit code 1\n${output}` })
      : hook(CONVERSATION, "PostToolUse", repo, { ...use, tool_response: { stdout: output } });
    await record(root, told);
    return waitFor(async () => (await at.events()).slice(before).find((e) => e.kind === "check"), {
      label: command,
    });
  };
  /** An agent writes `more` at the end of a file: the map marks what somebody edited. */
  at.edit = async (path, more = "// more\n") => {
    const file_path = join(repo, path);
    const use = { tool_name: "Write", tool_input: { file_path, content: "synthetic" } };
    await record(root, hook(CONVERSATION, "PreToolUse", repo, use), { phase: "pre" });
    writeFileSync(file_path, readFileSync(file_path, "utf8") + more);
    const post = hook(CONVERSATION, "PostToolUse", repo, { ...use, tool_response: {} });
    await record(root, post);
    const edited = (event) => event.kind === "edit" && event.files.includes(path);
    await waitFor(async () => (await at.events()).some(edited), { label: "the edit" });
  };
  /** What the map says of a file: null, or how its newest check came out. */
  at.mark = async (path) => {
    await client.rpc("flow.refresh", { workspace: project });
    const graph = await waitFor(
      async () => {
        const graph = await client.rpc("flow.graph", { workspace: project, level: "file" });
        return graph.indexing === null && graph;
      },
      { label: "the map" },
    );
    const tests = graph.checks.tests.flatMap((box) => box.files);
    const test = tests.find((test) => test.path === path && test.check !== null);
    if (test) return { state: test.result, check: test.check };
    const node = graph.checks.nodes.find((node) => node.node === `f:${path}`);
    return node ? { state: node.state, check: node.check } : null;
  };
  await record(root, hook(CONVERSATION, "SessionStart", repo, { source: "startup" }));
  await record(root, hook(CONVERSATION, "UserPromptSubmit", repo, { prompt: "Go on" }));
  await waitFor(async () => (await at.events()).some((e) => e.kind === "prompt"), {
    label: "the prompt",
  });
  return at;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A check that goes on, and children of it that do not end by themselves: one in a group of its own. */
const LONG = {
  "package.json": JSON.stringify({ type: "module", scripts: { test: "node check.mjs" } }),
  "check.mjs": [
    'import { spawn } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    "const stay = `for (const s of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(s, () => {});",
    "  setInterval(() => {}, 1000);`;",
    'const start = (detached) => spawn(process.execPath, ["-e", stay], { detached, stdio: "ignore" });',
    "const pids = [process.pid, start(false).pid, start(true).pid];",
    'console.log("it goes on");',
    'writeFileSync("pids.json", JSON.stringify(pids));',
    "setInterval(() => {}, 1000);",
    "",
  ].join("\n"),
};

/** Runs that check until all its processes are there. */
async function long(at) {
  const { event } = await at.run();
  const path = join(at.repo, "pids.json");
  const pids = await waitFor(
    () => {
      const text = existsSync(path) && readFileSync(path, "utf8");
      return text && JSON.parse(text);
    },
    { label: "the processes of the check" },
  );
  assert.equal(pids.every(alive), true);
  // They end with the check. When they do not, that is what the test says, and nothing is left.
  const names = (await Promise.all(pids.map(nameOf))).filter(Boolean);
  at.after(() => Promise.all(names.map((name) => end(name))));
  return { event, pids };
}

const gone = (pids, label) =>
  waitFor(() => !pids.some(alive), { label: `the end of the processes ${label}`, timeout: 4_000 });

test("the check of a file is the agent's with the tests that reach it", async (t) => {
  const at = await open(t, NOTES);
  const whole = { command: "npm test", whole: true };
  assert.deepEqual(await at.command("src/total.mjs"), whole, "no agent ran a check yet");
  await at.agent("node --test --test-reporter=spec test/names.test.mjs 2>&1 | tail -5");
  // One that names no file, and one that is no check, say nothing of how files are named.
  await at.agent("npm test");
  const line = {
    command: "node --test --test-reporter=spec test/total.test.mjs",
    whole: false,
  };
  assert.deepEqual(await at.command("src/total.mjs"), line);
  assert.deepEqual(await at.command("test/total.test.mjs"), line, "a test is its own");
  assert.deepEqual(await at.command("src/alone.mjs"), whole, "no test reaches it");
  assert.deepEqual(await at.command(), whole);
  assert.equal((await at.events()).filter((e) => e.actor === "person").length, 0);

  await at.edit("src/total.mjs");
  const { event } = await at.run("src/total.mjs");
  const ended = await at.ended(event);
  assert.equal(ended.ok, true);
  assert.deepEqual(ended.tests, { passed: 1, total: 1 });
  assert.equal(ended.text.text, line.command);
  assert.deepEqual([ended.actor, ended.call, ended.kind], ["person", null, "check"]);
  assert.ok(ended.until >= ended.at);
  assert.equal((await at.mark("src/total.mjs")).state, "passed");
  assert.deepEqual(await at.mark("test/total.test.mjs"), { state: "passed", check: event });
  assert.equal(await at.mark("src/alone.mjs"), null);

  // What the agent ran after its check is no part of it.
  await at.agent("node --test test/names.test.mjs && git add -A && git commit -m names");
  const plain = { command: "node --test test/total.test.mjs", whole: false };
  assert.deepEqual(await at.command("src/total.mjs"), plain);
  // The newest check of an agent decides, also when it cannot be used: what ran before one can be what
  // it needs, and LEMON does not run that again.
  await at.agent("node make-data.mjs && node --test test/names.test.mjs");
  assert.deepEqual(await at.command("src/total.mjs"), whole);
  await assert.rejects(at.command("../out.mjs"), /path inside the project/);
  await assert.rejects(at.client.rpc("check.command", { project: "no-such" }));
});

test("a project without checks has none to run", async (t) => {
  const at = await open(t, { "src/a.mjs": "export const a = 1;\n" });
  assert.equal(await at.command(), null);
  assert.equal(await at.command("src/a.mjs"), null);
  await assert.rejects(at.run("src/a.mjs"), /LEMON found no checks in this project\./);
  assert.equal(await at.failed("src/a.mjs"), null);
  assert.equal((await at.events({ kinds: ["check"] })).length, 0);
});

test("one check runs at a time, and the same click starts one", async (t) => {
  const at = await open(t, LONG);
  const { event } = await at.run(undefined, "one-click");
  assert.deepEqual(await at.run(undefined, "one-click"), { event });
  await assert.rejects(at.run(), /npm test is still running\. Stop it first\./);
  const running = await at.event(event);
  assert.deepEqual([running.until, running.ok, running.tests], [null, null, null]);
  assert.equal(running.text.text, "npm test");
  const { calls } = await at.client.rpc("app.state", {});
  assert.equal(calls.length, 1, "a check of the person is no conversation");
  await at.stop(event);
  assert.deepEqual(await at.run(undefined, "one-click"), { event }, "also after its end");
  assert.equal((await at.events({ kinds: ["check"] })).length, 1);
});

test("a stop ends everything the check started", async (t) => {
  const at = await open(t, LONG);
  const { event, pids } = await long(at);
  const from = performance.now();
  assert.deepEqual(await at.stop(event), {});
  await gone(pids, "after a stop");
  assert.ok(performance.now() - from < 2_000, `${performance.now() - from} ms`);
  const ended = await at.event(event);
  assert.equal(ended.ok, false);
  assert.equal(ended.text.code, "event.check.stopped");
  assert.equal(ended.text.text, "Stopped: npm test");
  assert.notEqual(ended.until, null);
  // It says nothing of the files, and can be stopped again without an error.
  assert.equal(await at.mark("check.mjs"), null);
  assert.deepEqual(await at.stop(event), {});
  await assert.rejects(at.stop(987_654), /not in LEMON any more/);
  const other = await at.agent("npm test", "ok");
  assert.deepEqual(await at.stop(other.id), {}, "one that is over");
  await at.run();
});

test("a check ends with the host and with its project", async (t) => {
  const at = await open(t, LONG);
  const first = await long(at);
  await at.client.rpc("app.empty", { project: at.project, change: "empty" });
  await gone(first.pids, "after the project was emptied");
  assert.equal((await at.events()).length, 0);

  const call = calledNow(at.root, CONVERSATION, at.repo);
  at.project = (await at.client.rpc("call.open", { call })).project.id;
  const { event } = await at.client.rpc("check.run", { project: at.project, change: "again" });
  const from = performance.now();
  await at.stop.call(null, event).catch(() => undefined);
  assert.ok(performance.now() - from < 2_500);
});

test("the end of the host ends the check and says so", async (t) => {
  const at = await open(t, LONG);
  const { event, pids } = await long(at);
  await at.client.rpc("shutdown").catch(() => undefined);
  await gone(pids, "after the end of the host");
  await waitFor(() => at.process.exitCode !== null, { label: "the end of the host" });
  const next = await appHost(t, { root: at.root, env: PLAIN });
  const { events } = await next.client.rpc("app.events", { project: at.project });
  const ended = events.find((one) => one.id === event);
  assert.equal(ended.ok, false);
  assert.equal(ended.text.text, "Stopped when LEMON closed: npm test");
});

test("the next host ends the check of one that was killed", async (t) => {
  const at = await open(t, LONG);
  const { event, pids } = await long(at);
  // The host keeps the process of the check right after its start.
  await delay(500);
  at.process.kill("SIGKILL");
  await waitFor(() => at.process.signalCode || at.process.exitCode !== null, { label: "the kill" });
  const next = await appHost(t, { root: at.root, env: PLAIN });
  await gone(pids, "that a killed host left");
  const { events } = await next.client.rpc("app.events", { project: at.project });
  const ended = events.find((one) => one.id === event);
  assert.equal(ended.ok, false);
  assert.notEqual(ended.until, null);
  assert.equal(ended.text.code, "event.check.closed");
  const { event: again } = await next.client.rpc("check.run", {
    project: at.project,
    change: "after-the-kill",
  });
  assert.notEqual(again, event);
  await next.client.rpc("check.stop", { event: again, change: "stop-after-the-kill" });
});

test("a check that takes too long failed", async (t) => {
  const at = await open(t, LONG, { LEMON_TEST_CHECK_LIMIT_MS: "2500" });
  const { event, pids } = await long(at);
  const ended = await at.ended(event);
  await gone(pids, "after the time was up");
  assert.equal(ended.ok, false);
  assert.equal(ended.text.text, "Stopped after 10 minutes: npm test");
  assert.ok(ended.until - ended.at >= 2_500, `${ended.until - ended.at} ms`);
});

test("what a check writes is the person's, and does not make it old", async (t) => {
  const at = await open(t, {
    ...NOTES,
    ".gitignore": "go-on\n",
    "package.json": JSON.stringify({ type: "module", scripts: { test: "node check.mjs" } }),
    "check.mjs": [
      'import { existsSync, mkdirSync, writeFileSync } from "node:fs";',
      'mkdirSync("test/__snapshots__", { recursive: true });',
      'writeFileSync("test/__snapshots__/total.snap", String(Date.now()));',
      'const timer = setInterval(() => existsSync("go-on") && clearInterval(timer), 20);',
      "",
    ].join("\n"),
  });
  const snapshot = "test/__snapshots__/total.snap";
  const edits = async () => (await at.events()).filter((one) => one.kind === "edit");
  const found = (path, count) =>
    waitFor(
      async () => {
        const own = (await edits()).filter((one) => one.files.includes(path));
        return own.length === count && own.at(-1);
      },
      { label: `the edit of ${path}` },
    );
  await at.edit("src/total.mjs");
  write(at.repo, "go-on", "");
  const { event } = await at.run();
  assert.equal((await at.ended(event)).ok, true);
  const edit = await found(snapshot, 1);
  assert.deepEqual([edit.actor, edit.call], ["person", null]);
  assert.equal((await at.mark("src/total.mjs")).state, "passed");

  // What the person writes while it runs is not tried by it, though nobody can tell who wrote it.
  rmSync(join(at.repo, "go-on"));
  const before = readFileSync(join(at.repo, snapshot), "utf8");
  const second = await at.run();
  await waitFor(() => readFileSync(join(at.repo, snapshot), "utf8") !== before, {
    label: "the start of the check",
  });
  await delay(50);
  write(at.repo, "src/total.mjs", `${NOTES["src/total.mjs"]}// mine\n`);
  write(at.repo, "go-on", "");
  assert.equal((await at.ended(second.event)).ok, true);
  const own = await found("src/total.mjs", 2);
  assert.equal(own.actor, "person");
  assert.equal((await at.mark("src/total.mjs")).state, "stale");
});

test("no part of a path is read by the shell", async (t) => {
  // Each system allows other letters in a name, and its shell reads other ones.
  const odd = windows
    ? "test/it's a 한글 $id (b) & mkdir pwned & ^[x].test.mjs"
    : `test/it's a "한글" $(touch pwned) \`touch pwned\`; touch pwned & [x].test.mjs`;
  const at = await open(t, { ...NOTES, [odd]: NOTES["test/total.test.mjs"] });
  await at.agent("node --test test/names.test.mjs");
  const { command, whole } = await at.command(odd);
  assert.equal(whole, false);
  assert.ok(command.startsWith(`node --test ${windows ? '"test/it' : "'test/it'"}`), command);
  const { event } = await at.run(odd);
  const ended = await at.ended(event);
  assert.equal(ended.ok, true);
  assert.deepEqual(ended.tests, { passed: 1, total: 1 });
  assert.equal(existsSync(join(at.repo, "pwned")), false);
  assert.deepEqual(await at.mark(odd), { state: "passed", check: event });
});

test("app.events says the start and the end of a check once each", async (t) => {
  const at = await open(t, NOTES);
  const seen = [];
  let { seq } = await at.client.rpc("app.events", { project: at.project });
  const look = async () => {
    const page = await at.client.rpc("app.events", { project: at.project, after: seq });
    seq = page.seq;
    seen.push(...page.events.filter((event) => event.kind === "check"));
  };
  const { event } = await at.run();
  await waitFor(
    async () => {
      await look();
      return seen.at(-1)?.until;
    },
    { label: "the end", interval: 10 },
  );
  await delay(600);
  await look();
  assert.deepEqual(
    seen.map((one) => [one.id, one.until === null, one.ok]),
    [
      [event, true, null],
      [event, false, true],
    ],
  );
});

test("the map says the same after a check of the person and of an agent", async (t) => {
  const paths = ["src/total.mjs", "test/total.test.mjs", "src/names.mjs", "src/alone.mjs"];
  for (const [text, state] of [
    [NOTES["src/total.mjs"], "passed"],
    [WRONG, "failed"],
  ]) {
    const at = await open(t, { ...NOTES, "src/total.mjs": text });
    const marks = async () => {
      const found = [];
      for (const path of paths) found.push((await at.mark(path))?.state ?? null);
      return found;
    };
    await at.edit("src/total.mjs");
    const { event } = await at.run();
    const ended = await at.ended(event);
    assert.equal(ended.ok, state === "passed");
    const own = await marks();
    assert.equal(own[0], state);
    const stored = at.client.rpc("journal.since", { workspace: at.project, after: 0, limit: 1000 });
    const { detail } = (await stored).events.find((one) => one.id === event);
    await at.agent("npm test", detail.output, state === "failed");
    assert.deepEqual(own, await marks());
    const agent = (await at.events()).filter((one) => one.kind === "check").at(-1);
    assert.equal(agent.actor, "claude-code");
    assert.equal((await at.mark("src/total.mjs")).check, agent.id);
  }
});

// --- What the tests that failed said --------------------------------------------------------------

const FOLDER = fileURLToPath(new URL("checks/", import.meta.url));
const text = (path) => readFileSync(join(FOLDER, path), "utf8");

/** The files of the project that `checks/` has for a program. */
function projectOf(program) {
  const top = join(FOLDER, program, "project");
  const files = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files[relative(top, path).replaceAll("\\", "/")] = readFileSync(path, "utf8");
    }
  };
  walk(top);
  return files;
}

/** What the program would have said in the folder `repo` of this system. */
function inFolder(program, output, repo) {
  const said = text(`${program}/${output}`);
  const here = said.replaceAll("/home/user/notes", repo);
  // LEMON keeps the last 4,000 letters of an output, and a folder can have a long path: on Windows, and
  // in the temporary folder of a Mac. Without the places in Node itself and the times the beginning is
  // among them.
  if (!windows && here.length <= 4000) return here;
  const short = said.replace(/^(#? +at .*\(node:.*|\s+duration_ms: .*)\n/gm, "");
  if (!windows) return short.replaceAll("/home/user/notes", repo);
  const own = (path) => {
    const real = path.replace("/home/user/notes", repo).replaceAll("/", "\\");
    // Node writes a path in TAP as a word of JavaScript.
    return output === "tap.txt" ? real.replaceAll("\\", "\\\\") : real;
  };
  const urls = short.replaceAll("file:///home/user/notes", pathToFileURL(repo).href);
  const rooted = urls.replace(/\/home\/user\/notes[\w./-]*/g, own);
  // Node says the path of a test file from the project as the system writes it.
  return program === "node" ? rooted.replace(/(?<![\w./\\-])test\/\w+\.test\.mjs/g, own) : rooted;
}

const total = {
  node: ["src/total.mjs", "test/total.test.mjs", "test/broken.test.mjs", "test/names.test.mjs"],
  vitest: ["src/total.ts", "test/total.test.ts", "test/broken.test.ts", "test/names.test.ts"],
  jest: ["src/total.js", "test/total.test.js", "test/broken.test.js", "test/names.test.js"],
  pytest: ["notes/total.py", "tests/test_total.py", null, "tests/test_names.py"],
  cargo: ["src/total.rs", "tests/total.rs", null, "tests/names.rs"],
  go: ["total/total.go", "total/total_test.go", null, "names/names_test.go"],
};
const SAID = {
  node: ["node --test", ["adds the amounts", "reads a short date"]],
  vitest: ["npx vitest run", ["adds the amounts", "months > reads a short date"]],
  jest: ["npx jest", ["adds the amounts", "months › reads a short date"]],
  pytest: ["pytest", ["test_adds_the_amounts", "TestMonths::test_reads_a_short_date"]],
  cargo: ["cargo test --no-fail-fast", ["adds_the_amounts", "months::reads_a_short_date"]],
  go: ["go test ./...", ["TestAddsTheAmounts", "TestMonths/adds_nothing"]],
};

/** What `check.failed` says of a project of `checks/` after a check that failed. */
async function tell(at, program, event) {
  const [module, suite, broken, passed] = total[program];
  const found = await at.failed(module);
  assert.equal(found.event, event);
  assert.equal(typeof found.at, "number");
  const own = found.tests.filter((one) => one.path === suite);
  // Cargo runs the tests of a file at once.
  assert.deepEqual(own.map((one) => one.title).sort(), [...SAID[program][1]].sort());
  assert.deepEqual((await at.failed(suite)).tests, own);
  for (const { lines } of found.tests) {
    assert.ok(lines.length > 0 && lines.length <= 8, JSON.stringify(lines));
    const text = lines.join("\n");
    assert.doesNotMatch(text, /\u001b|node:internal|node_modules|\/usr\/|^\s*$/m);
    assert.ok(!text.includes(at.repo), text);
  }
  assert.equal(await at.failed(passed), null);
  if (broken) {
    const { tests } = await at.failed(broken);
    assert.deepEqual(
      tests.map((one) => [one.path, one.title]),
      [[broken, null]],
    );
    assert.match(tests[0].lines.join("\n"), /gone/);
  }
  return found;
}

const OUTPUTS = {
  node: ["spec.txt", "tap.txt"],
  vitest: ["output.txt"],
  jest: ["output.txt"],
  pytest: ["output.txt"],
  cargo: ["output.txt"],
  go: ["output.txt"],
};
for (const [program, outputs] of Object.entries(OUTPUTS))
  test(`what the tests of ${program} said is read from an agent's check`, async (t) => {
    const at = await open(t, projectOf(program));
    for (const output of outputs) {
      const said = inFolder(program, output, at.repo);
      const check = await at.agent(SAID[program][0], said, true);
      await tell(at, program, check.id);
    }
    // The newest check passed: nothing failed any more.
    await at.agent(SAID[program][0], "ok");
    assert.equal(await at.failed(total[program][0]), null);
  });

test("pytest is read the same however it is started", async (t) => {
  const at = await open(t, projectOf("pytest"));
  for (const command of [
    "python -m pytest",
    "python3 -m pytest",
    "py -m pytest",
    "uv run pytest",
    "poetry run pytest",
  ]) {
    const check = await at.agent(command, inFolder("pytest", "output.txt", at.repo), true);
    assert.deepEqual([check?.kind, check?.ok], ["check", false], command);
    await tell(at, "pytest", check.id);
    const passed = await at.agent(command, "ok");
    assert.equal(passed.ok, true, command);
    assert.equal(await at.failed("notes/total.py"), null, command);
  }
});

/** The programs that are on this computer, run by the host itself. */
const REAL = {
  node: {},
  vitest: {
    prepare: (repo) =>
      symlinkSync(
        resolve("node_modules"),
        join(repo, "node_modules"),
        windows ? "junction" : "dir",
      ),
  },
  cargo: {
    env: {
      CARGO_HOME: process.env.CARGO_HOME ?? join(REAL_HOME, ".cargo"),
      RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(REAL_HOME, ".rustup"),
      CARGO_NET_OFFLINE: "true",
      PATH: `${join(REAL_HOME, ".cargo", "bin")}${delimiter}${process.env.PATH}`,
    },
    // Without that cargo stops at the first target that failed, the tests in `src/`.
    as: "cargo test --no-fail-fast --test names",
    path: "tests/total.rs",
  },
};
for (const [program, { env, prepare, as, path }] of Object.entries(REAL))
  test(`what ${program} really writes is read`, async (t) => {
    const at = await open(
      t,
      { ...projectOf(program), ".gitignore": "node_modules\ntarget\n" },
      env,
    );
    prepare?.(at.repo);
    if (as) await at.agent(as, "ok");
    const { event } = await at.run(path);
    const ended = await at.ended(event);
    assert.equal(ended.ok, false);
    await tell(at, program, event);
  });

test("a part of the tests says nothing of the others", async (t) => {
  for (const [program, all, one, tests] of [
    ["go", "go test ./...", "go test ./names", ["names/names_test.go", "total/total_test.go"]],
    ["cargo", "cargo test", "cargo test --test names", ["tests/names.rs", "tests/total.rs"]],
  ]) {
    const at = await open(t, projectOf(program));
    const marks = async () => [(await at.mark(tests[0]))?.state, (await at.mark(tests[1]))?.state];
    await at.agent(one, "ok");
    assert.deepEqual(await marks(), ["passed", undefined], one);
    await at.agent(all, "ok");
    assert.deepEqual(await marks(), ["passed", "passed"], all);
  }
});

test("a runner that is not known names its files", async (t) => {
  const at = await open(t, NOTES);
  const said = ["TOTAL", "bad: test/total.test.mjs", "", "  expected 5", "  got 6", ""].join("\n");
  const check = await at.agent("make test", said, true);
  assert.deepEqual(await at.failed("src/total.mjs"), {
    event: check.id,
    at: check.until,
    tests: [
      {
        path: "test/total.test.mjs",
        title: null,
        lines: ["TOTAL", "bad: test/total.test.mjs", "  expected 5", "  got 6"],
      },
    ],
  });
  await at.agent("make test", "it went wrong", true);
  assert.equal(await at.failed("src/total.mjs"), null, "it names no file");
});
