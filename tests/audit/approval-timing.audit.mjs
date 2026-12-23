// Claim 5: a change of meaning after dispatch (a value, a case, an item, a connection) makes
// approval stale until a recheck, a move or a fold does not, and approving twice, after a cancel or
// a rejection, the old run after a recheck, or while the host is killed applies at most once.
import test from "node:test";
import assert from "node:assert/strict";
import {
  Lab,
  buildLibrary,
  startParams,
  settled,
  workersRunning,
  previews,
  refused,
  outcome,
  edit,
  fresh,
  delay,
} from "./support.mjs";

const meanings = {
  "a value": (s, focus) => ({
    op: "setValue",
    node: focus,
    field: "preview",
    value: "hardcover",
    kind: "decision",
    reason: "Readers prefer hardcovers.",
  }),
  "a case": (s) => ({ op: "putCase", case: { ...s.blueprint.cases[0], expected: "2" } }),
  "an item": (s) => ({
    op: "putItem",
    item: { ...s.blueprint.items[0], id: "copy-late", key: "978-7" },
  }),
  "a connection": (s) => ({ op: "disconnect", id: s.blueprint.edges[1].id }),
};

for (const [label, make] of Object.entries(meanings)) {
  test(`changing ${label} after dispatch makes approval stale until a recheck`, async (t) => {
    const lab = await Lab.open(t, { hold: 700 });
    const call = lab.call;
    const { project, focus } = await buildLibrary(call);
    const { start, state, proposal } = await startParams(call, project, focus);
    const run = (await call("run.start", start)).run.id;
    await workersRunning(call, project, run);
    const changed = await edit(call, state, make(state, focus));
    assert.notEqual(changed.fingerprint, state.fingerprint);
    const old = await settled(call, project, run);
    assert.deepEqual([old.run.state, old.run.stale], ["verified", true]);
    await refused(call("run.approve", { project, run, command: fresh("a") }), "stale");
    assert.equal(
      (await call("project.open", { project })).blueprint.revision,
      changed.blueprint.revision,
    );
    const packets = await previews(call, project, focus, proposal);
    const successor = await call("run.recheck", {
      project,
      run,
      command: fresh("recheck"),
      base: changed.blueprint.revision,
      expect: {
        implementation: packets.implementation.sha256,
        regression: packets.regression.sha256,
      },
    });
    await refused(call("run.approve", { project, run, command: fresh("a") }), "invalid");
    const next = await settled(call, project, successor.run.id);
    assert.equal(next.run.stale, false);
    if (next.run.passed) {
      const approved = await call("run.approve", {
        project,
        run: successor.run.id,
        command: fresh("a"),
      });
      assert.equal(approved.change.revision, changed.blueprint.revision + 1);
    } else {
      await refused(
        call("run.approve", { project, run: successor.run.id, command: fresh("a") }),
        "invalid",
      );
    }
    const history = (await call("project.history", { project, limit: 500 })).changes;
    assert.ok(history.filter((c) => c.via === "run").length <= 1);
  });
}

test("a move and a fold after dispatch keep the run approvable, and it applies once", async (t) => {
  const lab = await Lab.open(t, { hold: 700 });
  const call = lab.call;
  const { project, focus } = await buildLibrary(call);
  const { start, state } = await startParams(call, project, focus);
  const run = (await call("run.start", start)).run.id;
  await workersRunning(call, project, run);
  const moved = await edit(call, state, { op: "move", positions: [{ id: focus, x: 999, y: -5 }] });
  const folded = await edit(call, moved, { op: "fold", ids: [focus], folded: true });
  assert.equal(folded.fingerprint, state.fingerprint);
  const view = await settled(call, project, run);
  assert.deepEqual([view.run.state, view.run.stale], ["verified", false]);
  const results = await Promise.all(
    ["a-1", "a-2", "a-1", "a-3"].map((command) => call("run.approve", { project, run, command })),
  );
  for (const r of results) assert.deepEqual(r, results[0]);
  const after = await call("project.open", { project });
  assert.equal(after.blueprint.revision, folded.blueprint.revision + 1);
  const n = after.blueprint.nodes.find((x) => x.id === focus);
  assert.deepEqual([n.x, n.y, n.folded], [999, -5, true]);
});

test("approval after a cancel, after a rejection and of a superseded run is refused", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const call = lab.call;
  const { project, focus } = await buildLibrary(call);
  const before = await call("project.export", { project });
  const runs = [];
  for (let i = 0; i < 2; i++) {
    const { start } = await startParams(call, project, focus);
    runs.push((await call("run.start", start)).run.id);
  }
  for (const run of runs) await settled(call, project, run);
  await call("run.cancel", { project, run: runs[0], command: fresh("c") });
  await call("run.reject", { project, run: runs[1], command: fresh("r"), reason: "No." });
  for (const run of runs)
    await refused(call("run.approve", { project, run, command: fresh("a") }), "invalid");
  assert.deepEqual(await call("project.export", { project }), before);
});

test("approving while the host is killed at random moments applies exactly once", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const { project, focus } = await buildLibrary(lab.call);
  const outcomes = { beforeKill: 0, landed: 0, notLanded: 0 };
  for (let round = 0; round < 15; round++) {
    const { start, state } = await startParams(lab.call, project, focus);
    const run = (await lab.call("run.start", start)).run.id;
    await settled(lab.call, project, run);
    const command = "approve-" + round;
    const pending = outcome(lab.call("run.approve", { project, run, command }));
    await delay(Math.floor(Math.random() * 12));
    await lab.killAndStart();
    const answered = await pending;
    if (answered.ok) outcomes.beforeKill++;
    const reopened = await lab.call("project.open", { project });
    const landed = reopened.blueprint.revision === state.blueprint.revision + 1;
    assert.ok(landed || reopened.blueprint.revision === state.blueprint.revision);
    const view = await lab.call("run.show", { project, run });
    assert.equal(view.run.state, landed ? "approved" : "verified", "run and project agree");
    if (answered.ok)
      assert.equal(landed, true, "an acknowledged approval is there after the restart");
    outcomes[landed ? "landed" : "notLanded"]++;
    // The client repeats its command: the stored result, or the one application.
    const again = await lab.call("run.approve", { project, run, command });
    const final = await lab.call("project.open", { project });
    assert.equal(final.blueprint.revision, state.blueprint.revision + 1);
    assert.equal(again.change.revision, final.blueprint.revision);
    const history = (await lab.call("project.history", { project, limit: 500 })).changes;
    assert.equal(history.filter((c) => c.id === "approve-" + run).length, 1);
    // Revert the approval, so that the next round proposes the same passing value again.
    await lab.call("project.revert", {
      project,
      base: final.blueprint.revision,
      change: fresh("undo"),
      target: "approve-" + run,
    });
  }
  t.diagnostic(JSON.stringify(outcomes));
});
