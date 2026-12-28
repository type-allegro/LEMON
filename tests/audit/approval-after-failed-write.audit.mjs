// Finding F1 (P0). run.approve reports a failed store commit and returns the run to `verified`,
// but the store already journaled the change. The next read or restart finishes it, so the
// project gets the approval of a run that is not approved, and that run can then be neither
// approved (stale) nor rechecked. Claims 2 and 5.
import test from "node:test";
import assert from "node:assert/strict";
import {
  Lab,
  buildLibrary,
  startParams,
  settled,
  outcome,
  previews,
  writeBlockers,
} from "./support.mjs";

// The write is blocked by a read-only project file or by a projects folder that refuses new
// files (writeBlockers in support.mjs: the file on Windows, the folder on Windows and Linux).
for (const [label, { block, skip }] of Object.entries(writeBlockers)) {
  for (const after of ["next read", "host restart"]) {
    test(
      `an approval refused on a ${label} is not applied by the ${after}`,
      { skip },
      async (t) => {
        const lab = await Lab.open(t, { hold: 0 });
        // The connection changes on a restart, so every call goes through lab.call.
        const call = (...args) => lab.call(...args);
        const { project, focus } = await buildLibrary(call);
        const { start, state: before, proposal } = await startParams(call, project, focus);
        const run = (await call("run.start", start)).run.id;
        const verified = await settled(call, project, run);
        assert.deepEqual([verified.run.state, verified.run.passed], ["verified", true]);

        let restore = block(lab, project);
        t.after(() => restore?.());
        const approve = await outcome(call("run.approve", { project, run, command: "approve-1" }));
        const failed = await call("run.show", { project, run });
        restore();
        restore = null;
        const problems = [];
        assert.equal(
          approve.ok,
          false,
          "the approval cannot be written while the file is read-only",
        );
        // What the client was told: the approval did not happen.
        assert.equal(failed.run.state, "verified");
        assert.equal(failed.approval, null);

        if (after === "host restart") await lab.restart();
        const opened = await call("project.open", { project, focus });
        const history = (await call("project.history", { project, limit: 50 })).changes;
        const show = await call("run.show", { project, run });
        if (opened.blueprint.revision !== before.blueprint.revision)
          problems.push(
            `the refused approval (${approve.error.kind}) was applied later: revision ` +
              `${before.blueprint.revision} -> ${opened.blueprint.revision}, ` +
              `history ${history[0].id} via ${history[0].via}, run state ${show.run.state}, ` +
              `approval ${JSON.stringify(show.approval)}`,
          );

        // The run that the user was told is not approved: approval says stale, and a recheck is
        // refused because the value is already there. Nothing can bring the run and the project back
        // in line.
        if (show.run.stale) {
          const again = await outcome(call("run.approve", { project, run, command: "approve-2" }));
          const packets = await previews(call, project, focus, proposal);
          const recheck = await outcome(
            call("run.recheck", {
              project,
              run,
              command: "recheck-1",
              base: opened.blueprint.revision,
              expect: {
                implementation: packets.implementation.sha256,
                regression: packets.regression.sha256,
              },
            }),
          );
          problems.push(
            `the run stays ${show.run.state} and stale: approve ${again.error?.kind ?? "ok"}, ` +
              `recheck ${recheck.error?.kind ?? "ok"} (${recheck.error?.message ?? ""})`,
          );
        }
        assert.deepEqual(problems, []);
      },
    );
  }
}
