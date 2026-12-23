// Claim 2, the parts that held: the host killed at random moments during edits, confirmations and
// runs keeps every acknowledged write, applies nothing twice or half, and a damaged project file is
// kept as evidence while other projects keep working. The failed-write and damaged-row defects
// have their own scripts.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Lab,
  buildLibrary,
  frameLab,
  startParams,
  settled,
  allEvents,
  outcome,
  refused,
  fresh,
  delay,
  reapStandIns,
} from "./support.mjs";

/** The writes of one round, each at the revision the previous one produces. */
function roundWrites(project, focus, base, round, proposal) {
  const ops = [
    { op: "move", positions: [{ id: focus, x: round, y: base }] },
    {
      op: "setValue",
      node: focus,
      field: "preview",
      value: round % 2 ? "hardcover" : "paperback",
      kind: "decision",
      reason: "Round " + round + ".",
    },
    {
      op: "putItem",
      item: {
        id: "copy-r" + round,
        source: "east-branch",
        bucket: "east",
        key: "978-r",
        variant: "ebook",
      },
    },
    { op: "rename", id: focus, title: "Merge " + round, detail: "Round " + round },
    { op: "fold", ids: [focus], folded: round % 2 === 0 },
  ];
  const writes = ops.map((e, i) => [
    "project.edit",
    { project, base: base + i, change: `r${round}-w${i}`, edit: e, instruction: i % 2 === 0 },
  ]);
  if (proposal)
    writes.push([
      "project.confirm",
      { project, base: base + ops.length, change: `r${round}-confirm`, proposal },
    ]);
  return writes;
}

test("edits and confirmations survive random kills: acknowledged kept, nothing twice or half", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const { project, focus } = await buildLibrary(lab.call);
  const stats = { rounds: 0, acknowledged: 0, replayed: 0, appliedOnRetry: 0 };
  let expected = (await lab.call("project.history", { project, limit: 500 })).changes.length;
  for (let round = 0; round < 25; round++) {
    const state = await lab.call("project.open", { project, focus });
    const { proposal } = await lab.call("project.propose", { project, focus });
    const writes = roundWrites(
      project,
      focus,
      state.blueprint.revision,
      round,
      round % 3 ? null : proposal,
    );
    // All writes go out at once, in order, on one connection. The host dies somewhere in between.
    const pending = writes.map(([method, params]) => outcome(lab.call(method, params)));
    // Short delays kill inside the first writes, long ones after some were acknowledged.
    await delay(Math.floor(Math.random() * (round % 2 ? 30 : 200)));
    await lab.killAndStart();
    const results = await Promise.all(pending);
    stats.rounds++;
    // Every acknowledged write is there, with the revision it reported.
    const history = (await lab.call("project.history", { project, limit: 500 })).changes;
    const byId = new Map(history.map((c) => [c.id, c]));
    assert.equal(byId.size, history.length, "no change ID twice");
    results.forEach((r, i) => {
      if (!r.ok) return;
      stats.acknowledged++;
      const stored = byId.get(writes[i][1].change);
      assert.ok(
        stored,
        "acknowledged write " + writes[i][1].change + " is there after the restart",
      );
      assert.deepEqual(stored, r.value.change);
    });
    // The client repeats every write it did not hear back from, in order.
    for (let i = 0; i < writes.length; i++) {
      if (results[i].ok) continue;
      const [method, params] = writes[i];
      const landed = byId.has(params.change);
      const again = await lab.call(method, params);
      assert.equal(again.change.id, params.change);
      assert.equal(again.change.revision, params.base + 1);
      stats[landed ? "replayed" : "appliedOnRetry"]++;
    }
    expected += writes.length;
    const final = await lab.call("project.open", { project, focus });
    const all = (await lab.call("project.history", { project, limit: 500 })).changes;
    assert.equal(all.length, expected, "each write applied exactly once");
    assert.equal(final.blueprint.revision, all[0].revision);
    // The stored file is the export, and the export is the state.
    const exported = (await lab.call("project.export", { project })).json;
    assert.deepEqual(JSON.parse(exported), final.blueprint);
    assert.equal(
      readFileSync(join(lab.root, "store", "projects", project + ".json"), "utf8"),
      exported,
    );
  }
  t.diagnostic(JSON.stringify(stats));
  assert.ok(stats.replayed + stats.appliedOnRetry > 0, "some kills interrupted a round");
});

test("runs survive random kills: events stay gapless, nothing restarts, the project is untouched", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const { project, focus } = await buildLibrary(lab.call);
  const before = await lab.call("project.export", { project });
  const seen = {};
  for (let round = 0; round < 12; round++) {
    const hold = [0, 150, 400][round % 3];
    if (lab.hold !== hold) await lab.restart(hold);
    const known = new Set((await lab.call("run.list", { project })).runs.map((r) => r.id));
    const { start } = await startParams(lab.call, project, focus);
    const started = outcome(lab.call("run.start", start));
    await delay(Math.floor(Math.random() * 300));
    await lab.killAndStart(0);
    const first = await started;
    // A stand-in of the killed host may stay alive (F9). End it, or this file cannot exit.
    await reapStandIns(lab.killed, 2000);
    const landed = (await lab.call("run.list", { project })).runs.filter((r) => !known.has(r.id));
    assert.ok(landed.length <= 1, "one start makes at most one run");
    if (first.ok)
      assert.deepEqual(
        landed.map((r) => r.id),
        [first.value.run.id],
      );
    if (landed.length === 0) {
      // The start never landed. Repeating it now starts the run, which is allowed to work.
      seen.notLanded = (seen.notLanded ?? 0) + 1;
      const run = (await lab.call("run.start", start)).run.id;
      const done = await settled(lab.call, project, run);
      assert.deepEqual([done.run.state, done.run.passed], ["verified", true]);
      await lab.call("run.reject", { project, run, command: fresh("reject"), reason: "Audit." });
      assert.deepEqual(await lab.call("project.export", { project }), before);
      continue;
    }
    // Repeating the start returns the stored run and starts nothing.
    const run = landed[0].id;
    const view = await lab.call("run.start", start);
    assert.equal(view.run.id, run);
    const after = await lab.call("run.show", { project, run });
    seen[after.run.state] = (seen[after.run.state] ?? 0) + 1;
    assert.equal(
      after.attempts.some((a) => ["running", "stopping"].includes(a.state)),
      false,
    );
    assert.deepEqual(await lab.call("host.status"), { activeRuns: 0, links: [] });
    await delay(300);
    const quiet = await lab.call("run.show", { project, run });
    assert.deepEqual(quiet.attempts, after.attempts, "nothing started without a command");
    const events = await allEvents(lab.call, project, run);
    // A repeated poll gives the same events.
    assert.deepEqual(await allEvents(lab.call, project, run), events);
    // Finish it with the documented commands.
    if (quiet.run.state === "interrupted" || quiet.run.state === "blocked") {
      for (const task of ["implementation", "regression"]) {
        const role = quiet.tasks.find((x) => x.role === task);
        if (["lost", "failed", "cancelled"].includes(role.state)) {
          const packet = await lab.call("run.packet", { project, run, task });
          await lab.call("run.retry", {
            project,
            run,
            command: fresh("retry"),
            task,
            expect: packet.packet.sha256,
          });
        }
      }
      const now = await lab.call("run.show", { project, run });
      if (now.run.state === "interrupted")
        await lab.call("run.resume", { project, run, command: fresh("resume") });
    }
    const done = await settled(lab.call, project, run);
    assert.deepEqual([done.run.state, done.run.passed], ["verified", true]);
    await allEvents(lab.call, project, run);
    await lab.call("run.reject", {
      project,
      run,
      command: fresh("reject"),
      reason: "Audit round.",
    });
    assert.deepEqual(await lab.call("project.export", { project }), before);
  }
  t.diagnostic(JSON.stringify(seen));
});

test("a damaged project file is listed, kept byte for byte and leaves other projects usable", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const library = await buildLibrary(lab.call);
  const other = (await frameLab(lab.call)).blueprint.id;
  const file = join(lab.root, "store", "projects", library.project + ".json");
  const original = readFileSync(file);
  const exported = (await lab.call("project.export", { project: other })).json;
  const damages = {
    garbage: Buffer.from("not json at all"),
    truncated: original.subarray(0, original.length - 20),
    empty: Buffer.alloc(0),
    "valid JSON, other bytes": Buffer.from(
      JSON.stringify({ ...JSON.parse(original), name: "Edited outside" }),
    ),
    "another project": readFileSync(join(lab.root, "store", "projects", other + ".json")),
  };
  for (const [label, bytes] of Object.entries(damages)) {
    await lab.stop();
    writeFileSync(file, bytes);
    await lab.start();
    const listed = (await lab.call("project.list")).projects.find((p) => p.id === library.project);
    assert.equal(typeof listed.problem, "string", label);
    await refused(lab.call("project.open", { project: library.project }), "damaged", label);
    await refused(
      lab.call("project.edit", {
        project: library.project,
        base: 26,
        change: fresh("x"),
        instruction: false,
        edit: { op: "move", positions: [{ id: library.focus, x: 1, y: 1 }] },
      }),
      "damaged",
      label,
    );
    await lab.restart();
    assert.deepEqual(readFileSync(file), bytes, label + ": kept as evidence");
    assert.equal((await lab.call("project.export", { project: other })).json, exported, label);
  }
  // Putting the acknowledged bytes back brings the project back as it was.
  await lab.stop();
  writeFileSync(file, original);
  await lab.start();
  const back = await lab.call("project.export", { project: library.project });
  assert.equal(back.json, original.toString("utf8"));
});
