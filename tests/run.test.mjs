import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { serve, scratch } from "./host.mjs";

// The real binary runs every local worker as a stand-in child process of its own. A test sets how
// long each stand-in waits before it replies with LEMON_STAND_IN_HOLD_MS, which only the host
// process reads. No test names a provider other than local, so nothing outside is called.

const RUN_METHODS = [
  "run.approve",
  "run.artifact",
  "run.assign",
  "run.cancel",
  "run.events",
  "run.list",
  "run.packet",
  "run.pause",
  "run.recheck",
  "run.reject",
  "run.resume",
  "run.retry",
  "run.show",
  "run.start",
];

// tests/host.mjs rejects with the message only. These tests also need the error kind.
function attach(server) {
  const waiting = new Map();
  const child = server.client.child;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    const call = waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    clearTimeout(call.timer);
    if (message.error) {
      const error = new Error(message.error.message);
      error.kind = message.error.data?.kind;
      call.reject(error);
    } else {
      call.resolve(message.result);
    }
  });
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error("RPC timeout " + method));
      }, 30000);
      waiting.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, protocol: 1, method, params }) + "\n");
    });
}

const holdEnv = (ms) => ({ LEMON_STAND_IN_HOLD_MS: String(ms) });

async function open(root, hold) {
  const server = await serve(root, undefined, holdEnv(hold));
  server.call = attach(server);
  return server;
}

async function withHost(t, hold, body) {
  const root = scratch("run");
  let server = await open(root, hold);
  const host = {
    root,
    get call() {
      return server.call;
    },
    get pid() {
      return server.process.pid;
    },
    async restart(nextHold = hold) {
      await server.stop();
      server = await open(root, nextHold);
    },
    /** Ends the host process at once, as a crash or a power cut would. Nothing is flushed. */
    async kill(nextHold = hold) {
      const gone = once(server.process, "exit");
      server.process.kill("SIGKILL");
      await gone;
      await server.client.close();
      server = await open(root, nextHold);
    },
  };
  t.after(async () => {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  });
  return body(host);
}

async function refused(promise, kind) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.kind, kind, error.message);
    assert.match(error.message, /^[A-Z].*[.]$/s);
    return true;
  });
}

const BUDGET = 256 * 1024;
const local = { provider: "local", model: null };

async function previews(host, project, focus, proposal) {
  const preview = (role) =>
    host.call("context.preview", {
      project,
      focus,
      role,
      provider: "local",
      proposal,
      excluded: [],
      budget: BUDGET,
    });
  return {
    implementation: await preview("implementation"),
    regression: await preview("regression"),
  };
}

async function prepare(host) {
  const created = await host.call("project.create", { template: "frame-lab", name: "", goal: "" });
  const project = created.blueprint.id;
  const focus = created.blueprint.nodes.find((n) => n.kind === "resolver").id;
  const { proposal } = await host.call("project.propose", { project, focus });
  const packets = await previews(host, project, focus, proposal);
  const start = {
    project,
    command: "start-" + randomUUID(),
    base: created.blueprint.revision,
    proposal,
    implementation: local,
    regression: local,
    excluded: [],
    budget: BUDGET,
    expect: {
      implementation: packets.implementation.sha256,
      regression: packets.regression.sha256,
    },
  };
  return { created, project, focus, proposal, previews: packets, start };
}

async function until(host, project, run, done, what) {
  let view;
  for (let i = 0; i < 800; i++) {
    view = await host.call("run.show", { project, run });
    if (done(view)) return view;
    await delay(25);
  }
  throw new Error("the run did not reach: " + what + " (" + view.run.state + ")");
}
const busy = (a) => ["queued", "running", "stopping"].includes(a.state);
const settled = (host, project, run) =>
  until(host, project, run, (v) => !v.run.active && !v.attempts.some(busy), "settled");
const workersRunning = (host, project, run) =>
  until(
    host,
    project,
    run,
    (v) => v.attempts.filter((a) => a.state === "running" && a.pid).length === 2,
    "two running workers",
  );

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
async function gone(pids) {
  for (let i = 0; i < 400; i++) {
    if (!pids.some(alive)) return;
    await delay(25);
  }
  throw new Error("a worker process is still alive: " + pids.filter(alive).join(", "));
}

async function events(host, project, run) {
  const all = await host.call("run.events", { project, run, after: 0, limit: 1000 });
  assert.equal(all.more, false);
  all.events.forEach((e, i) => assert.equal(e.seq, i + 1, "event numbers have no gap"));
  return all;
}
const idle = { activeRuns: 0, links: [] };
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

test("hello lists every run method, sorted, and each refuses unknown params", async (t) => {
  await withHost(t, 0, async (host) => {
    const hello = await host.call("hello");
    assert.deepEqual(hello.methods, [...hello.methods].sort());
    for (const name of RUN_METHODS) {
      assert.ok(hello.methods.includes(name), name);
      await refused(host.call(name, { nonsense: true }), "invalid");
    }
    assert.deepEqual(await host.call("host.status"), idle);
  });
});

test("two worker processes overlap, the joined result is verified, and one approval applies once", async (t) => {
  await withHost(t, 400, async (host) => {
    const { project, focus, proposal, previews: packets, start } = await prepare(host);
    const before = await host.call("project.open", { project, focus });
    assert.ok(
      before.evaluation.checks.some((c) => !c.passed),
      "a check fails before the run",
    );

    const started = await host.call("run.start", start);
    assert.equal(started.run.project, project);
    assert.equal(started.run.baseRevision, before.blueprint.revision);
    assert.deepEqual(started.run.proposal, proposal);
    assert.deepEqual(
      started.tasks.map((x) => x.role),
      ["implementation", "regression", "verification"],
    );
    assert.equal(started.attempts.length, 2);
    const run = started.run.id;
    assert.equal((await host.call("host.status")).activeRuns, 1);

    const view = await settled(host, project, run);
    assert.deepEqual(
      [view.run.state, view.run.passed, view.run.stale, view.run.active, view.run.block],
      ["verified", true, false, false, null],
    );
    assert.deepEqual(await host.call("host.status"), idle);

    // Two processes of their own, at the same time.
    const [implementation, regression, verification] = view.attempts;
    assert.deepEqual(
      view.attempts.map((a) => [a.role, a.number, a.state]),
      [
        ["implementation", 1, "succeeded"],
        ["regression", 1, "succeeded"],
        ["verification", 1, "succeeded"],
      ],
    );
    for (const worker of [implementation, regression]) {
      assert.equal(worker.provider, "local");
      assert.equal(worker.exitCode, 0);
      assert.ok(Number.isInteger(worker.pid) && worker.pid > 0);
      assert.notEqual(worker.pid, host.pid, "a worker is not the host process");
      assert.ok(worker.endedAt - worker.startedAt >= 300, "the worker held for its time");
    }
    assert.notEqual(implementation.pid, regression.pid);
    assert.ok(
      Math.max(implementation.startedAt, regression.startedAt) <
        Math.min(implementation.endedAt, regression.endedAt),
      "the two workers ran at the same time",
    );
    await gone([implementation.pid, regression.pid]);

    // The events tell the same story in order: both started before either ended, the join came
    // after both results, and verification came after the join.
    const all = await events(host, project, run);
    assert.equal(all.last, all.events.length);
    assert.equal(all.last, view.run.lastSeq);
    const kinds = all.events.map((e) => e.event.kind);
    assert.deepEqual(kinds.slice(0, 3), ["run.created", "attempt.queued", "attempt.queued"]);
    const at = (kind, attempt) =>
      all.events.findIndex(
        (e) => e.event.kind === kind && (!attempt || e.event.attempt === attempt),
      );
    const workerIds = [implementation.id, regression.id];
    const startedAt = workerIds.map((id) => at("attempt.started", id));
    const endedAt = workerIds.map((id) => at("attempt.ended", id));
    assert.ok(Math.min(...startedAt) > 0 && Math.max(...startedAt) < Math.min(...endedAt));
    assert.ok(at("join.recorded") > Math.max(...endedAt));
    assert.ok(at("verification.recorded") > at("join.recorded"));
    for (const id of workerIds) {
      const ended = all.events[at("attempt.ended", id)].event;
      const row = view.attempts.find((a) => a.id === id);
      assert.deepEqual(
        [ended.pid, ended.startedAt, ended.endedAt],
        [row.pid, row.startedAt, row.endedAt],
      );
    }
    assert.equal(kinds.filter((k) => k === "result.stored").length, 2);

    // The join took both results, and verification ran every case on the joined candidate.
    assert.equal(view.join.accepted, true);
    assert.deepEqual(view.join.problems, []);
    assert.deepEqual(
      [view.join.implementation, view.join.regression],
      [implementation.id, regression.id],
    );
    assert.equal(view.verification.join, view.join.id);
    assert.equal(view.verification.attempt, verification.id);
    assert.equal(view.verification.passed, true);
    assert.equal(view.verification.checks.length, before.blueprint.cases.length);
    assert.ok(view.verification.checks.every((c) => c.passed));

    // Verified is not applied: the project is exactly as it was.
    const waiting = await host.call("project.open", { project, focus });
    assert.equal(waiting.blueprint.revision, before.blueprint.revision);
    assert.equal(waiting.fingerprint, before.fingerprint);
    assert.deepEqual(waiting.blueprint, before.blueprint);
    assert.deepEqual((await host.call("project.history", { project, limit: 10 })).changes, []);

    // run.list
    const listed = await host.call("run.list", { project });
    assert.deepEqual(
      listed.runs.map((r) => r.id),
      [run],
    );
    assert.equal(listed.runs[0].state, "verified");
    await refused(host.call("run.list", { project, limit: 0 }), "invalid");
    await refused(host.call("run.list", { project, limit: 501 }), "invalid");
    assert.equal((await host.call("run.list", { project, limit: 1 })).runs.length, 1);

    // run.events: paging with after, limit, more and last.
    const first = await host.call("run.events", { project, run, after: 0, limit: 2 });
    assert.deepEqual(
      first.events.map((e) => e.seq),
      [1, 2],
    );
    assert.equal(first.more, true);
    assert.equal(first.last, all.last);
    const paged = [...first.events];
    let cursor = 2;
    for (;;) {
      const page = await host.call("run.events", { project, run, after: cursor, limit: 3 });
      paged.push(...page.events);
      cursor = page.events.at(-1).seq;
      if (!page.more) break;
    }
    assert.deepEqual(paged, all.events);
    const tail = await host.call("run.events", { project, run, after: all.last });
    assert.deepEqual(tail, { events: [], last: all.last, more: false });
    await refused(host.call("run.events", { project, run, after: 0, limit: 0 }), "invalid");
    await refused(host.call("run.events", { project, run, after: 0, limit: 1001 }), "invalid");
    assert.deepEqual(
      await host.call("run.events", { project, run, after: 0, limit: 1000 }),
      all,
      "polls repeat",
    );

    // run.packet: each worker got exactly what was previewed.
    const frozen = await host.call("run.packet", {
      project,
      run,
      task: "implementation",
      attempt: implementation.id,
    });
    assert.equal(frozen.frozen, true);
    assert.equal(frozen.attempt, implementation.id);
    assert.deepEqual(frozen.packet, packets.implementation);
    assert.equal(implementation.packetSha256, packets.implementation.sha256);
    const frozenRegression = await host.call("run.packet", {
      project,
      run,
      task: "regression",
      attempt: regression.id,
    });
    assert.deepEqual(frozenRegression.packet, packets.regression);
    const other = await host.call("run.packet", {
      project,
      run,
      task: "implementation",
      provider: "claude",
    });
    assert.equal(other.frozen, false);
    assert.equal(other.attempt, null);
    assert.equal(JSON.parse(other.packet.body).provider, "claude");
    await refused(host.call("run.packet", { project, run, task: "verification" }), "invalid");
    await refused(
      host.call("run.packet", { project, run, task: "regression", attempt: implementation.id }),
      "invalid",
    );
    await refused(
      host.call("run.packet", { project, run, task: "regression", attempt: "att-none" }),
      "not_found",
    );

    // run.artifact: the stored text of each file a worker produced.
    for (const worker of [implementation, regression]) {
      assert.ok(worker.result.artifacts.length > 0);
      for (const artifact of worker.result.artifacts) {
        const got = await host.call("run.artifact", {
          project,
          run,
          attempt: worker.id,
          path: artifact.path,
        });
        assert.deepEqual(got.artifact, artifact);
        assert.equal(Buffer.byteLength(got.text), artifact.bytes);
        assert.equal(sha256(got.text), artifact.sha256);
      }
    }
    await refused(
      host.call("run.artifact", {
        project,
        run,
        attempt: implementation.id,
        path: "../" + implementation.result.artifacts[0].path,
      }),
      "not_found",
    );

    // Refusals change nothing.
    await refused(host.call("run.show", { project, run: "run-none" }), "not_found");
    await refused(host.call("run.show", { project: "missing", run }), "not_found");
    await refused(host.call("run.show", { project, run: "bad run" }), "invalid");
    await refused(host.call("run.resume", { project, run, command: "r-0" }), "invalid");
    await refused(
      host.call("run.retry", {
        project,
        run,
        command: "t-1",
        task: "implementation",
        expect: packets.implementation.sha256,
      }),
      "invalid",
    );
    await refused(host.call("run.start", { ...start, command: "stale-1", base: 0 }), "stale");
    await refused(
      host.call("run.start", {
        ...start,
        command: "stale-2",
        expect: { ...start.expect, regression: "0".repeat(64) },
      }),
      "stale",
    );
    await refused(
      host.call("run.start", {
        ...start,
        command: "model-1",
        implementation: { provider: "local", model: "x" },
      }),
      "unsupported",
    );
    await refused(
      host.call("run.start", {
        ...start,
        command: "model-2",
        implementation: { provider: "claude", model: "bad model" },
      }),
      "invalid",
    );
    assert.equal(
      (await host.call("run.list", { project })).runs.length,
      1,
      "refusals store nothing",
    );
    assert.deepEqual(await events(host, project, run), all, "refusals append no event");

    // One approval applies the candidate once, however often it is asked.
    const approved = await host.call("run.approve", { project, run, command: "approve-1" });
    assert.equal(approved.run.state, "approved");
    assert.equal(approved.change.revision, before.blueprint.revision + 1);
    assert.equal(approved.change.via, "run");
    assert.equal(approved.change.before, before.fingerprint);
    assert.equal(approved.change.touched.length, 1);
    assert.deepEqual(
      await host.call("run.approve", { project, run, command: "approve-2" }),
      approved,
    );
    assert.deepEqual(
      await host.call("run.approve", { project, run, command: "approve-1" }),
      approved,
    );
    const after = await host.call("project.open", { project, focus });
    assert.equal(after.blueprint.revision, before.blueprint.revision + 1);
    assert.equal(after.fingerprint, approved.change.after);
    assert.ok(after.evaluation.checks.every((c) => c.passed));
    assert.deepEqual(after.evaluation.checks, view.verification.checks);
    assert.deepEqual(
      (await host.call("project.history", { project, limit: 10 })).changes.map((c) => c.id),
      [approved.change.id],
    );
    // The approved value is a confirmed decision. Every record that was there keeps its kind,
    // origin, value and reason: a passing check promotes nothing.
    const record = (id) => after.blueprint.records.find((r) => r.id === id);
    for (const old of before.blueprint.records) assert.deepEqual(record(old.id), old);
    const added = after.blueprint.records.filter(
      (r) => !before.blueprint.records.some((old) => old.id === r.id),
    );
    assert.equal(added.length, 1);
    assert.deepEqual(
      [added[0].node, added[0].field, added[0].value, added[0].kind],
      [proposal.node, proposal.field, proposal.value, "decision"],
    );
    assert.deepEqual(approved.change.touched, [added[0].id]);

    // A finished run takes no further command.
    await refused(host.call("run.cancel", { project, run, command: "late-1" }), "invalid");
    await refused(
      host.call("run.reject", { project, run, command: "late-2", reason: "Too late." }),
      "invalid",
    );
    assert.deepEqual(await host.call("host.status"), idle);
  });
});

test("the same command returns the stored result after a restart", async (t) => {
  await withHost(t, 0, async (host) => {
    const { project, start } = await prepare(host);
    const first = await host.call("run.start", start);
    const run = first.run.id;
    const settledView = await settled(host, project, run);
    const before = await events(host, project, run);

    // The client lost its reply and repeats the command, before and after a restart.
    assert.deepEqual(await host.call("run.start", start), first);
    await host.restart();
    assert.deepEqual(await host.call("run.start", start), first);
    const listed = await host.call("run.list", { project });
    assert.deepEqual(
      listed.runs.map((r) => r.id),
      [run],
    );
    assert.deepEqual(await events(host, project, run), before, "no new events");

    // Other params, or another method, with the same ID are a conflict.
    await refused(host.call("run.start", { ...start, hold: true }), "conflict");
    await refused(host.call("run.pause", { project, run, command: start.command }), "conflict");
    assert.equal((await host.call("run.list", { project })).runs.length, 1);

    // Recovery left the finished attempts alone, and no process was started.
    const again = await host.call("run.show", { project, run });
    assert.equal(again.run.state, "verified");
    assert.deepEqual(again.attempts, settledView.attempts);
    assert.deepEqual(await host.call("host.status"), idle);

    // A command refused before the restart is still free after it.
    await refused(
      host.call("run.cancel", { project, run: "run-none", command: "free-1" }),
      "not_found",
    );
    const cancelled = await host.call("run.cancel", { project, run, command: "free-1" });
    assert.equal(cancelled.run.state, "cancelled");
    assert.ok(cancelled.cancel.confirmedAt > 0);
    assert.equal(cancelled.run.active, false);
    // A cancelled run is never applied, although its candidate had passed.
    await refused(host.call("run.approve", { project, run, command: "approve-1" }), "invalid");
    assert.deepEqual((await host.call("project.history", { project, limit: 10 })).changes, []);
  });
});

test("a held run launches nothing and a resume starts it", async (t) => {
  await withHost(t, 0, async (host) => {
    const { project, start } = await prepare(host);
    const held = await host.call("run.start", { ...start, hold: true });
    assert.equal(held.run.state, "paused");
    assert.equal(held.run.hold, true);
    await delay(300);
    const quiet = await host.call("run.show", { project, run: held.run.id });
    assert.deepEqual(
      quiet.attempts.map((a) => [a.state, a.pid]),
      [
        ["queued", null],
        ["queued", null],
      ],
    );
    assert.deepEqual(await host.call("host.status"), idle);
    const resumed = await host.call("run.resume", {
      project,
      run: held.run.id,
      command: "resume-1",
    });
    assert.equal(resumed.run.hold, false);
    const view = await settled(host, project, held.run.id);
    assert.equal(view.run.state, "verified");
    await events(host, project, held.run.id);
  });
});

test("a pause lets the running workers finish and holds verification until resume", async (t) => {
  await withHost(t, 600, async (host) => {
    const { project, start } = await prepare(host);
    const run = (await host.call("run.start", start)).run.id;
    await workersRunning(host, project, run);
    const pausing = await host.call("run.pause", { project, run, command: "pause-1" });
    assert.equal(pausing.run.hold, true);
    assert.equal(pausing.run.state, "pausing");
    const paused = await until(host, project, run, (v) => v.run.state === "paused", "paused");
    assert.equal(paused.join.accepted, true);
    assert.equal(paused.verification, null);
    await delay(200);
    const still = await host.call("run.show", { project, run });
    assert.equal(still.run.state, "paused");
    assert.equal(still.verification, null, "nothing new starts while the run is held");
    await refused(host.call("run.approve", { project, run, command: "approve-0" }), "invalid");
    await host.call("run.resume", { project, run, command: "resume-1" });
    const view = await settled(host, project, run);
    assert.deepEqual([view.run.state, view.run.passed], ["verified", true]);
    await events(host, project, run);
  });
});

test("a cancel stops the worker processes and a cancelled run is never applied", async (t) => {
  await withHost(t, 60000, async (host) => {
    const { project, focus, start } = await prepare(host);
    const before = await host.call("project.open", { project, focus });
    const run = (await host.call("run.start", start)).run.id;
    const running = await workersRunning(host, project, run);
    const pids = running.attempts.map((a) => a.pid);
    assert.ok(pids.every(alive));
    assert.equal((await host.call("host.status")).activeRuns, 1);

    const asked = Date.now();
    const cancelling = await host.call("run.cancel", { project, run, command: "cancel-1" });
    assert.ok(["cancelling", "cancelled"].includes(cancelling.run.state));
    const view = await until(host, project, run, (v) => v.run.state === "cancelled", "cancelled");
    assert.ok(
      Date.now() - asked < 10000,
      "the cancel is confirmed long before the workers would end",
    );
    assert.ok(view.cancel.confirmedAt >= view.cancel.requestedAt);
    assert.equal(view.run.active, false);
    assert.ok(view.attempts.every((a) => a.state === "cancelled" && a.result === null));
    await gone(pids);
    assert.deepEqual(await host.call("host.status"), idle);

    // The lost reply of the cancel is repeated: the stored result, and no second effect.
    const all = await events(host, project, run);
    assert.deepEqual(
      await host.call("run.cancel", { project, run, command: "cancel-1" }),
      cancelling,
    );
    assert.deepEqual(await events(host, project, run), all);
    assert.equal(all.events.filter((e) => e.event.kind === "result.stored").length, 0);

    // Nothing of it can be applied or revived.
    await refused(host.call("run.approve", { project, run, command: "approve-1" }), "invalid");
    await refused(host.call("run.resume", { project, run, command: "resume-1" }), "invalid");
    await refused(
      host.call("run.retry", {
        project,
        run,
        command: "retry-1",
        task: "implementation",
        expect: start.expect.implementation,
      }),
      "invalid",
    );
    const after = await host.call("project.open", { project, focus });
    assert.deepEqual(after, before);
    assert.deepEqual((await host.call("project.history", { project, limit: 10 })).changes, []);
  });
});

test("a killed host loses its workers, restarts nothing by itself, and a retry finishes the run", async (t) => {
  await withHost(t, 60000, async (host) => {
    const { project, focus, start } = await prepare(host);
    const before = await host.call("project.open", { project, focus });
    const run = (await host.call("run.start", start)).run.id;
    const running = await workersRunning(host, project, run);
    const pids = running.attempts.map((a) => a.pid);
    const seen = await events(host, project, run);

    // The host process dies without a word. Its workers notice and end by themselves.
    await host.kill(0);
    await gone(pids);

    // The new host reports what was lost. It starts nothing until someone decides.
    const lost = await host.call("run.show", { project, run });
    assert.equal(lost.run.state, "interrupted");
    assert.equal(lost.run.active, false);
    assert.deepEqual(
      lost.attempts.map((a) => [a.role, a.number, a.state]),
      [
        ["implementation", 1, "lost"],
        ["regression", 1, "lost"],
      ],
    );
    assert.deepEqual(await host.call("host.status"), idle);
    await delay(400);
    const quiet = await host.call("run.show", { project, run });
    assert.deepEqual(quiet, lost, "nothing was started again without a command");
    const after = await events(host, project, run);
    assert.deepEqual(after.events.slice(0, seen.events.length), seen.events, "earlier events stay");
    const interrupted = after.events.filter((e) => e.event.kind === "run.interrupted");
    assert.equal(interrupted.length, 1);
    assert.deepEqual([...interrupted[0].event.lost].sort(), lost.attempts.map((a) => a.id).sort());
    await refused(host.call("run.approve", { project, run, command: "approve-0" }), "invalid");
    assert.deepEqual(await host.call("project.open", { project, focus }), before);

    // A stale digest is refused: the new packet also tells the worker what was lost.
    await refused(
      host.call("run.retry", {
        project,
        run,
        command: "retry-0",
        task: "implementation",
        expect: start.expect.implementation,
      }),
      "stale",
    );
    for (const task of ["implementation", "regression"]) {
      const fresh = await host.call("run.packet", { project, run, task });
      assert.equal(fresh.frozen, false);
      assert.match(fresh.packet.body, /lost/);
      await host.call("run.retry", {
        project,
        run,
        command: "retry-" + task,
        task,
        expect: fresh.packet.sha256,
      });
    }
    const view = await settled(host, project, run);
    assert.deepEqual([view.run.state, view.run.passed], ["verified", true]);
    assert.deepEqual(
      view.attempts.map((a) => [a.role, a.number, a.state]),
      [
        ["implementation", 1, "lost"],
        ["regression", 1, "lost"],
        ["implementation", 2, "succeeded"],
        ["regression", 2, "succeeded"],
        ["verification", 1, "succeeded"],
      ],
    );
    await events(host, project, run);
    const approved = await host.call("run.approve", { project, run, command: "approve-1" });
    assert.equal(approved.change.revision, before.blueprint.revision + 1);

    // A second crash, now with nothing running, changes nothing and applies nothing twice.
    await host.kill(0);
    assert.deepEqual(
      await host.call("run.approve", { project, run, command: "approve-1" }),
      approved,
    );
    assert.equal(
      (await host.call("project.open", { project, focus })).blueprint.revision,
      before.blueprint.revision + 1,
    );
    assert.equal((await host.call("project.history", { project, limit: 10 })).changes.length, 1);
  });
});

test("a changed preview preference blocks the old candidate until a recheck, and a move does not", async (t) => {
  await withHost(t, 500, async (host) => {
    const { created, project, focus, proposal, start } = await prepare(host);
    const run = (await host.call("run.start", start)).run.id;
    await workersRunning(host, project, run);

    // While the workers run, the user changes what the preview should prefer.
    const preference = created.blueprint.records.find(
      (r) => r.node === focus && r.field === "preview",
    );
    const edited = await host.call("project.edit", {
      project,
      base: created.blueprint.revision,
      change: "preference-1",
      instruction: false,
      focus,
      edit: {
        op: "setValue",
        node: focus,
        field: "preview",
        value: preference.value === "RAW" ? "JPG" : "RAW",
        kind: "decision",
        reason: "Editors work from this file.",
      },
    });
    const view = await settled(host, project, run);
    assert.equal(view.run.state, "verified");
    assert.equal(view.run.stale, true, "the candidate was made for another meaning");
    await refused(host.call("run.approve", { project, run, command: "approve-old" }), "stale");
    const untouched = await host.call("project.open", { project, focus });
    assert.equal(untouched.blueprint.revision, edited.blueprint.revision);
    assert.equal(untouched.fingerprint, edited.fingerprint);

    // The recheck starts a successor from the current project with the same proposal.
    const packets = await previews(host, project, focus, proposal);
    const recheck = {
      project,
      run,
      command: "recheck-1",
      base: edited.blueprint.revision,
      expect: {
        implementation: packets.implementation.sha256,
        regression: packets.regression.sha256,
      },
    };
    await refused(
      host.call("run.recheck", {
        ...recheck,
        command: "recheck-0",
        base: created.blueprint.revision,
      }),
      "stale",
    );
    const successor = await host.call("run.recheck", recheck);
    assert.notEqual(successor.run.id, run);
    assert.equal(successor.run.rechecks, run);
    assert.equal(successor.run.baseRevision, edited.blueprint.revision);
    assert.deepEqual(successor.run.proposal, proposal);
    const old = await host.call("run.show", { project, run });
    assert.deepEqual([old.run.state, old.run.supersededBy], ["superseded", successor.run.id]);
    await refused(host.call("run.approve", { project, run, command: "approve-old-2" }), "invalid");

    const verified = await settled(host, project, successor.run.id);
    assert.deepEqual(
      [verified.run.state, verified.run.passed, verified.run.stale],
      ["verified", true, false],
    );

    // Moving and folding cards changes no meaning, so the verification stays valid.
    const mover = created.blueprint.nodes.find((n) => n.id !== focus);
    const moved = await host.call("project.edit", {
      project,
      base: edited.blueprint.revision,
      change: "move-1",
      instruction: false,
      focus,
      edit: { op: "move", positions: [{ id: mover.id, x: mover.x + 137, y: mover.y + 59 }] },
    });
    const folded = await host.call("project.edit", {
      project,
      base: moved.blueprint.revision,
      change: "fold-1",
      instruction: false,
      focus,
      edit: { op: "fold", ids: [mover.id], folded: true },
    });
    assert.equal(folded.fingerprint, edited.fingerprint);
    const fresh = await host.call("run.show", { project, run: successor.run.id });
    assert.equal(fresh.run.stale, false);
    const approved = await host.call("run.approve", {
      project,
      run: successor.run.id,
      command: "approve-new",
    });
    assert.equal(approved.run.state, "approved");
    assert.equal(approved.change.revision, folded.blueprint.revision + 1);
    const after = await host.call("project.open", { project, focus });
    const node = after.blueprint.nodes.find((n) => n.id === mover.id);
    assert.deepEqual([node.x, node.y, node.folded], [mover.x + 137, mover.y + 59, true]);
    // The preference the user set is still theirs, and the approved value is there with it.
    const current = (field) =>
      after.blueprint.records.filter((r) => r.node === focus && r.field === field).at(-1);
    assert.deepEqual(
      [current("preview").value, current("preview").kind],
      [edited.blueprint.records.filter((r) => r.field === "preview").at(-1).value, "decision"],
    );
    assert.equal(current(proposal.field).value, proposal.value);
    assert.equal(
      (await host.call("project.history", { project, limit: 10 })).changes.length,
      4,
      "the preference, the move, the fold and one approval",
    );
  });
});

test("a worker that cannot start is replaced, and the next one gets the same decisions and the failure", async (t) => {
  await withHost(t, 0, async (host) => {
    const { project, focus, proposal, start } = await prepare(host);
    const before = await host.call("project.open", { project, focus });
    // Every host of these tests has external providers turned off, so a Claude Code assignee
    // ends at once and nothing outside is called.
    const forClaude = await host.call("context.preview", {
      project,
      focus,
      role: "implementation",
      provider: "claude",
      proposal,
      excluded: [],
      budget: BUDGET,
    });
    const run = (
      await host.call("run.start", {
        ...start,
        implementation: { provider: "claude", model: null },
        expect: { ...start.expect, implementation: forClaude.sha256 },
      })
    ).run.id;
    const blocked = await settled(host, project, run);
    assert.equal(blocked.run.state, "blocked");
    assert.equal(blocked.block.kind, "partialFailure");
    const failed = blocked.attempts.find((a) => a.role === "implementation");
    assert.deepEqual(
      [failed.provider, failed.state, failed.failure.kind, failed.pid],
      ["claude", "failed", "spawnFailed", null],
    );
    assert.equal(failed.failure.message, "External providers are turned off on this host.");
    assert.equal(blocked.attempts.find((a) => a.role === "regression").state, "succeeded");
    assert.equal(blocked.join, null);
    await refused(host.call("run.approve", { project, run, command: "approve-0" }), "invalid");
    assert.deepEqual(await host.call("project.open", { project, focus }), before);

    // The packet for another assignee: the same decisions, assumptions, guards, cases and
    // proposal, plus what failed before. Nothing depends on what the first worker was told.
    const next = await host.call("run.packet", {
      project,
      run,
      task: "implementation",
      provider: "local",
    });
    const was = JSON.parse(forClaude.body);
    const now = JSON.parse(next.packet.body);
    assert.equal(was.provider, "claude");
    assert.equal(now.provider, "local");
    assert.ok(was.current.decisions.length > 0 && was.current.assumptions.length > 0);
    assert.deepEqual(now.current, was.current);
    assert.deepEqual(now.cases, was.cases);
    assert.deepEqual(now.proposal, was.proposal);
    assert.deepEqual(now.allowedWrites, was.allowedWrites);
    assert.equal(now.canApprove, false);
    const told = [...now.observations.current, ...now.observations.historical];
    assert.ok(
      told.some((o) => JSON.stringify(o).includes("spawnFailed")),
      "the new worker is told what failed",
    );
    assert.equal(
      [...was.observations.current, ...was.observations.historical].length,
      told.length - 1,
    );

    await refused(
      host.call("run.assign", {
        project,
        run,
        command: "assign-0",
        task: "implementation",
        assignment: local,
        expect: forClaude.sha256,
      }),
      "stale",
    );
    await host.call("run.assign", {
      project,
      run,
      command: "assign-1",
      task: "implementation",
      assignment: local,
      expect: next.packet.sha256,
    });
    const view = await settled(host, project, run);
    assert.deepEqual([view.run.state, view.run.passed], ["verified", true]);
    const second = view.attempts.find((a) => a.role === "implementation" && a.number === 2);
    assert.deepEqual([second.provider, second.state], ["local", "succeeded"]);
    assert.equal(second.packetSha256, next.packet.sha256);
    const all = await events(host, project, run);
    const assigned = all.events.find((e) => e.event.kind === "task.assigned").event;
    assert.deepEqual(
      [assigned.task, assigned.from.provider, assigned.to.provider],
      ["implementation", "claude", "local"],
    );

    const approved = await host.call("run.approve", { project, run, command: "approve-1" });
    const after = await host.call("project.open", { project, focus });
    assert.equal(after.blueprint.revision, before.blueprint.revision + 1);
    for (const old of before.blueprint.records)
      assert.deepEqual(
        after.blueprint.records.find((r) => r.id === old.id),
        old,
      );
    assert.equal(approved.change.touched.length, 1);
  });
});

test("a rejected run is never applied", async (t) => {
  await withHost(t, 0, async (host) => {
    const { project, focus, start } = await prepare(host);
    const before = await host.call("project.open", { project, focus });
    const run = (await host.call("run.start", start)).run.id;
    await settled(host, project, run);
    await refused(
      host.call("run.reject", { project, run, command: "reject-0", reason: "" }),
      "invalid",
    );
    const rejected = await host.call("run.reject", {
      project,
      run,
      command: "reject-1",
      reason: "Not what was asked.",
    });
    assert.equal(rejected.run.state, "rejected");
    assert.equal(rejected.rejection.reason, "Not what was asked.");
    await refused(host.call("run.approve", { project, run, command: "approve-1" }), "invalid");
    assert.deepEqual(await host.call("project.open", { project, focus }), before);
    await events(host, project, run);
  });
});
