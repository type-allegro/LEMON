// Synthetic runs for the remote tests and for the driver: a sample project, one proposal and one
// run with two stand-in workers (provider "local"; docs/runtime.md, section 9). Nothing here names
// another provider, so no model can be called. `call(method, params)` is any function that sends one
// request to a host and resolves with its result: a local client, a remote one, or the driver's.
import { createHash, randomUUID } from "node:crypto";

export const RUN_BUDGET = 256 * 1024;
const local = { provider: "local", model: null };

/** Creates a project from the frame-lab sample and starts one run on its first resolver. */
export async function createRun(call, { command = "start-" + randomUUID() } = {}) {
  const created = await call("project.create", { template: "frame-lab", name: "", goal: "" });
  const project = created.blueprint.id;
  const focus = created.blueprint.nodes.find((node) => node.kind === "resolver").id;
  const { proposal } = await call("project.propose", { project, focus });
  const preview = (role) =>
    call("context.preview", {
      project,
      focus,
      role,
      provider: "local",
      proposal,
      excluded: [],
      budget: RUN_BUDGET,
    });
  const [implementation, regression] = [
    await preview("implementation"),
    await preview("regression"),
  ];
  const start = {
    project,
    command,
    base: created.blueprint.revision,
    proposal,
    implementation: local,
    regression: local,
    excluded: [],
    budget: RUN_BUDGET,
    expect: { implementation: implementation.sha256, regression: regression.sha256 },
  };
  const view = await call("run.start", start);
  return { project, focus, created, start, view, run: view.run.id };
}

/** Every event of a run after `after`, in order, paging while the host says there are more. */
export async function eventsAfter(call, project, run, after = 0) {
  const events = [];
  let last = after;
  for (;;) {
    const page = await call("run.events", { project, run, after: last, limit: 1000 });
    events.push(...page.events);
    if (page.events.length > 0) last = page.events.at(-1).seq;
    if (!page.more) return { events, last: page.last };
  }
}

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
