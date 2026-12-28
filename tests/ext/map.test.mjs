// journal.map through a real lemonade-host (docs/extension.md section 6.2): `lemonade-host record` feeds
// synthetic Claude Code sessions in a main checkout and in a git worktree, and `client` reads the
// Project Map back. Synthetic data only; the host and every child end with the test.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  allEvents,
  cleanup,
  ensureHost,
  git,
  hook,
  makeRepo,
  record,
  scratch,
  serve,
  waitFor,
} from "./support/index.mjs";

ensureHost();

const DAY = 86_400_000;
const A = "aaaa1111-2222-3333-4444-555566667777";
const B = "bbbb1111-2222-3333-4444-555566667777";

async function edit(root, session, cwd, path, text) {
  const input = { file_path: path, content: text };
  const pre = await record(
    root,
    hook(session, "PreToolUse", cwd, { tool_name: "Write", tool_input: input }),
    { phase: "pre" },
  );
  assert.equal(pre.code, 0);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  const post = await record(
    root,
    hook(session, "PostToolUse", cwd, { tool_name: "Write", tool_input: input, tool_response: {} }),
  );
  assert.equal(post.code, 0);
}

test("journal.map answers from a real host: areas, now, readBy, links, decisions and refusals", async (t) => {
  const root = scratch("map-root");
  const fixture = makeRepo({
    "README.md": "# synthetic\n",
    "src/a.txt": "alpha\n",
    "src/b.txt": "beta\n",
    "docs/guide.md": "guide\n",
  });
  const { repo } = fixture;
  const wt = fixture.worktree();
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);

  const hello = await rpc("hello");
  assert.ok(hello.methods.includes("journal.map"));
  assert.deepEqual(
    hello.methods.filter((m) => m.startsWith("journal.")),
    [...hello.methods.filter((m) => m.startsWith("journal."))].sort(),
  );
  const workspace = await rpc("journal.open", { root: repo });

  // Session A edits src/a.txt and docs/guide.md in the main checkout, and reads src/b.txt.
  await record(root, hook(A, "SessionStart", repo, { source: "startup" }));
  await edit(root, A, repo, join(repo, "src/a.txt"), "alpha\nalpha two\n");
  await edit(root, A, repo, join(repo, "docs/guide.md"), "guide\nmore\n");
  await record(
    root,
    hook(A, "PostToolUse", repo, {
      tool_name: "Read",
      tool_input: { file_path: join(repo, "src/b.txt") },
    }),
  );
  // Session B edits the same relative paths in the worktree, and a file nobody tracks.
  await record(root, hook(B, "SessionStart", wt, { source: "startup" }));
  await edit(root, B, wt, join(wt, "docs/guide.md"), "guide\nworktree\n");
  await edit(root, B, wt, join(wt, "src/b.txt"), "beta\nworktree\n");
  await edit(root, B, wt, join(wt, "scratch/new.txt"), "untracked\n");
  await waitFor(async () => (await allEvents(host.client, workspace.id)).length >= 8, {
    label: "8 events",
  });

  const decided = await rpc("journal.decide", {
    workspace: workspace.id,
    change: "map-decision-1",
    action: "create",
    key: "docs style",
    value: "plain words",
    paths: ["docs/guide.md"],
  });
  const free = await rpc("journal.decide", {
    workspace: workspace.id,
    change: "map-decision-2",
    action: "create",
    key: "no paths",
    value: "belongs to no area",
  });

  const map = await rpc("journal.map", { workspace: workspace.id, windowMs: DAY });
  const area = (id) => map.areas.find((a) => a.id === id);
  assert.deepEqual(
    map.areas.map((a) => [a.id, a.name, a.files]),
    [
      ["", "(root)", 1],
      ["docs", "docs", 1],
      ["scratch", "scratch", 1],
      ["src", "src", 2],
    ],
  );
  const episodes = new Map(map.episodes.map((e) => [e.session, e]));
  const [a, b] = [episodes.get(A), episodes.get(B)];
  assert.ok(a && b, "both sessions are named by an area");
  assert.equal(a.state, "running");

  assert.equal(area("src").activity[0].actor, "claude-code");
  assert.equal(area("src").activity[0].edits, 2);
  assert.equal(area("src").activity[0].reads, 1);
  assert.equal(area("src").now.episode, b.id);
  assert.equal(area("src").now.actor, "claude-code");
  assert.equal(area("src").now.path, "src/b.txt");
  assert.deepEqual(area("src").readBy, [a.id]);
  assert.deepEqual([...area("src").episodes].sort(), [a.id, b.id].sort());
  assert.ok(Math.abs(area("src").lastChange - Date.now()) < 60_000);
  assert.equal(area("docs").now.path, "docs/guide.md");
  assert.equal(area("scratch").now.path, "scratch/new.txt");
  assert.deepEqual(area("docs").decisions, [decided.decision.id]);
  assert.deepEqual(area("docs").assumptions, []);
  assert.deepEqual(area("src").decisions, []);
  assert.deepEqual(
    map.decisions.map((d) => d.id),
    [decided.decision.id],
  );
  assert.ok(!map.decisions.some((d) => d.id === free.decision.id));
  assert.equal(area("").now, null);
  assert.equal(area("").lastChange, null);

  // Both episodes edited docs and src, and B scratch: three links, the strongest first.
  assert.deepEqual(map.links[0], { a: "docs", b: "src", episodes: 2 });
  assert.ok(map.links.every((l) => l.a < l.b && l.episodes >= 2));
  assert.ok(Math.abs(map.generated - Date.now()) < 60_000);

  // A new tracked file shows once the index has changed.
  writeFileSync(join(repo, "src/c.txt"), "gamma\n");
  git(repo, "add", "src/c.txt");
  const again = await rpc("journal.map", { workspace: workspace.id, windowMs: 3_600_000 });
  assert.equal(again.areas.find((x) => x.id === "src").files, 3);

  // Refusals.
  await assert.rejects(rpc("journal.map", { workspace: workspace.id, windowMs: 5000 }), /windowMs/);
  await assert.rejects(rpc("journal.map", { workspace: workspace.id }), /not valid/);
  await assert.rejects(
    rpc("journal.map", { workspace: workspace.id, windowMs: DAY, extra: 1 }),
    /not valid/,
  );
  await assert.rejects(
    rpc("journal.map", { workspace: "0".repeat(16), windowMs: DAY }),
    /This project is not in the records/,
  );
});
