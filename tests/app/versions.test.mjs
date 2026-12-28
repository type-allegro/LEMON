// The versions of files without a hook per tool (docs/desktop.md section 6.4), and what the person
// changes in the project on screen (6.7), with the real host program.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  appHost,
  attachWindow,
  ensureHost,
  git,
  makeRepo,
  storeCall,
  waitFor,
  write,
} from "./support.mjs";

ensureHost();

const FIRST = "alpha one\nbeta two\ngamma three\ndelta four\nepsilon five\nzeta six\n";

/** A called conversation of Claude Code in a repository, and the window that shows its project. */
async function talk(t, conversation) {
  const { root, client, clean } = await appHost(t);
  const window = await attachWindow(t, root);
  const { dir, repo } = makeRepo({ "src/a.txt": FIRST, ".gitignore": "*.log\n" });
  clean.dir(dir);
  const { id: workspace } = await client.rpc("journal.open", { root: repo });
  await window.set({ project: workspace });
  const transcript = join(dir, `${conversation}.jsonl`);
  let count = 0;
  const say = (type, more) => {
    const line = {
      type,
      uuid: `${conversation}-${count++}`,
      sessionId: conversation,
      cwd: repo,
      version: "2.1.358",
      timestamp: new Date().toISOString(),
      ...more,
    };
    appendFileSync(transcript, JSON.stringify(line) + "\n");
  };
  const says = (content, more) =>
    say("assistant", {
      message: {
        id: `msg_${count}`,
        role: "assistant",
        model: "claude-opus-5-6",
        content: [content],
        usage: { input_tokens: 10, output_tokens: 5 },
        ...more,
      },
    });
  const starts = (id, name, input) => {
    says({ type: "tool_use", id, name, input });
    say("call-started", { toolUseId: id, name, input });
  };
  const ends = (id, content, toolUseResult) =>
    say("user", {
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
      toolUseResult,
    });

  // The call: its file, and the row that tells the reader of it.
  const called = Date.now();
  const file = join(root, "calls", "claude-code", `${conversation}.json`);
  mkdirSync(dirname(file), { recursive: true });
  const about = { agent: "claude-code", conversation, cwd: repo, transcript, called, times: 1 };
  writeFileSync(file, JSON.stringify({ v: 1, ...about }));
  say("user", { message: { role: "user", content: "Work on the lists" } });
  storeCall(root, { ...about, workspace });

  const events = async (kind) => {
    const all = await client.rpc("journal.since", { workspace, after: 0, limit: 500 });
    return all.events.filter((event) => event.kind === kind);
  };
  return {
    client,
    repo,
    workspace,
    starts,
    ends,
    events,
    /** An edit as Claude Code does and tells it. */
    edit(id, old, now) {
      const path = join(repo, "src/a.txt");
      const originalFile = readFileSync(path, "utf8");
      const input = { file_path: path, old_string: old, new_string: now };
      starts(id, "Edit", input);
      writeFileSync(path, originalFile.replace(old, now));
      const at = originalFile.split("\n").indexOf(old);
      const structuredPatch = [
        {
          oldStart: at + 1,
          oldLines: 1,
          newStart: at + 1,
          newLines: 1,
          lines: [`-${old}`, `+${now}`],
        },
      ];
      const told = {
        filePath: path,
        oldString: old,
        newString: now,
        originalFile,
        structuredPatch,
      };
      ends(id, "The file has been updated.", told);
    },
    /** The turn is over. */
    done() {
      says({ type: "text", text: "Done." }, { stop_reason: "end_turn" });
      say("system", { subtype: "turn_duration", durationMs: 1000 });
    },
  };
}

test("the first of two edits is undone, and the second stays", async (t) => {
  const { client, repo, workspace, edit, events, done } = await talk(t, "undo-0001");
  const path = join(repo, "src/a.txt");
  edit("toolu_1", "alpha one", "alpha 1");
  await waitFor(async () => (await events("edit")).length === 1, { label: "the first edit" });
  edit("toolu_2", "zeta six", "zeta 6");
  await waitFor(async () => (await events("edit")).length === 2, { label: "the second edit" });
  done();
  const [first, second] = await events("edit");
  assert.deepEqual(
    [first, second].map((event) => event.summary),
    ["Edited src/a.txt (+1 -1)", "Edited src/a.txt (+1 -1)"],
  );
  await waitFor(
    async () => {
      const { sessions } = await client.rpc("journal.sessions", { workspace, limit: 5 });
      return sessions[0].state !== "running";
    },
    { label: "the end of the turn" },
  );
  const target = { kind: "edit", event: first.id };
  const preview = await client.rpc("revert.preview", { workspace, target });
  assert.equal(preview.ok, true, JSON.stringify(preview.refusal));
  assert.equal(readFileSync(path, "utf8"), FIRST.replace("one", "1").replace("six", "6"));
  await client.rpc("revert.apply", {
    workspace,
    preview: preview.id,
    digest: preview.digest,
    retire: [],
    change: "chg-app-versions-0001",
  });
  assert.equal(readFileSync(path, "utf8"), FIRST.replace("six", "6"));
});

test("the files a command changed are there within 3.5 s after it ended", async (t) => {
  const { repo, starts, ends, events } = await talk(t, "command-0001");
  const took = [];
  for (let n = 1; n <= 3; n++) {
    starts(`toolu_${n}`, "Bash", { command: `make lists-${n}` });
    await delay(300);
    write(repo, "src/a.txt", FIRST + `eta ${n}\n`);
    write(repo, `src/new-${n}.txt`, "one\n");
    ends(`toolu_${n}`, "ok", { stdout: "ok", stderr: "", interrupted: false });
    const ended = performance.now();
    await waitFor(async () => (await events("edit")).length === 2 * n, {
      interval: 20,
      label: `the files of command ${n}`,
    });
    took.push(performance.now() - ended);
  }
  t.diagnostic(`from the end to the files: ${took.map((ms) => ms.toFixed(0)).join(", ")} ms`);
  assert.ok(Math.max(...took) < 3500, `${took}`);
  const edits = await events("edit");
  assert.deepEqual([...new Set(edits.map((event) => event.actor))], ["claude-code"]);
});

test("what the person changes and commits in the project on screen is told once", async (t) => {
  const { repo, events, done } = await talk(t, "person-0001");
  done();
  // The first look takes in what is there.
  await delay(3000);
  write(repo, "src/a.txt", FIRST.replace("two", "2"));
  await waitFor(async () => (await events("edit")).length === 1, { label: "the change" });
  const [saved] = await events("edit");
  assert.equal(saved.actor, "person");
  assert.equal(saved.summary, "Saved src/a.txt (+1 -1)");
  assert.equal(saved.confidence.reason.code, "confidence.likely.person");
  git(repo, "commit", "-aqm", "Two is a number");
  await waitFor(async () => (await events("commit")).length === 1, { label: "the commit" });
  assert.match((await events("commit"))[0].summary, /Two is a number/);
  await delay(3000);
  assert.equal((await events("edit")).length, 1);
  assert.equal((await events("commit")).length, 1);
});
