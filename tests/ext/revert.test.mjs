// Integration tests of Revert through the real binary (docs/extension.md section 13.9: RV12), with
// synthetic hooks of a Claude Code session in a temporary git repository. The session has stopped
// (a `Stop` hook), so no pause is needed.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  allEvents,
  cleanup,
  ensureHost,
  hook,
  makeRepo,
  record,
  SANDBOX,
  serve,
  waitFor,
} from "./support/index.mjs";

ensureHost();

const SESSION = "d0d0d0d0-1111-2222-3333-444455556666";
const ORIGINAL = "alpha one\nbeta two\ngamma three\n";
const CHANGED = "alpha one\nbeta TWO\ngamma three\ndelta four\n";

async function edit(root, cwd, path, text) {
  const input = { file_path: path, content: text };
  const pre = hook(SESSION, "PreToolUse", cwd, { tool_name: "Write", tool_input: input });
  assert.equal((await record(root, pre, { phase: "pre" })).code, 0);
  writeFileSync(path, text);
  const post = hook(SESSION, "PostToolUse", cwd, {
    tool_name: "Write",
    tool_input: input,
    tool_response: {},
  });
  assert.equal((await record(root, post)).code, 0);
}

test("RV12: after a revert the reverted lines are blamed on the person's revert event", async (t) => {
  const clean = cleanup(t);
  const root = clean.dir(mkdtempSync(join(SANDBOX.home, "lemonade-revert-root-")));
  const fixture = makeRepo();
  clean.dir(fixture.dir);
  const { repo } = fixture;
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);

  const hello = await rpc("hello");
  assert.ok(hello.methods.includes("revert.preview"));
  assert.ok(hello.methods.includes("revert.apply"));

  const workspace = await rpc("journal.open", { root: repo });
  const a = join(repo, "src/a.txt");
  const prompt = hook(SESSION, "UserPromptSubmit", repo, { prompt: "Tighten the beta line" });
  assert.equal((await record(root, prompt)).code, 0);
  await edit(root, repo, a, CHANGED);
  const stop = hook(SESSION, "Stop", repo, { last_assistant_message: "Done." });
  assert.equal((await record(root, stop)).code, 0);
  // The Stop must be ingested too: until then the session still runs and a revert would pause it.
  await waitFor(async () => (await rpc("journal.status", {})).spoolPending === 0, {
    label: "the spool to drain",
  });

  const agentEdit = await waitFor(
    async () => (await allEvents(host.client, workspace.id)).find((e) => e.kind === "edit"),
    { label: "the agent's edit" },
  );
  const episode = agentEdit.episode;

  // The agent's lines are blamed on the agent before the revert.
  const before = await rpc("journal.blame", {
    workspace: workspace.id,
    tree: "",
    path: "src/a.txt",
    text: CHANGED,
  });
  assert.ok(before.ranges.every((r) => r.actor === "claude-code"));

  // A preview changes nothing.
  const preview = await rpc("revert.preview", {
    workspace: workspace.id,
    target: { kind: "episode", episode },
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.pause, null);
  assert.deepEqual(
    preview.files.map((f) => [f.path, f.action]),
    [["src/a.txt", "restore"]],
  );
  assert.equal(readFileSync(a, "utf8"), CHANGED);

  const params = {
    workspace: workspace.id,
    preview: preview.id,
    digest: preview.digest,
    retire: [],
    change: "chg-rv12-0001",
  };
  const applied = await rpc("revert.apply", params);
  assert.equal(readFileSync(a, "utf8"), ORIGINAL);
  assert.deepEqual(applied.files, ["src/a.txt"]);
  // Pressing Revert twice applies it once.
  assert.deepEqual(await rpc("revert.apply", params), applied);

  const events = await allEvents(host.client, workspace.id);
  const revert = events.find((e) => e.kind === "revert");
  assert.ok(revert, "a revert event");
  assert.equal(events.filter((e) => e.kind === "revert").length, 1);
  assert.equal(revert.actor, "person");
  // `detail.via` and a blame range's `event` name an event by its id (section 22.2).
  const revertEdit = events.find((e) => e.kind === "edit" && e.detail.via === revert.id);
  assert.ok(revertEdit, "an edit event of the revert");
  assert.equal(revertEdit.actor, "person");
  assert.equal(revertEdit.episode, applied.episode);

  // The lines the revert restored are blamed on the person's revert, not on the agent.
  const after = await rpc("journal.blame", {
    workspace: workspace.id,
    tree: "",
    path: "src/a.txt",
    text: ORIGINAL,
  });
  const restored = after.ranges.find((r) => r.start <= 2 && r.end >= 2);
  assert.ok(restored, JSON.stringify(after.ranges));
  assert.equal(restored.actor, "person");
  assert.equal(restored.event, revertEdit.id);
  assert.deepEqual([restored.session, restored.episode], [revertEdit.session, applied.episode]);
  assert.ok(after.ranges.every((r) => r.actor !== "claude-code"));

  // A change of the file after the preview is stale, and an unknown preview is refused. The new
  // first line is far from the lines of the revert, so the preview itself is ok.
  writeFileSync(a, `later\n${ORIGINAL}`);
  const second = await rpc("revert.preview", {
    workspace: workspace.id,
    target: { kind: "episode", episode: applied.episode },
  });
  assert.equal(second.ok, true, JSON.stringify(second.refusal));
  writeFileSync(a, `later still\n${ORIGINAL}`);
  await assert.rejects(
    rpc("revert.apply", {
      workspace: workspace.id,
      preview: second.id,
      digest: second.digest,
      retire: [],
      change: "chg-rv12-0002",
    }),
    /Files changed since the preview: src\/a\.txt\. Preview again\./,
  );
  assert.equal(readFileSync(a, "utf8"), `later still\n${ORIGINAL}`);
  await assert.rejects(
    rpc("revert.apply", { ...params, preview: "rp-0000000000000000", change: "chg-rv12-0003" }),
    /Preview again/,
  );
});
