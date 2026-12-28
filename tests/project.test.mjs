import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { serve, scratch } from "./host.mjs";

const fixture = JSON.parse(readFileSync("samples/frame-lab.json", "utf8"));

// tests/host.mjs rejects with the message only. These tests also need the error kind,
// so each host connection gets a second reader that keeps the whole error object.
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
      error.code = message.error.code;
      call.reject(error);
    } else {
      call.resolve(message.result);
    }
  });
  return (method, params = {}, protocol = 1) =>
    new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error("RPC timeout " + method));
      }, 30000);
      waiting.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, protocol, method, params }) + "\n");
    });
}

async function open(root) {
  const server = await serve(root);
  server.call = attach(server);
  return server;
}

async function withHost(t, body) {
  const root = scratch("project");
  let server = await open(root);
  const host = {
    root,
    get call() {
      return server.call;
    },
    async stop() {
      await server.stop();
    },
    async start() {
      server = await open(root);
    },
    async restart() {
      await server.stop();
      server = await open(root);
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

const frameLab = (host) =>
  host.call("project.create", { template: "frame-lab", name: "", goal: "" });
const passed = (state) => state.evaluation.checks.map((c) => c.passed);
const partitions = (state) =>
  state.evaluation.groups.map((g) => [...g.inputs].sort().join("+")).sort();
const shape = (groups) => groups.map((g) => [...g].sort().join("+")).sort();
let counter = 0;
const next = () => "change-" + ++counter;
const setPartition = (project, state, proposal, change = next()) => ({
  project,
  base: state.blueprint.revision,
  change,
  instruction: false,
  focus: "pair",
  edit: {
    op: "setValue",
    node: proposal.node,
    field: proposal.field,
    value: proposal.value,
    kind: "decision",
    reason: proposal.reason,
  },
});

test("creating frame-lab and opening it evaluates the before block", async (t) => {
  await withHost(t, async (host) => {
    assert.deepEqual(await host.call("host.status"), { activeRuns: 0, links: [] });
    const created = await frameLab(host);
    const id = created.blueprint.id;
    assert.notEqual(id, "frame-lab");
    const state = await host.call("project.open", { project: id });
    assert.equal(state.blueprint.id, id);
    assert.equal(state.fingerprint, created.fingerprint);
    assert.equal(state.evaluation.groups.length, fixture.before.photos);
    assert.deepEqual(partitions(state), shape(fixture.before.groups));
    assert.equal(state.evaluation.collisions, fixture.before.collisions);
    assert.deepEqual(passed(state), fixture.before.passed);
    assert.equal(state.evaluation.originals, fixture.inputs.length);

    const second = await frameLab(host);
    assert.notEqual(second.blueprint.id, id);
    const { projects } = await host.call("project.list");
    assert.deepEqual(
      projects.map((p) => p.id),
      [id, second.blueprint.id].sort(),
    );
    for (const p of projects) assert.equal(p.problem, null);
    assert.equal(projects[0].revision, 1);
  });
});

test("a proposal previews the after block without changing the project", async (t) => {
  await withHost(t, async (host) => {
    const state = await frameLab(host);
    const project = state.blueprint.id;
    const { proposal } = await host.call("project.propose", { project, focus: "pair" });
    assert.equal(proposal.node, "pair");
    assert.equal(proposal.field, "partition");
    const impact = await host.call("project.impact", { project, proposal });
    assert.equal(impact.after.groups.length, fixture.after.photos);
    assert.deepEqual(partitions({ evaluation: impact.after }), shape(fixture.after.groups));
    assert.equal(impact.after.collisions, fixture.after.collisions);
    assert.deepEqual(passed({ evaluation: impact.after }), fixture.after.passed);
    assert.deepEqual(passed({ evaluation: impact.before }), fixture.before.passed);
    const again = await host.call("project.open", { project });
    assert.equal(again.blueprint.revision, state.blueprint.revision);
    assert.equal(again.fingerprint, state.fingerprint);
    assert.deepEqual(again.blueprint, state.blueprint);
  });
});

test("a direct edit survives a restart, is listed in history and can be reverted", async (t) => {
  await withHost(t, async (host) => {
    const state = await frameLab(host);
    const project = state.blueprint.id;
    const { proposal } = await host.call("project.propose", { project, focus: "pair" });
    const edited = await host.call("project.edit", setPartition(project, state, proposal, "fix-1"));
    assert.equal(edited.evaluation.passed, 4);
    assert.equal(edited.evaluation.checks.length, 4);
    assert.deepEqual(passed(edited), fixture.after.passed);
    assert.equal(edited.blueprint.revision, state.blueprint.revision + 1);
    assert.equal(edited.change.id, "fix-1");
    assert.equal(edited.change.via, "direct");
    assert.equal(edited.change.revision, edited.blueprint.revision);
    assert.equal(edited.change.before, state.fingerprint);
    assert.equal(edited.change.after, edited.fingerprint);
    assert.notEqual(edited.change.before, edited.change.after);
    assert.ok(edited.change.touched.length > 0);
    assert.ok(edited.change.touched.every((x) => typeof x === "string"));

    await host.restart();
    const reopened = await host.call("project.open", { project });
    assert.equal(reopened.evaluation.passed, 4);
    assert.deepEqual(reopened.blueprint, edited.blueprint);
    const { changes } = await host.call("project.history", { project, limit: 10 });
    assert.equal(changes.length, 1);
    assert.equal(changes[0].id, "fix-1");
    assert.equal(changes[0].revision, edited.blueprint.revision);
    const detail = await host.call("project.change", { project, id: "fix-1" });
    assert.deepEqual(detail.change, changes[0]);
    assert.deepEqual(detail.before, state.blueprint);
    assert.deepEqual(detail.after, edited.blueprint);

    const reverted = await host.call("project.revert", {
      project,
      base: reopened.blueprint.revision,
      change: "undo-1",
      target: "fix-1",
      focus: "pair",
    });
    assert.equal(reverted.blueprint.revision, reopened.blueprint.revision + 1);
    assert.equal(reverted.change.via, "revert");
    assert.deepEqual(passed(reverted), fixture.before.passed);
    assert.equal(reverted.evaluation.collisions, fixture.before.collisions);
    assert.deepEqual(partitions(reverted), shape(fixture.before.groups));
    const history = await host.call("project.history", { project, limit: 1 });
    assert.deepEqual(
      history.changes.map((c) => c.id),
      ["undo-1"],
    );
    await refused(host.call("project.history", { project, limit: 0 }), "invalid");
    await refused(host.call("project.history", { project, limit: 501 }), "invalid");
    await refused(host.call("project.change", { project, id: "nope" }), "not_found");
  });
});

test("rename, move and fold keep every ID and move and fold keep the fingerprint", async (t) => {
  await withHost(t, async (host) => {
    let state = await frameLab(host);
    const project = state.blueprint.id;
    const ids = (s) => [
      s.blueprint.nodes.map((n) => n.id),
      s.blueprint.edges.map((e) => e.id),
      s.blueprint.records.map((r) => r.id),
      s.blueprint.cases.map((c) => c.id),
      s.blueprint.items.map((i) => i.id),
    ];
    const original = ids(state);
    const edits = [
      [{ op: "rename", id: "pair", title: "Pair shots", detail: "Pairs shots." }, true],
      [{ op: "move", positions: [{ id: "pair", x: 41, y: 42 }] }, false],
      [{ op: "fold", ids: ["gallery", "check"], folded: true }, false],
    ];
    for (const [edit, semantic] of edits) {
      const result = await host.call("project.edit", {
        project,
        base: state.blueprint.revision,
        change: next(),
        edit,
        instruction: false,
      });
      assert.equal(result.blueprint.revision, state.blueprint.revision + 1);
      assert.deepEqual(ids(result), original);
      assert.equal(result.fingerprint === state.fingerprint, !semantic);
      assert.equal(result.change.before === result.change.after, !semantic);
      assert.ok(result.change.touched.includes(edit.id ?? edit.positions?.[0].id ?? edit.ids[0]));
      state = result;
    }
    assert.equal(state.blueprint.nodes.find((n) => n.id === "pair").x, 41);
    assert.equal(state.blueprint.nodes.find((n) => n.id === "gallery").folded, true);
    assert.equal(state.blueprint.revision, 4);
  });
});

test("stale bases change nothing and change IDs are idempotent across restarts", async (t) => {
  await withHost(t, async (host) => {
    const first = await frameLab(host);
    const project = first.blueprint.id;
    const move = (base, x) => ({
      project,
      base,
      change: "same-change",
      edit: { op: "move", positions: [{ id: "pair", x, y: 1 }] },
      instruction: false,
    });
    const applied = await host.call("project.edit", move(1, 5));
    assert.equal(applied.blueprint.revision, 2);
    const other = { ...move(2, 6), change: "other-change" };
    const bump = await host.call("project.edit", other);
    assert.equal(bump.blueprint.revision, 3);

    await refused(host.call("project.edit", { ...move(1, 9), change: "late-change" }), "stale");
    await refused(host.call("project.edit", { ...move(4, 9), change: "early-change" }), "stale");
    assert.equal((await host.call("project.open", { project })).blueprint.revision, 3);

    for (const restart of [false, true]) {
      if (restart) await host.restart();
      const replay = await host.call("project.edit", move(1, 5));
      assert.equal(replay.change.id, "same-change");
      assert.equal(replay.change.revision, 2);
      assert.equal(replay.blueprint.revision, 2);
      assert.equal(replay.change.at, applied.change.at);
      assert.equal((await host.call("project.open", { project })).blueprint.revision, 3);
      const { changes } = await host.call("project.history", { project, limit: 10 });
      assert.equal(changes.length, 2);
      await refused(host.call("project.edit", move(1, 7)), "conflict");
      await refused(
        host.call("project.edit", {
          ...move(1, 5),
          edit: { op: "fold", ids: ["pair"], folded: true },
        }),
        "conflict",
      );
      assert.equal((await host.call("project.open", { project })).blueprint.revision, 3);
    }

    const second = await frameLab(host);
    await refused(
      host.call("project.edit", {
        ...move(1, 5),
        project: second.blueprint.id,
      }),
      "conflict",
    );
    await refused(host.call("project.open", { project: "no-such-project" }), "not_found");
    await refused(
      host.call("project.edit", { ...move(1, 5), project: "no-such-project", change: "c-x" }),
      "not_found",
    );
    await refused(host.call("project.open", { project: "../outside" }), "invalid");
    await refused(host.call("project.open", { project, extra: true }), "invalid");
    await refused(host.call("project.open", {}), "invalid");
    await refused(host.call("project.propose", { project, focus: "missing" }), "not_found");
    await refused(host.call("project.nothing", {}), "unsupported");
    await refused(host.call("hello", {}, 2), "unsupported");
    await refused(host.call("project.edit", { ...move(3, 1), change: "bad id!" }), "invalid");
    await refused(
      host.call("project.edit", { ...move(3, 1), change: "bad-edit", edit: { op: "explode" } }),
      "invalid",
    );
    await refused(
      host.call("project.edit", {
        ...move(3, 1),
        change: "bad-node",
        edit: { op: "removeNode", id: "missing" },
      }),
      "invalid",
    );
    assert.equal((await host.call("project.open", { project })).blueprint.revision, 3);
  });
});

test("confirm appends exactly one confirmed decision and keeps other sources", async (t) => {
  await withHost(t, async (host) => {
    const state = await frameLab(host);
    const project = state.blueprint.id;
    const { proposal } = await host.call("project.propose", { project, focus: "pair" });
    const confirmed = await host.call("project.confirm", {
      project,
      base: state.blueprint.revision,
      change: "confirm-1",
      proposal,
      focus: "pair",
    });
    assert.equal(confirmed.change.via, "confirm");
    assert.equal(confirmed.blueprint.revision, state.blueprint.revision + 1);
    const before = state.blueprint.records;
    const after = confirmed.blueprint.records;
    assert.equal(after.length, before.length + 1);
    assert.deepEqual(after.slice(0, before.length), before);
    const added = after.at(-1);
    assert.equal(added.node, proposal.node);
    assert.equal(added.field, proposal.field);
    assert.equal(added.value, proposal.value);
    assert.equal(added.kind, "decision");
    assert.equal(added.origin, "confirmed");
    assert.equal(
      after.filter((r) => r.origin === "confirmed").length,
      before.filter((r) => r.origin === "confirmed").length + 1,
    );
    assert.equal(
      added.supersedes,
      before.findLast((r) => r.node === "pair" && r.field === "partition").id,
    );
    assert.deepEqual(passed(confirmed), fixture.after.passed);
    assert.ok(confirmed.change.touched.includes(added.id));
    const replay = await host.call("project.confirm", {
      project,
      base: state.blueprint.revision,
      change: "confirm-1",
      proposal,
    });
    assert.equal(replay.blueprint.revision, confirmed.blueprint.revision);
    await refused(
      host.call("project.confirm", {
        project,
        base: confirmed.blueprint.revision,
        change: "confirm-2",
        proposal: { ...proposal, node: "missing" },
      }),
      "not_found",
    );
  });
});

test("confirm keeps the value of an assumption: only its source changes, and only once", async (t) => {
  await withHost(t, async (host) => {
    const state = await frameLab(host);
    const project = state.blueprint.id;
    const a09 = state.blueprint.records.find((r) => r.id === "A09");
    assert.deepEqual([a09.kind, a09.origin], ["assumption", "agent"]);
    const proposal = {
      node: a09.node,
      field: a09.field,
      value: a09.value,
      reason: "Confirmed as it stands.",
    };
    // A preview of the same value is still nothing to preview.
    await refused(host.call("project.impact", { project, proposal }), "invalid");
    const confirmed = await host.call("project.confirm", {
      project,
      base: state.blueprint.revision,
      change: "as-it-stands",
      proposal,
    });
    assert.equal(confirmed.blueprint.revision, state.blueprint.revision + 1);
    assert.deepEqual(
      confirmed.blueprint.records.slice(0, state.blueprint.records.length),
      state.blueprint.records,
    );
    assert.deepEqual(confirmed.blueprint.records.slice(state.blueprint.records.length), [
      { ...a09, id: "D09", kind: "decision", origin: "confirmed", ...proposal, supersedes: "A09" },
    ]);
    assert.deepEqual(confirmed.evaluation, state.evaluation);
    // The value is the user's now. Confirming it again changes nothing, so it is refused.
    await refused(
      host.call("project.confirm", {
        project,
        base: confirmed.blueprint.revision,
        change: "again",
        proposal,
      }),
      "invalid",
    );
    // A decision the user wrote is not an assumption: the same value is refused there too.
    const direct = confirmed.blueprint.records.find(
      (r) => r.kind === "decision" && r.origin !== "confirmed",
    );
    if (direct)
      await refused(
        host.call("project.confirm", {
          project,
          base: confirmed.blueprint.revision,
          change: "direct",
          proposal: {
            node: direct.node,
            field: direct.field,
            value: direct.value,
            reason: "Same.",
          },
        }),
        "invalid",
      );
    assert.equal(
      (await host.call("project.open", { project })).blueprint.revision,
      confirmed.blueprint.revision,
    );
  });
});

test("a blank project accepts every edit and refuses a mismatched connection", async (t) => {
  await withHost(t, async (host) => {
    await refused(
      host.call("project.create", { template: "blank", name: "", goal: "" }),
      "invalid",
    );
    await refused(
      host.call("project.create", { template: "none", name: "A", goal: "B" }),
      "invalid",
    );
    let state = await host.call("project.create", {
      template: "blank",
      name: "Notes",
      goal: "Aim",
    });
    const project = state.blueprint.id;
    assert.equal(state.blueprint.name, "Notes");
    assert.equal(state.evaluation.checks.length, 0);
    assert.equal(state.evaluation.groups.length, 0);
    const edit = async (e, change = next()) => {
      state = await host.call("project.edit", {
        project,
        base: state.blueprint.revision,
        change,
        edit: e,
        instruction: false,
      });
      return state;
    };
    const node = (id, kind) => ({ id, title: id, detail: "", kind, x: 0, y: 0, folded: false });
    await edit({ op: "addNode", node: node("src", "source") });
    await edit({ op: "addNode", node: node("res", "resolver") });
    await edit({ op: "addNode", node: node("gal", "gallery") });
    await edit({
      op: "connect",
      edge: { id: "e1", from: "src", out: "items", to: "res", inlet: "in0" },
    });
    await edit({
      op: "putItem",
      item: { id: "i1", source: "src", bucket: "x", key: "k", variant: "JPG" },
    });
    await edit({
      op: "putCase",
      case: {
        id: "c1",
        node: "res",
        title: "One group",
        inputs: [],
        assertion: "groups",
        field: "",
        expected: "1",
      },
    });
    const kinds = [];
    for (const [kind, field, value] of [
      ["decision", "partition", "key"],
      ["assumption", "preview", "JPG"],
    ]) {
      const result = await edit({
        op: "setValue",
        node: "res",
        field,
        value,
        kind,
        reason: "Because.",
      });
      kinds.push(result.blueprint.records.at(-1).kind);
    }
    assert.deepEqual(kinds, ["decision", "assumption"]);
    assert.equal(state.evaluation.passed, 1);
    const revision = state.blueprint.revision;
    await refused(
      host.call("project.edit", {
        project,
        base: revision,
        change: next(),
        instruction: false,
        edit: {
          op: "connect",
          edge: { id: "e2", from: "src", out: "items", to: "gal", inlet: "groups" },
        },
      }),
      "invalid",
    );
    const after = await host.call("project.open", { project });
    assert.equal(after.blueprint.revision, revision);
    assert.deepEqual(
      after.blueprint.edges.map((e) => e.id),
      ["e1"],
    );

    const inventory = await host.call("project.create", {
      template: "inventory",
      name: "Stock",
      goal: "",
    });
    assert.equal(inventory.blueprint.name, "Stock");
    const opened = await host.call("project.open", { project: inventory.blueprint.id });
    assert.ok(opened.evaluation.groups.length > 0);
    assert.ok(opened.evaluation.checks.length > 0);
  });
});

test("a damaged project is listed, refused and left alone while others keep working", async (t) => {
  await withHost(t, async (host) => {
    const broken = (await frameLab(host)).blueprint.id;
    const other = await host.call("project.create", { template: "inventory", name: "", goal: "" });
    const healthy = other.blueprint.id;
    // The stored file is rewritten while the host is stopped.
    await host.stop();
    const file = join(host.root, "store", "projects", broken + ".json");
    assert.ok(readFileSync(file).length > 0);
    const bytes = Buffer.from("{ this is not json");
    writeFileSync(file, bytes);
    await host.start();
    const { projects } = await host.call("project.list");
    const byId = new Map(projects.map((p) => [p.id, p]));
    assert.equal(typeof byId.get(broken).problem, "string");
    assert.ok(byId.get(broken).problem.length > 0);
    assert.equal(byId.get(healthy).problem, null);
    const reads = [
      ["project.open", {}],
      ["project.export", {}],
      ["project.history", { limit: 5 }],
      ["project.propose", { focus: "pair" }],
    ];
    for (const [method, extra] of reads) {
      await assert.rejects(host.call(method, { project: broken, ...extra }), (error) => {
        assert.equal(error.kind, "damaged", method);
        assert.ok(!error.message.includes(host.root));
        assert.ok(!error.message.includes(broken));
        return true;
      });
    }
    await refused(
      host.call("project.edit", {
        project: broken,
        base: 1,
        change: "no-write",
        edit: { op: "move", positions: [{ id: "pair", x: 1, y: 1 }] },
        instruction: false,
      }),
      "damaged",
    );
    assert.deepEqual(readFileSync(file), bytes);
    const fine = await host.call("project.open", { project: healthy });
    assert.equal(fine.blueprint.id, healthy);
    const moved = await host.call("project.edit", {
      project: healthy,
      base: fine.blueprint.revision,
      change: "healthy-move",
      edit: { op: "move", positions: [{ id: "pair", x: 3, y: 4 }] },
      instruction: false,
    });
    assert.equal(moved.blueprint.revision, fine.blueprint.revision + 1);
    await host.restart();
    assert.deepEqual(readFileSync(file), bytes);
  });
});

test("context preview is stable and lists every active guard", async (t) => {
  await withHost(t, async (host) => {
    const state = await frameLab(host);
    const project = state.blueprint.id;
    const params = {
      project,
      focus: "pair",
      role: "implementation",
      provider: "local",
      excluded: [],
      budget: 1_000_000,
    };
    const a = await host.call("context.preview", params);
    const b = await host.call("context.preview", params);
    assert.equal(a.sha256, b.sha256);
    assert.equal(a.body, b.body);
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
    const replaced = new Set(state.blueprint.records.map((r) => r.supersedes));
    const guards = state.blueprint.records.filter((r) => r.kind === "guard" && !replaced.has(r.id));
    assert.ok(guards.length > 0);
    for (const guard of guards) assert.ok(a.body.includes(guard.id), guard.id);
    assert.equal((await host.call("project.open", { project })).blueprint.revision, 1);

    const { proposal } = await host.call("project.propose", { project, focus: "pair" });
    const withProposal = await host.call("context.preview", { ...params, proposal });
    assert.notEqual(withProposal.sha256, a.sha256);
    await refused(host.call("context.preview", { ...params, budget: 10 }), "invalid");
    await refused(host.call("context.preview", { ...params, focus: "missing" }), "not_found");
    await refused(host.call("context.preview", { ...params, role: "nobody" }), "invalid");
    await refused(host.call("context.preview", { ...params, extra: 1 }), "invalid");
  });
});

test("export returns the deterministic stored JSON", async (t) => {
  await withHost(t, async (host) => {
    const state = await frameLab(host);
    const project = state.blueprint.id;
    const { json } = await host.call("project.export", { project });
    assert.equal(typeof json, "string");
    assert.deepEqual(JSON.parse(json), state.blueprint);
    assert.equal((await host.call("project.export", { project })).json, json);
    assert.equal(
      readFileSync(join(host.root, "store", "projects", project + ".json"), "utf8"),
      json,
    );
    await refused(host.call("project.export", { project: "missing" }), "not_found");
  });
});

// A pantry shelf: its resolver has no partition record, and the engine groups it by key alone.
async function pantry(host) {
  let state = await host.call("project.create", {
    template: "blank",
    name: "Pantry",
    goal: "Count the distinct goods on the shelf.",
  });
  const project = state.blueprint.id;
  const edit = async (e) => {
    state = await host.call("project.edit", {
      project,
      base: state.blueprint.revision,
      change: next(),
      edit: e,
      instruction: false,
    });
  };
  const node = (id, kind) => ({ id, title: id, detail: "", kind, x: 0, y: 0, folded: false });
  const item = (id, bucket, key) => ({ id, source: "shelf", bucket, key, variant: "JPG" });
  await edit({ op: "addNode", node: node("shelf", "source") });
  await edit({ op: "addNode", node: node("tidy", "resolver") });
  await edit({ op: "addNode", node: node("audit", "check") });
  await edit({
    op: "connect",
    edge: { id: "e1", from: "shelf", out: "items", to: "tidy", inlet: "in0" },
  });
  await edit({
    op: "connect",
    edge: { id: "e2", from: "tidy", out: "issues", to: "audit", inlet: "issues" },
  });
  await edit({ op: "putItem", item: item("p1", "jar", "rice") });
  await edit({ op: "putItem", item: item("p2", "bag", "rice") });
  await edit({ op: "putItem", item: item("p3", "jar", "oats") });
  await edit({
    op: "putCase",
    case: {
      id: "c1",
      node: "tidy",
      title: "Three goods",
      inputs: [],
      assertion: "groups",
      field: "",
      expected: "3",
    },
  });
  // A record of another field, so that "every active record is preserved" says something.
  await edit({
    op: "setValue",
    node: "tidy",
    field: "preview",
    value: "JPG",
    kind: "assumption",
    reason: "The common variant.",
  });
  return { project, state };
}

test("the partition of a resolver without a record can be proposed, confirmed and reverted", async (t) => {
  await withHost(t, async (host) => {
    const { project, state } = await pantry(host);
    assert.equal(
      state.blueprint.records.some((r) => r.field === "partition"),
      false,
    );
    assert.deepEqual([state.evaluation.groups.length, state.evaluation.collisions], [2, 1]);
    assert.equal(state.evaluation.passed, 0);

    // The host suggests a correction, and then it can be judged and confirmed.
    const { proposal } = await host.call("project.propose", { project, focus: "tidy" });
    assert.deepEqual(
      [proposal.node, proposal.field, proposal.value],
      ["tidy", "partition", "bucket+key"],
    );
    const { json: stored } = await host.call("project.export", { project });
    const impact = await host.call("project.impact", { project, proposal });
    assert.deepEqual(impact.proposal, proposal);
    assert.deepEqual(impact.before, state.evaluation);
    assert.deepEqual(
      [impact.after.groups.length, impact.after.collisions, impact.after.passed],
      [3, 0, 1],
    );
    assert.deepEqual(
      impact.preserved,
      state.blueprint.records.map((r) => r.id),
    );
    assert.equal(impact.preserved.length, 1);
    assert.deepEqual(impact.affected, ["audit"]);
    // A preview writes nothing.
    assert.equal((await host.call("project.export", { project })).json, stored);
    const preview = await host.call("context.preview", {
      project,
      focus: "tidy",
      role: "implementation",
      provider: "local",
      proposal,
      excluded: [],
      budget: 1_000_000,
    });
    assert.match(preview.sha256, /^[0-9a-f]{64}$/);
    assert.equal((await host.call("project.export", { project })).json, stored);

    // Only the partition of a resolver may be proposed without a record, and it must change.
    const refusal = async (proposal, call, kind, message) => {
      const params = { project, proposal };
      const request =
        call === "project.confirm"
          ? { ...params, base: state.blueprint.revision, change: next() }
          : call === "context.preview"
            ? {
                ...params,
                focus: "tidy",
                role: "implementation",
                provider: "local",
                excluded: [],
                budget: 1_000_000,
              }
            : params;
      await assert.rejects(host.call(call, request), (error) => {
        assert.equal(error.kind, kind);
        assert.equal(error.message, message);
        return true;
      });
    };
    const missing = "Proposal field does not exist.";
    const same = "Proposal does not change the field.";
    for (const call of ["project.impact", "project.confirm", "context.preview"]) {
      await refusal({ ...proposal, field: "formats" }, call, "invalid", missing);
      await refusal({ ...proposal, node: "shelf" }, call, "invalid", missing);
      await refusal({ ...proposal, node: "audit" }, call, "invalid", missing);
    }
    await refusal({ ...proposal, value: "key" }, "project.impact", "invalid", same);
    await refusal({ ...proposal, value: "key" }, "project.confirm", "invalid", same);
    await refusal(
      { ...proposal, value: "stem" },
      "project.impact",
      "invalid",
      "Invalid partition.",
    );
    await refusal(
      { ...proposal, value: "stem" },
      "project.confirm",
      "invalid",
      "Invalid partition.",
    );
    assert.equal((await host.call("project.export", { project })).json, stored);

    // Confirming appends the first record of the field and nothing else.
    const params = { project, base: state.blueprint.revision, change: "confirm-first", proposal };
    const confirmed = await host.call("project.confirm", { ...params, focus: "tidy" });
    assert.equal(confirmed.blueprint.revision, state.blueprint.revision + 1);
    const records = confirmed.blueprint.records;
    assert.deepEqual(records.slice(0, state.blueprint.records.length), state.blueprint.records);
    assert.deepEqual(records.slice(state.blueprint.records.length), [
      {
        id: "D01",
        node: "tidy",
        field: "partition",
        value: "bucket+key",
        kind: "decision",
        origin: "confirmed",
        reason: proposal.reason,
        supersedes: null,
      },
    ]);
    assert.deepEqual(confirmed.evaluation, impact.after);
    assert.equal(confirmed.change.via, "confirm");
    assert.equal(confirmed.change.id, "confirm-first");
    assert.deepEqual(confirmed.change.touched, ["D01"]);
    const history = await host.call("project.history", { project, limit: 50 });
    assert.equal(history.changes.filter((c) => c.via === "confirm").length, 1);
    assert.equal(history.changes[0].id, "confirm-first");

    // The same change ID returns the stored result. A new one has nothing left to change.
    const replay = await host.call("project.confirm", params);
    assert.equal(replay.blueprint.revision, confirmed.blueprint.revision);
    assert.deepEqual(replay.blueprint, confirmed.blueprint);
    assert.deepEqual(replay.change, confirmed.change);
    await refusal(proposal, "project.impact", "invalid", same);
    await assert.rejects(
      host.call("project.confirm", {
        project,
        base: confirmed.blueprint.revision,
        change: "confirm-second",
        proposal,
      }),
      (error) => {
        assert.equal(error.kind, "invalid");
        assert.equal(error.message, same);
        return true;
      },
    );
    assert.equal(
      (await host.call("project.open", { project })).blueprint.revision,
      confirmed.blueprint.revision,
    );

    // Reverting takes the record away again, and unrelated later changes stay.
    const later = await host.call("project.edit", {
      project,
      base: confirmed.blueprint.revision,
      change: "later-item",
      instruction: false,
      edit: {
        op: "putItem",
        item: { id: "p4", source: "shelf", bucket: "bag", key: "salt", variant: "JPG" },
      },
    });
    const reverted = await host.call("project.revert", {
      project,
      base: later.blueprint.revision,
      change: "undo-first",
      target: "confirm-first",
      focus: "tidy",
    });
    assert.equal(reverted.change.via, "revert");
    assert.equal(reverted.blueprint.revision, later.blueprint.revision + 1);
    assert.deepEqual(reverted.blueprint.records, state.blueprint.records);
    assert.equal(reverted.blueprint.items.length, state.blueprint.items.length + 1);
    assert.equal(
      reverted.blueprint.records.some((r) => r.field === "partition"),
      false,
    );
    assert.deepEqual(
      [reverted.evaluation.groups.length, reverted.evaluation.collisions],
      [state.evaluation.groups.length + 1, state.evaluation.collisions],
    );

    // A later change of the same field makes the revert a conflict.
    const again = await host.call("project.confirm", {
      project,
      base: reverted.blueprint.revision,
      change: "confirm-again",
      proposal,
      focus: "tidy",
    });
    assert.equal(again.blueprint.records.at(-1).id, "D01");
    const manual = await host.call("project.edit", {
      project,
      base: again.blueprint.revision,
      change: "manual",
      instruction: false,
      edit: {
        op: "setValue",
        node: "tidy",
        field: "partition",
        value: "key",
        kind: "decision",
        reason: "Back to the key.",
      },
    });
    await refused(
      host.call("project.revert", {
        project,
        base: manual.blueprint.revision,
        change: "undo-again",
        target: "confirm-again",
      }),
      "conflict",
    );
    assert.equal(
      (await host.call("project.open", { project })).blueprint.revision,
      manual.blueprint.revision,
    );
  });
});
