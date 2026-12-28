// What `lemonade-host record` prints (docs/extension.md sections 5.6 and 5.7), through the real
// binary and a real host: the decisions of the workspace at a session start in the format of
// each source, Cursor's fixed answers, and what a session start costs with 200 decisions.
import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  binary,
  cleanup,
  ensureHost,
  hook,
  instruction,
  makeRepo,
  record,
  scratch,
  serve,
  write,
} from "./support/index.mjs";

ensureHost();

const HEADER =
  "LEMON decisions for this workspace. People made or confirmed these; follow them unless the user says otherwise:";

const decide = (host, workspace, change, action, fields) =>
  host.client.rpc("journal.decide", { workspace, change, action, ...fields });

test("a session start prints the decisions in the format of its source, a worktree included", async (t) => {
  const root = scratch("answer-root");
  const fixture = makeRepo();
  const wt = fixture.worktree();
  // One fresh repository per source as its folder that is not a workspace, so that no hook of
  // another source, and no stray .git above the scratch folders, makes it one before its check.
  const unknownRepos = {
    "claude-code": makeRepo(),
    codex: makeRepo(),
    cursor: makeRepo(),
  };
  const elsewhere = Object.fromEntries(
    Object.entries(unknownRepos).map(([source, repo]) => [source, repo.repo]),
  );
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  for (const repo of Object.values(unknownRepos)) clean.dir(repo.dir);
  const host = clean.host(await serve(root));

  const workspace = await host.client.rpc("journal.open", { root: fixture.repo });
  const ws = workspace.id;
  const storage = await decide(host, ws, "c-1", "create", {
    key: "storage",
    value: "SQLite",
    rationale: "local first",
  });
  await decide(host, ws, "c-2", "create", { key: "naming", value: "snake_case" });
  const old = await decide(host, ws, "c-3", "create", { key: "retries", value: "3" });
  await decide(host, ws, "c-4", "replace", { id: old.decision.id, value: "5" });
  const gone = await decide(host, ws, "c-5", "create", { key: "tmp", value: "z" });
  await decide(host, ws, "c-6", "retire", { id: gone.decision.id });
  assert.equal(storage.decision.status, "decided");

  const list = [
    HEADER,
    "- retries: 5",
    "- naming: snake_case",
    "- storage: SQLite (local first)",
  ].join("\n");
  // The instruction closes the text, in the form of the shell of each source.
  const textFor = (powershell) => `${list}\n${instruction(powershell)}`;
  const claude = (powershell) => ({
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: textFor(powershell) },
  });
  const cases = [
    ["claude-code", "SessionStart", claude(false)],
    ["codex", "SessionStart", claude(true)],
    ["cursor", "sessionStart", { additional_context: textFor(true) }],
  ];
  for (const [source, name, expected] of cases) {
    for (const cwd of [fixture.repo, wt, join(fixture.repo, "src")]) {
      const out = await record(root, hook(`s-${source}`, name, cwd, {}), { source });
      assert.equal(out.code, 0, source);
      assert.ok(out.stdout.endsWith("\n"), "one line");
      assert.equal(out.stdout.trim().split("\n").length, 1);
      assert.deepEqual(JSON.parse(out.stdout), expected, `${source} in ${cwd}`);
    }
    // Not a session start: nothing is printed.
    const stop = await record(root, hook(`s-${source}`, "Stop", fixture.repo, {}), { source });
    assert.deepEqual([stop.code, stop.stdout], [0, ""]);
    // A folder that is not a workspace of the journal: nothing is printed.
    const unknown = await record(root, hook(`u-${source}`, name, elsewhere[source], {}), {
      source,
    });
    assert.deepEqual([unknown.code, unknown.stdout], [0, ""]);
  }
  // A Cursor payload without cwd names the folder in workspace_roots.
  const cursorRoots = await record(
    root,
    { session_id: "r", hook_event_name: "sessionStart", workspace_roots: [fixture.repo] },
    { source: "cursor" },
  );
  assert.deepEqual(JSON.parse(cursorRoots.stdout), { additional_context: textFor(true) });

  // A person confirms nothing here, but retiring a decision removes it from the next session.
  await decide(host, ws, "c-7", "retire", { id: storage.decision.id });
  const after = await record(root, hook("s-after", "SessionStart", fixture.repo, {}));
  assert.ok(!after.stdout.includes("storage"));
  assert.ok(after.stdout.includes("naming"));
  // The answer of record writes only the spool. Ingest of the spool adds at most the folders the
  // hooks named: the workspace roots are the repository and, perhaps, the three unknown ones.
  const { workspaces } = await host.client.rpc("journal.workspaces", {});
  const roots = workspaces.map((w) => w.root);
  const named = [fixture.repo, ...Object.values(elsewhere)];
  assert.ok(roots.includes(fixture.repo));
  assert.deepEqual(
    roots.filter((r) => !named.includes(r)),
    [],
  );
});

test("Cursor gets its fixed answers, also when record cannot write", async (t) => {
  const root = scratch("answer-fixed");
  const blocked = join(scratch("answer-blocked"), "file");
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(join(blocked, ".."), { recursive: true, force: true });
  });
  write(join(blocked, ".."), "file", "not a folder");
  const prompt = hook("c", "beforeSubmitPrompt", root, { prompt: "hi" });
  const tool = hook("c", "preToolUse", root, { tool_name: "Write" });
  for (const target of [root, blocked]) {
    const a = await record(target, prompt, { source: "cursor" });
    assert.deepEqual([a.code, JSON.parse(a.stdout)], [0, { continue: true }]);
    const b = await record(target, tool, { source: "cursor", phase: "pre" });
    assert.deepEqual([b.code, JSON.parse(b.stdout)], [0, { permission: "allow" }]);
    const c = await record(target, tool, { source: "cursor", phase: "pre", raw: "{ broken" });
    assert.deepEqual([c.code, JSON.parse(c.stdout)], [0, { permission: "allow" }]);
  }
  for (const name of ["afterFileEdit", "postToolUse", "afterAgentResponse", "stop", "sessionEnd"]) {
    const out = await record(root, hook("c", name, root, {}), { source: "cursor" });
    assert.deepEqual([out.code, out.stdout], [0, ""], name);
  }
  const other = await record(root, prompt, { source: "claude-code" });
  assert.deepEqual([other.code, other.stdout], [0, ""]);
  assert.equal(
    readdirSync(join(root, "spool")).length,
    8,
    "every call with a readable payload is spooled",
  );
});

test("a session start with no journal prints nothing, still spools, and creates no database", async (t) => {
  const root = scratch("answer-empty");
  const fixture = makeRepo();
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(fixture.dir, { recursive: true, force: true });
  });
  for (const source of ["claude-code", "codex", "cursor"]) {
    const name = source === "cursor" ? "sessionStart" : "SessionStart";
    const out = await record(root, hook("e", name, fixture.repo, {}), { source });
    assert.deepEqual([out.code, out.stdout], [0, ""], source);
  }
  assert.equal(readdirSync(join(root, "spool")).length, 3);
  assert.ok(!existsSync(join(root, "journal.sqlite")));
});

test("a known workspace with no decision still gets the instruction, without the header", async (t) => {
  const root = scratch("answer-bare");
  const fixture = makeRepo();
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  await host.client.rpc("journal.open", { root: fixture.repo });
  for (const [source, name, powershell] of [
    ["claude-code", "SessionStart", false],
    ["codex", "SessionStart", true],
    ["cursor", "sessionStart", true],
  ]) {
    const out = await record(root, hook("b", name, fixture.repo, {}), { source });
    const json = JSON.parse(out.stdout);
    const text =
      source === "cursor" ? json.additional_context : json.hookSpecificOutput.additionalContext;
    assert.equal(text, instruction(powershell), source);
    assert.ok(!text.includes(HEADER));
  }
});

function percentile(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

test("a session start with 200 decisions costs under 50 ms at the 95th percentile", async (t) => {
  const root = scratch("answer-timing");
  const fixture = makeRepo();
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const workspace = await host.client.rpc("journal.open", { root: fixture.repo });
  for (let n = 0; n < 200; n++) {
    await decide(host, workspace.id, `t-${n}`, "create", {
      key: `decision-${String(n).padStart(3, "0")}`,
      value: "a value that takes up some room on its line, as real decisions do",
      rationale: n % 2 ? "because the team agreed on it" : undefined,
    });
  }
  const payload = hook("timing", "SessionStart", fixture.repo, { source: "startup" });
  const first = await record(root, payload);
  const answer = JSON.parse(first.stdout).hookSpecificOutput.additionalContext;
  assert.ok(answer.length <= 4000 && answer.startsWith(HEADER), "text of at most 4000 characters");
  const lines = answer.split("\n");
  assert.equal(lines.at(-1), instruction(), "the instruction is whole and last");
  assert.match(lines.at(-2), /^…and \d+ more in LEMON\.$/);
  assert.ok(answer.includes("- decision-199:"), "newest first");

  const times = [];
  for (let run = 0; run < 50; run++) {
    const out = await record(root, payload);
    assert.equal(out.code, 0);
    // Every run prints the decisions, however long it waited for the processor: the read has
    // the time of `record` (host/src/journal/record.rs), not 300 ms of its own.
    assert.ok(out.stdout.length > 0, `run ${run + 1} printed nothing (${out.ms.toFixed(0)} ms)`);
    times.push(out.ms);
  }
  times.sort((a, b) => a - b);
  const median = percentile(times, 50);
  const p95 = percentile(times, 95);
  const line = `session start record, 200 decisions, 50 runs (${binary}): median ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${times.at(-1).toFixed(1)} ms`;
  console.log(line);
  t.diagnostic(line);
  // The 50 ms target is for a release build; a debug build only has to stay well inside the
  // 2 s limit of `record`.
  const limit = /[\\/]release[\\/]/.test(binary) ? 50 : 1000;
  assert.ok(p95 < limit, line);
});
