import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  CASE,
  MARKERS,
  NODE,
  NOTE,
  PROVIDERS,
  ROLES,
  build,
  claude,
  codex,
  current,
  expectFor,
  find,
  local,
  parse,
  preview,
  refused,
  settled,
  sorted,
  startParams,
  theOne,
  where,
  wherever,
  withHost,
} from "./handoff/world.mjs";

// A new owner, a worker or a person, gets one packet and nothing else. These tests build a project
// by edits through the real host, give it a history, and then read the packets the host hands out
// by meaning, not by position. No test calls a model: every host of tests/host.mjs has
// LEMON_EXTERNAL_PROVIDERS=off, so a claude or codex attempt ends at once as spawnFailed.

const FOCI = [NODE.mergeMail, NODE.mergeCalls];
const WRITES = {
  implementation: ["blueprint.mjs"],
  regression: ["regression.mjs"],
  verification: [],
  coordinator: [],
  review: [],
};
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const flip = (digest) => digest.replace(/^./, (c) => (c === "0" ? "1" : "0"));
const opened = (host, world, focus = NODE.mergeCalls) =>
  host.call("project.open", { project: world.project, focus });
const activeOf = (blueprint) => {
  const replaced = new Set(blueprint.records.map((r) => r.supersedes).filter(Boolean));
  return {
    active: blueprint.records.filter((r) => !replaced.has(r.id)),
    old: blueprint.records.filter((r) => replaced.has(r.id)),
  };
};
const everyone = (body) => [
  ...body.current.decisions,
  ...body.current.guards,
  ...body.current.assumptions,
];
const told = (body) => [...body.observations.current, ...body.observations.historical];

/** What the host stores for a project and its runs. A refusal must leave all of it as it was. */
async function stored(host, world) {
  const runs = (await host.call("run.list", { project: world.project })).runs;
  const events = {};
  for (const run of runs) {
    events[run.id] = (
      await host.call("run.events", { project: world.project, run: run.id, after: 0, limit: 1000 })
    ).events;
  }
  return {
    exported: (await host.call("project.export", { project: world.project })).json,
    history: (await host.call("project.history", { project: world.project, limit: 500 })).changes,
    runs,
    events,
    status: await host.call("host.status"),
  };
}

test("every role gets a packet that restores the state of the project", async (t) => {
  await withHost(t, async (host) => {
    const world = await build(host);
    const state = await opened(host, world);
    const { active, old } = activeOf(state.blueprint);
    // What the history made of this project, found by meaning.
    const confirmed = theOne(where(active, NODE.mergeMail, "partition"), "confirmed field");
    const superseded = theOne(old, "superseded assumption");
    assert.deepEqual(
      [confirmed.kind, confirmed.origin, confirmed.supersedes],
      ["decision", "confirmed", superseded.id],
    );
    assert.deepEqual([superseded.kind, superseded.origin], ["assumption", "agent"]);
    assert.equal(superseded.reason, MARKERS.superseded);
    assert.equal(active.length, 5);

    for (const focus of FOCI) {
      for (const role of ROLES) {
        const what = role + " on " + focus;
        const packet = await preview(host, world.project, {
          focus,
          role,
          proposal: world.settleCalls,
        });
        const body = parse(packet);
        assert.equal(body.schema, "lemon.context.v1", what);
        assert.deepEqual([body.role, body.focus, body.provider], [role, focus, "local"], what);
        assert.equal(packet.fingerprint, state.fingerprint, what);
        assert.equal(body.fingerprint, state.fingerprint, what);

        // The goal.
        assert.equal(body.project.goal, state.blueprint.goal, what);
        assert.equal(body.project.id, world.project, what);

        // Every current value, with its kind, origin and reason, exactly once, under its kind.
        assert.equal(everyone(body).length, active.length, what);
        for (const record of active) {
          const found = theOne(current(body, record.node, record.field), what + " " + record.field);
          assert.deepEqual(found, record, what + " " + record.field);
          const list = { decision: "decisions", guard: "guards", assumption: "assumptions" }[
            record.kind
          ];
          assert.ok(
            body.current[list].some((r) => r.id === record.id),
            what + ": " + record.id + " is listed as a " + record.kind,
          );
        }

        // The guard forbids something, and it is a guard, not a decision.
        const guard = theOne(where(body.current.guards, NODE.mergeMail, "keep-originals"), what);
        assert.deepEqual([guard.kind, guard.origin], ["guard", "instruction"]);
        assert.match(guard.value, /^Never delete or rewrite an original ticket/);
        assert.equal(where(body.current.decisions, NODE.mergeMail, "keep-originals").length, 0);

        // The confirmed decision is current. The assumption it replaced is history only.
        const decision = theOne(current(body, NODE.mergeMail, "partition"), what);
        assert.deepEqual(
          [decision.kind, decision.origin, decision.value, decision.reason, decision.supersedes],
          ["decision", "confirmed", "bucket+key", world.confirmedReason, superseded.id],
        );
        assert.ok(body.current.decisions.some((r) => r.id === decision.id));
        assert.deepEqual(body.superseded, [superseded], what);
        // The old record's ID occurs in the current values once: as the decision's pointer to it.
        assert.deepEqual(
          find(body.current, (text) => text === superseded.id),
          [".decisions[" + body.current.decisions.indexOf(decision) + "].supersedes"],
          what,
        );
        assert.equal(JSON.stringify(body.current).includes(MARKERS.superseded), false, what);
        assert.equal(
          body.current.assumptions.some((r) => r.id === superseded.id),
          false,
          what,
        );

        // The assumptions still open are assumptions of the agent, never decisions.
        for (const field of ["partition", "preview"]) {
          const open = theOne(current(body, NODE.mergeCalls, field), what + " open " + field);
          assert.deepEqual([open.kind, open.origin], ["assumption", "agent"], what);
          assert.ok(
            body.current.assumptions.some((r) => r.id === open.id),
            what,
          );
          assert.equal(
            body.current.decisions.some((r) => r.id === open.id),
            false,
            what,
          );
          assert.equal(open.supersedes, null);
        }
        assert.equal(body.current.assumptions.length, 2, what);
        assert.equal(body.current.decisions.length, 2, what);
        assert.equal(body.current.guards.length, 1, what);

        // The failed observations: the earlier run's failure and the failing case.
        const failure = theOne(
          told(body).filter((o) => o.author === "runtime"),
          what + " runtime failure",
        );
        assert.match(
          failure.message,
          /^Implementation attempt 1 with claude failed: spawnFailed[.]$/,
        );
        assert.equal(failure.node, NODE.mergeCalls);
        assert.equal(failure.caseId, null);
        const failing = theOne(
          told(body).filter((o) => o.caseId === CASE.callsGroups),
          what + " failing case",
        );
        assert.deepEqual([failing.expected, failing.observed], ["3", "2"], what);
        assert.equal(failing.node, NODE.mergeCalls);
        for (const o of [failure, failing]) {
          assert.equal(o.fingerprint, state.fingerprint);
          assert.ok(body.observations.current.some((x) => x.id === o.id));
        }
        assert.equal(body.observations.authoritative, false);
        assert.equal(told(body).length, 2, what);
        const evaluation = state.evaluation.checks.filter((c) => !c.passed);
        assert.deepEqual(
          evaluation.map((c) => c.id),
          [CASE.callsGroups],
          "exactly one case fails in the project",
        );

        // The shared checker contract, the same for every role.
        assert.deepEqual(Object.keys(body.checker).sort(), [
          "counts",
          "inputs",
          "partition",
          "preview",
          "scope",
          "value",
        ]);
        for (const text of Object.values(body.checker)) {
          assert.equal(typeof text, "string");
          assert.ok(text.length > 0);
        }
        assert.match(body.checker.scope, /every case/i);

        // Every case of the shared checker, including those of the other resolver, with its
        // inputs, and the items and wiring they run on.
        assert.deepEqual(body.cases, state.blueprint.cases, what);
        assert.deepEqual(sorted(body.cases.map((c) => c.id)), sorted(Object.values(CASE)), what);
        for (const resolver of FOCI)
          assert.ok(
            body.cases.some((c) => c.node === resolver),
            what + ": a case of " + resolver,
          );
        assert.deepEqual(body.items, state.blueprint.items, what);
        assert.deepEqual(body.edges, state.blueprint.edges, what);
        assert.deepEqual(
          body.nodes.map((n) => [n.id, n.kind, n.title]),
          state.blueprint.nodes.map((n) => [n.id, n.kind, n.title]),
          what,
        );

        // The proposal under review, what the receiver may write and who may approve.
        assert.deepEqual(body.proposal, world.settleCalls, what);
        // An implementation is also told the one record its proposal addresses.
        assert.deepEqual(
          body.allowedWrites,
          role === "implementation"
            ? [...WRITES[role], "record:" + world.settleCalls.node + "/" + world.settleCalls.field]
            : WRITES[role],
          what,
        );
        assert.equal(body.canApprove, false, what);
        assert.match(body.authority, /Only a human can confirm/);
        assert.deepEqual(body.progress, { authoritative: false, priorRoleReports: [] });

        // Everything in the project is accounted for as included.
        const ids = [
          "goal",
          ...state.blueprint.nodes.map((n) => n.id),
          ...state.blueprint.edges.map((e) => e.id),
          ...state.blueprint.items.map((i) => i.id),
          ...state.blueprint.cases.map((c) => c.id),
          ...state.blueprint.records.map((r) => r.id),
          ...told(body).map((o) => o.id),
          "proposal",
        ];
        for (const id of ids) assert.ok(packet.included.includes(id), what + ": " + id);
        assert.equal(packet.bytes, Buffer.byteLength(packet.body));
        assert.equal(packet.sha256, sha256(packet.body));
      }
    }
  });
});

test("a packet carries no conversation: not a superseded sentence outside history, not a refused one", async (t) => {
  await withHost(t, async (host) => {
    const world = await build(host);
    const exported = (await host.call("project.export", { project: world.project })).json;
    const start = await startParams(host, world, world.settleCalls, {
      implementation: local,
      regression: local,
    });
    const run = (await host.call("run.start", start)).run.id;
    await settled(host, world.project, run);
    const frozen = [];
    for (const task of ["implementation", "regression"]) {
      frozen.push(await host.call("run.packet", { project: world.project, run, task }));
    }

    const packets = [];
    for (const focus of FOCI) {
      for (const role of ROLES) {
        for (const proposal of [undefined, world.settleCalls]) {
          packets.push(await preview(host, world.project, { focus, role, proposal }));
        }
      }
    }
    for (const result of frozen) packets.push(result.packet);
    assert.equal(packets.length, 22);

    for (const packet of packets) {
      const body = parse(packet);
      // The sentence of a superseded record is history, and only there.
      const paths = wherever(body, MARKERS.superseded);
      assert.equal(paths.length, 1, packet.role + ": the superseded sentence is listed once");
      assert.match(paths[0], /^[.]superseded\[0\][.]reason$/);
      // A sentence only a refused request carried is nowhere.
      for (const marker of [MARKERS.refusedEdit, MARKERS.refusedConfirm, MARKERS.refusedStale]) {
        assert.deepEqual(wherever(body, marker), [], marker);
        assert.equal(packet.body.includes(marker), false, marker);
      }
      // No transcript, message or chat field. A stored Observation has a `message`: it is the
      // sentence of a check or of the runtime (ui/contract.ts), never what someone said, so it
      // is the one place a field of that name may appear.
      const named = find(
        body,
        (_, key) => key !== null && /transcript|message|chat|convers|dialog/i.test(key),
      );
      assert.deepEqual(
        named.filter(
          (path) => !/^[.]observations[.](current|historical)\[\d+\][.]message$/.test(path),
        ),
        [],
      );
      assert.deepEqual(
        Object.keys(body).filter((key) => /transcript|message|chat|convers|dialog/i.test(key)),
        [],
      );
    }
    // The refused requests stored nothing, and what the run was refused is not in the project.
    for (const marker of [MARKERS.refusedEdit, MARKERS.refusedConfirm, MARKERS.refusedStale]) {
      assert.equal(exported.includes(marker), false, marker);
    }
    assert.ok(
      exported.includes(MARKERS.superseded),
      "the superseded sentence is stored as history",
    );

    // A run.start the host refuses stores nothing and leaks nothing into the next packet.
    const before = await stored(host, world);
    await refused(
      host.call("run.start", {
        ...start,
        command: "refused-start",
        proposal: { ...world.settleCalls, reason: MARKERS.refusedStart },
      }),
      "stale",
    );
    assert.deepEqual(await stored(host, world), before);
    const next = await preview(host, world.project, {
      focus: NODE.mergeCalls,
      role: "implementation",
      proposal: world.settleCalls,
    });
    assert.equal(next.body.includes(MARKERS.refusedStart), false);
    assert.equal(
      (await host.call("project.export", { project: world.project })).json.includes(
        MARKERS.refusedStart,
      ),
      false,
    );
  });
});

test("a passing check settles nothing: verified and approved are different from assumed", async (t) => {
  await withHost(t, async (host) => {
    const world = await build(host);
    const options = { focus: NODE.mergeCalls, role: "implementation" };
    const baseline = await opened(host, world);
    const first = await preview(host, world.project, { ...options, proposal: world.settleCalls });
    const target = theOne(
      where(baseline.blueprint.records, NODE.mergeCalls, "partition"),
      "the field the run settles",
    );
    const other = theOne(
      where(baseline.blueprint.records, NODE.mergeCalls, "preview"),
      "the assumption the run leaves open",
    );
    assert.deepEqual([target.kind, target.origin], ["assumption", "agent"]);
    assert.deepEqual([other.kind, other.origin], ["assumption", "agent"]);

    const start = await startParams(host, world, world.settleCalls, {
      implementation: local,
      regression: local,
    });
    const run = (await host.call("run.start", start)).run.id;
    const view = await settled(host, world.project, run);
    assert.deepEqual([view.run.state, view.run.passed], ["verified", true]);
    assert.ok(view.verification.checks.every((c) => c.passed));
    assert.equal(view.verification.checks.length, baseline.blueprint.cases.length);

    // Every check passes for the candidate, and nothing about any record changed. The next packet
    // is the same one, byte for byte, so no kind, origin or value moved.
    const verified = await opened(host, world);
    assert.deepEqual(verified.blueprint, baseline.blueprint);
    assert.equal(verified.fingerprint, baseline.fingerprint);
    const second = await preview(host, world.project, { ...options, proposal: world.settleCalls });
    assert.equal(second.body, first.body);
    assert.equal(second.sha256, first.sha256);
    const unapproved = parse(second);
    assert.equal(
      theOne(current(unapproved, NODE.mergeCalls, "partition")).kind,
      "assumption",
      "a verified candidate is not yet a decision",
    );

    // Approval is the only step that makes a decision.
    const approved = await host.call("run.approve", {
      project: world.project,
      run,
      command: "approve-handoff",
    });
    assert.equal(approved.change.via, "run");
    const after = await opened(host, world);
    assert.equal(after.blueprint.revision, baseline.blueprint.revision + 1);
    assert.ok(after.evaluation.checks.every((c) => c.passed));

    for (const role of ROLES) {
      const packet = await preview(host, world.project, { ...options, role });
      const body = parse(packet);
      const what = role;
      // The approved value is a decision. The host names its origin "confirmed", as it does for a
      // decision the user confirms directly. It replaced the assumption, which is history now.
      const decided = theOne(current(body, NODE.mergeCalls, "partition"), what);
      assert.deepEqual(
        [decided.kind, decided.origin, decided.value, decided.reason, decided.supersedes],
        ["decision", "confirmed", "bucket+key", world.settleCalls.reason, target.id],
        what,
      );
      assert.deepEqual(approved.change.touched, [decided.id]);
      assert.ok(
        body.current.decisions.some((r) => r.id === decided.id),
        what,
      );
      assert.equal(
        body.current.assumptions.some((r) => r.id === target.id),
        false,
        what,
      );
      assert.ok(
        body.superseded.some((r) => r.id === target.id),
        what,
      );
      assert.equal(
        body.superseded.find((r) => r.id === target.id).kind,
        "assumption",
        "the old value is kept as it was",
      );

      // The other assumption is still an assumption, with its old origin and reason, though every
      // check passes.
      const still = theOne(current(body, NODE.mergeCalls, "preview"), what);
      assert.deepEqual(still, other, what);
      assert.deepEqual(body.current.assumptions, [other], what);
      assert.equal(
        body.current.decisions.some((r) => r.id === other.id),
        false,
        what,
      );

      // The rest of the history is untouched: the guard and the user's own decisions.
      assert.deepEqual(
        body.current.guards,
        baseline.blueprint.records.filter((r) => r.kind === "guard"),
        what,
      );
      assert.deepEqual(
        body.current.decisions.filter((r) => r.id !== decided.id),
        parse(first).current.decisions,
        what,
      );
      assert.equal(body.proposal, null);

      // The failures of the earlier run are older than this meaning now, but still told.
      assert.deepEqual(body.observations.current, [], what);
      assert.equal(body.observations.historical.length, 2, what);
      assert.deepEqual(
        body.observations.historical,
        parse(first).observations.current,
        "the failures are the same ones, now historical",
      );
    }
    // Every record that was there is as it was. Only one was added.
    for (const record of baseline.blueprint.records)
      assert.deepEqual(
        after.blueprint.records.find((r) => r.id === record.id),
        record,
      );
    assert.equal(after.blueprint.records.length, baseline.blueprint.records.length + 1);
  });
});

test("a new assignee gets the same packet, and one that failed is told exactly that", async (t) => {
  await withHost(t, async (host) => {
    const world = await build(host);
    const proposal = world.settleCalls;
    const options = { focus: NODE.mergeCalls, proposal };

    // Providers differ only in the provider field, for every role.
    for (const role of ROLES) {
      const packets = {};
      for (const provider of PROVIDERS) {
        packets[provider] = await preview(host, world.project, { ...options, role, provider });
      }
      const bodies = Object.fromEntries(PROVIDERS.map((p) => [p, parse(packets[p])]));
      for (const provider of PROVIDERS) {
        assert.equal(bodies[provider].provider, provider);
        assert.equal(packets[provider].provider, provider);
        const { provider: _, ...rest } = bodies[provider];
        const { provider: __, ...base } = bodies.local;
        assert.deepEqual(rest, base, role + " " + provider);
        // Byte for byte, the bodies are one string, the provider's name apart.
        const marked = '"provider":"' + provider + '"';
        assert.equal(packets[provider].body.split(marked).length, 2, role);
        assert.equal(
          packets[provider].body.replace(marked, '"provider":"local"'),
          packets.local.body,
          role + " " + provider,
        );
        assert.deepEqual(packets[provider].included, packets.local.included);
        assert.deepEqual(packets[provider].excluded, packets.local.excluded);
        assert.equal(packets[provider].fingerprint, packets.local.fingerprint);
        assert.deepEqual(bodies[provider].current, bodies.local.current);
        assert.deepEqual(bodies[provider].cases, bodies.local.cases);
        assert.deepEqual(bodies[provider].proposal, bodies.local.proposal);
        assert.deepEqual(bodies[provider].observations, bodies.local.observations);
        assert.deepEqual(bodies[provider].allowedWrites, bodies.local.allowedWrites);
      }
      assert.equal(new Set(PROVIDERS.map((p) => packets[p].sha256)).size, 3, role);
    }

    // A claude assignee fails at once on this host, then a codex one does, then a local one runs.
    const before = {};
    for (const provider of ["codex", "local"]) {
      before[provider] = await preview(host, world.project, {
        ...options,
        role: "implementation",
        provider,
      });
    }
    const start = await startParams(host, world, proposal, {
      implementation: claude,
      regression: local,
    });
    const run = (await host.call("run.start", start)).run.id;
    const blocked = await settled(host, world.project, run);
    assert.equal(blocked.run.state, "blocked");
    const first = blocked.attempts.find((a) => a.role === "implementation" && a.number === 1);
    assert.deepEqual(
      [first.provider, first.state, first.failure.kind],
      ["claude", "failed", "spawnFailed"],
    );

    const addsOnly = (earlier, later, added) => {
      const a = parse(earlier);
      const b = parse(later);
      assert.deepEqual({ ...b, observations: null }, { ...a, observations: null });
      assert.deepEqual(b.observations.historical, a.observations.historical);
      assert.deepEqual(
        b.observations.current.slice(0, a.observations.current.length),
        a.observations.current,
      );
      const extra = b.observations.current.slice(a.observations.current.length);
      assert.equal(extra.length, added.length, "exactly " + added.length + " more");
      extra.forEach((o, i) => {
        assert.equal(o.author, "runtime");
        assert.equal(o.node, proposal.node);
        assert.equal(o.caseId, null);
        assert.equal(o.fingerprint, packetFingerprint);
        assert.match(o.message, added[i]);
      });
    };
    const packetFingerprint = parse(before.codex).fingerprint;

    const forCodex = await host.call("run.packet", {
      project: world.project,
      run,
      task: "implementation",
      provider: "codex",
    });
    assert.deepEqual([forCodex.frozen, forCodex.attempt], [false, null]);
    addsOnly(before.codex, forCodex.packet, [
      /^Implementation attempt 1 with claude failed: spawnFailed[.]$/,
    ]);
    const direct = await preview(host, world.project, {
      ...options,
      role: "implementation",
      provider: "codex",
    });
    assert.deepEqual(forCodex.packet, direct, "the packet a new attempt gets is the preview");

    // The attempt that failed was given the packet from before the failure.
    const was = await host.call("run.packet", {
      project: world.project,
      run,
      task: "implementation",
      attempt: first.id,
    });
    assert.equal(was.frozen, true);
    assert.equal(parse(was.packet).provider, "claude");
    assert.equal(first.packetSha256, was.packet.sha256);
    assert.deepEqual(
      told(parse(was.packet)).map((o) => o.id),
      told(parse(before.codex)).map((o) => o.id),
      "the failed attempt was not told of its own failure",
    );

    await host.call("run.assign", {
      project: world.project,
      run,
      command: "assign-codex",
      task: "implementation",
      assignment: codex,
      expect: forCodex.packet.sha256,
    });
    const again = await settled(host, world.project, run);
    assert.equal(again.run.state, "blocked");
    const second = again.attempts.find((a) => a.role === "implementation" && a.number === 2);
    assert.deepEqual(
      [second.provider, second.state, second.failure.kind],
      ["codex", "failed", "spawnFailed"],
    );
    assert.equal(second.packetSha256, forCodex.packet.sha256);

    const forLocal = await host.call("run.packet", {
      project: world.project,
      run,
      task: "implementation",
      provider: "local",
    });
    addsOnly(before.local, forLocal.packet, [
      /^Implementation attempt 1 with claude failed: spawnFailed[.]$/,
      /^Implementation attempt 2 with codex failed: spawnFailed[.]$/,
    ]);
    // The decisions, assumptions, guards, cases and proposal did not move with the assignee.
    const [now, then] = [parse(forLocal.packet), parse(before.local)];
    for (const part of [
      "current",
      "superseded",
      "cases",
      "items",
      "edges",
      "proposal",
      "allowedWrites",
    ])
      assert.deepEqual(now[part], then[part], part);
    assert.equal(now.canApprove, false);

    await host.call("run.assign", {
      project: world.project,
      run,
      command: "assign-local",
      task: "implementation",
      assignment: local,
      expect: forLocal.packet.sha256,
    });
    const done = await settled(host, world.project, run);
    assert.deepEqual([done.run.state, done.run.passed], ["verified", true]);
    const third = done.attempts.find((a) => a.role === "implementation" && a.number === 3);
    assert.deepEqual([third.provider, third.state], ["local", "succeeded"]);
    assert.equal(third.packetSha256, forLocal.packet.sha256);
    // The stand-in saw the failed case in what it was told, and answered for it.
    assert.deepEqual(third.result.reply.failures, [CASE.callsGroups]);
  });
});

test("the delivered packet is the previewed one, and another digest is stale", async (t) => {
  await withHost(t, async (host) => {
    const world = await build(host);
    const proposal = world.settleCalls;
    const extra = { excluded: ["note:" + NODE.mergeCalls], budget: 100_000 };
    const options = { focus: NODE.mergeCalls, proposal, ...extra };
    const previews = {};
    for (const role of ["implementation", "regression"]) {
      previews[role] = await preview(host, world.project, { ...options, role });
      const again = await preview(host, world.project, { ...options, role });
      assert.deepEqual(again, previews[role], "a preview repeats");
    }
    const start = await startParams(
      host,
      world,
      proposal,
      {
        implementation: local,
        regression: local,
      },
      extra,
    );
    assert.deepEqual(start.expect, {
      implementation: previews.implementation.sha256,
      regression: previews.regression.sha256,
    });
    const before = await stored(host, world);

    // A digest of any other preview is stale, however close, and nothing is stored.
    const others = [
      { ...start.expect, implementation: flip(start.expect.implementation) },
      { ...start.expect, regression: flip(start.expect.regression) },
      { ...start.expect, implementation: start.expect.regression },
      await expectFor(
        host,
        world.project,
        { ...options, excluded: [] },
        {
          implementation: local,
          regression: local,
        },
      ),
      await expectFor(host, world.project, options, { implementation: claude, regression: local }),
    ];
    for (const [i, expect] of others.entries()) {
      await refused(host.call("run.start", { ...start, command: "stale-" + i, expect }), "stale");
    }
    assert.deepEqual(await stored(host, world), before, "refusals stored nothing");

    const run = (await host.call("run.start", start)).run.id;
    const view = await settled(host, world.project, run);
    assert.deepEqual([view.run.state, view.run.passed], ["verified", true]);
    const events = (
      await host.call("run.events", { project: world.project, run, after: 0, limit: 1000 })
    ).events.map((e) => e.event);
    for (const role of ["implementation", "regression"]) {
      const attempt = view.attempts.find((a) => a.role === role);
      const frozen = await host.call("run.packet", {
        project: world.project,
        run,
        task: role,
        attempt: attempt.id,
      });
      assert.equal(frozen.frozen, true);
      assert.equal(frozen.attempt, attempt.id);
      assert.deepEqual(
        frozen.packet,
        previews[role],
        role + ": the delivered packet is the preview",
      );
      assert.equal(frozen.packet.body, previews[role].body, "byte for byte");
      assert.equal(frozen.packet.sha256, previews[role].sha256);
      assert.equal(sha256(frozen.packet.body), previews[role].sha256, "by digest");
      assert.equal(attempt.packetSha256, previews[role].sha256);
      assert.equal(
        events.find((e) => e.kind === "attempt.queued" && e.attempt === attempt.id).packetSha256,
        previews[role].sha256,
      );
      // What it asked to leave out is left out of what was delivered.
      assert.ok(frozen.packet.excluded["note:" + NODE.mergeCalls]);
      assert.equal(frozen.packet.body.includes(NOTE), false);

      // The packet a new attempt would get now is the same one.
      const next = await host.call("run.packet", { project: world.project, run, task: role });
      assert.equal(next.frozen, false);
      assert.deepEqual(next.packet, previews[role]);
    }

    // The regression worker answered for exactly the cases it was handed, in the order handed.
    const regression = view.attempts.find((a) => a.role === "regression");
    const artifact = await host.call("run.artifact", {
      project: world.project,
      run,
      attempt: regression.id,
      path: "cases.json",
    });
    assert.deepEqual(
      JSON.parse(artifact.text),
      parse(previews.regression).cases.map((c) => c.id),
    );
    assert.deepEqual(regression.result.reply.cases, JSON.parse(artifact.text));
  });
});

test("an optional note can be left out with its reason, and a required item or a small budget is refused", async (t) => {
  await withHost(t, async (host) => {
    const world = await build(host);
    const state = await opened(host, world);
    const options = { focus: NODE.mergeCalls, role: "implementation", proposal: world.settleCalls };
    const full = await preview(host, world.project, options);
    const note = "note:" + NODE.mergeCalls;
    assert.ok(full.included.includes(note));
    assert.equal(parse(full).notes[note], NOTE);
    assert.equal(full.excluded[note], undefined);

    // An optional note is left out and listed with its reason, and only that changes.
    const left = await preview(host, world.project, { ...options, excluded: [note] });
    assert.equal(typeof left.excluded[note], "string");
    assert.ok(left.excluded[note].length > 0, "the reason is stated");
    assert.equal(left.included.includes(note), false);
    assert.equal(left.body.includes(NOTE), false);
    assert.equal(parse(left).notes[note], undefined);
    assert.deepEqual(parse(left).excluded, left.excluded);
    assert.equal(left.fingerprint, full.fingerprint);
    assert.notEqual(left.sha256, full.sha256);
    assert.ok(left.bytes < full.bytes);
    assert.deepEqual(
      Object.keys(left.excluded).filter((k) => !(k in full.excluded)),
      [note],
    );
    const { notes: a, excluded: b, ...restLeft } = parse(left);
    const { notes: c, excluded: d, ...restFull } = parse(full);
    assert.deepEqual(restLeft, restFull, "nothing else changes");
    // A note another role does not depend on is listed with a reason too, without being asked.
    assert.ok(full.excluded["note:" + NODE.board].length > 0);
    // Asking twice is the same as once.
    assert.deepEqual(
      await preview(host, world.project, { ...options, excluded: [note, note] }),
      left,
    );

    // Required items cannot be left out, and the refusals store nothing.
    const required = [
      "goal",
      "proposal",
      "",
      "note:nobody",
      "nobody",
      ...state.blueprint.nodes.map((n) => n.id),
      ...state.blueprint.edges.map((e) => e.id),
      ...state.blueprint.items.map((i) => i.id),
      ...state.blueprint.cases.map((x) => x.id),
      ...state.blueprint.records.map((r) => r.id),
      ...told(parse(full)).map((o) => o.id),
    ];
    const before = await stored(host, world);
    for (const id of required) {
      await refused(preview(host, world.project, { ...options, excluded: [id] }), "invalid");
      await refused(preview(host, world.project, { ...options, excluded: [note, id] }), "invalid");
    }
    const start = await startParams(host, world, world.settleCalls, {
      implementation: local,
      regression: local,
    });
    for (const id of ["goal", NODE.mergeCalls, CASE.callsGroups]) {
      await refused(
        host.call("run.start", { ...start, command: "required-" + id, excluded: [id] }),
        "invalid",
      );
    }
    assert.deepEqual(await stored(host, world), before, "required refusals stored nothing");

    // The budget counts UTF-8 bytes. The exact size fits and one byte less does not, and not even
    // every optional note left out makes the required items smaller than they are.
    const notes = Object.keys(parse(full).notes);
    const smallest = await preview(host, world.project, { ...options, excluded: notes });
    assert.ok(smallest.bytes < full.bytes);
    for (const [what, packet, excluded] of [
      ["with notes", full, []],
      ["without notes", smallest, notes],
    ]) {
      const exact = await preview(host, world.project, {
        ...options,
        excluded,
        budget: packet.bytes,
      });
      assert.equal(exact.sha256, packet.sha256, what);
      for (const budget of [packet.bytes - 1, Math.floor(packet.bytes / 2), 1, 0]) {
        await refused(preview(host, world.project, { ...options, excluded, budget }), "invalid");
      }
    }
    for (const budget of [smallest.bytes - 1, 100, 0]) {
      await refused(
        host.call("run.start", { ...start, command: "budget-" + budget, budget }),
        "invalid",
      );
    }
    assert.deepEqual(await stored(host, world), before, "budget refusals stored nothing");
    assert.equal((await host.call("host.status")).activeRuns, 0);
  });
});

test("what a worker may write is what it wrote, and a candidate changes only its own record", async (t) => {
  await withHost(t, async (host) => {
    const world = await build(host);
    const proposal = world.settleCalls;
    const before = (await opened(host, world)).blueprint;
    const start = await startParams(host, world, proposal, {
      implementation: local,
      regression: local,
    });
    const run = (await host.call("run.start", start)).run.id;
    const view = await settled(host, world.project, run);
    assert.deepEqual([view.run.state, view.run.passed], ["verified", true]);
    const result = (role) => view.attempts.find((a) => a.role === role).result;

    // The regression worker wrote what its packet allowed.
    const regression = await host.call("run.packet", {
      project: world.project,
      run,
      task: "regression",
    });
    assert.deepEqual(
      sorted(parse(regression.packet).allowedWrites),
      sorted(result("regression").writes),
    );
    assert.deepEqual(view.writes.regression, result("regression").writes);

    // The implementation worker may write the module and the one record the proposal addresses.
    // Its packet names both, and the run checks the result against that list.
    const implementation = await host.call("run.packet", {
      project: world.project,
      run,
      task: "implementation",
    });
    const allowed = parse(implementation.packet).allowedWrites;
    const wrote = result("implementation").writes;
    assert.deepEqual(view.writes.implementation, wrote);
    assert.deepEqual(
      sorted(allowed),
      sorted(["blueprint.mjs", "record:" + proposal.node + "/" + proposal.field]),
    );
    assert.deepEqual(sorted(wrote), sorted(allowed));

    // The candidate is the base with one record appended, at the proposal's address.
    const artifact = await host.call("run.artifact", {
      project: world.project,
      run,
      attempt: view.attempts.find((a) => a.role === "implementation").id,
      path: "candidate.json",
    });
    const candidate = JSON.parse(artifact.text);
    assert.deepEqual(candidate.nodes, before.nodes);
    assert.deepEqual(candidate.edges, before.edges);
    assert.deepEqual(candidate.items, before.items);
    assert.deepEqual(candidate.cases, before.cases);
    assert.equal(candidate.revision, before.revision, "a candidate is not a revision");
    assert.equal(candidate.records.length, before.records.length + 1);
    before.records.forEach((record, i) => assert.deepEqual(candidate.records[i], record));
    const added = candidate.records.at(-1);
    assert.deepEqual(
      [added.node, added.field, added.value, added.kind, added.origin],
      [proposal.node, proposal.field, proposal.value, "assumption", "agent"],
    );

    // Verification and a wait change nothing of the project.
    assert.deepEqual((await opened(host, world)).blueprint, before);

    // Approval changes one record's address and nothing of any other node, record by record.
    await host.call("run.approve", { project: world.project, run, command: "approve-scope" });
    const after = (await opened(host, world)).blueprint;
    assert.equal(after.revision, before.revision + 1);
    for (const part of ["nodes", "edges", "items", "cases", "labels", "goal", "name"])
      assert.deepEqual(after[part], before[part], part);
    before.records.forEach((record) =>
      assert.deepEqual(
        after.records.find((r) => r.id === record.id),
        record,
        record.id + " is as it was",
      ),
    );
    const fresh = after.records.filter((r) => !before.records.some((old) => old.id === r.id));
    assert.equal(fresh.length, 1);
    assert.deepEqual([fresh[0].node, fresh[0].field], [proposal.node, proposal.field]);
    for (const node of before.nodes.filter((n) => n.id !== proposal.node)) {
      assert.deepEqual(
        after.records.filter((r) => r.node === node.id),
        before.records.filter((r) => r.node === node.id),
        "the records of " + node.id + " are as they were",
      );
    }
    assert.deepEqual(
      after.records.filter((r) => r.node === proposal.node && r.field !== proposal.field),
      before.records.filter((r) => r.node === proposal.node && r.field !== proposal.field),
      "the other fields of the same node are as they were",
    );
  });
});

test("the allowed writes in the implementation packet are what its worker wrote", async (t) => {
  await withHost(t, async (host) => {
    const world = await build(host);
    const proposal = world.settleCalls;
    const start = await startParams(host, world, proposal, {
      implementation: local,
      regression: local,
    });
    const run = (await host.call("run.start", start)).run.id;
    const view = await settled(host, world.project, run);
    const attempt = view.attempts.find((a) => a.role === "implementation");
    const frozen = await host.call("run.packet", {
      project: world.project,
      run,
      task: "implementation",
      attempt: attempt.id,
    });
    assert.deepEqual(sorted(parse(frozen.packet).allowedWrites), sorted(attempt.result.writes));
  });
});
