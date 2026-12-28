// Claim 1: confirming or approving one value changes that value only, a passing check promotes
// nothing, and a revert keeps unrelated later changes and is refused when a later change depends
// on it. In the library domain built by hand and in the frame-lab sample.
import test from "node:test";
import assert from "node:assert/strict";
import {
  Lab,
  buildLibrary,
  frameLab,
  startParams,
  settled,
  refused,
  edit,
  fresh,
} from "./support.mjs";

const projects = {
  library: async (call) => {
    const { project, focus } = await buildLibrary(call);
    return { project, focus };
  },
  "frame-lab": async (call) => {
    const state = await frameLab(call);
    const focus = state.blueprint.nodes.find((n) => n.kind === "resolver").id;
    return { project: state.blueprint.id, focus };
  },
};

/** Every record of `before` is in `after` unchanged, and exactly one record was added. */
function oneValueOnly(before, after, proposal) {
  const byId = new Map(after.records.map((r) => [r.id, r]));
  for (const old of before.records) assert.deepEqual(byId.get(old.id), old, old.id);
  const added = after.records.filter((r) => !before.records.some((o) => o.id === r.id));
  assert.equal(added.length, 1);
  assert.deepEqual(
    [added[0].node, added[0].field, added[0].value, added[0].kind, added[0].origin],
    [proposal.node, proposal.field, proposal.value, "decision", "confirmed"],
  );
  // The preview preference keeps its own provenance.
  const current = (b, field) =>
    b.records.filter((r) => r.node === proposal.node && r.field === field).at(-1);
  assert.deepEqual(current(after, "preview"), current(before, "preview"));
  assert.equal(current(after, "preview").kind, "assumption");
  assert.equal(current(after, "preview").origin, "agent");
  // Nodes, edges, items and cases are untouched.
  for (const key of ["nodes", "edges", "items", "cases", "labels", "name", "goal"])
    assert.deepEqual(after[key], before[key], key);
  return added[0];
}

for (const [label, make] of Object.entries(projects)) {
  test(`${label}: project.confirm changes one value and nothing else`, async (t) => {
    const lab = await Lab.open(t, { hold: 0 });
    const { project, focus } = await make(lab.call);
    const before = await lab.call("project.open", { project, focus });
    const { proposal } = await lab.call("project.propose", { project, focus });
    const confirmed = await lab.call("project.confirm", {
      project,
      base: before.blueprint.revision,
      change: fresh("confirm"),
      proposal,
    });
    const added = oneValueOnly(before.blueprint, confirmed.blueprint, proposal);
    assert.deepEqual(confirmed.change.touched, [added.id]);
    assert.equal(confirmed.blueprint.revision, before.blueprint.revision + 1);
  });

  test(`${label}: a passing verification promotes nothing and run.approve changes one value`, async (t) => {
    const lab = await Lab.open(t, { hold: 0 });
    const { project, focus } = await make(lab.call);
    const { start, state: before, proposal } = await startParams(lab.call, project, focus);
    const run = (await lab.call("run.start", start)).run.id;
    const view = await settled(lab.call, project, run);
    assert.deepEqual([view.run.state, view.run.passed], ["verified", true]);
    assert.ok(view.verification.checks.every((c) => c.passed));
    const waiting = await lab.call("project.open", { project, focus });
    assert.deepEqual(waiting.blueprint, before.blueprint, "a passing check changed nothing");
    const assumptions = before.blueprint.records.filter((r) => r.kind === "assumption");
    assert.ok(assumptions.length > 0);
    const approved = await lab.call("run.approve", { project, run, command: fresh("approve") });
    const after = await lab.call("project.open", { project, focus });
    const added = oneValueOnly(before.blueprint, after.blueprint, proposal);
    assert.deepEqual(approved.change.touched, [added.id]);
    for (const a of assumptions)
      assert.equal(after.blueprint.records.find((r) => r.id === a.id).kind, "assumption");
  });
}

test("a revert keeps unrelated later changes and is refused when a later change depends on it", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const call = lab.call;
  const { project, focus, state, plan } = await buildLibrary(call);
  const setValue = (s, nodeId, field, value) =>
    edit(call, s, { op: "setValue", node: nodeId, field, value, kind: "decision", reason: "R." });
  const east = plan.nodes[1].id;

  // A, then an unrelated B: reverting A keeps B.
  const a = await setValue(state, focus, "preview", "hardcover");
  const b = await setValue(a, east, "formats", "paperback");
  const reverted = await call("project.revert", {
    project,
    base: b.blueprint.revision,
    change: fresh("revert"),
    target: a.change.id,
  });
  assert.equal(reverted.blueprint.revision, b.blueprint.revision + 1);
  const current = (s, nodeId, field) =>
    s.blueprint.records.filter((r) => r.node === nodeId && r.field === field).at(-1);
  assert.equal(current(reverted, focus, "preview").value, "paperback", "A is undone");
  assert.deepEqual(current(reverted, east, "formats"), current(b, east, "formats"), "B is kept");

  // Dependent later changes: the revert is refused and changes nothing.
  let s = reverted;
  const dependents = [];
  const c1 = await setValue(s, focus, "preview", "audiobook");
  const c2 = await setValue(c1, focus, "preview", "ebook");
  dependents.push(["a later value at the same address", c1.change.id]);
  s = c2;
  const item = { id: "copy-9", source: east, bucket: "east", key: "978-9", variant: "ebook" };
  const i1 = await edit(call, s, { op: "putItem", item });
  s = await edit(call, i1, {
    op: "putCase",
    case: {
      id: "case-9",
      node: focus,
      title: "Uses the new copy",
      inputs: ["copy-9"],
      assertion: "groups",
      field: "",
      expected: "1",
    },
  });
  dependents.push(["a later check that uses the added item", i1.change.id]);
  const n1 = await edit(call, s, {
    op: "addNode",
    node: {
      id: "west-branch",
      title: "West",
      detail: "",
      kind: "source",
      x: 0,
      y: 500,
      folded: false,
    },
  });
  s = await edit(call, n1, {
    op: "connect",
    edge: { id: "e-west", from: "west-branch", out: "items", to: focus, inlet: "in2" },
  });
  dependents.push(["a later connection to the added feature", n1.change.id]);
  const { proposal } = await call("project.propose", { project, focus });
  const conf = await call("project.confirm", {
    project,
    base: s.blueprint.revision,
    change: fresh("confirm"),
    proposal,
  });
  s = await setValue(conf, focus, "partition", "key");
  dependents.push(["a later value after a confirmation", conf.change.id]);
  for (const [why, target] of dependents) {
    await refused(
      call("project.revert", { project, base: s.blueprint.revision, change: fresh("r"), target }),
      "conflict",
      why,
    );
  }
  const still = await call("project.open", { project });
  assert.equal(still.blueprint.revision, s.blueprint.revision, "refused reverts changed nothing");
});
