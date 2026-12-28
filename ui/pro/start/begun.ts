// Work that was just started in the app is selected and on screen as soon as its first event is there. A
// Run none of whose agents could begin never has one: then the line under the title bar says why
// (docs/desktop.md section 12.10).
import type { Call } from "../../../shared/app.ts";
import { askHost } from "../../bridge.ts";
import { useData } from "../../state/data.ts";
import { sayProblem } from "../../state/problem.ts";
import { OVER } from "../data/asked.ts";
import { useRecorded, type Recorded } from "../data/index.ts";
import { chooseSide, chooseTab, selectTask, usePro, type Selected } from "../state.ts";
import { trackKeyOf } from "../timeline/calc/index.ts";

/** What the host said it started: a Run with its copies, or a session in the folder. */
export type Started = { run: string } | { session: number };

/** Where the person was when they started it. */
interface Before {
  project: string | null;
  selected: Selected | null;
}
let awaited: (Before & { started: Started }) | null = null;

const isOf = (started: Started, { run, session }: Call): boolean =>
  "run" in started ? run === started.run : session === started.session;

/** Take it before the work is started: the person may go on to something else until the answer. */
export const beforeStart = (): Before => ({
  project: useRecorded.getState().project,
  selected: usePro.getState().selected,
});

function look({ project, model }: Recorded): void {
  if (!awaited) return;
  // Somebody who went on to something else is not called back.
  if (awaited.project !== project || awaited.selected !== usePro.getState().selected) {
    awaited = null;
    return;
  }
  const { started } = awaited;
  const calls = new Set(model.calls.flatMap((call) => (isOf(started, call) ? [call.id] : [])));
  const steps = new Set(model.plan?.steps.map(({ id }) => id));
  for (const event of model.events) {
    // The start of a conversation has no track of its own: its instruction comes right behind it.
    const key = event.call !== null && calls.has(event.call) ? trackKeyOf(event, steps) : null;
    if (key === null) continue;
    awaited = null;
    // Beside its changes the panel would not say how it stands.
    if (usePro.getState().tab === "changes") chooseTab("map");
    selectTask(key);
    chooseSide("properties");
    return;
  }
}

/** The work was started: it comes on screen with its first event, which may be there already. */
export function showBegun(before: Before, started: Started): void {
  awaited = { ...before, started };
  look(useRecorded.getState());
}

/**
 * Says why no agent of the Run could begin, in either mode and wherever the person is by then:
 * nothing else on screen would. `giveBack` puts what was typed for it back.
 */
export function tellUnbegun(workspace: string, run: string, giveBack: () => void): void {
  let isKnown = false;
  /** The host was away when it was asked: it is asked again with the first news of it. */
  let wasAway = false;
  const ask = async () => {
    wasAway = false;
    const answer = await askHost("coderun.list", { workspace, run, limit: 1 });
    if (isKnown) return;
    if (!answer.ok) {
      wasAway = answer.error.kind === "internal";
      if (!wasAway) end();
      return;
    }
    // Null: the records were emptied meanwhile.
    const found = answer.result.runs.find(({ id }) => id === run) ?? null;
    if (found && !OVER.has(found.state)) return;
    end();
    if (found?.state !== "cancelled" || !found.notice) return;
    const { code, args, text } = found.notice;
    giveBack();
    sayProblem({ kind: "refused", code, args, message: text });
  };
  const stop = useData.subscribe((now, before) => {
    // A conversation of it says all the rest.
    if (now.calls.some((call) => call.run === run)) end();
    else if (wasAway || now.runs !== before.runs) void ask();
  });
  function end(): void {
    isKnown = true;
    stop();
  }
  void ask();
}

/** Returns how to stop. */
export const startBegun = (): (() => void) => useRecorded.subscribe(look);
