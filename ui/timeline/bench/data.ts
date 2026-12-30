// What the parts of the workbench read together: the moment on screen, the scene of it, and the files
// that were changed up to it. The workbench asks once and its parts share the answers.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { ChangeFile, ChangeScope } from "../../../shared/changes.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { LemonMethod, Params, Result } from "../../../shared/host.ts";
import type { Problem } from "../../bridge.ts";
import { textsOf, type Texts } from "../../pro/changes/calc.ts";
import { useCode, useRecorded, useRuns } from "../../pro/data/index.ts";
import { changes } from "../../pro/data/recorded.ts";
import {
  dayStart,
  eventOf,
  firstIndex,
  onceOf,
  type Timeline,
} from "../../pro/timeline/calc/index.ts";
import type { Scene } from "../../scene/types.ts";
import { usePastScene, useScene } from "../../scene/use.ts";
import { usePlan } from "../../state/data.ts";
import { isFarKey } from "../../state/far.ts";
import { open, useLoaded, type Loaded } from "../../state/loaded.ts";
import { usePlace } from "../../where/index.ts";
import { useAt, useFolder, type FolderThere } from "../changes/folder.ts";
import { useTimeline } from "../state.ts";
import {
  apart,
  changedFiles,
  lastRead,
  mostUsed,
  opened,
  type FileChange,
  type Opened,
  type Place,
  type Purpose,
} from "./files.ts";
import { useLocal } from "./local.ts";

/** The earlier moment on screen, null for now. */
export const useMoment = (): number | null => useTimeline((chosen) => chosen.at);

/** Reads from the scene of the moment on screen. */
export function useShown<T>(select: (scene: Scene | null) => T): T | null {
  const at = useMoment();
  const now = useScene("events", (scene) => (at === null ? select(scene) : null));
  const then = usePastScene(at, (scene) => (at === null ? null : select(scene)));
  return at === null ? now : then;
}

// ---- asking ------------------------------------------------------------------------------------

/** The last answer about the same thing, while the next one is on its way. */
export function useKept<T>(answer: T | null, of: string): T | null {
  const last = useRef<{ of: string; answer: T | null }>({ of, answer });
  if (last.current.of !== of || answer !== null) last.current = { of, answer };
  return last.current.answer;
}

/** Several questions of one method: as many answers, null for one that is not there yet. */
function useEach<M extends LemonMethod>(
  method: M,
  all: readonly Params<M>[],
  changed: string,
): readonly (Result<M> | null)[] {
  const asked = JSON.stringify(all);
  const last = useRef<readonly Loaded<Result<M>>[]>([]);
  const watch = useCallback(
    (watcher: () => void) => {
      const entries = (JSON.parse(asked) as Params<M>[]).map((params) => open(method, params));
      const stops = entries.map((entry) => entry.watch(watcher));
      return () => stops.forEach((stop) => stop());
    },
    [method, asked],
  );
  const read = () => {
    const now = (JSON.parse(asked) as Params<M>[]).map((params) => open(method, params).read());
    const isSame =
      now.length === last.current.length && now.every((one, i) => one === last.current[i]);
    if (!isSame) last.current = now;
    return last.current;
  };
  const now = useSyncExternalStore(watch, read);
  useEffect(() => {
    for (const params of JSON.parse(asked) as Params<M>[]) open(method, params).changed(changed);
  }, [method, asked, changed]);
  return useMemo(() => now.map(({ data }) => data), [now]);
}

// ---- the changed files -------------------------------------------------------------------------

/** When the files or their commits changed, the oldest first. */
const changeTimes = onceOf(({ events }: Pick<Timeline, "events">): number[] =>
  events
    .filter(changes)
    .flatMap(({ until }) => (until === null ? [] : [until]))
    .sort((a, b) => a - b),
);

/** The last of them up to a moment, null when there is none. */
export function changeBefore(model: Pick<Timeline, "events">, at: number): number | null {
  const times = changeTimes(model);
  return times[firstIndex(times.length, (i) => times[i]! > at) - 1] ?? null;
}

export interface Files {
  /** Null until its events are known. */
  project: string | null;
  /** What the changes are counted from: the plan, or the beginning of the day without one. */
  since: number;
  /** The last change up to the earlier moment on screen, null for now. */
  until: number | null;
  /** The changed files; null until the host told them. */
  files: readonly FileChange[] | null;
  runs: readonly CodeRun[];
  /** The files of the folder that were changed up to now, at an earlier moment only. */
  later: ReadonlySet<string>;
  purpose: Purpose;
}

const NONE: readonly ChangeFile[] = [];
const NO_RUNS: readonly CodeRun[] = [];

/** A file in the folder of a paired computer (docs/canvas-timeline.md section 15.3). */
export interface FileThere extends FolderThere {
  path: string;
}

/** What the workbench gives its parts: the changed files, and which of all files are open. */
export interface Work extends Files {
  /** Those of this computer. None is on screen while `far` is. */
  open: Opened;
  far: FileThere | null;
}
const NOTHING: Work = {
  ...{ project: null, since: 0, until: null, files: null, runs: NO_RUNS, later: new Set() },
  purpose: () => null,
  open: { file: null, tabs: [] },
  far: null,
};

const WorkContext = createContext<Work>(NOTHING);
export const WorkProvider = WorkContext.Provider;
export const useWork = (): Work => useContext(WorkContext);

/** The folder there that the chosen file was opened in (edits.ts), null for the one here. */
const useOpenedIn = (file: string | null): string | null =>
  useLocal(({ copy }) =>
    copy !== null && copy.file === file && isFarKey(copy.place) ? copy.place : null,
  );

/** The changed files of the moment with the open ones. The workbench asks once for all its parts. */
export function useWhole(): Work {
  const files = useChangedFiles();
  const at = useMoment();
  const features = useShown((scene) => scene?.features.map(({ steps }) => ({ steps })) ?? []);
  const chosen = useTimeline((now) => now.file);
  const folder = useOpenedIn(chosen);
  const place = usePlace(folder);
  // Its host gives the file as it is now, so at an earlier moment there is only what is here.
  const far = useMemo(
    () =>
      at === null && folder !== null && place && chosen !== null
        ? { key: folder, place, path: chosen }
        : null,
    [at === null, folder, place, chosen],
  );
  const events = useRecorded((recorded) => recorded.model.events);
  const graph = useCode((code) => code.graph);
  const rest = useMemo(
    () => lastRead(events, at) ?? (graph && mostUsed(graph)),
    [events, at, graph],
  );
  return useMemo(() => {
    const changed = files.files ?? [];
    const past = at !== null;
    const own = folder === null ? chosen : null;
    const open = opened(features ?? [], changed, files.purpose, { chosen: own, past, rest });
    return { ...files, open: far ? { ...open, file: null } : open, far };
  }, [files, features, chosen, folder, far, rest, at === null]);
}

/** Asks for the changed files of the moment on screen. An answer stays until the next one is there. */
export function useChangedFiles(): Files {
  const at = useMoment();
  const project = useRecorded((recorded) =>
    recorded.state === "loading" ? null : recorded.project,
  );
  const model = useRecorded((recorded) => recorded.model);
  const changed = useRecorded((recorded) => recorded.changed);
  const created = usePlan((plan) => (plan === undefined ? undefined : (plan?.created ?? null)));
  const since = created ?? dayStart(at ?? Date.now());
  const last = at === null ? null : (changeBefore(model, at) ?? -Infinity);
  // The line that runs passes many moments and few changes.
  const until = last === null ? null : Math.max(since, last);
  const isEmpty = last !== null && last < since;

  const workspace = created === undefined ? null : project;
  const asked = (scope: ChangeScope, off = false) =>
    workspace === null || off ? null : { workspace, scope };
  const scope = { since, ...(until !== null && { until }) };
  const folder = useLoaded("changes.list", asked(scope, isEmpty), { changed });
  const now = useLoaded("changes.list", asked({ since }, until === null), { changed });
  const runs = useRuns().data?.runs ?? NO_RUNS;
  const parted = useMemo(() => apart(runs, until), [runs, until]);
  const copies = useEach(
    "changes.list",
    workspace === null ? [] : parted.map(({ id }) => ({ workspace, scope: { run: id } })),
    `${changed}`,
  );

  const listed = isEmpty ? NONE : (folder.data?.files ?? null);
  const files = useMemo(() => {
    if (listed === null) return null;
    const known = parted.map((run, i) => ({ run, files: copies[i]?.files ?? NONE }));
    return changedFiles(listed, known, runs, until);
  }, [listed, copies, parted, runs, until]);
  const shown = useKept(files, `${workspace}`);
  const purpose = useCallback<Purpose>((event) => eventOf(model, event), [model]);
  const later = useMemo(() => new Set(now.data?.files.map(({ path }) => path)), [now.data]);
  return useMemo(
    () => ({ project: workspace, since, until, files: shown, runs, later, purpose }),
    [workspace, since, until, shown, runs, later, purpose],
  );
}

// ---- the text of a file ------------------------------------------------------------------------

export type FileText = Texts | { failed: Problem };

/**
 * The file on screen as it was at the moment, with what it was before the plan. `place` is null for a
 * file nobody had changed, and for one of a paired computer: then both are the same text. Null until it
 * is known.
 */
export function useText(path: string | null, place: Place | null): FileText | null {
  const { project, since, until, later, far } = useWork();
  const folder = useFolder(far);
  const owner = far ? far.key : project;
  const inCopy = place !== null && place.run !== null;
  // A file that was changed after the moment only: it was then what it is before its first change.
  const isBefore = place === null && until !== null && path !== null && later.has(path);
  const scope: ChangeScope | null = inCopy
    ? { run: place.run! }
    : place !== null
      ? { since, ...(until !== null && { until }) }
      : isBefore
        ? { since }
        : null;
  const detail = useLoaded(
    "changes.file",
    project !== null && path !== null && scope ? { workspace: project, scope, path } : null,
    { changed: place?.stamp },
  );
  // The host gives what a copy holds now. What it held then is the version its last edit left.
  const isOlder = inCopy && until !== null && place.counts === null;
  const id = isOlder ? (place.edits[0]?.version ?? null) : null;
  const version = useLoaded(
    "journal.version",
    project !== null && id !== null ? { workspace: project, id } : null,
  );
  const disk = useAt(
    folder,
    "journal.file",
    owner !== null && path !== null && !scope ? { workspace: owner, path } : null,
  );

  const [whole, wholeFailed] = [detail.data, detail.problem];
  const [here, hereFailed] = [disk.data, disk.problem];
  const [then, thenFailed] = [version.data, version.problem];
  const isAsked = scope !== null;
  const text = useMemo((): FileText | null => {
    if (!isAsked) {
      if (here === null) return hereFailed && { failed: hereFailed };
      return here.text === null ? { missing: "noText" } : { before: here.text, after: here.text };
    }
    if (whole === null) return wholeFailed && { failed: wholeFailed };
    const { baseText } = whole;
    if (place === null)
      return baseText === null ? { missing: "noText" } : { before: baseText, after: baseText };
    const { status, letter } = place;
    if (!isOlder) return textsOf({ status, letter }, whole);
    if (id === null) return { missing: "noText" };
    if (then === null) return thenFailed && { failed: thenFailed };
    if (then.text === null) return { missing: "noText" };
    if (baseText === null && status !== "added") return { missing: "noBefore" };
    return { before: baseText ?? "", after: then.text };
  }, [isAsked, whole, wholeFailed, here, hereFailed, then, thenFailed, isOlder, id, place]);
  return useKept(text, `${owner} ${path} ${place?.id}`);
}

/**
 * The file on screen as it stands in the folder now, for who wants to edit it. Null at an earlier
 * moment, for the version of a copy and for a file that is gone.
 */
export function useOnDisk(path: string | null, place: Place | null): Result<"journal.file"> | null {
  const at = useMoment();
  const { project, files, far } = useWork();
  const folder = useFolder(far);
  const owner = far ? far.key : project;
  const isHere = at === null && files !== null && (place === null || place.run === null);
  const isThere = far !== null || (isHere && place?.status !== "deleted");
  const disk = useAt(
    folder,
    "journal.file",
    isThere && owner !== null && path !== null ? { workspace: owner, path } : null,
  );
  return disk.problem === null ? disk.data : null;
}
