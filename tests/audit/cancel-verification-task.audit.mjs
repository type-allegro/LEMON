// Finding F5 (P1). run.cancel with task "verification" is accepted while both workers run and the
// task becomes `cancelled`. When the second worker result arrives, the accepted join queues the
// verification again anyway (cancelled -> ready, a transition the task table does not have), the
// run becomes `verified` and can be approved. docs/runtime.md, section 4: a cancelled task leaves
// `cancelled` only through run.retry or run.assign. Claim 6.
import test from "node:test";
import assert from "node:assert/strict";
import {
  Lab,
  buildLibrary,
  startParams,
  workersRunning,
  settled,
  allEvents,
  fresh,
} from "./support.mjs";

test("a cancelled verification task stays cancelled when the workers finish", async (t) => {
  const lab = await Lab.open(t, { hold: 1500 });
  const { project, focus } = await buildLibrary(lab.call);
  const { start } = await startParams(lab.call, project, focus);
  const run = (await lab.call("run.start", start)).run.id;
  await workersRunning(lab.call, project, run);
  const cancelled = await lab.call("run.cancel", {
    project,
    run,
    command: fresh("cancel-verification"),
    task: "verification",
  });
  const role = (view, r) => view.tasks.find((x) => x.role === r).state;
  assert.equal(role(cancelled, "verification"), "cancelled", "the cancel was accepted");
  assert.equal(cancelled.run.state, "blocked");

  const view = await settled(lab.call, project, run);
  const events = await allEvents(lab.call, project, run);
  const queuedAfterCancel = events.events
    .slice(events.events.findIndex((e) => e.event.kind === "run.cancelRequested"))
    .filter((e) => e.event.kind === "attempt.queued" && e.event.task === "verification");
  assert.deepEqual(
    {
      verification: role(view, "verification"),
      state: view.run.state,
      verificationQueuedAfterCancel: queuedAfterCancel.length,
    },
    { verification: "cancelled", state: "blocked", verificationQueuedAfterCancel: 0 },
    "the cancelled verification ran anyway and the run became " + view.run.state,
  );
});
