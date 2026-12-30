// What a partial approval leaves out (docs/inside.md section 5, docs/extension.md section 14.5) with the
// real host of a window and the stand-in agents: it waits as a result of its own, is applied later or
// discarded, and nothing else takes it away.
import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { FILES, start } from "./rest.mjs";
import { appHost, ensureHost, waitFor } from "./support.mjs";

ensureHost();

const PART = ["src/dates.txt", "src/list.txt"];
const LEFT = ["dist/app.bin", "dist/app.js"];
const paths = (request) => request.detail.files.map(({ path }) => path);
const CHANGED = /Your folder changed since this task started: .+ Recheck to rebuild the task/;

test("what a part leaves out waits with its files, and with it the folder has the whole result", async (t) => {
  const at = await start(t);
  const { client, project, run } = at;
  const { rest, run: applied } = await at.apply(run.id, PART);
  assert.deepEqual(rest, LEFT);
  const { events } = await client.rpc("coderun.events", { run: run.id, after: 0, limit: 1000 });
  assert.equal(
    events.find(({ kind }) => kind === "run.approved").body.text.text,
    "Applied 2 files to main, once. 2 files wait: dist/app.bin, dist/app.js.",
  );

  const next = await at.restOf(run.id);
  assert.equal(applied.successor, next);
  const request = await at.request(next);
  assert.deepEqual(request.detail.rest, { of: run.id, applied: PART, files: LEFT });
  assert.deepEqual(paths(request), LEFT);
  assert.deepEqual([request.title.text, request.can], ["Apply: Import dates", ["allow", "later"]]);
  assert.deepEqual((await at.show(next)).rest, request.detail.rest);
  const state = await client.rpc("app.state", { project });
  assert.equal(state.running, 0, "it only waits to be applied");
  assert.deepEqual(new Set(state.calls.map((call) => call.run)), new Set([next]));
  assert.ok(LEFT.every((name) => !at.has(name)));

  await at.apply(next);
  at.holds(run.merge.commit);
  assert.equal(at.agents.agentPids().length, at.began, "no agent ran for it");
  assert.equal((await at.show(next)).successor, null);
});

test("an approval of the whole result leaves no rest", async (t) => {
  const at = await start(t);
  const { rest } = await at.apply(at.run.id, FILES);
  assert.deepEqual(rest, []);
  assert.equal((await at.show(at.run.id)).successor, null);
  assert.equal((await at.runs()).length, 1);
  at.holds(at.run.merge.commit);
});

test("a folder that changed refuses the rest until it is checked again", async (t) => {
  const at = await start(t, { verify: "git --version" });
  await at.apply(at.run.id, PART);
  const rest = await at.restOf(at.run.id);
  await at.reached(rest, "verified");
  writeFileSync(at.path("notes.md"), "# Notes\n\nMine.\n");
  await assert.rejects(at.apply(rest, undefined, "early"), CHANGED);
  assert.ok(!at.has("dist/app.js"));
  await at.request(rest, ({ detail }) => detail.blocked !== null);

  const { id: next } = await at.client.rpc("coderun.recheck", { run: rest, command: "again" });
  await at.reached(next, "verified");
  const { detail } = await at.request(next);
  assert.deepEqual(detail.rest, { of: at.run.id, applied: PART, files: LEFT });
  await at.apply(next);
  assert.ok(LEFT.every(at.has));
  assert.equal(at.agents.agentPids().length, at.began, "no agent ran for it");
});

test("a rest that is discarded is gone, and what was applied stays", async (t) => {
  const at = await start(t);
  await at.apply(at.run.id, PART);
  const rest = await at.restOf(at.run.id);
  await at.reached(rest, "verified");
  await at.client.rpc("coderun.reject", { run: rest, command: "discard" });
  assert.equal((await at.show(rest)).state, "rejected");
  await waitFor(() => at.copies().length === 0, { label: "the end of every copy" });
  assert.equal((await at.show(at.run.id)).state, "approved");
  assert.ok(PART.every(at.has));
  assert.ok(!LEFT.some(at.has));
});

test("the same command twice makes one rest", async (t) => {
  const at = await start(t);
  const { client, run } = at;
  const { digest } = await client.rpc("coderun.preview", { run: run.id, files: PART });
  const press = { run: run.id, files: PART, digest, command: "press" };
  const answers = await Promise.all([1, 2, 3].map(() => client.rpc("coderun.approve", press)));
  assert.deepEqual(answers[1], answers[0]);
  assert.deepEqual(answers[2], answers[0]);
  assert.equal((await at.runs()).length, 2);
});

test("a part of the rest is applied, and its rest waits", async (t) => {
  const at = await start(t);
  await at.apply(at.run.id, PART);
  const rest = await at.restOf(at.run.id);
  await at.reached(rest, "verified");
  await at.apply(rest, ["dist/app.bin"]);
  const last = await at.restOf(rest);
  const { detail } = await at.request(last);
  assert.deepEqual(detail.rest, {
    ...{ of: rest, applied: ["dist/app.bin", ...PART], files: ["dist/app.js"] },
  });
  await at.apply(last);
  at.holds(at.run.merge.commit);
});

test("an undo of the part leaves the rest, which is checked again", async (t) => {
  const at = await start(t);
  const { client, project, run } = at;
  await at.apply(run.id, PART);
  const rest = await at.restOf(run.id);
  await at.reached(rest, "verified");
  const target = { kind: "run", run: run.id };
  const undo = await client.rpc("revert.preview", { workspace: project, target });
  assert.equal(undo.ok, true, JSON.stringify(undo.refusal));
  await client.rpc("revert.apply", {
    ...{ workspace: project, preview: undo.id, digest: undo.digest, retire: [], change: "undo" },
  });
  assert.ok(!at.has("src/dates.txt"));
  const { detail } = await at.request(rest, (request) => request.detail.blocked !== null);
  assert.deepEqual(detail.rest.files, LEFT);
  await assert.rejects(at.apply(rest, undefined, "early"), CHANGED);
  const { id: next } = await client.rpc("coderun.recheck", { run: rest, command: "again" });
  await at.reached(next, "verified");
  await at.apply(next);
  assert.ok(LEFT.every(at.has));
  assert.ok(!at.has("src/dates.txt"), "what was undone stays undone");
});

test("the next host has the rest of one that was ended after the apply", async (t) => {
  for (const verify of ["", "git --version"]) {
    const at = await start(t, { verify });
    await at.apply(at.run.id, PART);
    const rest = await at.restOf(at.run.id);
    const over = once(at.process, "exit");
    at.process.kill("SIGKILL");
    await over;
    const { client } = await appHost(t, { root: at.root, env: at.env });
    Object.assign(at, { client });
    // Opening LEMON runs no command: the checks wait for the person.
    if (verify) await client.rpc("coderun.resume", { run: rest, command: "go-on" });
    await at.reached(rest, "verified");
    const { detail } = await at.request(rest);
    assert.deepEqual(detail.rest, { of: at.run.id, applied: PART, files: LEFT });
    await at.apply(rest);
    at.holds(at.run.merge.commit);
  }
});

test("neither a stop of all work nor the end of the window takes the rest away", async (t) => {
  const at = await start(t);
  await at.apply(at.run.id, PART);
  await at.client.rpc("app.stop", { change: "stop" });
  const rest = await at.restOf(at.run.id);
  await at.reached(rest, "verified");
  const gone = once(at.process, "exit");
  await at.window.close();
  await at.client.close();
  await gone;
  const { client } = await appHost(t, { root: at.root, env: at.env });
  Object.assign(at, { client });
  // The host clears the copies of ended Runs every 2 s.
  await delay(3_000);
  assert.equal((await at.show(rest)).state, "verified");
  await at.apply(rest);
  at.holds(at.run.merge.commit);
});
