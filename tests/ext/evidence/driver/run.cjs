"use strict";
// The tests of the VS Code window that tests/ext/evidence.mjs starts: one scenario, named by the
// plan in LEMON_EVIDENCE_PLAN. The result goes to the plan's result.json; the runner reads it.
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");
const { Driver } = require("./lib.cjs");

/** Ends whatever the scenario left running: driven sessions and Runs. */
async function cleanup(d) {
  if (!d.lemon?.service?.client || !d.wsId) return;
  for (const session of await d.sessions()) {
    const state = session.process?.state;
    if (
      session.origin === "driven" &&
      state &&
      !["ended", "failed", "interrupted"].includes(state)
    ) {
      await d
        .rpc("session.stop", {
          session: session.id,
          change: `evidence-stop-${session.id}-${Date.now()}`,
        })
        .catch(() => undefined);
    }
  }
  const runs = await d.rpc("coderun.list", { workspace: d.wsId }).catch(() => ({ runs: [] }));
  for (const run of runs.runs ?? []) {
    if (run.state === "running") {
      await d
        .rpc("coderun.cancel", { run: run.id, command: `evidence-cancel-${run.id}` })
        .catch(() => undefined);
    } else if (!["approved", "rejected", "cancelled", "superseded"].includes(run.state)) {
      await d
        .rpc("coderun.reject", { run: run.id, command: `evidence-reject-${run.id}` })
        .catch(() => undefined);
    }
  }
}

exports.run = async function run() {
  const plan = JSON.parse(fs.readFileSync(process.env.LEMON_EVIDENCE_PLAN, "utf8"));
  const d = new Driver(plan);
  let error = null;
  try {
    await d.start();
    const scenario = require(`./scenarios/${plan.scenario}.cjs`);
    await scenario.run(d);
    // --shots-only writes the screenshots and leaves the other files as they are.
    for (const rel of scenario.files(d)) if (!plan.shotsOnly || rel.endsWith(".png")) d.need(rel);
  } catch (caught) {
    error = caught;
    d.log(`FAILED: ${caught instanceof Error ? (caught.stack ?? caught.message) : String(caught)}`);
    // What was on the screen then, beside the driver's log.
    await d
      .picture(path.join(path.dirname(plan.log), "failed.png"))
      .catch((e) => d.log(`no picture of the failure: ${e.message}`));
  }
  try {
    await cleanup(d);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  } catch (caught) {
    d.log(`cleanup: ${caught instanceof Error ? caught.message : String(caught)}`);
  }
  const result = d.finish(error);
  d.log(
    result.ok
      ? `scenario ${plan.scenario} passed`
      : `scenario ${plan.scenario} failed: ${result.error ?? "missing " + result.missing.join(", ")}`,
  );
};
