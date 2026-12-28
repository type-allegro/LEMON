// Finding F3 (P1). One damaged row of an unfinished run (runs, run_tasks, run_attempts or a
// pending run_approvals row) stops the host at start: recovery fails, and no project at all can be
// read. The claim is that the last acknowledged state stays readable and the damaged data is kept.
// Claim 2.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Lab, buildLibrary, frameLab, startParams, outcome } from "./support.mjs";

// Each damage is what a torn page or a bad sector could leave in one row.
const damages = {
  "runs.base_snapshot": "UPDATE runs SET base_snapshot='{' WHERE id=?1",
  "runs.state": "UPDATE runs SET state='exploded' WHERE id=?1",
  "run_tasks.state": "UPDATE run_tasks SET state='exploded' WHERE run_id=?1 AND role='regression'",
  "run_attempts.state": "UPDATE run_attempts SET state='exploded' WHERE run_id=?1",
};

for (const [what, sql] of Object.entries(damages)) {
  test(`a damaged ${what} row of a paused run leaves every project readable`, async (t) => {
    const lab = await Lab.open(t, { hold: 0 });
    const library = await buildLibrary(lab.call);
    const other = (await frameLab(lab.call)).blueprint.id;
    const { start } = await startParams(lab.call, library.project, library.focus);
    const run = (await lab.call("run.start", { ...start, hold: true })).run.id;
    const exported = (await lab.call("project.export", { project: other })).json;
    await lab.stop();

    const db = new DatabaseSync(join(lab.root, "store", "ledger.sqlite3"));
    db.prepare(sql).run(run);
    const evidence = JSON.stringify(db.prepare("SELECT * FROM runs WHERE id=?").get(run));
    db.close();

    const started = await outcome(lab.start());
    const problems = [];
    if (!started.ok) {
      problems.push(`the host does not start: ${started.error.message.trim()}`);
    } else {
      const fine = await outcome(lab.call("project.export", { project: other }));
      if (!fine.ok || fine.value.json !== exported)
        problems.push("an unrelated project cannot be read: " + fine.error?.kind);
      const mine = await outcome(lab.call("project.open", { project: library.project }));
      if (!mine.ok) problems.push("the run's own project cannot be read: " + mine.error?.kind);
      await lab.stop();
    }
    // The damaged row is kept as evidence.
    const check = new DatabaseSync(join(lab.root, "store", "ledger.sqlite3"), { readOnly: true });
    assert.equal(JSON.stringify(check.prepare("SELECT * FROM runs WHERE id=?").get(run)), evidence);
    check.close();
    assert.deepEqual(problems, []);
  });
}

test("a damaged pending approval row leaves every project readable", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const library = await buildLibrary(lab.call);
  const other = (await frameLab(lab.call)).blueprint.id;
  const { start } = await startParams(lab.call, library.project, library.focus);
  const run = (await lab.call("run.start", { ...start, hold: true })).run.id;
  await lab.stop();
  // A pending approval whose stored history cannot be decoded, as a torn write could leave it.
  const db = new DatabaseSync(join(lab.root, "store", "ledger.sqlite3"));
  db.prepare(
    "INSERT INTO run_approvals (run_id, change_id, command, requested_at, history, state) " +
      "VALUES (?1, 'approve-' || ?1, 'approve-x', 0, '{', 'pending')",
  ).run(run);
  db.close();
  const started = await outcome(lab.start());
  const problems = [];
  if (!started.ok) problems.push(`the host does not start: ${started.error.message.trim()}`);
  else {
    const fine = await outcome(lab.call("project.open", { project: other }));
    if (!fine.ok) problems.push("an unrelated project cannot be read: " + fine.error?.kind);
  }
  assert.deepEqual(problems, []);
});
