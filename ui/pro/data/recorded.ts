// Every recorded event of the project on screen (docs/desktop.md sections 9 and 12.5), in the model of
// the timeline. The tracks, the map, the list of events and an earlier time all read from here. It is
// kept when the mode changes; coming back asks only for what is new. What paired computers recorded of
// the same repository stands among them (far.ts).
import { create } from "zustand";
import type { AppEvent } from "../../../shared/app.ts";
import { askHost, type Problem } from "../../bridge.ts";
import { currentPlan, useData } from "../../state/data.ts";
import { isFarKey } from "../../state/far.ts";
import { useShell } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { usePro } from "../state.ts";
import {
  add,
  build,
  dayStart,
  withCalls,
  withPlan,
  type Timeline,
} from "../timeline/calc/index.ts";
import { FarEvents, latest } from "./far.ts";
import { FIRST, Loop, PAGE, pause, type Here } from "./loop.ts";

export interface Recorded {
  /** The project on screen, null while there is none. */
  project: string | null;
  model: Timeline;
  /** `failed` only while there is nothing at all; `problem` is why the last question failed. */
  state: "loading" | "ready" | "failed";
  problem: Problem | null;
  /**
   * Nothing before this time was read, null when there is nothing older. It is about every computer that
   * can be asked now, and `Infinity` while one of them has not answered yet.
   */
  from: number | null;
  /** Older events are on their way. */
  reading: boolean;
  /** Goes up with each answer of this computer in which something changed the files or a commit came. */
  changed: number;
  /** Goes up with each answer in which a check ended. */
  checked: number;
  /** Goes up with each answer that has a decision. */
  decided: number;
}

const nothing = (project: string | null): Recorded => ({
  project,
  model: build([], null, []),
  state: "loading",
  problem: null,
  from: null,
  reading: false,
  changed: 0,
  checked: 0,
  decided: 0,
});

export const useRecorded = create<Recorded>(() => nothing(null));

/** News come many a second while agents work. This is the time between two questions for them. */
export const PAUSE_MS = 100;

const CHANGING: ReadonlySet<AppEvent["kind"]> = new Set(["edit", "merge", "undo", "commit"]);
/** Whether it changed the files of the project, or which of its changes are committed. */
export const changes = ({ kind }: AppEvent): boolean => CHANGING.has(kind);

/** The oldest event of the pages, which have no gap. One that changed since can be older. */
let edge: Pick<AppEvent, "id" | "at"> | null = null;
/** Up to which change of the journal everything is here; null before the first answer. */
let seq: number | null = null;
/** Nothing before this time was read of this computer. */
let from: number | null = null;
/** Older events of this computer are on their way. */
let reading = false;
/** How far back the screen needs them. */
let wanted = Infinity;

interface Question {
  before?: number;
  after?: number;
  limit: number;
}

/** What to ask for now: the newest first, then what is new, then what is missing further back. */
function next(): Question | null {
  if (seq === null) return { limit: FIRST };
  if (useShell.getState().news > seq) return { after: seq, limit: PAGE };
  return from !== null && edge !== null && from > wanted ? { before: edge.id, limit: PAGE } : null;
}

function take(asked: Question, events: AppEvent[], more: boolean): void {
  const now = useRecorded.getState();
  const has = (is: (event: AppEvent) => boolean) => (events.some(is) ? 1 : 0);
  const page = asked.after === undefined;
  if (page) {
    edge = events[0] ?? edge;
    from = more && edge ? edge.at : null;
  }
  useRecorded.setState({
    ...{ model: add(now.model, events), state: "ready", problem: null, ...every() },
    changed: now.changed + has(changes),
    checked: now.checked + has(({ kind, until }) => kind === "check" && until !== null),
    decided: now.decided + has(({ kind }) => kind === "decision"),
  });
}

async function read(here: Here): Promise<boolean> {
  const { project } = useRecorded.getState();
  const asked = project === null ? null : next();
  // The playhead wakes this with every step it makes. When nothing is missing nobody hears of it.
  reading = asked?.before !== undefined;
  if (useRecorded.getState().reading !== every().reading) useRecorded.setState(every());
  if (project === null || asked === null) return false;
  const reply = await askHost("app.events", { project, ...asked });
  if (!here()) return false;
  if (!reply.ok) {
    const { state } = useRecorded.getState();
    reading = false;
    useRecorded.setState({
      problem: reply.error,
      state: state === "ready" ? state : "failed",
      ...every(),
    });
    return false;
  }
  const { events, more, seq: whole } = reply.result;
  take(asked, events, more);
  // An older page says nothing of what came since the newest was read.
  if (asked.before === undefined) seq = whole;
  if (asked.after !== undefined && !more) await pause(PAUSE_MS);
  return true;
}

const loop = new Loop(read);

/**
 * Puts what paired computers have into the model, and takes out what is there no more. Their changes and
 * checks are none of this computer's, so nobody asks its host again for them.
 */
function takeFar(put: readonly AppEvent[], gone: ReadonlySet<number>): void {
  const { model, from, reading } = useRecorded.getState();
  const rest =
    gone.size === 0
      ? model
      : build(
          model.events.filter(({ id }) => !gone.has(id)),
          model.plan,
          model.calls,
        );
  const now = { model: add(rest, put), ...every() };
  if (now.model !== model || now.from !== from || now.reading !== reading)
    useRecorded.setState(now);
}
const far = new FarEvents(() => wanted, takeFar);

/** How far back every computer was read, and whether one is reading. */
const every = (): Pick<Recorded, "from" | "reading"> => ({
  from: latest([from, far.from]),
  reading: reading || far.reading,
});

/** Asks for the events back to `at` too: a scroll went there. */
export function readBack(at: number): void {
  wanted = Math.min(wanted, at);
  loop.wake();
  far.wake();
}

/** Asks once more after a failure. */
export function readAgain(): void {
  loop.wake();
  far.wake();
}

const callsOf = (project: string | null) =>
  useData.getState().calls.filter((call) => call.project === project);

/** Forgets what was read: another project is on screen, or the records of this one were emptied. */
function begin(project: string | null): void {
  loop.stop();
  edge = null;
  seq = null;
  from = null;
  reading = false;
  wanted = dayStart(Date.now());
  far.show(project);
  const plan = currentPlan(useData.getState(), project) ?? null;
  // What paired computers have of the project is still good.
  const model = add(build([], plan, callsOf(project)), far.events);
  useRecorded.setState({ ...nothing(project), model, ...every() }, true);
}

/** The tracks have the names of the steps and end with the conversations. */
function follow(): void {
  const { project, model } = useRecorded.getState();
  const calls = callsOf(project);
  // A conversation was forgotten, or Codex gave the one that was started here its own name: its
  // events are gone or have another name now. Those of a paired computer are its own matter (far.ts).
  if (model.calls.some(({ id }) => !isFarKey(id) && !calls.some((call) => call.id === id))) {
    begin(project);
    return loop.wake();
  }
  const plan = currentPlan(useData.getState(), project) ?? null;
  let now = model;
  if (plan !== now.plan) now = withPlan(now, plan);
  if (calls.length !== now.calls.length || calls.some((call, i) => call !== now.calls[i]))
    now = withCalls(now, calls);
  if (now !== model) useRecorded.setState({ model: now });
}

/** Keeps the events equal to what the host has while Pro is on screen. Returns how to stop. */
export function startRecorded(): () => void {
  const look = () => {
    const { project } = useView.getState();
    // A project whose records were emptied is in no list, and begins anew when it is called again.
    const known = useData.getState().projects.some((one) => one.id === project) ? project : null;
    if (known === useRecorded.getState().project) return follow();
    begin(known);
    loop.wake();
  };
  look();
  const stops = [
    useView.subscribe((now, before) => {
      if (now.project !== before.project) look();
    }),
    useData.subscribe(look),
    // An earlier time is told from the events of its whole day.
    usePro.subscribe(({ at }, before) => {
      if (at !== null && at !== before.at) readBack(dayStart(at));
    }),
    loop.start(),
    far.start(),
  ];
  return () => stops.forEach((stop) => stop());
}
