// What the blocks at 200 % ask the host for (docs/canvas-timeline.md section 12): what was done at
// each step, and the lines each one changed. The lines are asked for all steps at once and not only
// for those on the screen: how many there are decides where every block below stands.
import { useEffect, useMemo } from "react";
import type { AppEvent } from "../../../shared/app.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import type { Shown } from "../../kit/around.ts";
import { useScene } from "../../scene/use.ts";
import { useLoaded } from "../../state/loaded.ts";
import { changedIn, worksOf, type Wanted, type Work } from "./work.ts";

const NONE: readonly AppEvent[] = [];

/**
 * What was done at each step since the plan was made. The timeline keeps the same events, and while
 * they are needed only what is new is asked for. `isRead`: all of them are here, or cannot be had.
 */
export function useWorks(
  project: string,
  since: number,
): { works: ReadonlyMap<string, Work>; isRead: boolean } {
  // Asking the scene for its events keeps them new.
  useScene("events", (scene) => scene !== null);
  const events = useRecorded((recorded) =>
    recorded.project === project ? recorded.model.events : NONE,
  );
  const isRead = useRecorded(
    ({ project: of, state, problem, from }) =>
      of === project && state !== "loading" && (problem !== null || from === null || from <= since),
  );
  return { works: useMemo(() => worksOf(events), [events]), isRead };
}

/** The lines a step changed in the file of its last edit. */
export interface Change {
  edit: AppEvent;
  path: string;
  lines: readonly Shown[];
}
type Put = (step: string, change: Change) => void;

const NO_LINES: readonly Shown[] = [];

function Read({ project, wanted, put }: { project: string; wanted: Wanted; put: Put }) {
  const { step, edit, path, scope, agent } = wanted;
  const { data, state } = useLoaded(
    "changes.file",
    { workspace: project, scope, path },
    { changed: edit.id },
  );
  const lines = useMemo(() => (data ? changedIn(data, agent) : NO_LINES), [data, agent]);
  const isThere = data !== null || state === "failed";
  useEffect(() => {
    if (isThere) put(step, { edit, path, lines });
  }, [isThere, put, step, edit, path, lines]);
  return null;
}

/** `wanted` has each step at most once. */
export const Reads = ({ project, wanted, put }: { wanted: readonly Wanted[] } & Asks) =>
  wanted.map((one) => <Read key={one.step} project={project} wanted={one} put={put} />);

interface Asks {
  project: string;
  put: Put;
}
