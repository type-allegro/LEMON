// Claim 4: two workers are separate processes with separate work folders and overlapping times,
// verification starts only after both results are joined, and a partial failure, a rejection, a
// cancel, a duplicated command or two runs at once never change the project or apply twice.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "../host.mjs";
import {
  Lab,
  buildLibrary,
  startParams,
  settled,
  workersRunning,
  allEvents,
  until,
  refused,
  gone,
  taskkill,
  fresh,
  delay,
} from "./support.mjs";

/** Parent process ID and command line of each process, in one PowerShell call. */
function processes(pids) {
  const filter = pids.map((pid) => "ProcessId=" + pid).join(" OR ");
  const out = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "${filter}" | ` +
        `ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.CommandLine)" }`,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  return new Map(
    out
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split("|"))
      .map(([pid, parent, command]) => [Number(pid), { parent: Number(parent), command }]),
  );
}

test("two workers run as separate processes in separate folders at the same time", async (t) => {
  const lab = await Lab.open(t, { hold: 6000 });
  const { project, focus } = await buildLibrary(lab.call);
  const { start } = await startParams(lab.call, project, focus);
  const run = (await lab.call("run.start", start)).run.id;
  const running = await workersRunning(lab.call, project, run);
  const workers = running.attempts.filter((a) => a.role !== "verification");
  const seen = processes(workers.map((w) => w.pid));
  const folders = readdirSync(join(lab.root, "runs", run)).sort();
  assert.deepEqual(folders, workers.map((a) => a.id).sort(), "one work folder per attempt");
  for (const w of workers) {
    assert.deepEqual(readdirSync(join(lab.root, "runs", run, w.id)), [], "an empty folder");
    assert.equal(seen.get(w.pid)?.parent, lab.pid, "a child of the host");
    assert.match(seen.get(w.pid).command, /stand-in --hold-ms 6000/);
  }
  assert.notEqual(workers[0].pid, workers[1].pid);
  const view = await settled(lab.call, project, run);
  const [a, b] = view.attempts.filter((x) => x.role !== "verification");
  assert.ok(Math.max(a.startedAt, b.startedAt) < Math.min(a.endedAt, b.endedAt), "they overlap");
  assert.equal(existsSync(join(lab.root, "runs", run, a.id)), false, "folders are removed");
  await gone([a.pid, b.pid]);
  // Verification comes after both results and the join.
  const { events } = await allEvents(lab.call, project, run);
  const at = (pred) => events.findIndex(pred);
  const join1 = at((e) => e.event.kind === "join.recorded");
  const ends = events
    .map((e, i) => (e.event.kind === "attempt.ended" && e.event.task !== "verification" ? i : -1))
    .filter((i) => i >= 0);
  const verifyQueued = at(
    (e) => e.event.kind === "attempt.queued" && e.event.task === "verification",
  );
  assert.equal(ends.length, 2);
  assert.ok(join1 > Math.max(...ends) && verifyQueued > join1);
});

test("the join and verification do not depend on which result arrives first", async (t) => {
  const lab = await Lab.open(t, { hold: 800 });
  const { project, focus } = await buildLibrary(lab.call);
  const outcomes = [];
  // Cancel one task while both run, let the other finish, then retry the cancelled one: its result
  // arrives second. Once for each role.
  for (const late of ["implementation", "regression"]) {
    const { start } = await startParams(lab.call, project, focus);
    const run = (await lab.call("run.start", start)).run.id;
    await workersRunning(lab.call, project, run);
    await lab.call("run.cancel", { project, run, command: fresh("cancel"), task: late });
    const blocked = await settled(lab.call, project, run);
    assert.deepEqual([blocked.run.state, blocked.block.kind], ["blocked", "missingCounterpart"]);
    const fresh1 = await lab.call("run.packet", { project, run, task: late });
    await lab.call("run.retry", {
      project,
      run,
      command: fresh("retry"),
      task: late,
      expect: fresh1.packet.sha256,
    });
    const view = await settled(lab.call, project, run);
    const { events } = await allEvents(lab.call, project, run);
    const stored = events.filter((e) => e.event.kind === "result.stored").map((e) => e.event.task);
    assert.equal(stored.at(-1), late, "the retried task arrived second");
    outcomes.push({ late, view });
  }
  const [x, y] = outcomes.map((o) => o.view);
  assert.deepEqual([x.run.state, y.run.state], ["verified", "verified"]);
  assert.equal(x.join.accepted && y.join.accepted, true);
  assert.equal(x.join.digest, y.join.digest, "equal join digests for both orders");
  assert.deepEqual(x.verification.checks, y.verification.checks);
});

test("a worker killed with taskkill blocks the run and changes nothing", async (t) => {
  const lab = await Lab.open(t, { hold: 4000 });
  const { project, focus } = await buildLibrary(lab.call);
  const before = await lab.call("project.export", { project });
  const { start } = await startParams(lab.call, project, focus);
  const run = (await lab.call("run.start", start)).run.id;
  const running = await workersRunning(lab.call, project, run);
  const victim = running.attempts.find((a) => a.role === "implementation");
  assert.equal(taskkill(victim.pid), true, "taskkill ran");
  const view = await settled(lab.call, project, run);
  const killed = view.attempts.find((a) => a.id === victim.id);
  assert.deepEqual([killed.state, killed.failure.kind], ["failed", "exitStatus"]);
  assert.deepEqual([view.run.state, view.block.kind], ["blocked", "partialFailure"]);
  assert.equal(view.join, null);
  assert.equal(view.verification, null);
  assert.equal(view.block.sides.find((s) => s.role === "regression").result !== null, true);
  await refused(lab.call("run.approve", { project, run, command: fresh("a") }), "invalid");
  assert.deepEqual(await lab.call("project.export", { project }), before);
  // A reject and a cancel of other runs change nothing either.
  const second = (
    await lab.call("run.start", { ...(await startParams(lab.call, project, focus)).start })
  ).run.id;
  await workersRunning(lab.call, project, second);
  await lab.call("run.cancel", { project, run: second, command: fresh("c") });
  await until(lab.call, project, second, (v) => v.run.state === "cancelled", "cancelled");
  await lab.call("run.reject", { project, run, command: fresh("r"), reason: "Partial result." });
  await refused(lab.call("run.approve", { project, run: second, command: fresh("a") }), "invalid");
  assert.deepEqual(await lab.call("project.export", { project }), before);
  assert.deepEqual((await lab.call("project.history", { project, limit: 500 })).changes.length, 25);
});

test("a duplicated command and two runs at once on one project apply at most once", async (t) => {
  const lab = await Lab.open(t, { hold: 600 });
  const { project, focus } = await buildLibrary(lab.call);
  const before = await lab.call("project.open", { project });
  const { start } = await startParams(lab.call, project, focus);
  // The same run.start on two connections at the same moment.
  const other = new Client(lab.root);
  t.after(() => other.close());
  const [one, two] = await Promise.all([
    lab.call("run.start", start),
    other.rpc("run.start", start),
  ]);
  assert.equal(one.run.id, two.run.id);
  assert.deepEqual(one, two);
  // A second run on the same project at the same time.
  const { start: start2 } = await startParams(lab.call, project, focus);
  const second = (await lab.call("run.start", start2)).run.id;
  assert.equal((await lab.call("run.list", { project })).runs.length, 2);
  const [a, b] = await Promise.all([one.run.id, second].map((r) => settled(lab.call, project, r)));
  assert.deepEqual([a.run.state, b.run.state], ["verified", "verified"]);
  const pids = [...a.attempts, ...b.attempts].filter((x) => x.role !== "verification");
  assert.equal(new Set(pids.map((x) => x.pid)).size, 4, "four distinct worker processes");
  // Both approvals at once, each twice, on two connections.
  const results = await Promise.allSettled([
    lab.call("run.approve", { project, run: one.run.id, command: "approve-a" }),
    other.rpc("run.approve", { project, run: one.run.id, command: "approve-a" }),
    lab.call("run.approve", { project, run: second, command: "approve-b" }),
    other.rpc("run.approve", { project, run: second, command: "approve-b2" }),
  ]);
  const applied = results.filter((r) => r.status === "fulfilled").map((r) => r.value.change.id);
  const after = await lab.call("project.open", { project });
  const history = (await lab.call("project.history", { project, limit: 500 })).changes;
  const approvals = history.filter((c) => c.via === "run");
  assert.equal(approvals.length, 1, "exactly one approval landed: " + applied.join(", "));
  assert.equal(after.blueprint.revision, before.blueprint.revision + 1);
  const confirmed = after.blueprint.records.filter((r) => r.origin === "confirmed");
  assert.equal(confirmed.length, 1);
  const refusedOnes = results.filter((r) => r.status === "rejected");
  for (const r of refusedOnes) assert.match(r.reason.message, /changed after this run/);
  await delay(10);
});
