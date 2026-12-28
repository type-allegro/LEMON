// Finding F4 (P2). One damaged run_observations row makes context.preview (and so every run
// command that builds a packet) answer `internal` for its project, with no way to tell that
// stored data is damaged. docs/protocol.md has the `damaged` kind for exactly this. Claim 2.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Lab, buildLibrary, outcome, BUDGET } from "./support.mjs";

test("a damaged observation row is reported as damaged, not as an internal failure", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const { project, focus } = await buildLibrary(lab.call);
  await lab.stop();
  const db = new DatabaseSync(join(lab.root, "store", "ledger.sqlite3"));
  // The table is immutable through triggers. A torn page does not ask, so the trigger goes for
  // the moment of the damage; the host creates it again at start.
  db.exec("DROP TRIGGER IF EXISTS run_observations_no_update");
  db.prepare(
    "INSERT INTO run_observations (id, project, fingerprint, run_id, attempt_id, observation) " +
      "VALUES ('obs-torn', ?1, 'x', 'run-torn', NULL, '{')",
  ).run(project);
  db.close();
  await lab.start();
  const opened = await outcome(lab.call("project.open", { project }));
  assert.equal(opened.ok, true, "the project itself still opens");
  const preview = await outcome(
    lab.call("context.preview", {
      project,
      focus,
      role: "implementation",
      provider: "local",
      excluded: [],
      budget: BUDGET,
    }),
  );
  assert.equal(preview.ok, false);
  assert.equal(
    preview.error.kind,
    "damaged",
    `context.preview answers ${preview.error.kind}: ${preview.error.message}`,
  );
});
