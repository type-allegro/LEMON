// The folder that a set of changes or a file is in: the project on this computer, or the same
// repository on a paired one (docs/canvas-timeline.md section 15.3). A request that names the project
// there by its key goes to that computer (ui/state/route.ts), so what asks for a set, a diff, an undo or
// a file needs nothing but the folder.
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { LemonMethod, Params, Result } from "../../../shared/host.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import { useFar, type Place } from "../../state/far.ts";
import { open, useLoaded, type Loaded } from "../../state/loaded.ts";
import { isAway } from "../../where/index.ts";

/** A project of a paired computer. */
export interface FolderThere {
  /** `FarProject.key`: what a request names it by. */
  key: string;
  place: Place;
}

export interface Folder {
  /** What a request names it by. Null while no project is known. */
  project: string | null;
  /** Null for this computer. */
  place: Place | null;
  /** Another value when something may have changed in it. */
  changed: number;
  /** Its computer is connected. While it is not, what was read stays and nothing can be pressed. */
  isThere: boolean;
}

/** The folder of the project on screen, or the one there. */
export function useFolder(there: FolderThere | null | undefined): Folder {
  const project = useRecorded((recorded) => recorded.project);
  const changed = useRecorded((recorded) => recorded.changed);
  const ref = there?.place.computer;
  const seq = useFar(({ computers }) => (ref === undefined ? 0 : (computers[ref]?.seq ?? 0)));
  return there
    ? { project: there.key, place: there.place, changed: seq, isThere: !isAway(there.place) }
    : { project, place: null, changed, isThere: true };
}

// ---- asking ------------------------------------------------------------------------------------

/**
 * What is said of a failure: nothing while the computer is away and there is an answer from before,
 * which is what it had then.
 */
const problemOf = <T>({ problem, data }: Loaded<T>, isThere: boolean): Loaded<T>["problem"] =>
  isThere || data === null ? problem : null;

/** `useLoaded` for a folder. What failed while its computer was away is asked again when it is back. */
export function useAt<M extends LemonMethod>(
  { changed, isThere }: Folder,
  method: M,
  params: Params<M> | null,
  { changed: own = changed }: { changed?: string | number } = {},
): ReturnType<typeof useLoaded<M>> {
  const loaded = useLoaded(method, params, { changed: own });
  const { problem, again } = loaded;
  const was = useRef(isThere);
  useEffect(() => {
    const isBack = isThere && !was.current;
    was.current = isThere;
    if (isBack && problem !== null) again();
  }, [isThere]);
  return { ...loaded, problem: problemOf(loaded, isThere) };
}

/** One of several questions of the same method. */
export interface Question<M extends LemonMethod> {
  /** Null while it is not known what to ask for. */
  params: Params<M> | null;
  changed: number;
  isThere: boolean;
}
export interface Told<T> extends Pick<Loaded<T>, "data" | "problem"> {
  again: () => void;
}

const still = () => {};
const NOT_ASKED: Loaded<never> = { state: "loading", data: null, problem: null, asking: false };

/** `useAt` for as many folders as there are: an answer for each question, in the same order. */
export function useEachAt<M extends LemonMethod>(
  method: M,
  questions: readonly Question<M>[],
): readonly Told<Result<M>>[] {
  const asked = JSON.stringify(questions.map(({ params }) => params));
  const entries = useCallback(
    () =>
      (JSON.parse(asked) as (Params<M> | null)[]).map((params) => params && open(method, params)),
    [method, asked],
  );
  const watch = useCallback(
    (watcher: () => void) => {
      const stops = entries().map((entry) => entry?.watch(watcher) ?? still);
      return () => stops.forEach((stop) => stop());
    },
    [entries],
  );
  const last = useRef<readonly Loaded<Result<M>>[]>([]);
  const read = () => {
    const now = entries().map((entry) => entry?.read() ?? NOT_ASKED);
    const isSame =
      now.length === last.current.length && now.every((one, i) => one === last.current[i]);
    if (!isSame) last.current = now;
    return last.current;
  };
  const loaded = useSyncExternalStore(watch, read);

  const changed = JSON.stringify(questions.map((one) => one.changed));
  useEffect(() => {
    const each = JSON.parse(changed) as number[];
    entries().forEach((entry, i) => entry?.changed(String(each[i])));
  }, [entries, changed]);
  const there = JSON.stringify(questions.map(({ isThere }) => isThere));
  const was = useRef(there);
  useEffect(() => {
    const [before, now] = [was.current, there].map((all) => JSON.parse(all) as boolean[]);
    was.current = there;
    entries().forEach((entry, i) => {
      if (now![i] && before![i] === false && entry?.read().problem) entry.again();
    });
  }, [there]);

  return useMemo(() => {
    const isThere = JSON.parse(there) as boolean[];
    return loaded.map((one, i) => ({
      data: one.data,
      problem: problemOf(one, isThere[i]!),
      again: () => entries()[i]?.again(),
    }));
  }, [loaded, there, entries]);
}
