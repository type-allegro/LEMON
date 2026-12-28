// An undo that is cut off (docs/desktop.md section 12.8, docs/extension.md section 13.5): the real host
// is killed after one write after the other. At the next start every file has all of its old or all of
// its new content, the whole undo is there or nothing of it, and the records say which. Applying the
// result of a copy has the same in host/tests/coderun/stopped.rs. Synthetic data only.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setImmediate as turn, setTimeout as delay } from "node:timers/promises";
import { patientlySync } from "../../desktop/files.ts";
import { CLAUDE, claude, isFollowed, projectOf, world } from "./play.mjs";
import { cleanup, ensureHost, git, waitFor } from "./support.mjs";
import { ends, hostOf } from "./system.mjs";

ensureHost();

const EACH = 20;
const names = (folder) =>
  Array.from({ length: EACH }, (_, n) => `${folder}/f${String(n).padStart(2, "0")}.txt`);
/** Long enough to be written in more than one piece by whoever writes it in place. */
const text = (word) => `${word}\n`.repeat(4000);

test("what an undo writes is LEMON's, however long it takes", async (t) => {
  const at = await world(cleanup(t));
  const files = Array.from({ length: 400 }, (_, n) => `many/f${n}.txt`);
  mkdirSync(join(at.repo, "many"));
  for (const file of files) writeFileSync(join(at.repo, file), "old\n");
  git(at.repo, "add", "-A");
  git(at.repo, "commit", "-q", "-m", "Many files");
  const one = claude(at, CLAUDE);
  await one.starts("startup");
  await one.calls("Change many files");
  at.project = await projectOf(at);
  await at.window.ask("shows", { project: at.project });
  await isFollowed(at);
  await one.command(
    "node tools/many.mjs",
    `const { writeFileSync } = require("node:fs");
     for (const file of ${JSON.stringify(files)}) writeFileSync(file, "new\\n");`,
  );
  const shown = async () =>
    (await at.call("app.changes", { project: at.project, since: at.began })).sets.find(
      (set) => set.files.length === files.length,
    );
  const set = await waitFor(shown, { timeout: 30_000, label: "what the command changed" });
  const preview = async (target) => {
    const plan = await at.call("revert.preview", { workspace: at.project, target });
    assert.equal(plan.ok, true, JSON.stringify(plan.refusal));
    return plan;
  };
  let target = {
    kind: "files",
    scope: { task: set.task, since: at.began },
    files: set.files.map(({ path }) => ({ path, tree: "" })),
  };
  const took = [];
  // There and back: the host looks at the project every two seconds, and one of these looks comes
  // while an undo that needs that long still writes.
  for (let round = 0; round < 6; round += 1) {
    const { id, digest, files: all } = await preview(target);
    assert.equal(all.length, files.length, `undo ${round} takes back all of the one before`);
    const change = `undo-many-${round}`;
    const params = { workspace: at.project, preview: id, digest, retire: [], change };
    const from = performance.now();
    const { episode } = await at.window.ask("asks", { method: "revert.apply", params });
    took.push(Math.round(performance.now() - from));
    target = { kind: "episode", episode };
  }
  t.diagnostic(`the undos took ${took.join(", ")} ms`);
  assert.equal((await preview(target)).files.length, files.length, "all of the last one");
});

test("an undo that is cut off after any of its writes is there whole or not at all", async (t) => {
  const at = await world(cleanup(t));
  const [changed, gone, made] = ["changed", "gone", "made"].map(names);
  for (const file of [...changed, ...gone]) {
    mkdirSync(dirname(join(at.repo, file)), { recursive: true });
    writeFileSync(join(at.repo, file), text("old"));
  }
  git(at.repo, "add", "-A");
  git(at.repo, "commit", "-q", "-m", "Forty files");
  /** Null when there is none. The host writes meanwhile, and Windows opens no file that is going. */
  const read = (file) => {
    try {
      return patientlySync(() => readFileSync(join(at.repo, file), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  };

  const one = claude(at, CLAUDE);
  await one.starts("startup");
  await one.calls("Change sixty files");
  at.project = await projectOf(at);
  await at.window.ask("shows", { project: at.project });
  // Only a listing of the folder from before the command says that it made a file (extension 4.8).
  await isFollowed(at);
  await one.command(
    "node tools/sixty.mjs",
    `const { mkdirSync, rmSync, writeFileSync } = require("node:fs");
     const text = "new\\n".repeat(4000);
     mkdirSync("made");
     for (const file of ${JSON.stringify([...changed, ...made])}) writeFileSync(file, text);
     for (const file of ${JSON.stringify(gone)}) rmSync(file);`,
  );
  const shown = () => at.call("app.changes", { project: at.project, since: at.began });
  const all = async () => (await shown()).sets.find(({ files }) => files.length === 3 * EACH);
  const set = await waitFor(all, { timeout: 20_000, label: "what the command changed" });

  const rows = (sql, ...params) => {
    const db = new DatabaseSync(join(at.root, "journal.sqlite"), { readOnly: true });
    try {
      return db.prepare(sql).all(...params);
    } finally {
      db.close();
    }
  };
  const records = () => {
    const folder = join(at.root, "revert");
    return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".json")) : [];
  };
  /** The window's request, null when the host went before it answered. */
  const sends = async (params) => {
    try {
      return await at.window.ask("asks", { method: "revert.apply", params });
    } catch (error) {
      if (/^Preview again/.test(error.message)) return "nothing";
      return null;
    }
  };

  let target = {
    kind: "files",
    scope: { task: set.task, since: at.began },
    files: set.files.map(({ path }) => ({ path, tree: "" })),
  };
  const seen = { nothing: 0, half: 0, whole: 0 };
  // The record of the intent, then one file after the other, then the end of the record.
  const last = 3 * EACH - 1;
  const moments = ["sent", "record", 0, 1, 2, 9, EACH - 1, EACH, 30, 41, 50, last - 1, last, "end"];
  for (const [round, moment] of moments.entries()) {
    const about = `killed at ${moment}`;
    const preview = await at.call("revert.preview", { workspace: at.project, target });
    assert.equal(preview.ok, true, `${about}: ${JSON.stringify(preview.refusal)}`);
    assert.equal(preview.files.length, 3 * EACH, about);
    // Removals come first.
    const order = [
      ...preview.files.filter(({ action }) => action === "delete"),
      ...preview.files.filter(({ action }) => action !== "delete"),
    ].map(({ path, action, result }) => ({
      path,
      old: read(path),
      next: action === "delete" ? null : result.text,
    }));
    const params = {
      workspace: at.project,
      preview: preview.id,
      digest: preview.digest,
      retire: [],
      change: `undo-${round}`,
    };
    const host = await hostOf(at.root);
    const first = sends(params);
    const isThere = {
      sent: () => true,
      record: () => records().length > 0,
      end: () => read(order[last].path) === order[last].next && records().length === 0,
    };
    const reached = isThere[moment] ?? (() => read(order[moment].path) === order[moment].next);
    const end = Date.now() + 20_000;
    while (!reached()) {
      assert.ok(Date.now() < end, `${about}: it never came so far`);
      await turn();
    }
    assert.ok(await ends(host), `${about}: it was there`);
    await first;
    const done = order.filter(({ path, next }) => read(path) === next).length;
    for (const { path, old, next } of order)
      assert.ok([old, next].includes(read(path)), `${about}: ${path} holds a part`);
    seen[done === 0 ? "nothing" : done === order.length ? "whole" : "half"] += 1;

    // The fifth host that ends within a minute is the last the window starts by itself: the person
    // presses "Start again" (docs/desktop.md section 16.2).
    let answer = null;
    const again = async () => {
      await at.window.ask("again").catch(() => {});
      return (answer = await sends(params)) !== null;
    };
    await waitFor(again, { label: "an answer" });
    const kept = rows("SELECT result FROM reverts WHERE change=?", params.change);
    const told = rows("SELECT detail FROM events WHERE kind='revert'").filter(
      ({ detail }) => JSON.parse(detail).revert === answer.revert,
    );
    assert.deepEqual(records(), [], about);
    if (answer === "nothing") {
      assert.equal(done, 0, about);
      assert.deepEqual([kept.length, told.length], [0, 0], about);
      for (const { path, old } of order) assert.equal(read(path), old, `${about}: ${path}`);
      continue;
    }
    assert.deepEqual([kept.length, told.length], [1, 1], about);
    assert.equal(answer.partial, undefined, about);
    assert.deepEqual(answer.files.toSorted(), order.map(({ path }) => path).toSorted(), about);
    for (const { path, next } of order) assert.equal(read(path), next, `${about}: ${path}`);
    // Sent once more it is the same answer, and the next round takes this undo back.
    assert.deepEqual(await sends(params), answer, about);
    target = { kind: "episode", episode: answer.episode };
  }
  t.diagnostic(`kills of the host: ${moments.length}, files after them: ${JSON.stringify(seen)}`);
  assert.ok(seen.half >= 5, `cut off half way only ${seen.half} times`);
});
