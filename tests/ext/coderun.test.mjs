// Integration tests of Runs through the real binary (docs/extension.md section 14.8: RN17).
// Synthetic data and the stand-in agents of section 7.9 only: the host runs with
// LEMON_EXTERNAL_PROVIDERS=off, HOME and CODEX_HOME are temporary folders (support), git runs with
// an empty configuration, and no real agent CLI is started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, ensureHost, git, makeRepo, scratch, serve, waitFor } from "./support/index.mjs";
import { standInAgents } from "./support/standin.mjs";

ensureHost();

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("RN17 start, preview and approve twice through the real binary: one application, the stored result twice", async (t) => {
  const own = cleanup(t);
  const agents = standInAgents();
  own.dir(agents.dir);
  agents.scenario("claude", [
    { expect: "user" },
    { write: { path: "from-claude.txt", text: "written by the Claude Code stand-in\n" } },
    { result: "Done." },
  ]);
  agents.scenario("codex", [
    { expect: "user" },
    { write: { path: "src/from-codex.txt", text: "written by the Codex stand-in\n" } },
    { result: "Done." },
  ]);
  const { dir, repo } = makeRepo();
  own.dir(dir);
  const gitconfig = join(dir, "gitconfig");
  writeFileSync(gitconfig, "");
  const root = own.dir(scratch("coderun-root"));
  const host = own.host(
    await serve(root, undefined, {
      ...agents.env,
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: "1",
    }),
  );
  const { client } = host;
  assert.ok(host.hello.methods.includes("coderun.start"));
  const workspace = await client.rpc("journal.open", { root: repo });
  const head = git(repo, "rev-parse", "HEAD");

  const params = {
    workspace: workspace.id,
    task: "Add one file each.",
    agents: [{ tool: "claude-code" }, { tool: "codex" }],
    verify: "git --version",
    command: "rn17-start",
  };
  const run = await client.rpc("coderun.start", params);
  assert.match(run.id, /^cr-[0-9a-f]{16}$/);
  assert.equal(run.number, 1);
  assert.equal(run.base.head, head);
  assert.deepEqual(
    run.agents.map((a) => [a.letter, a.branch]),
    [
      ["a", "lemon/run-1-a"],
      ["b", "lemon/run-1-b"],
    ],
  );
  // The same command ID returns the stored Run; other params with it are a conflict.
  assert.deepEqual(await client.rpc("coderun.start", params), run);
  await assert.rejects(
    client.rpc("coderun.start", { ...params, task: "Another task." }),
    /already used for a different request/,
  );

  const verified = await waitFor(
    async () => {
      const shown = await client.rpc("coderun.show", { run: run.id });
      return shown.state === "verified" ? shown : null;
    },
    { timeout: 90_000, interval: 200, label: "the Run verified" },
  );
  assert.equal(verified.merge.state, "merged");
  assert.equal(verified.verification.passed, true);
  const preview = await client.rpc("coderun.preview", { run: run.id });
  assert.deepEqual(
    preview.files.map((f) => [f.path, f.status, f.added, f.removed]),
    [
      ["from-claude.txt", "added", 1, 0],
      ["src/from-codex.txt", "added", 1, 0],
    ],
  );
  assert.match(preview.digest, /^[0-9a-f]{64}$/);

  const first = await client.rpc("coderun.approve", {
    run: run.id,
    digest: preview.digest,
    command: "rn17-approve-1",
  });
  const second = await client.rpc("coderun.approve", {
    run: run.id,
    digest: preview.digest,
    command: "rn17-approve-2",
  });
  assert.deepEqual(second, first);
  assert.deepEqual(first.files, ["from-claude.txt", "src/from-codex.txt"]);
  assert.equal(first.run.state, "approved");
  assert.equal(typeof first.episode, "number");
  assert.equal(
    readFileSync(join(repo, "from-claude.txt"), "utf8"),
    "written by the Claude Code stand-in\n",
  );
  assert.equal(
    readFileSync(join(repo, "src/from-codex.txt"), "utf8"),
    "written by the Codex stand-in\n",
  );
  const { events } = await client.rpc("coderun.events", { run: run.id, after: 0 });
  assert.equal(events.filter((e) => e.kind === "run.approving").length, 1);
  assert.equal(events.filter((e) => e.kind === "run.approved").length, 1);
  assert.equal(events.filter((e) => e.kind === "run.applyRepeated").length, 1);
  assert.deepEqual(
    events.map((e) => e.seq),
    events.map((_, i) => i + 1),
  );

  // The worktrees and branches are removed, and every stand-in ends with the host.
  await waitFor(
    () =>
      git(repo, "worktree", "list", "--porcelain")
        .split("\n")
        .filter((l) => l.startsWith("worktree ")).length === 1,
    {
      timeout: 20_000,
      label: "the worktrees removed",
    },
  );
  assert.equal(git(repo, "branch", "--list", "lemon/run-*"), "");
  const pids = agents.agentPids();
  assert.equal(pids.length, 2);
  await host.stop();
  await waitFor(() => pids.every((pid) => !alive(pid)), {
    timeout: 10_000,
    label: "the stand-ins ended",
  });
});
