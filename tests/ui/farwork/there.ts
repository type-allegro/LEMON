// A scene of the reference in which some conversations of the story run on a paired computer
// (docs/canvas-timeline.md section 15). What they did is the same, so the screens show the same work at
// the same places: only where it was done is another one. The host there counts its events from 1, as
// the one here does, so nearly every ID is given twice.
import type { AppEvent, Far, Output } from "../../../shared/app.ts";
import type { Computer } from "../../../shared/bridge.ts";
import type { PlanChange } from "../../../shared/plan.ts";
import { computer } from "../../../ui/state/testing.ts";
import type { Canned, Logged } from "../bridge.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import { withBench } from "../bench/open.ts";
import type { FarSample, Language, Sample } from "../sample.ts";
import { momentOf } from "../story/engine.ts";
import { callOf, eventsOf, PLAN } from "../story/events.ts";
import { storyOf } from "../story/host.ts";

export const HERE = "w-expense-cli";
export const THERE = "w-there";
/** The repository of both: the commit its history begins with. */
const REPO = "4c19e0b".padEnd(40, "0");
export const SELF: Far = { computer: "h-00000000000000ff", name: "laptop" };
export const NAS = computer("nas", 1);
export const STUDIO = computer("studio", 2);
/** The numbers of the journals differ: one is no guide to the other. */
const SEQ = 700;

/**
 * What is dimmed on purpose of a computer that is away: the label, whose look is that of `ui/where/`, and
 * the marks on the board, which cannot be pressed then.
 */
export const DIMMED = ".where[data-away], .where[data-away] *, .tl-mark-mute, .tl-mark-mute *";

/** Conversations of the story, by the names the demo gives them, and the computer they run on. */
export interface Moved {
  on: Computer;
  convs: readonly string[];
}

/** The words of an event as its computer has them: the line of the event does not have the name. */
export const wordsOn = ({ name }: Computer, text: string): string => `${text} [${name}]`;
export const outputOn = ({ name }: Computer): Output => ({
  ...{ command: null, text: `53 tests passed on ${name}\n`, before: 0, exit: null, took: null },
});

function thereOf(sample: Sample, scene: string, { on, convs }: Moved): FarSample {
  const names = new Set(convs.map(callOf));
  const isThere = (call: string | null) => call !== null && names.has(call);
  const did = eventsOf(momentOf(scene))
    .map(({ event }) => event)
    .filter(({ call }) => isThere(call));
  const idOf = new Map(did.map(({ id }, index) => [id, index + 1]));
  const events = did.map((event) => ({
    ...event,
    id: idOf.get(event.id)!,
    prompt: event.prompt === null ? null : (idOf.get(event.prompt) ?? null),
  }));
  const { state } = sample;
  const own = state.projects.find(({ id }) => id === HERE)!;
  return structuredClone({
    computer: on,
    state: {
      ...{ ...state, seq: SEQ, running: 0, runs: 0 },
      projects: [{ ...own, id: THERE, root: "/srv/expense-cli", repo: REPO, waiting: 0 }],
      calls: state.calls
        .filter(({ id }) => isThere(id))
        .map((call) => ({ ...call, project: THERE })),
      requests: state.requests
        .filter(({ call }) => isThere(call))
        .map((request) => ({ ...request, project: THERE })),
    },
    plans: { [THERE]: null },
    answers: {},
    events: { [THERE]: events },
    stored: {},
    words: Object.fromEntries(
      events
        .filter(({ kind }) => kind === "message" || kind === "prompt")
        .map(({ id, text }) => [id, wordsOn(on, text.text)]),
    ),
    outputs: Object.fromEntries(
      events
        .filter(({ kind }) => kind === "run" || kind === "check")
        .map(({ id }) => [id, outputOn(on)]),
    ),
    has: [...names],
  });
}

/** The options that open a scene with these conversations on paired computers. */
export function movedIn(
  scene: string,
  language: Language,
  moves: readonly Moved[],
): Pick<OpenOptions, "change"> & { answers: Record<string, Canned> } {
  const refs = new Map(moves.flatMap(({ on, convs }) => convs.map((id) => [callOf(id), on.ref])));
  /** A conversation as the plan of this computer names it. */
  const named = <T extends string | null>(call: T): T =>
    (call !== null && refs.has(call) ? `${call}@${refs.get(call)}` : call) as T;
  const told = storyOf(scene, language).host.answer("plan.changes", { plan: PLAN });
  const { changes } = (told as { result: { changes: PlanChange[] } }).result;
  return {
    answers: {
      "plan.changes": {
        result: {
          changes: changes.map((one) => ({ ...one, conversation: named(one.conversation) })),
        },
      },
    },
    change(sample) {
      const { state, plans } = sample;
      sample.far = {
        self: SELF,
        computers: moves.map((move) => thereOf(sample, scene, move)),
      };
      state.projects = state.projects.map((one) =>
        one.id === HERE ? { ...one, repo: REPO } : one,
      );
      state.calls = state.calls.filter(({ id }) => !refs.has(id));
      state.requests = state.requests.filter(({ call }) => call === null || !refs.has(call));
      const plan = plans[HERE];
      if (!plan) return;
      plans[HERE] = {
        ...plan,
        steps: plan.steps.map((step) => ({
          ...step,
          owners: step.owners.map(named),
          by: { ...step.by, conversation: named(step.by.conversation) },
          reason: step.reason && { ...step.reason, conversation: named(step.reason.conversation) },
        })),
      };
    },
  };
}

export interface FarOptions extends OpenOptions {
  scene: string;
  moves: readonly Moved[];
}

/** Opens a scene with these conversations on paired computers, and waits until it stands still. */
export function withFar(
  harness: Harness,
  { moves, language = "en", answers, change, ...options }: FarOptions,
  run: (view: View, page: View["page"]) => Promise<unknown>,
): Promise<void> {
  const moved = movedIn(options.scene, language, moves);
  return withBench(
    harness,
    {
      ...{ ...options, language },
      answers: { ...moved.answers, ...answers },
      change(sample) {
        moved.change!(sample);
        change?.(sample);
      },
    },
    run,
  );
}

// ---- what becomes of the computers -----------------------------------------------------------

/** The main process tells how the paired computers are now, and that each connected one has news. */
export async function computersAre(
  view: Pick<View, "page" | "send">,
  computers: Computer[],
): Promise<void> {
  await view.send({ type: "computers", computers, offer: null, self: SELF });
}

/** Something happened in the project of a paired computer, and the main process says so. */
export const happensOn = (
  { page }: Pick<View, "page">,
  { ref }: Computer,
  events: readonly AppEvent[],
): Promise<void> =>
  page.evaluate(
    ({ ref, events, there }) => {
      const { sample, send } = window.harness;
      const far = sample.far!.computers.find(({ computer }) => computer.ref === ref)!;
      const seq = far.state.seq + 1;
      far.state.seq = seq;
      const ids = new Set(events.map(({ id }) => id));
      far.events[there] = [...far.events[there]!.filter(({ id }) => !ids.has(id)), ...events];
      for (const id of ids) far.stored[id] = seq;
      send({ type: "farNews", computer: ref, seq });
    },
    { ref, events: [...events], there: THERE },
  );

/** The questions of a method, each with the paired computer it went to. */
export const askedOf = async (
  { log }: Pick<View, "log">,
  method: string,
): Promise<[computer: string | null, params: Record<string, unknown>][]> =>
  (await log()).flatMap((one: Logged) =>
    one.kind === "call" && one.method === method ? [[one.computer ?? null, one.params]] : [],
  );
