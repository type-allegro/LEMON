// Finding F9 (P2), second test. A host killed while it starts a run can leave a hold-0 stand-in
// alive long after the host is gone. docs/runtime.md section 9: a stand-in whose stdin reaches EOF
// "(the host is gone)" exits at once. The orphan also keeps the killed host's pipes open, so the
// process that started the host cannot see them close: one full run of this suite waited 100
// minutes in kill-restart.audit.mjs, which now ends such leftovers itself. The window is narrow
// and the kill is random, so the second test tries up to 80 rounds and stops at the first orphan.
// The first test shows the steady state holds: running workers end at once. Claims 4 and 6.
import test from "node:test";
import assert from "node:assert/strict";
import {
  Lab,
  buildLibrary,
  startParams,
  workersRunning,
  outcome,
  delay,
  alive,
  killNow,
  reapStandIns,
  standInsOf,
} from "./support.mjs";

test("running workers end at once when their host is killed or shut down", async (t) => {
  const lab = await Lab.open(t, { hold: 60000 });
  const { project, focus } = await buildLibrary(lab.call);
  for (const how of ["kill", "shutdown"]) {
    const { start } = await startParams(lab.call, project, focus);
    const run = (await lab.call("run.start", start)).run.id;
    const view = await workersRunning(lab.call, project, run);
    const pids = view.attempts.filter((a) => a.state === "running").map((a) => a.pid);
    if (how === "kill") await lab.kill();
    else await lab.stop();
    let waited = 0;
    while (pids.some(alive) && waited < 10000) {
      await delay(100);
      waited += 100;
    }
    const left = pids.filter(alive);
    for (const pid of left) await killNow(pid);
    assert.deepEqual(left, [], `${how}: workers alive ${waited} ms after the host ended`);
    await lab.start();
  }
});

test("no stand-in outlives a host killed while it starts a run", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const { project, focus } = await buildLibrary(lab.call);
  const orphans = [];
  let rounds = 0;
  for (; rounds < 80 && orphans.length === 0; rounds++) {
    const { start } = await startParams(lab.call, project, focus);
    const started = outcome(lab.call("run.start", start));
    await delay(Math.floor(Math.random() * 300));
    await lab.killAndStart();
    await started;
    const host = lab.killed;
    const seen = standInsOf(lab);
    const left = await reapStandIns(lab, 10000);
    if (left.length) orphans.push({ round: rounds, host, seen, alive10s: left });
  }
  t.diagnostic(`${rounds} rounds, orphans: ${JSON.stringify(orphans)}`);
  assert.deepEqual(orphans, [], "a stand-in of a killed host was still alive after 10 s");
});
