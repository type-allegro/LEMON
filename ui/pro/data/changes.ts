// What was changed on the day on screen (docs/desktop.md section 12.7): its sets by task, and the
// files no commit holds yet, for the tab, the tree, the map and the status of a task.
import { useMemo } from "react";
import { create } from "zustand";
import type { ChangedPath, ChangeSet } from "../../../shared/app.ts";
import type { ChangeScope } from "../../../shared/changes.ts";
import { askHost, type Problem } from "../../bridge.ts";
import { usePro } from "../state.ts";
import { dayStart, firstIndex, onceOf, type Timeline } from "../timeline/calc/index.ts";
import { Loop, pause, type Here } from "./loop.ts";
import { changes, useRecorded } from "./recorded.ts";

/** The time an answer speaks of. */
interface Span {
  /** The beginning of the day. */
  since: number;
  /** At an earlier time the last change before it, null for now. */
  until: number | null;
}

export interface Changes extends Span {
  project: string | null;
  /** The newest first; those that were taken back whole are still there. */
  sets: readonly ChangeSet[];
  files: readonly ChangedPath[];
  state: "loading" | "ready" | "failed";
  problem: Problem | null;
}

const nothing = (project: string | null): Changes => ({
  project,
  since: 0,
  until: null,
  sets: [],
  files: [],
  state: "loading",
  problem: null,
});
export const useChanges = create<Changes>(() => nothing(null));

/** The same changes as the methods of the host name them that take a scope. */
export function useDay(): ChangeScope {
  const since = useChanges((changes) => changes.since);
  const until = useChanges((changes) => changes.until);
  return useMemo(() => ({ since, ...(until !== null && { until }) }), [since, until]);
}

/** Changes that were not taken back: the number in the tab. */
export const countOf = ({ sets }: Pick<Changes, "sets">): number =>
  sets.filter((set) => !set.reverted).length;

/** The least time between two questions. */
const PAUSE_MS = 100;
/** How often it looks whether another day began. */
const DAY_MS = 60_000;

/** What the answer on screen was made for. */
let known = "";

const changeTimes = onceOf(({ events }: Timeline) => events.filter(changes).map(({ at }) => at));

/** The time to ask for. An earlier time with no change before it on its day has `until` = `since`. */
function spanNow(): Span {
  const { at } = usePro.getState();
  if (at === null) return { since: dayStart(Date.now()), until: null };
  const since = dayStart(at);
  const times = changeTimes(useRecorded.getState().model);
  const last = times[firstIndex(times.length, (i) => times[i]! > at) - 1];
  return { since, until: Math.max(since, last ?? since) };
}

async function read(here: Here): Promise<boolean> {
  const { project } = useChanges.getState();
  if (project === null || useRecorded.getState().state === "loading") return false;
  const span = spanNow();
  const asked = JSON.stringify([span, useRecorded.getState().changed]);
  if (asked === known) return false;
  if (span.until === span.since) {
    known = asked;
    useChanges.setState({ ...span, sets: [], files: [], state: "ready", problem: null });
    return true;
  }
  const { since, until } = span;
  const reply = await askHost("app.changes", {
    project,
    since,
    ...(until !== null && { until }),
  });
  if (!here()) return false;
  if (!reply.ok) {
    const { state } = useChanges.getState();
    useChanges.setState({ problem: reply.error, state: state === "ready" ? state : "failed" });
    return false;
  }
  known = asked;
  useChanges.setState({ ...span, ...reply.result, state: "ready", problem: null });
  await pause(PAUSE_MS);
  return true;
}

const loop = new Loop(read);

/** Asks once more after a failure. */
export const readChangesAgain = loop.wake;

/** Keeps the changes equal to what the host has while Pro is on screen. Returns how to stop. */
export function startChanges(): () => void {
  const look = () => {
    const { project } = useRecorded.getState();
    if (project !== useChanges.getState().project) {
      loop.stop();
      known = "";
      useChanges.setState(nothing(project), true);
    }
    loop.wake();
  };
  look();
  const minute = setInterval(loop.wake, DAY_MS);
  const stops = [
    useRecorded.subscribe((now, before) => {
      const isNew = now.changed !== before.changed || now.state !== before.state;
      if (isNew || now.project !== before.project) look();
    }),
    usePro.subscribe((now, before) => {
      if (now.at !== before.at) loop.wake();
    }),
    loop.start(),
    () => clearInterval(minute),
  ];
  return () => stops.forEach((stop) => stop());
}
