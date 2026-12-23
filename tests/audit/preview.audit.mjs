// Claim 3: project.propose, project.impact and context.preview change nothing: same revision,
// same export bytes, no new file content. Every other read is checked the same way. The file
// comparison covers the whole data folder, SQLite's WAL and shared-memory files included.
import test from "node:test";
import assert from "node:assert/strict";
import {
  Lab,
  buildLibrary,
  frameLab,
  startParams,
  settled,
  outcome,
  tree,
  previews,
  BUDGET,
} from "./support.mjs";

test("previews and reads leave the revision, the export and every file as they were", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const call = lab.call;
  const library = await buildLibrary(call);
  const sample = await frameLab(call);
  const projects = [
    [library.project, library.focus],
    [sample.blueprint.id, sample.blueprint.nodes.find((n) => n.kind === "resolver").id],
  ];
  // Observations exist, so previews read them: a run with a failed claude attempt (off here).
  const { start, proposal } = await startParams(call, library.project, library.focus);
  const forClaude = await previews(call, library.project, library.focus, proposal, "claude");
  const run = (
    await call("run.start", {
      ...start,
      implementation: { provider: "claude", model: null },
      expect: { ...start.expect, implementation: forClaude.implementation.sha256 },
    })
  ).run.id;
  const blocked = await settled(call, library.project, run);
  assert.equal(blocked.run.state, "blocked");

  const snapshot = async () => ({
    files: tree(lab.root, (p) => p.startsWith("logs/")),
    exports: await Promise.all(projects.map(([project]) => call("project.export", { project }))),
    revisions: await Promise.all(
      projects.map(
        async ([project]) => (await call("project.open", { project })).blueprint.revision,
      ),
    ),
    events: (await call("run.events", { project: library.project, run, after: 0 })).last,
  });
  const before = await snapshot();
  let calls = 0;
  for (let round = 0; round < 3; round++) {
    for (const [project, focus] of projects) {
      const { proposal: p } = await call("project.propose", { project, focus });
      const others = [
        p,
        { ...p, field: "preview", value: "RAW", reason: "Another preference." },
        { ...p, value: "nonsense" },
        { ...p, node: "missing" },
      ];
      for (const proposal of others) {
        await outcome(call("project.impact", { project, proposal }));
        for (const role of ["implementation", "regression", "verification", "review"])
          for (const provider of ["local", "claude", "codex"])
            for (const budget of [BUDGET, 64]) {
              await outcome(
                call("context.preview", {
                  project,
                  focus,
                  role,
                  provider,
                  proposal,
                  excluded: [],
                  budget,
                }),
              );
              calls++;
            }
      }
      await outcome(call("project.propose", { project, focus: "missing" }));
      await call("project.list");
      await call("project.history", { project, limit: 500 });
      await call("host.status");
    }
    await call("run.show", { project: library.project, run });
    await call("run.list", { project: library.project });
    await call("run.packet", { project: library.project, run, task: "implementation" });
    await call("run.packet", {
      project: library.project,
      run,
      task: "regression",
      provider: "codex",
    });
    const ok = blocked.attempts.find((a) => a.state === "succeeded");
    for (const artifact of ok.result.artifacts)
      await call("run.artifact", {
        project: library.project,
        run,
        attempt: ok.id,
        path: artifact.path,
      });
  }
  assert.ok(calls > 500);
  const after = await snapshot();
  assert.deepEqual(after.revisions, before.revisions);
  assert.deepEqual(after.exports, before.exports);
  assert.equal(after.events, before.events, "no run event was appended");
  assert.deepEqual(after.files, before.files);
});
