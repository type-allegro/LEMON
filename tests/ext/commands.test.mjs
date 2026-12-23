// Changes made by commands (docs/extension.md section 5.8), through the real binary and a real
// host: a Claude Code session whose commands rewrite, create and delete files with no edit hook,
// found by the scan 1.5 s after each command and read back through journal.since and
// journal.blame.
import assert from "node:assert/strict";
import { unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  allEvents,
  cleanup,
  ensureHost,
  hook,
  makeRepo,
  record,
  scratch,
  serve,
  waitFor,
  write,
} from "./support/index.mjs";

ensureHost();

const SESSION = "commands-session-0001";

test("files a command changes are edits of the agent's episode with via, and blame names the agent", async (t) => {
  const root = scratch("commands-root");
  const fixture = makeRepo({
    "src/a.txt": "one\ntwo\nthree\n",
    "src/gone.txt": "soon gone\n",
    "src/keep.txt": "kept\n",
  });
  const { repo } = fixture;
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);
  const workspace = await rpc("journal.open", { root: repo });
  const ws = workspace.id;
  const bash = (command, extra = {}) =>
    record(
      root,
      hook(SESSION, "PostToolUse", repo, {
        tool_name: "Bash",
        tool_input: { command },
        tool_response: { stdout: "", stderr: "", interrupted: false },
        ...extra,
      }),
    );

  await record(root, hook(SESSION, "SessionStart", repo, { source: "startup" }));
  // The commands run: one rewrites a tracked file, one generates a file, one deletes a file, and
  // a failed one still changed a file. The files that nothing touched stay out.
  write(repo, "src/a.txt", "one\nTWO\nthree\n");
  await bash("sed -i s/two/TWO/ src/a.txt");
  write(repo, "gen/table.txt", "row one\nrow two\nrow three\n");
  await bash("node scripts/generate.mjs");
  unlinkSync(join(repo, "src/gone.txt"));
  await bash("rm src/gone.txt");
  write(repo, "src/partial.txt", "half done\n");
  await record(
    root,
    hook(SESSION, "PostToolUseFailure", repo, {
      tool_name: "Bash",
      tool_input: { command: "npm run build:partial" },
      error: "Exit code 1\nboom",
    }),
  );
  // Files that are ignored by rule.
  write(repo, "node_modules/pkg/index.js", "x\n");
  write(repo, "dist/bundle.js", "y\n");
  writeFileSync(join(repo, "big.bin"), "z".repeat(2 * 1024 * 1024 + 1));
  await bash("npm run bundle");

  const edits = await waitFor(
    async () => {
      const all = (await allEvents(host.client, ws)).filter((e) => e.kind === "edit");
      return all.length >= 4 ? all : null;
    },
    { label: "four edits found by the scan", timeout: 15_000 },
  );
  const events = await allEvents(host.client, ws);
  const commands = events.filter((e) => e.kind === "command");
  assert.equal(commands.length, 5);
  const byPath = Object.fromEntries(edits.map((e) => [e.detail.path, e]));
  assert.deepEqual(Object.keys(byPath).sort(), [
    "gen/table.txt",
    "src/a.txt",
    "src/gone.txt",
    "src/partial.txt",
  ]);
  // `detail.via` names the command by its event id (section 22.2).
  const via = (path) => commands.find((c) => c.id === byPath[path].detail.via);
  // Each file is credited to a command of the session: the scan of the first command may find
  // what a later one changed, so only the command that really ran after it is certain.
  for (const e of edits) {
    assert.ok(
      commands.some((c) => c.id === e.detail.via),
      e.detail.path,
    );
    assert.equal(e.actor, "claude-code");
    assert.match(e.summary, /^Changed \S+ \(\+\d+ \u2212\d+\) by /);
  }
  assert.equal(via("src/a.txt").detail.command, "sed -i s/two/TWO/ src/a.txt");
  assert.match(
    byPath["src/a.txt"].summary,
    /^Changed src\/a\.txt \(\+1 \u22121\) by sed -i s\/two\/TWO\//,
  );
  assert.deepEqual(
    [byPath["gen/table.txt"].detail.added, byPath["gen/table.txt"].detail.removed],
    [3, 0],
  );
  assert.deepEqual(
    [byPath["src/gone.txt"].detail.added, byPath["src/gone.txt"].detail.removed],
    [0, 1],
  );
  // The session got no instruction: its edits belong to it and to no episode (section 22.2).
  const { sessions } = await rpc("journal.sessions", { workspace: ws, limit: 5 });
  assert.equal(sessions.length, 1);
  const session = sessions[0];
  assert.deepEqual((await rpc("journal.episodes", { workspace: ws, limit: 5 })).episodes, []);
  assert.deepEqual(
    edits.map((e) => [e.session, e.episode]),
    edits.map(() => [session.id, null]),
  );
  assert.equal(session.counts.edits, edits.length);

  // Blame names the agent on the changed and generated lines, not on the rest.
  const blame = (path, text) => rpc("journal.blame", { workspace: ws, tree: "", path, text });
  const changed = await blame("src/a.txt", "one\nTWO\nthree\n");
  assert.deepEqual(
    changed.ranges.map((r) => [r.start, r.end, r.actor, r.session, r.episode, r.event, r.exact]),
    [[2, 2, "claude-code", session.id, null, byPath["src/a.txt"].id, true]],
  );
  const generated = await blame("gen/table.txt", "row one\nrow two\nrow three\n");
  assert.deepEqual(
    generated.ranges.map((r) => [r.start, r.end, r.actor, r.event]),
    [[1, 3, "claude-code", byPath["gen/table.txt"].id]],
  );

  // Nothing is recorded for ignored files, even after a while.
  const versions = await Promise.all(
    ["node_modules/pkg/index.js", "dist/bundle.js", "big.bin"].map((path) =>
      blame(path, "x\n").then((b) => b.known),
    ),
  );
  assert.deepEqual(versions, [false, false, false]);
  const unchanged = await blame("src/keep.txt", "kept\n");
  assert.equal(unchanged.known, false);
});

test("a person's save before a command is not attributed to the agent", async (t) => {
  const root = scratch("commands-person");
  const fixture = makeRepo({ "src/a.txt": "one\ntwo\n" });
  const { repo } = fixture;
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);
  const ws = (await rpc("journal.open", { root: repo })).id;
  await record(root, hook(SESSION, "SessionStart", repo, {}));
  // The person saves a line before the agent's command runs.
  const mine = "one\ntwo\nmine\n";
  write(repo, "src/a.txt", mine);
  await rpc("journal.record", {
    source: "vscode",
    payload: { root: repo, path: "src/a.txt", text: mine },
  });
  await record(
    root,
    hook(SESSION, "PostToolUse", repo, {
      tool_name: "Bash",
      tool_input: { command: "cargo test" },
      tool_response: { stdout: "ok", stderr: "", interrupted: false },
    }),
  );
  // Wait out the scan: the command touched nothing, so no edit of the agent appears.
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.deepEqual(
    (await allEvents(host.client, ws)).filter((e) => e.kind === "edit").map((e) => e.actor),
    ["person"],
  );
  const blame = await rpc("journal.blame", {
    workspace: ws,
    tree: "",
    path: "src/a.txt",
    text: mine,
  });
  assert.deepEqual(
    blame.ranges.map((r) => [r.start, r.end, r.actor]),
    [[3, 3, "person"]],
  );
});

test("a file changed before the prompt is not credited to the command, one changed during the turn is", async (t) => {
  const root = scratch("commands-turn");
  const fixture = makeRepo({ "src/old.txt": "one\ntwo\n", "src/new.txt": "alpha\nbeta\n" });
  const { repo } = fixture;
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);
  const ws = (await rpc("journal.open", { root: repo })).id;
  // Changed outside the session, long before the prompt (a person's git checkout).
  const old = write(repo, "src/old.txt", "one\nTWO\n");
  const long = new Date(Date.now() - 3_600_000);
  utimesSync(old, long, long);
  await record(root, hook(SESSION, "SessionStart", repo, { source: "startup" }));
  await record(root, hook(SESSION, "UserPromptSubmit", repo, { prompt: "Rewrite the table" }));
  // The command of the turn changes the other file.
  write(repo, "src/new.txt", "alpha\nBETA\n");
  await record(
    root,
    hook(SESSION, "PostToolUse", repo, {
      tool_name: "Bash",
      tool_input: { command: "sed -i s/beta/BETA/ src/new.txt" },
      tool_response: { stdout: "", stderr: "", interrupted: false },
    }),
  );
  const edits = await waitFor(
    async () => {
      const all = (await allEvents(host.client, ws)).filter((e) => e.kind === "edit");
      return all.length >= 1 ? all : null;
    },
    { label: "the edit found by the scan", timeout: 15_000 },
  );
  // Give a wrong credit for the old file time to show up too.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const { episodes } = await rpc("journal.episodes", { workspace: ws, limit: 5 });
  assert.equal(episodes.length, 1);
  assert.equal(episodes[0].counts.edits, 1);
  const detail = await rpc("journal.episode", { workspace: ws, id: episodes[0].id });
  assert.equal(detail.session.id, episodes[0].session);
  assert.deepEqual(
    detail.events.filter((e) => e.kind === "edit").map((e) => e.files),
    [["src/new.txt"]],
  );
  assert.equal(edits[0].detail.via, detail.events.find((e) => e.kind === "command").id);
  const blame = (path, text) => rpc("journal.blame", { workspace: ws, tree: "", path, text });
  assert.deepEqual(
    (await blame("src/new.txt", "alpha\nBETA\n")).ranges.map((r) => [r.start, r.end, r.actor]),
    [[2, 2, "claude-code"]],
  );
  const outside = await blame("src/old.txt", "one\nTWO\n");
  assert.equal(outside.known, true);
  assert.deepEqual(outside.ranges, [
    {
      start: 2,
      end: 2,
      actor: null,
      episode: null,
      session: null,
      event: null,
      at: null,
      exact: false,
      confidence: {
        level: "unattributed",
        percent: null,
        reason: {
          code: "confidence.unattributed.outside",
          args: {},
          text: "LEMON saw this change but not who made it. It happened outside a recorded session, for example in a terminal without shell integration or another program.",
        },
      },
      unattributed: true,
    },
  ]);
});
