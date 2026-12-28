// Finding F2 (P1). A project.edit or project.confirm that fails because the project file or
// folder is read-only answers `internal`, after which the project is `damaged` (the last
// acknowledged state cannot be read) until the folder is writable again. Then the failed write is
// applied on its own, without a retry. Claim 2.
import test from "node:test";
import assert from "node:assert/strict";
import { Lab, buildLibrary, outcome, fresh, writeBlockers } from "./support.mjs";

const writes = {
  "project.edit": (project, state, focus) => [
    "project.edit",
    {
      project,
      base: state.blueprint.revision,
      change: fresh("ro-edit"),
      instruction: false,
      edit: {
        op: "setValue",
        node: focus,
        field: "preview",
        value: "hardcover",
        kind: "decision",
        reason: "Readers ask for hardcovers.",
      },
    },
  ],
  "project.confirm": (project, state, focus, proposal) => [
    "project.confirm",
    { project, base: state.blueprint.revision, change: fresh("ro-confirm"), proposal },
  ],
};

// The write is blocked by a read-only project file (Windows) or by a projects folder that
// refuses new files (Windows and Linux): writeBlockers in support.mjs.
for (const [label, { block, skip }] of Object.entries(writeBlockers)) {
  for (const [method, make] of Object.entries(writes)) {
    test(
      `a ${method} that fails on a ${label} keeps the last state readable and stays undone`,
      { skip },
      async (t) => {
        const lab = await Lab.open(t, { hold: 0 });
        const { project, focus, state } = await buildLibrary(lab.call);
        const { proposal } = await lab.call("project.propose", { project, focus });
        const before = await lab.call("project.export", { project });
        let restore = block(lab, project);
        t.after(() => restore?.());

        const [name, params] = make(project, state, focus, proposal);
        const written = await outcome(lab.call(name, params));
        assert.equal(
          written.ok,
          false,
          "the write cannot land while the file or folder is blocked",
        );
        const problems = [];
        const during = await outcome(lab.call("project.open", { project }));
        if (!during.ok)
          problems.push(
            `after the failed ${method} (${written.error.kind}) the last acknowledged state cannot ` +
              `be read: project.open answers ${during.error.kind}`,
          );
        const listed = (await lab.call("project.list")).projects.find((p) => p.id === project);
        if (listed.problem) problems.push(`project.list reports the project as damaged`);

        restore();
        restore = null;
        const after = await lab.call("project.export", { project });
        if (after.json !== before.json) {
          const history = (await lab.call("project.history", { project, limit: 1 })).changes;
          problems.push(
            `the failed ${method} was applied later without a retry: ${history[0].id} ` +
              `(revision ${history[0].revision})`,
          );
        }
        assert.deepEqual(problems, []);
      },
    );
  }
}
