// Claim 6: after a restart running attempts are lost and nothing starts before a command; pause,
// resume, cancel, retry, assign, reject, approve and recheck in every reachable state do what
// docs/runtime.md (sections 4 and 5) says or refuse with `invalid`; event numbers have no gap or
// repeat and a poll repeats. The two deviations found have their own scripts
// (cancel-verification-task, cancel-while-cancelling).
import test from "node:test";
import assert from "node:assert/strict";
import {
  Lab,
  buildLibrary,
  startParams,
  settled,
  workersRunning,
  allEvents,
  previews,
  until,
  outcome,
  edit,
  fresh,
  delay,
  local,
} from "./support.mjs";

const COMMANDS = [
  "pause",
  "resume",
  "cancel",
  "cancelTask",
  "retry",
  "retryVerification",
  "assign",
  "reject",
  "approve",
  "recheck",
];

// Accepted (true) or refused with `invalid` (false), read from docs/runtime.md sections 4 and 5
// for each state as this script makes it. Notes give the reason in the docs' words.
const EXPECTED = {
  // hold false; both workers running.
  running: { pause: true, cancel: true, cancelTask: true },
  // hold true; both workers still running.
  pausing: { resume: true, cancel: true, cancelTask: true },
  // started with hold; both attempts queued, tasks ready: "Assign is accepted only before start".
  paused: { resume: true, cancel: true, cancelTask: true, assign: true, reject: true },
  // implementation failed (claude is off), regression succeeded, nothing running.
  blocked: { pause: true, cancel: true, retry: true, assign: true, reject: true },
  // both attempts lost at the restart.
  interrupted: { resume: true, cancel: true, retry: true, assign: true, reject: true },
  // verified and passed, not stale.
  verified: { cancel: true, reject: true, approve: true },
  // final states: only a repeated approval of an approved run returns its result.
  approved: { approve: true },
  rejected: {},
  cancelled: {},
  superseded: {},
};

async function issue(lab, project, run, name) {
  const call = lab.call;
  const command = fresh(name);
  switch (name) {
    case "pause":
    case "resume":
    case "approve":
      return [`run.${name}`, { project, run, command }];
    case "cancel":
      return ["run.cancel", { project, run, command }];
    case "cancelTask":
      return ["run.cancel", { project, run, command, task: "implementation" }];
    case "retry": {
      const p = await call("run.packet", { project, run, task: "implementation" });
      return [
        "run.retry",
        { project, run, command, task: "implementation", expect: p.packet.sha256 },
      ];
    }
    case "retryVerification":
      return ["run.retry", { project, run, command, task: "verification" }];
    case "assign": {
      const p = await call("run.packet", {
        project,
        run,
        task: "implementation",
        provider: "local",
      });
      return [
        "run.assign",
        {
          project,
          run,
          command,
          task: "implementation",
          assignment: local,
          expect: p.packet.sha256,
        },
      ];
    }
    case "reject":
      return ["run.reject", { project, run, command, reason: "Audit matrix." }];
    case "recheck": {
      const state = await call("project.open", { project });
      const view = await call("run.show", { project, run });
      const packets = await previews(call, project, view.run.proposal.node, view.run.proposal);
      return [
        "run.recheck",
        {
          project,
          run,
          command,
          base: state.blueprint.revision,
          expect: {
            implementation: packets.implementation.sha256,
            regression: packets.regression.sha256,
          },
        },
      ];
    }
  }
}

/** Makes one run per command in the named state. */
async function make(lab, name, project, focus, count) {
  const call = lab.call;
  const runs = [];
  // An observation that another run records between the preview and the start makes the start
  // stale, as documented. Preview again then.
  const start = async (extra = {}) => {
    for (let i = 0; ; i++) {
      const r = await outcome(startOnce(extra));
      if (r.ok || r.error.kind !== "stale" || i === 4) {
        if (!r.ok) throw r.error;
        return r.value;
      }
      await delay(100);
    }
  };
  const startOnce = async (extra = {}) => {
    const { start: s, proposal } = await startParams(call, project, focus);
    let params = { ...s, ...extra };
    if (extra.claude) {
      const p = await previews(call, project, focus, proposal, "claude");
      delete params.claude;
      params = {
        ...params,
        implementation: { provider: "claude", model: null },
        expect: { ...params.expect, implementation: p.implementation.sha256 },
      };
    }
    return (await call("run.start", params)).run.id;
  };
  for (let i = 0; i < count && name !== "approved"; i++) {
    if (name === "paused") runs.push(await start({ hold: true }));
    else if (name === "blocked") {
      // Each failure adds an observation, which changes the next packet: one at a time.
      runs.push(await start({ claude: true }));
      await settled(call, project, runs.at(-1));
    } else runs.push(await start());
  }
  if (["running", "pausing", "interrupted"].includes(name))
    for (const run of runs) await workersRunning(call, project, run);
  if (name === "pausing")
    for (const run of runs) await call("run.pause", { project, run, command: fresh("p") });
  if (name === "interrupted") {
    await lab.killAndStart();
  }
  if (["blocked", "verified", "approved", "rejected", "cancelled", "superseded"].includes(name))
    for (const run of runs) await settled(lab.call, project, run);
  for (const run of runs) {
    if (name === "rejected")
      await lab.call("run.reject", { project, run, command: fresh("r"), reason: "Matrix." });
    if (name === "cancelled") await lab.call("run.cancel", { project, run, command: fresh("c") });
  }
  if (name === "approved") {
    // Only one run per project can be approved, so the other runs of this state are approved in
    // projects of their own.
    const approved = [];
    for (let i = 0; i < count; i++) {
      const own = await buildLibrary(lab.call, { name: "Library " + i });
      const { start: s } = await startParams(lab.call, own.project, own.focus);
      const run = (await lab.call("run.start", s)).run.id;
      await settled(lab.call, own.project, run);
      await lab.call("run.approve", { project: own.project, run, command: fresh("a") });
      approved.push([own.project, run]);
    }
    return approved;
  }
  if (name === "superseded") {
    const state = await lab.call("project.open", { project });
    const moved = await edit(lab.call, state, {
      op: "setValue",
      node: focus,
      field: "preview",
      value: "ebook",
      kind: "decision",
      reason: "Matrix.",
    });
    for (const run of runs) {
      const [method, params] = await issue(lab, project, run, "recheck");
      assert.equal(method, "run.recheck");
      const successor = await lab.call(method, { ...params, base: moved.blueprint.revision });
      await settled(lab.call, project, successor.run.id);
    }
    // Undo the preference, so later states start from the same meaning.
    await lab.call("project.revert", {
      project,
      base: moved.blueprint.revision,
      change: fresh("undo"),
      target: moved.change.id,
    });
  }
  return runs.map((run) => [project, run]);
}

test("every command in every reachable run state does what docs/runtime.md says", async (t) => {
  const quick = await Lab.open(t, { hold: 0, label: "audit-states" });
  const slow = await Lab.open(t, { hold: 60000, label: "audit-states" });
  const lib = {
    quick: await buildLibrary(quick.call),
    slow: await buildLibrary(slow.call),
  };
  const deviations = [];
  const cells = [];
  for (const state of Object.keys(EXPECTED)) {
    const lab = ["running", "pausing", "interrupted"].includes(state) ? slow : quick;
    const { project, focus } = lab === slow ? lib.slow : lib.quick;
    const runs = await make(lab, state, project, focus, COMMANDS.length).catch((error) => {
      error.message = `making ${state}: ${error.message}`;
      throw error;
    });
    for (let i = 0; i < COMMANDS.length; i++) {
      const [p, run] = runs[i];
      const name = COMMANDS[i];
      const pre = await lab.call("run.show", { project: p, run });
      assert.equal(pre.run.state, state, `made ${state} for ${name}`);
      const [method, params] = await issue(lab, p, run, name);
      const r = await outcome(lab.call(method, params));
      const want = Boolean(EXPECTED[state][name]);
      const got = r.ok;
      cells.push(`${state}.${name}=${got ? "ok" : r.error.kind}`);
      if (got !== want || (!got && r.error.kind !== "invalid"))
        deviations.push(
          `${state} + ${name}: expected ${want ? "accepted" : "invalid"}, got ` +
            (got ? "accepted" : `${r.error.kind} (${r.error.message})`),
        );
      if (got) {
        // The same command again: the stored result, no effect. Another method: conflict.
        const again = await lab.call(method, params);
        assert.deepEqual(again, r.value, `${state} + ${name} repeats`);
        // A later approval of an approved run returns the first result "with any command ID"
        // (section 3) and does not store its own ID, so that ID is not taken.
        if (state === "approved") continue;
        const other = method === "run.pause" ? "run.resume" : "run.pause";
        const clash = await outcome(lab.call(other, { project: p, run, command: params.command }));
        assert.equal(clash.error?.kind, "conflict", `${state} + ${name}: reused command ID`);
      }
    }
    // Let everything this state started come to rest before the next state.
    for (const [p, run] of runs) {
      const v = await lab.call("run.show", { project: p, run });
      if (!["approved", "rejected", "cancelled", "superseded"].includes(v.run.state))
        await outcome(lab.call("run.cancel", { project: p, run, command: fresh("rest") }));
      await settled(lab.call, p, run);
      await allEvents(lab.call, p, run);
    }
  }
  t.diagnostic(cells.join(" "));
  assert.deepEqual(deviations, []);
});

test("after a restart lost attempts stay lost, queued ones wait, and polls repeat", async (t) => {
  const lab = await Lab.open(t, { hold: 60000 });
  const { project, focus } = await buildLibrary(lab.call);
  const runs = [];
  for (const hold of [false, false, true]) {
    const { start } = await startParams(lab.call, project, focus);
    runs.push((await lab.call("run.start", { ...start, hold })).run.id);
  }
  for (const run of runs.slice(0, 2)) await workersRunning(lab.call, project, run);
  const before = await Promise.all(runs.map((run) => allEvents(lab.call, project, run)));
  await lab.killAndStart();
  for (let restart = 0; restart < 2; restart++) {
    if (restart) await lab.restart();
    const views = await Promise.all(runs.map((run) => lab.call("run.show", { project, run })));
    assert.deepEqual(
      views.map((v) => v.run.state),
      ["interrupted", "interrupted", "paused"],
    );
    for (const v of views.slice(0, 2)) assert.ok(v.attempts.every((a) => a.state === "lost"));
    assert.ok(views[2].attempts.every((a) => a.state === "queued" && a.pid === null));
    assert.deepEqual(await lab.call("host.status"), { activeRuns: 0, links: [] });
    await delay(500);
    const quiet = await Promise.all(runs.map((run) => lab.call("run.show", { project, run })));
    assert.deepEqual(quiet, views, "nothing started without a command");
    for (let i = 0; i < runs.length; i++) {
      const all = await allEvents(lab.call, project, runs[i]);
      assert.deepEqual(all.events.slice(0, before[i].events.length), before[i].events);
      assert.deepEqual(await allEvents(lab.call, project, runs[i]), all, "a poll repeats");
      const lost = all.events.filter((e) => e.event.kind === "run.interrupted");
      assert.equal(lost.length, i < 2 ? 1 : 0, "one run.interrupted, also after a second restart");
    }
  }
  for (const run of runs) await lab.call("run.cancel", { project, run, command: fresh("c") });
});
