// What the tests of this part share: a window of Pro that has to stay without an error, and what the
// host knows of the work that was started in the app.
import assert from "node:assert/strict";
import { after, before } from "node:test";
import { openHarness } from "../harness.ts";
import { madeHost } from "../pro/host.ts";
import { addressOf, shownAt } from "../sample.ts";

export const PROJECT = "w-expense-cli";
/** The question for the Runs of a project with one that is older than the newest of them. */
export const olderRun = (run) =>
  `coderun.list ${JSON.stringify({ workspace: PROJECT, run, limit: 1 })}`;
export const WORK = "pro:work";
export const LIST = "run-list";
export const CSV = { run: "run-csv", path: "src/io/csv.mjs" };

/** Opens windows for the tests of a file. Each runs its test, and expects no error at its end. */
export function windows() {
  let harness;
  before(async () => (harness = await openHarness()));
  after(() => harness.close());
  return async ({ asks = ["app.events", "flow.graph", "coderun.list"], ...options }, run) => {
    const view = await harness.open({ address: "pro:task", ...options });
    try {
      view.page.setDefaultTimeout(4_000);
      // The code and the events come a moment after the window.
      for (const method of asks) await askedFor(view, method);
      await run(view, view.page);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };
}

/** What the made-up host answers at the moment of a draft. */
export const answerOf = (address, method, params = {}, language = "en") =>
  madeHost(shownAt(addressOf(address)), language).answer(method, params).result;

/** The Runs of the day, one of them changed. */
export const runsWith = (id, change, address = WORK) => ({
  runs: answerOf(address, "coderun.list").runs.map((run) =>
    run.id === id ? { ...run, ...(typeof change === "function" ? change(run) : change) } : run,
  ),
});
/**
 * The Runs of the day after one of them was checked again on a newer folder: its result goes on as
 * `<id>-2` in newer copies, in which no agent works.
 */
export function checkedAgain(id, change, address = WORK) {
  const { runs } = answerOf(address, "coderun.list");
  const before = runs.find((run) => run.id === id);
  const next = `${id}-2`;
  const agents = before.agents.map((agent) => ({
    ...{ ...agent, session: null, branch: `${agent.branch}-2` },
  }));
  return {
    runs: [
      { ...before, id: next, agents, ...change },
      ...runs.map((run) =>
        run.id === id ? { ...run, state: "superseded", successor: next } : run,
      ),
    ],
  };
}
/** The conversations of a Run belong to the one it goes on in. */
export const callsAgain = (calls, id) =>
  calls.map((call) => (call.run === id ? { ...call, run: `${id}-2` } : call));
/** One agent of a Run, changed. */
export const agentWith = (letter, change) => (run) => ({
  agents: run.agents.map((agent) => (agent.letter === letter ? { ...agent, ...change } : agent)),
});

export const refused = (message) => ({ error: { kind: "refused", message, code: null } });
export const done = (result = {}) => ({ result });

/** Waits until the page asked for a method this often. */
export async function askedFor(view, method, count = 1) {
  await view.page.waitForFunction(
    ({ method, count }) =>
      window.harness.log.filter((one) => one.kind === "call" && one.method === method).length >=
      count,
    { method, count },
  );
  return view.calls(method);
}
/** What the workbench holds, by its name in `usePro`. */
export const proOf = (view, name) =>
  view.page.evaluate(async (name) => {
    const value = (await window.harness.app.pro()).usePro.getState()[name];
    return value instanceof Set ? [...value] : value;
  }, name);
/** Waits until it holds that. A check in the page could not wait for the store. */
export async function until(view, name, isRight) {
  for (const end = Date.now() + 4_000; ;) {
    const value = await proOf(view, name);
    if (isRight(value)) return value;
    if (Date.now() > end) throw new Error(`${name} is still ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
export const button = (page, name) => page.getByRole("button", { name, exact: true });
