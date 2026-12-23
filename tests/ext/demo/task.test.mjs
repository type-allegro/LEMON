// The task of the demo and the frames of B06: what their checks accept and what they name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { framesOfDesktop } from "./b06.mjs";
import { written } from "./standins.mjs";
import { checkTask, REHEARSAL, taskHash, taskRecord } from "./task.mjs";

/** A copy of the rehearsal's task outside the repository, changed by `change(prompts, folder)`. */
function copy(t, change = () => undefined) {
  const folder = mkdtempSync(join(tmpdir(), "lemon-task-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const name of ["prompts.json", "template", "standins"])
    cpSync(join(REHEARSAL, name), join(folder, name), { recursive: true });
  const path = join(folder, "prompts.json");
  const prompts = JSON.parse(readFileSync(path, "utf8"));
  change(prompts, folder);
  writeFileSync(path, JSON.stringify(prompts));
  return folder;
}

/** Every field of a task with the object that holds it and its key. */
const fields = (value, path = []) =>
  Object.entries(value).flatMap(([key, inner]) =>
    typeof inner === "object"
      ? fields(inner, [...path, key])
      : [{ path: [...path, key].join("."), key, holder: path }],
  );

test("the task of the rehearsal is whole, and so is a copy of it elsewhere", (t) => {
  const own = checkTask(REHEARSAL);
  assert.deepEqual(own.problems, []);
  assert.equal(taskRecord(own.task).rehearsal, true);
  const other = checkTask(copy(t));
  assert.deepEqual(other.problems, []);
  assert.equal(taskRecord(other.task).rehearsal, false);
});

test("every field that is missing is named, all of them at once", (t) => {
  const prompts = JSON.parse(readFileSync(join(REHEARSAL, "prompts.json"), "utf8"));
  const all = fields(prompts).filter(({ path }) => path !== "about");
  assert.ok(all.length > 30);
  for (const { path, key, holder } of all) {
    const folder = copy(t, (own) => {
      delete holder.reduce((value, name) => value[name], own)[key];
    });
    const { problems } = checkTask(folder);
    assert.deepEqual(problems, [`prompts.json: ${path} is missing`]);
  }
  const none = copy(t, (own) => {
    for (const key of Object.keys(own)) delete own[key];
  });
  assert.equal(checkTask(none).problems.length, all.length);
});

test("a field that is no field of the format is named", (t) => {
  const { problems } = checkTask(copy(t, (own) => (own.names.newfile = "src/csv.js")));
  assert.deepEqual(problems, ["prompts.json: names.newfile is no field of the format"]);
});

test("names that do not fit the words or the repository are named", (t) => {
  const wrong = (change) => checkTask(copy(t, change)).problems.join("\n");
  assert.match(
    wrong((own) => (own.names.newFile = "src/other.js")),
    /steer does not name names\.newFile/,
  );
  assert.match(
    wrong((own) => (own.names.entry = "bin/nothing.js")),
    /template\/ has no bin\/nothing\.js/,
  );
  assert.match(
    wrong((own) => (own.names.entry = "src/table.js")),
    /names names\.entry neither in bin nor in main/,
  );
  assert.match(
    wrong((own) => (own.names.beside = "../outside.js")),
    /names\.beside must be a path inside template/,
  );
  assert.match(
    wrong((own) => (own.cursor += ' Say "done".')),
    /between double quotes/,
  );
  assert.match(
    wrong((own) => (own.names.commit = "the person's work")),
    /between single quotes/,
  );
  assert.match(
    wrong((own) => (own.task = own.task.replace("npm install csv-stringify", "npm test"))),
    /asks for no npm install/,
  );
  assert.match(
    wrong((own) => (own.report.question = "the amount")),
    /report\.question must be Korean/,
  );
  assert.match(
    wrong((own, folder) =>
      writeFileSync(join(folder, "template", "README.md"), "# x\n\n## CSV output\n"),
    ),
    /has the heading of names\.cursor\.heading already/,
  );
  assert.match(
    wrong((own, folder) =>
      writeFileSync(
        join(folder, "template", "package.json"),
        '{"bin":"bin/orders.js","dependencies":{"x":"1"}}',
      ),
    ),
    /no script test[^]*has dependencies/,
  );
});

test("a folder inside this repository is refused", () => {
  assert.match(checkTask(join(REHEARSAL, "template")).problems[0], /inside this repository/);
});

test("the stand-ins are asked for only when they are used", (t) => {
  const folder = copy(t, (own, at) => rmSync(join(at, "standins"), { recursive: true }));
  assert.deepEqual(checkTask(folder, { real: true }).problems, []);
  assert.deepEqual(checkTask(folder, { real: true, left: ["6"] }).problems, []);
  for (const asked of [{}, { real: true, left: ["4"] }])
    assert.deepEqual(checkTask(folder, asked).problems, ["standins/scenarios.json is missing"]);
  const lacks = copy(t, (own, at) =>
    rmSync(join(at, "standins", "files", "csv-2", "src", "csv.js")),
  );
  assert.deepEqual(checkTask(lacks).problems, [
    "standins/files/csv-2/src/csv.js is missing (claude writes it)",
  ]);
});

test("a run that leaves a step out starts with the work of its stand-ins, in their order", () => {
  assert.deepEqual(checkTask(REHEARSAL).task.stages, []);
  assert.deepEqual(checkTask(REHEARSAL, { left: ["4", "5"] }).task.stages, [
    "csv-1",
    "csv-2",
    "run-codex",
    "run-claude",
    "run-merged",
  ]);
});

test("the hash of a task changes with its words and with its repository", (t) => {
  const hash = (folder) => taskHash(checkTask(folder).task);
  const same = hash(copy(t));
  assert.equal(hash(copy(t)), same);
  assert.notEqual(hash(copy(t, (own) => (own.again += " Please."))), same);
  assert.notEqual(
    hash(copy(t, (own, at) => writeFileSync(join(at, "template", "data", "more.json"), "[]"))),
    same,
  );
});

test("the short forms of a scenario are written out", () => {
  const all = written(
    [
      { plan: "Work", items: ["One", "Two", "Three"], done: 0 },
      { plan: "Work", done: 1 },
      { bash: "npm test", description: "Run the tests" },
      { step: "next", text: "Go on" },
      { sleep: 5 },
      { bash: "npm test" },
    ],
    "",
  );
  const [first, second, approve, run, next, ...rest] = all;
  assert.deepEqual(
    first.mcp.arguments.items.map((i) => i.status),
    ["in_progress", "pending", "pending"],
  );
  assert.deepEqual(
    second.mcp.arguments.items.map((i) => `${i.text} ${i.status}`),
    ["One completed", "Two in_progress", "Three pending"],
  );
  assert.equal(approve.approve.input.command, run.run);
  assert.deepEqual(next.mcp.arguments, { kind: "next", text: "Go on" });
  // What has no short form stays as it is: cursor-agent runs its commands without asking.
  assert.deepEqual(rest, [{ sleep: 5 }, { bash: "npm test" }]);
});

test("the frames of B06 are taken only from a run of the same commit, VSIX and kind", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "lemon-b06-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const mine = { commit: "a".repeat(40), sha256: "b".repeat(64), real: true };
  const refused = (own = mine) => framesOfDesktop(folder, own).refused?.join("\n");
  assert.match(refused(), /no run\.json/);
  const run = {
    commit: mine.commit,
    real: true,
    started: "2026-12-23T01:00:00.000Z",
    ended: "2026-12-23T01:20:00.000Z",
    vsix: { laptop: { file: "lemon.vsix", sha256: mine.sha256 } },
  };
  writeFileSync(join(folder, "run.json"), JSON.stringify(run));
  assert.match(
    refused(),
    /remote-connected-dark\.png is missing[^]*remote-back-dark\.png is missing/,
  );
  for (const name of ["connected", "approved", "message", "reconnecting", "back"])
    writeFileSync(join(folder, `remote-${name}-dark.png`), "");
  const taken = framesOfDesktop(folder, mine);
  assert.equal(taken.refused, undefined);
  assert.equal(taken.started, run.started);
  assert.deepEqual(Object.keys(taken.frames), [
    "34-remote-watch",
    "35-remote-approve",
    "36-remote-message",
    "36b-remote-away",
    "37-remote-back",
  ]);
  assert.match(refused({ ...mine, commit: "c".repeat(40) }), /of commit a+, this demo is of c+/);
  assert.match(
    refused({ ...mine, sha256: "d".repeat(64) }),
    /of the VSIX b+, this demo installs d+/,
  );
  writeFileSync(join(folder, "run.json"), JSON.stringify({ ...run, real: false }));
  assert.match(refused(), /stand-in agents/);
  assert.equal(refused({ ...mine, real: false }), undefined);
});
