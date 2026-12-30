// Folders that stand in the way of an approval (docs/extension.md section 14.5, docs/inside.md section
// 10) with the real host of a window and the stand-in agents. What happens when a move fails, or when the
// host ends between two steps, is in `host/tests/coderun/aside.rs`.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { FILES, start } from "./rest.mjs";
import { ensureHost } from "./support.mjs";

ensureHost();

const PART = ["src/dates.txt", "src/list.txt"];

/** A result with two folders in its way, as a program leaves them: one holds a folder, one nothing. */
async function blocked(t) {
  const at = await start(t);
  mkdirSync(at.path("dist/app.js/cache"), { recursive: true });
  mkdirSync(at.path("dist/app.js.moved"));
  mkdirSync(at.path("src/dates.txt"));
  /** Presses the button of a preview made now. `at.sent` is what went out last. */
  at.press = async (run, more, command = "press") => {
    const { digest } = await at.client.rpc("coderun.preview", { run, files: more.files });
    at.sent = { run, digest, command, ...more };
    return at.client.rpc("coderun.approve", at.sent);
  };
  return at;
}

test("a press with aside moves the folders in the way and applies the result once", async (t) => {
  const at = await blocked(t);
  const { client, run } = at;
  const refusal =
    /Folders stand where this task writes files: dist\/app\.js\/cache\/, src\/dates\.txt\/\. /;
  await assert.rejects(at.press(run.id, {}, "without"), refusal);
  assert.equal((await at.show(run.id)).state, "verified");
  assert.equal(readFileSync(at.path("src/list.txt"), "utf8"), "one\ntwo\n");

  const answer = await at.press(run.id, { aside: true });
  const moved = [
    { from: "dist/app.js", to: "dist/app.js.moved-2" },
    { from: "src/dates.txt", to: "src/dates.txt.moved" },
  ];
  assert.deepEqual([answer.files, answer.moved], [FILES, moved]);
  at.holds(run.merge.commit);
  assert.deepEqual(readdirSync(at.path("dist/app.js.moved-2")), ["cache"]);
  assert.deepEqual(readdirSync(at.path("dist/app.js.moved")), []);
  assert.deepEqual(readdirSync(at.path("src/dates.txt.moved")), []);

  const { events } = await client.rpc("coderun.events", { run: run.id, after: 0, limit: 1000 });
  assert.deepEqual(events.find(({ kind }) => kind === "run.approved").body.moved, moved);
  // The same press is answered again, and the folders stay where they are.
  assert.deepEqual(await client.rpc("coderun.approve", at.sent), answer);
  assert.ok(!existsSync(at.path("dist/app.js.moved-3")));
});

test("a part moves what stands in its way, and the rest what stands in its own", async (t) => {
  const at = await blocked(t);
  const { moved } = await at.press(at.run.id, { files: PART, aside: true });
  assert.deepEqual(moved, [{ from: "src/dates.txt", to: "src/dates.txt.moved" }]);
  assert.deepEqual(readdirSync(at.path("dist/app.js")), ["cache"]);

  const rest = await at.restOf(at.run.id);
  await at.reached(rest, "verified");
  const answer = await at.press(rest, { aside: true }, "press-rest");
  assert.deepEqual(answer.moved, [{ from: "dist/app.js", to: "dist/app.js.moved-2" }]);
  at.holds(at.run.merge.commit);
});

test("a result with nothing in its way moves nothing and says nothing of it", async (t) => {
  const at = await start(t);
  const { digest } = await at.client.rpc("coderun.preview", { run: at.run.id });
  const answer = await at.client.rpc("coderun.approve", {
    ...{ run: at.run.id, digest, command: "press", aside: true },
  });
  assert.ok(!("moved" in answer));
  at.holds(at.run.merge.commit);
});

test("a file of the person in the way is not moved", async (t) => {
  const at = await blocked(t);
  writeFileSync(at.path("dist/app.bin"), "mine\n");
  await assert.rejects(at.press(at.run.id, { aside: true }), /Your folder changed since/);
  assert.equal(readFileSync(at.path("dist/app.bin"), "utf8"), "mine\n");
  assert.deepEqual(readdirSync(at.path("dist/app.js")), ["cache"]);
  assert.ok(!existsSync(at.path("dist/app.js.moved-2")));
});
