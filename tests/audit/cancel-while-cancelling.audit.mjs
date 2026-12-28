// Finding F6 (P2). docs/runtime.md accepts run.cancel in "any non-final except applying" (section
// 4) and when "the run is not final or applying" (section 5). `cancelling` is not final, yet a
// second cancel with a new command ID is refused with `invalid`. Claim 6.
import test from "node:test";
import assert from "node:assert/strict";
import {
  Lab,
  buildLibrary,
  startParams,
  workersRunning,
  settled,
  outcome,
  fresh,
} from "./support.mjs";

test("run.cancel on a cancelling run is accepted as docs/runtime.md says", async (t) => {
  const lab = await Lab.open(t, { hold: 60000 });
  const { project, focus } = await buildLibrary(lab.call);
  const { start } = await startParams(lab.call, project, focus);
  const run = (await lab.call("run.start", start)).run.id;
  await workersRunning(lab.call, project, run);
  // One connection answers in order: the show and the second cancel see the state the first
  // cancel left, before or after the launcher confirms the stop.
  const first = lab.call("run.cancel", { project, run, command: fresh("cancel-1") });
  const seen = lab.call("run.show", { project, run });
  const second = outcome(lab.call("run.cancel", { project, run, command: fresh("cancel-2") }));
  const [a, mid, b] = await Promise.all([first, seen, second]);
  await settled(lab.call, project, run);
  assert.equal(a.run.state, "cancelling");
  if (mid.run.state !== "cancelling") {
    t.diagnostic("the stop was confirmed before the second cancel; nothing to compare");
    return;
  }
  assert.equal(
    b.ok,
    true,
    `the second cancel on a cancelling run is refused: ${b.error?.kind}: ${b.error?.message}`,
  );
});
