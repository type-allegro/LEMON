// What the host accepts where the client picks a name (tests/boundary.test.mjs, test 2).
//
// An ID or a field name in the ID alphabet is accepted, also NUL, CON and COM1, because an ID is
// never a path. An unknown focus falls back to the first resolver (docs/protocol.md). Each
// scenario here makes the call valid in everything but the value under test, in a state where the
// host has no other reason to refuse it. The caller walks the host root afterwards.
import assert from "node:assert/strict";
import { freshId } from "./lib.mjs";
import { fixture, write } from "./fixture.mjs";

const LOCAL = { provider: "local", model: null };
const BUDGET = 256 * 1024;

let counter = 0;
const unique = (prefix) => `${prefix}${++counter}`;

/** A move of the first feature to a place that no earlier move used. */
const move = (c) => ({
  op: "move",
  positions: [{ id: c.node, x: 1000 + ++counter, y: 1 }],
});

async function propose(h, c) {
  return (await h.raw.ok("project.propose", { project: c.project, focus: c.node })).proposal;
}

async function revision(h, c) {
  return c.revision();
}

/** The two digests that a run on `proposal` is started with. */
async function previewsOf(h, c, proposal) {
  const previews = {};
  for (const role of ["implementation", "regression"]) {
    previews[role] = (
      await h.raw.ok("context.preview", {
        project: c.project,
        focus: c.node,
        role,
        provider: "local",
        proposal,
        excluded: [],
        budget: BUDGET,
      })
    ).sha256;
  }
  return previews;
}

/** A field with this name on the first feature, so that a proposal can name it. */
async function withField(h, c, field) {
  await write(h, c.project, {
    op: "setValue",
    node: c.node,
    field,
    value: "before",
    kind: "assumption",
    reason: "A field to propose a value for.",
  });
  return { node: c.node, field, value: "after", reason: "A value to try." };
}

/**
 * An unknown focus is served with the first resolver, as an omitted one is. The two replies are
 * the same in every field, the generated code too: it names the resolver it runs, never the text
 * it was given.
 */
async function sameAsOmitted(h, c, got) {
  const plain = await h.raw.ok("project.open", { project: c.project });
  assert.deepEqual(got.result.evaluation, plain.evaluation, "an unknown focus is an omitted one");
}

/** A run that has not started its attempts: every task is ready and the run is paused. */
async function heldRun(h, c) {
  const started = await h.raw.ok("run.start", {
    project: c.project,
    command: freshId("start"),
    base: await c.revision(),
    proposal: c.proposal,
    implementation: LOCAL,
    regression: LOCAL,
    excluded: [],
    budget: BUDGET,
    expect: c.previews,
    hold: true,
  });
  return started.run.id;
}

/** A held run with its implementation task cancelled: the run is blocked and still held. */
async function blockedRun(h, c) {
  const run = await heldRun(h, c);
  await h.raw.ok("run.cancel", {
    project: c.project,
    run,
    command: freshId("cmd"),
    task: "implementation",
  });
  return run;
}

/** Calls that make a project with one run in the state the command needs. `each` gets a project of its own. */
const RUNS = {
  "run.approve": async (h, c, v) => ({
    method: "run.approve",
    params: { project: c.project, run: c.run, command: v },
  }),
  "run.reject": async (h, c, v) => ({
    method: "run.reject",
    params: { project: c.project, run: c.run, command: v, reason: "Not now." },
  }),
  "run.recheck": async (h, c, v) => {
    await write(h, c.project, {
      op: "setValue",
      node: c.node,
      field: "preview",
      value: "JPG",
      kind: "assumption",
      reason: "The meaning changes after the run was dispatched.",
    });
    return {
      method: "run.recheck",
      params: {
        project: c.project,
        run: c.run,
        command: v,
        base: await c.revision(),
        expect: await previewsOf(h, c, c.proposal),
      },
    };
  },
  "run.cancel": async (h, c, v) => ({
    method: "run.cancel",
    params: { project: c.project, run: await heldRun(h, c), command: v },
  }),
  "run.resume": async (h, c, v) => ({
    method: "run.resume",
    params: { project: c.project, run: await heldRun(h, c), command: v },
  }),
  "run.assign": async (h, c, v) => ({
    method: "run.assign",
    params: {
      project: c.project,
      run: await heldRun(h, c),
      command: v,
      task: "implementation",
      assignment: LOCAL,
      expect: c.previews.implementation,
    },
  }),
  "run.retry": async (h, c, v) => ({
    method: "run.retry",
    params: {
      project: c.project,
      run: await blockedRun(h, c),
      command: v,
      task: "implementation",
      expect: c.previews.implementation,
    },
  }),
  "run.pause": async (h, c, v) => {
    const run = await blockedRun(h, c);
    await h.raw.ok("run.resume", { project: c.project, run, command: freshId("cmd") });
    return { method: "run.pause", params: { project: c.project, run, command: v } };
  },
};

/**
 * `shared`: one project serves every value. Otherwise each value gets a project of its own, with a
 * settled run when `run` is set. `call` returns what to send. `check` is run on a successful reply.
 */
const SCENARIOS = {
  "project.open focus": {
    call: async (h, c, v) => ({ method: "project.open", params: { project: c.project, focus: v } }),
    check: sameAsOmitted,
  },
  "project.edit focus": {
    call: async (h, c, v) => ({
      method: "project.edit",
      params: {
        project: c.project,
        base: await revision(h, c),
        change: freshId("chg"),
        instruction: false,
        edit: move(c),
        focus: v,
      },
    }),
    check: sameAsOmitted,
  },
  "project.confirm focus": {
    call: async (h, c, v) => ({
      method: "project.confirm",
      params: {
        project: c.project,
        base: await revision(h, c),
        change: freshId("chg"),
        proposal: await propose(h, c),
        focus: v,
      },
    }),
    check: sameAsOmitted,
  },
  "project.revert focus": {
    call: async (h, c, v) => {
      const moved = await write(h, c.project, move(c));
      return {
        method: "project.revert",
        params: {
          project: c.project,
          base: await revision(h, c),
          change: freshId("chg"),
          target: moved.change.id,
          focus: v,
        },
      };
    },
    check: sameAsOmitted,
  },
  "project.edit change": {
    call: async (h, c, v) => ({
      method: "project.edit",
      params: {
        project: c.project,
        base: await revision(h, c),
        change: v,
        instruction: false,
        edit: move(c),
      },
    }),
  },
  "project.confirm change": {
    call: async (h, c, v) => ({
      method: "project.confirm",
      params: {
        project: c.project,
        base: await revision(h, c),
        change: v,
        proposal: await propose(h, c),
      },
    }),
  },
  "project.revert change": {
    call: async (h, c, v) => {
      const moved = await write(h, c.project, move(c));
      return {
        method: "project.revert",
        params: {
          project: c.project,
          base: await revision(h, c),
          change: v,
          target: moved.change.id,
        },
      };
    },
  },
  "project.edit edit.addNode.node.id": {
    call: async (h, c, v) => ({
      method: "project.edit",
      params: {
        project: c.project,
        base: await revision(h, c),
        change: freshId("chg"),
        instruction: false,
        edit: {
          op: "addNode",
          node: { id: v, title: "T", detail: "", kind: "feature", x: 1, y: 2, folded: false },
        },
      },
    }),
  },
  "project.edit edit.connect.edge.id": {
    call: async (h, c, v) => {
      const to = unique("resolver-");
      await write(h, c.project, {
        op: "addNode",
        node: { id: to, title: "R", detail: "", kind: "resolver", x: 1, y: 2, folded: false },
      });
      return {
        method: "project.edit",
        params: {
          project: c.project,
          base: await revision(h, c),
          change: freshId("chg"),
          instruction: false,
          edit: {
            op: "connect",
            edge: { id: v, from: c.source, out: "items", to, inlet: "in0" },
          },
        },
      };
    },
  },
  "project.edit edit.setValue.field": {
    call: async (h, c, v) => ({
      method: "project.edit",
      params: {
        project: c.project,
        base: await revision(h, c),
        change: freshId("chg"),
        instruction: false,
        edit: {
          op: "setValue",
          node: c.node,
          field: v,
          value: "JPG",
          kind: "assumption",
          reason: "Why.",
        },
      },
    }),
  },
  "project.edit edit.putCase.case.id": {
    call: async (h, c, v) => ({
      method: "project.edit",
      params: {
        project: c.project,
        base: await revision(h, c),
        change: freshId("chg"),
        instruction: false,
        edit: {
          op: "putCase",
          case: {
            id: v,
            node: c.node,
            title: "T",
            inputs: [c.item],
            assertion: "groups",
            field: "",
            expected: "1",
          },
        },
      },
    }),
  },
  "project.edit edit.putCase.case.field": {
    call: async (h, c, v) => ({
      method: "project.edit",
      params: {
        project: c.project,
        base: await revision(h, c),
        change: freshId("chg"),
        instruction: false,
        edit: {
          op: "putCase",
          case: {
            id: unique("case-"),
            node: c.node,
            title: "T",
            inputs: [c.item],
            assertion: "groups",
            field: v,
            expected: "1",
          },
        },
      },
    }),
  },
  "project.edit edit.putItem.item.id": {
    call: async (h, c, v) => ({
      method: "project.edit",
      params: {
        project: c.project,
        base: await revision(h, c),
        change: freshId("chg"),
        instruction: false,
        edit: {
          op: "putItem",
          item: { id: v, source: c.source, bucket: "b", key: "k", variant: "JPG" },
        },
      },
    }),
  },
  "project.impact proposal.field": {
    call: async (h, c, v) => ({
      method: "project.impact",
      params: { project: c.project, proposal: await withField(h, c, v) },
    }),
  },
  "project.confirm proposal.field": {
    call: async (h, c, v) => {
      const proposal = await withField(h, c, v);
      return {
        method: "project.confirm",
        params: {
          project: c.project,
          base: await revision(h, c),
          change: freshId("chg"),
          proposal,
        },
      };
    },
  },
  "context.preview proposal.field": {
    call: async (h, c, v) => ({
      method: "context.preview",
      params: {
        project: c.project,
        focus: c.node,
        role: "implementation",
        provider: "local",
        proposal: await withField(h, c, v),
        excluded: [],
        budget: BUDGET,
      },
    }),
  },
  "run.start proposal.field": {
    call: async (h, c, v) => {
      const proposal = await withField(h, c, v);
      return {
        method: "run.start",
        params: {
          project: c.project,
          command: freshId("cmd"),
          base: await revision(h, c),
          proposal,
          implementation: LOCAL,
          regression: LOCAL,
          excluded: [],
          budget: BUDGET,
          expect: await previewsOf(h, c, proposal),
          hold: true,
        },
      };
    },
  },
  "run.start command": {
    each: true,
    call: async (h, c, v) => ({
      method: "run.start",
      params: {
        project: c.project,
        command: v,
        base: await revision(h, c),
        proposal: c.proposal,
        implementation: LOCAL,
        regression: LOCAL,
        excluded: [],
        budget: BUDGET,
        expect: c.previews,
        hold: true,
      },
    }),
  },
};

for (const [key, call] of Object.entries(RUNS)) {
  SCENARIOS[`${key} command`] = { each: true, run: true, call };
}

/** The targets that have a scenario. The test fails when an accepted target has none. */
export const scenarioFor = (entry) => SCENARIOS[`${entry.method} ${entry.name}`];

/**
 * Makes the calls of one target with each value, on a host that this target alone uses. Returns
 * the reply of each. `shared` projects are made once.
 */
export async function acceptCalls(host, entry, values) {
  const scenario = scenarioFor(entry);
  assert.ok(scenario, `no scenario for ${entry.method} ${entry.name}`);
  let shared;
  const replies = [];
  for (const [name, value] of values) {
    let c;
    if (scenario.each) c = await fixture(host, { withRun: Boolean(scenario.run) });
    else c = shared ??= await fixture(host, { withRun: false });
    const { method, params } = await scenario.call(host, c, value);
    const got = await host.raw.call(method, params);
    replies.push({ name, value, got });
    if (got.result && scenario.check) await scenario.check(host, c, got, value);
  }
  return replies;
}
