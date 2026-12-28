// The project every handoff test starts from, and the helpers that read a packet by meaning.
//
// The domain is a support desk. Two sources (a mailbox and a hotline) feed two resolvers that
// merge tickets, and both resolvers answer to one checker. A board shows one resolver's groups
// and an audit reads the other's issues. Nothing here has to do with photos, and nothing in the
// tests branches on these names: they are only what this one project happens to be called.
//
// The project is built through the host, from the blank template, by project.edit calls. Its
// history is what a new owner must be able to recover from a packet alone:
//   - a goal and a guard that forbids something,
//   - an assumption of the agent, then the same field confirmed by the user (project.confirm),
//   - another assumption that stays open, and one more that a later run proposes to settle,
//   - one case that fails, and one earlier run that failed on a claude assignee.
// No test calls a model: every host that tests/host.mjs starts has LEMON_EXTERNAL_PROVIDERS=off.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { serve, scratch } from "../host.mjs";

export const BUDGET = 256 * 1024;
export const ROLES = ["implementation", "regression", "verification", "coordinator", "review"];
export const PROVIDERS = ["claude", "codex", "local"];
export const local = { provider: "local", model: null };
export const claude = { provider: "claude", model: null };
export const codex = { provider: "codex", model: null };

// Sentences that must only ever be found where the packet puts history, or nowhere.
export const MARKERS = {
  superseded:
    "Ticket numbers look global, so compare the number alone. SUPERSEDED-MARKER-QUARTZ-41",
  refusedEdit: "REFUSED-EDIT-MARKER-OPAL-17",
  refusedConfirm: "REFUSED-CONFIRM-MARKER-JASPER-29",
  refusedStart: "REFUSED-START-MARKER-ONYX-53",
  refusedStale: "REFUSED-STALE-MARKER-AGATE-61",
};

export const NODE = {
  mailbox: "mailbox",
  hotline: "hotline",
  mergeMail: "merge-mail",
  mergeCalls: "merge-calls",
  board: "board",
  audit: "audit",
};
export const CASE = {
  mailGroups: "case-mail-groups",
  mailCollisions: "case-mail-collisions",
  mailPreview: "case-mail-preview",
  callsOriginals: "case-calls-originals",
  callsGroups: "case-calls-groups",
};
export const NOTE = "NOTE-HOTLINE-RESOLVER: merges phone tickets that carry one ticket number.";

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

/** The host runs with external providers off (tests/host.mjs) and stand-ins that reply at once. */
export async function withHost(t, body) {
  const root = scratch("handoff");
  const server = await serve(root, undefined, { LEMON_STAND_IN_HOLD_MS: "0" });
  server.call = attach(server);
  t.after(async () => {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  });
  return body({ root, call: server.call, pid: server.process.pid });
}

export async function refused(promise, kind) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.kind, kind, error.message);
    assert.match(error.message, /^[A-Z].*[.]$/s);
    return true;
  });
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
export const settled = (host, project, run) =>
  until(host, project, run, (v) => !v.run.active && !v.attempts.some(busy), "settled");

export const sorted = (list) => [...list].sort();
export const parse = (packet) => JSON.parse(packet.body);

/** context.preview with the options a dispatch would carry. */
export function preview(host, project, options) {
  return host.call("context.preview", {
    project,
    focus: options.focus,
    role: options.role ?? "implementation",
    provider: options.provider ?? "local",
    proposal: options.proposal,
    excluded: options.excluded ?? [],
    budget: options.budget ?? BUDGET,
  });
}

/** The two worker packets a run.start with these options would freeze. */
export async function expectFor(host, project, options, assignment) {
  const one = (role, who) => preview(host, project, { ...options, role, provider: who.provider });
  return {
    implementation: (await one("implementation", assignment.implementation)).sha256,
    regression: (await one("regression", assignment.regression)).sha256,
  };
}

/** Everything a run.start needs, fresh from the host, for one proposal. */
export async function startParams(host, world, proposal, assignment, extra = {}) {
  const state = await host.call("project.open", { project: world.project, focus: proposal.node });
  const options = {
    focus: proposal.node,
    proposal,
    excluded: extra.excluded ?? [],
    budget: extra.budget ?? BUDGET,
  };
  return {
    project: world.project,
    command: "start-" + randomUUID(),
    base: state.blueprint.revision,
    proposal,
    implementation: assignment.implementation,
    regression: assignment.regression,
    excluded: options.excluded,
    budget: options.budget,
    expect: await expectFor(host, world.project, options, assignment),
  };
}

// Reading a packet by meaning: by kind, node and field, never by position.
export const where = (list, node, field) =>
  list.filter((r) => r.node === node && r.field === field);
export function theOne(list, what) {
  assert.equal(list.length, 1, what + ": expected exactly one, found " + list.length);
  return list[0];
}
export const current = (body, node, field) => {
  const all = [...body.current.decisions, ...body.current.guards, ...body.current.assumptions];
  return where(all, node, field);
};

/** Every JSON path in value whose key or string satisfies test. */
export function find(value, test, path = "") {
  const found = [];
  if (typeof value === "string") {
    if (test(value, "")) found.push(path);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => found.push(...find(v, test, path + "[" + i + "]")));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (test(null, k)) found.push(path + "." + k);
      found.push(...find(v, test, path + "." + k));
    }
  }
  return found;
}
export const wherever = (body, text) => find(body, (s) => s !== null && s.includes(text));

/**
 * Builds the project and its history through the host and returns what the tests need.
 * With earlier = false the history stops before the earlier failed run.
 */
export async function build(host, { earlier = true } = {}) {
  const created = await host.call("project.create", {
    template: "blank",
    name: "Support desk",
    goal: "Keep every customer ticket in exactly one thread, whichever channel it arrived by.",
  });
  const project = created.blueprint.id;
  let state = created;
  let n = 0;
  const write = async (method, params) => {
    state = await host.call(method, {
      project,
      base: state.blueprint.revision,
      change: "world-" + ++n,
      ...params,
    });
    return state;
  };
  const edit = (e, instruction = false) => write("project.edit", { edit: e, instruction });
  const node = (id, title, detail, kind, x) =>
    edit({ op: "addNode", node: { id, title, detail, kind, x, y: 0, folded: false } });
  await node(NODE.mailbox, "Mailbox", "Tickets that arrive by e-mail.", "source", 0);
  await node(NODE.hotline, "Hotline", "Tickets that arrive by phone.", "source", 0);
  await node(
    NODE.mergeMail,
    "Merge mail",
    "Merges mail tickets that carry one number.",
    "resolver",
    200,
  );
  await node(NODE.mergeCalls, "Merge calls", NOTE, "resolver", 200);
  await node(NODE.board, "Ticket board", "Shows the merged mail tickets.", "gallery", 400);
  await node(NODE.audit, "Audit", "Reports problems of the merged calls.", "check", 400);
  const edge = (id, from, out, to, inlet) =>
    edit({ op: "connect", edge: { id, from, out, to, inlet } });
  await edge("edge-mail-in", NODE.mailbox, "items", NODE.mergeMail, "in0");
  await edge("edge-calls-in", NODE.hotline, "items", NODE.mergeCalls, "in0");
  await edge("edge-board", NODE.mergeMail, "groups", NODE.board, "groups");
  await edge("edge-audit", NODE.mergeCalls, "issues", NODE.audit, "issues");
  const item = (id, source, bucket, key, variant) =>
    edit({ op: "putItem", item: { id, source, bucket, key, variant } });
  await item("item-m1", NODE.mailbox, "emea", "T-100", "reply");
  await item("item-m2", NODE.mailbox, "apac", "T-100", "reply");
  await item("item-m3", NODE.mailbox, "emea", "T-200", "reply");
  await item("item-m4", NODE.mailbox, "emea", "T-200", "note");
  await item("item-h1", NODE.hotline, "emea", "T-300", "call");
  await item("item-h2", NODE.hotline, "apac", "T-300", "call");
  await item("item-h3", NODE.hotline, "emea", "T-400", "voicemail");
  const put = (id, at, title, inputs, assertion, expected) =>
    edit({ op: "putCase", case: { id, node: at, title, inputs, assertion, field: "", expected } });
  await put(CASE.mailGroups, NODE.mergeMail, "Mail makes three threads", [], "groups", "3");
  await put(
    CASE.mailCollisions,
    NODE.mergeMail,
    "No mail thread spans regions",
    [],
    "collisions",
    "0",
  );
  await put(
    CASE.mailPreview,
    NODE.mergeMail,
    "A reply is the mail preview",
    ["item-m3", "item-m4"],
    "preview",
    "reply",
  );
  await put(CASE.callsOriginals, NODE.mergeCalls, "Every call is kept", [], "originals", "3");
  await put(CASE.callsGroups, NODE.mergeCalls, "Calls make three threads", [], "groups", "3");

  // Requests the host refuses. What they said must never reach a packet.
  const old = state.blueprint.revision;
  await refused(
    host.call("project.edit", {
      project,
      base: old,
      change: "refused-edit",
      instruction: false,
      edit: {
        op: "setValue",
        node: "nobody",
        field: "partition",
        value: "key",
        kind: "decision",
        reason: MARKERS.refusedEdit,
      },
    }),
    "invalid",
  );
  await refused(
    host.call("project.edit", {
      project,
      base: old - 1,
      change: "refused-stale",
      instruction: false,
      edit: {
        op: "setValue",
        node: NODE.mergeMail,
        field: "partition",
        value: "key",
        kind: "decision",
        reason: MARKERS.refusedStale,
      },
    }),
    "stale",
  );

  const setValue = (at, field, value, kind, reason, instruction) =>
    edit({ op: "setValue", node: at, field, value, kind, reason }, instruction);
  // The agent assumed one thing, and the user later confirmed another for the same field.
  await setValue(NODE.mergeMail, "partition", "key", "assumption", MARKERS.superseded);
  await setValue(NODE.mergeMail, "preview", "reply", "decision", "Show the latest reply.");
  await setValue(
    NODE.mergeMail,
    "keep-originals",
    "Never delete or rewrite an original ticket while merging.",
    "guard",
    "The user forbids losing a ticket.",
    true,
  );
  await setValue(
    NODE.mergeCalls,
    "partition",
    "key",
    "assumption",
    "The agent guessed that phone tickets reuse one number worldwide.",
  );
  await setValue(
    NODE.mergeCalls,
    "preview",
    "call",
    "assumption",
    "The agent guessed that the call is the best preview.",
  );
  await refused(
    host.call("project.confirm", {
      project,
      base: state.blueprint.revision,
      change: "refused-confirm",
      proposal: {
        node: "nobody",
        field: "partition",
        value: "bucket+key",
        reason: MARKERS.refusedConfirm,
      },
    }),
    "not_found",
  );
  const confirmedReason = "Ticket numbers restart in every region, so keep regions apart.";
  await write("project.confirm", {
    proposal: {
      node: NODE.mergeMail,
      field: "partition",
      value: "bucket+key",
      reason: confirmedReason,
    },
    focus: NODE.mergeMail,
  });

  const world = {
    project,
    confirmedReason,
    settleCalls: (await host.call("project.propose", { project, focus: NODE.mergeCalls })).proposal,
    swapPreview: {
      node: NODE.mergeCalls,
      field: "preview",
      value: "voicemail",
      reason: "Show the voicemail as the call preview.",
    },
  };
  assert.deepEqual(
    [world.settleCalls.node, world.settleCalls.field, world.settleCalls.value],
    [NODE.mergeCalls, "partition", "bucket+key"],
  );
  if (earlier) world.earlier = await earlierRun(host, world);
  return world;
}

/**
 * One earlier run that failed. Its implementation went to a claude assignee, which ends at once
 * as spawnFailed on these hosts. It was then handed to a local worker, whose candidate left the
 * failing case failing, and the user rejected it. Both failures are stored observations.
 */
async function earlierRun(host, world) {
  const { project, swapPreview } = world;
  const first = await startParams(host, world, swapPreview, {
    implementation: claude,
    regression: local,
  });
  const started = await host.call("run.start", first);
  const run = started.run.id;
  const blocked = await settled(host, project, run);
  assert.equal(blocked.run.state, "blocked");
  assert.equal(
    blocked.attempts.find((a) => a.role === "implementation").failure.kind,
    "spawnFailed",
  );
  const next = await host.call("run.packet", {
    project,
    run,
    task: "implementation",
    provider: "local",
  });
  await host.call("run.assign", {
    project,
    run,
    command: "earlier-assign",
    task: "implementation",
    assignment: local,
    expect: next.packet.sha256,
  });
  const verified = await settled(host, project, run);
  assert.deepEqual([verified.run.state, verified.run.passed], ["verified", false]);
  await host.call("run.reject", {
    project,
    run,
    command: "earlier-reject",
    reason: "The failing case still fails.",
  });
  return run;
}
